package contentlab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// StudioIdeas is the M02 function Send to Studio writes through, in the
// caller's transaction (§6.10 step 3). *studio.Service satisfies it; tests
// swap in a fake with UseStudio.
type StudioIdeas interface {
	CreateIdeaTx(ctx context.Context, tx pgx.Tx, in StudioIdeaInput) (uuid.UUID, error)
}

// StudioIdeaInput is the §6.10 field map, already truncated to M02's limits.
// It is Studio's own type, so Studio's service satisfies StudioIdeas without
// importing this package.
type StudioIdeaInput = studio.NewIdea

var _ StudioIdeas = (*studio.Service)(nil)

// Service is the Content Lab's Go side.
type Service struct {
	d      *platform.Deps
	getenv func(string) string

	mu      sync.Mutex
	studio  StudioIdeas
	health  string // last service state, for service.state_changed
	runMax  float64
	webBase string

	streamEvery time.Duration // run stream poll (tests shorten it)
}

var regexpJob = regexp.MustCompile(`^[a-z][a-z0-9-]{1,40}$`)

// SetStreamEvery shortens the run stream's poll (tests).
func (s *Service) SetStreamEvery(d time.Duration) { s.streamEvery = d }

type depKey struct{}

// Attach builds the service on d (idempotent).
func Attach(d *platform.Deps) *Service {
	if s := From(d); s != nil {
		return s
	}
	s := &Service{d: d, getenv: os.Getenv, runMax: LabRunMaxUSD, webBase: "http://127.0.0.1:5300"}
	if v, err := strconv.ParseFloat(strings.TrimSpace(os.Getenv("LAB_RUN_MAX_USD")), 64); err == nil && v > 0 {
		s.runMax = v
	}
	if v := strings.TrimSpace(os.Getenv("FOS_WEB_URL")); v != "" {
		s.webBase = strings.TrimRight(v, "/")
	}
	d.Provide(depKey{}, s)
	return s
}

// From returns the service on d (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// SetEnv swaps the env reader (tests).
func (s *Service) SetEnv(getenv func(string) string) { s.getenv = getenv }

// UseStudio wires the M02 idea writer (tests, or Studio once it exports one).
func (s *Service) UseStudio(st StudioIdeas) { s.mu.Lock(); s.studio = st; s.mu.Unlock() }

func (s *Service) client() cintel.Client { return cintel.From(s.d) }

func (s *Service) now() time.Time { return s.d.Now().UTC() }

// configured is the §3.11 not_configured test on the Go side: a client exists
// and the fork's URL and key are set (or the fake answers).
func (s *Service) configured(ctx context.Context) error {
	c := s.client()
	if c == nil {
		return platform.NotConfigured("The Content Lab service", "/connections#contentlab")
	}
	_, nc := c.(cintel.NotConfigured)
	if sc, ok := c.(*cintel.Scoped); ok {
		nc = !sc.Configured(ctx)
	}
	if nc {
		return &platform.Error{Status: http.StatusServiceUnavailable, Code: "not_configured", Message: "Content Lab is not set up: CINTEL_URL and CINTEL_INTERNAL_KEY are empty.", Setup: "/connections#contentlab"}
	}
	return nil
}

// target is the acting CINTEL workspace for the scope's FounderOS workspace,
// made through the service link when it is missing (§4.4, B02).
func (s *Service) target(ctx context.Context) (string, uuid.UUID, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return "", uuid.Nil, platform.ErrNoScope
	}
	if err := s.configured(ctx); err != nil {
		return "", uuid.Nil, err
	}
	ls := links.From(s.d)
	if ls == nil {
		ws, err := s.client().EnsureWorkspace(ctx, sc.WorkspaceID)
		return ws.ID, sc.WorkspaceID, err
	}
	l, ok, err := ls.Get(ctx)
	if err != nil {
		return "", uuid.Nil, err
	}
	if !ok || l.CintelWorkspaceID == nil {
		if l, err = ls.Ensure(ctx, false); err != nil {
			return "", uuid.Nil, err
		}
	}
	if l.CintelWorkspaceID == nil {
		msg := "The Content Lab link for this workspace isn't ready."
		if l.LastError != nil {
			msg += " " + *l.LastError
		}
		return "", uuid.Nil, &platform.Error{Status: http.StatusServiceUnavailable, Code: "not_configured", Message: msg, Setup: "/connections#contentlab"}
	}
	return *l.CintelWorkspaceID, sc.WorkspaceID, nil
}

// call sends one allow-listed internal call for the scope's workspace.
func (s *Service) call(ctx context.Context, method, path string, q url.Values, body any, secrets ...string) (cintel.Response, error) {
	acting, fos, err := s.target(ctx)
	if err != nil {
		return cintel.Response{}, err
	}
	return s.client().Do(ctx, cintel.Call{Method: method, Path: path, Query: q, Body: body, Acting: acting, FOS: fos, Secrets: secrets})
}

// json decodes a call's 2xx reply into v, passing the fork's 4xx through.
func (s *Service) json(ctx context.Context, method, path string, q url.Values, body any, v any) error {
	res, err := s.call(ctx, method, path, q, body)
	if err != nil {
		return err
	}
	return cintel.Decode(res, v)
}

// Raw reads a view model as the fork wrote it (the UI computes nothing, §3.1).
func (s *Service) Raw(ctx context.Context, path string, q url.Values) (json.RawMessage, error) {
	if q == nil {
		q = url.Values{}
	}
	if s.workspaceApifyKey(ctx) != "" {
		q.Set("apify_key", "1")
	}
	if on, err := s.d.ModuleEnabled(ctx, "studio"); err == nil && !on {
		q.Set("studio_off", "1")
	}
	res, err := s.call(ctx, http.MethodGet, path, q, nil)
	if err != nil {
		return nil, err
	}
	if res.Status >= 400 {
		return nil, cintel.ForkError(res)
	}
	return res.Body, nil
}

// Sample is the fake's full world with sample: true (any GET with ?sample=1).
func Sample(kind, a, b string) (json.RawMessage, error) {
	w, err := cintel.LoadWorld("full")
	if err != nil {
		return nil, platform.Internal(err)
	}
	var raw json.RawMessage
	switch kind {
	case "page":
		raw = w.Pages[a]
	case "sheet":
		raw = w.Sheets[a][b]
	case "ask":
		raw = w.Ask
	case "setup":
		raw = w.Setup
	}
	if raw == nil {
		return nil, platform.NotFound()
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, platform.Internal(err)
	}
	m["sample"] = true
	return json.Marshal(m)
}

// ---- status and capabilities (B12) ----

// workspaceApifyKey is the workspace's own Apify key from M10 (never stored by the fork).
func (s *Service) workspaceApifyKey(ctx context.Context) string {
	if s.d.Secrets == nil || s.d.Secrets.Ready() != nil {
		return ""
	}
	v, _, err := s.d.Secrets.Get(ctx, "apify", "APIFY_TOKEN")
	if err != nil {
		return ""
	}
	return v
}

// Capabilities are the contentlab entry's capability states: the fork's
// install checks, with a workspace Apify key in M10 making Apify usable.
func (s *Service) Capabilities(ctx context.Context) (map[string]string, error) {
	out := map[string]string{"service": string(platform.StateNotSetUp), "apify": string(platform.StateNotSetUp), "gemini": string(platform.StateNotSetUp), "stt": string(platform.StateNotSetUp)}
	if err := s.configured(ctx); err != nil {
		return out, nil
	}
	c := s.client()
	h := c.Health(ctx)
	out["service"] = string(h.State)
	det, err := c.Details(ctx)
	if err != nil {
		out["service"] = string(platform.StateError)
		return out, nil
	}
	for k, v := range det.Capabilities {
		switch v.State {
		case "live":
			out[k] = string(platform.StateLive)
		case "error":
			out[k] = string(platform.StateError)
		}
	}
	if s.workspaceApifyKey(ctx) != "" && out["apify"] != string(platform.StateLive) {
		out["apify"] = string(platform.StateKeySaved)
	}
	return out, nil
}

// Status is GET /lab/status.
func (s *Service) Status(ctx context.Context) (Status, error) {
	st := Status{Capabilities: map[string]string{}, Mode: "not_configured"}
	if err := s.configured(ctx); err != nil {
		var pe *platform.Error
		errors.As(err, &pe)
		st.Service.State = string(platform.StateNotSetUp)
		st.Setup, st.Detail = "/connections#contentlab", pe.Message
		st.Capabilities = map[string]string{"apify": "not_set_up", "gemini": "not_set_up", "stt": "not_set_up"}
		return st, nil
	}
	c := s.client()
	st.Fakes = cintel.ShowsFake(ctx, s.d, c)
	h := c.Health(ctx)
	st.Service.State = string(h.State)
	if det, err := c.Details(ctx); err == nil {
		st.Service.Version, st.Service.SourceSHA = det.Version, det.SourceSHA
	}
	caps, _ := s.Capabilities(ctx)
	delete(caps, "service")
	st.Capabilities = caps
	_, _, err := s.target(ctx)
	st.LinksOK = err == nil
	switch {
	case st.Fakes:
		st.Mode = "fakes"
	case h.State == platform.StateError:
		st.Mode = "error"
		st.Detail = h.Detail
	case caps["apify"] == string(platform.StateNotSetUp):
		st.Mode = "not_configured"
		st.Setup = "/connections#apify"
	case caps["gemini"] == string(platform.StateError) || caps["apify"] == string(platform.StateError):
		st.Mode = "degraded"
	default:
		st.Mode = "ready"
	}
	return st, nil
}

// PollHealth records the fork's health in fos_lab_sync and emits
// service.state_changed on a change (every 60 s, §6.9).
func (s *Service) PollHealth(ctx context.Context) error {
	c := s.client()
	if c == nil {
		return nil
	}
	h := c.Health(ctx)
	s.mu.Lock()
	prev := s.health
	s.health = string(h.State)
	s.mu.Unlock()
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		b, _ := json.Marshal(h)
		if _, err := tx.Exec(ctx, `INSERT INTO fos_lab_sync (workspace_id, last_health, health_at) VALUES ($1, $2, $3)
			ON CONFLICT (workspace_id) DO UPDATE SET last_health = EXCLUDED.last_health, health_at = EXCLUDED.health_at`, sc.WorkspaceID, b, s.now()); err != nil {
			return err
		}
		if prev != "" && prev != string(h.State) {
			return s.emit(ctx, tx, "service.state_changed", "service", "contentlab", fmt.Sprintf("Content Lab service went from %s to %s.", prev, h.State), map[string]any{"from": prev, "to": h.State, "error": h.Detail})
		}
		return nil
	})
}

// emit writes one fos_activity row and its contentlab event (§5.3, §6.11).
func (s *Service) emit(ctx context.Context, tx pgx.Tx, typ, kind, subject, summary string, data any) error {
	sc, _ := platform.ScopeFrom(ctx)
	ak, aid := sc.ActorRef()
	if len(summary) > 500 {
		summary = summary[:500]
	}
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicContentLab, Type: typ, SubjectKind: kind, SubjectID: subject, Summary: summary, Data: data, ActorKind: ak, ActorID: aid})
	return err
}

func (s *Service) emitNow(ctx context.Context, typ, kind, subject, summary string, data any) {
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return s.emit(ctx, tx, typ, kind, subject, summary, data) }); err != nil {
		s.d.Log.Warn("contentlab: event", "type", typ, "err", err)
	}
}

// ---- spend lines (§6.6) ----

// Lines is GET /lab/spend.
func (s *Service) Lines(ctx context.Context) (SpendView, error) {
	var out SpendView
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureLines(ctx, tx, s.getenv); err != nil {
			return err
		}
		var err error
		out.Lines, err = listLines(ctx, tx, s.now())
		return err
	})
	ok, capC, used := s.d.Spend.LiveAllowed()
	out.Live = ok
	out.RunMaxUSD = fmt.Sprintf("Each run is capped at %s on Apify (maxTotalChargeUsd).", platform.Money(s.runMax*100))
	if ok {
		out.LiveText = fmt.Sprintf("Live spend is on: %s of %s used on this install.", platform.Money(used), platform.Money(capC))
	} else {
		out.LiveText = "Live spend is off for this install, so only fakes run."
	}
	return out, err
}

// PutLine is PUT /lab/spend/lines/:line (admin).
func (s *Service) PutLine(ctx context.Context, line string, p LinePatch) (Line, error) {
	if p.CapCents != nil && *p.CapCents < 0 {
		return Line{}, platform.BadRequest("invalid_cap", "cap_cents can't be negative.")
	}
	if p.CapCents != nil && *p.CapCents > 10_000_000 {
		return Line{}, platform.BadRequest("invalid_cap", "cap_cents is at most 10,000,000.")
	}
	var out Line
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureLines(ctx, tx, s.getenv); err != nil {
			return err
		}
		sc, _ := platform.ScopeFrom(ctx)
		tag, err := tx.Exec(ctx, `UPDATE fos_lab_lines SET cap_cents = coalesce($2, cap_cents), enabled = coalesce($3, enabled), updated_by = $4, updated_at = now() WHERE line = $1`, line, p.CapCents, p.Enabled, sc.UserID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return platform.NotFound()
		}
		if out, err = getLine(ctx, tx, line, s.now()); err != nil {
			return err
		}
		return s.emit(ctx, tx, "spend.line_changed", "line", line, fmt.Sprintf("The %s line is now %s a month.", line, platform.Money(float64(out.CapCents))), map[string]any{"line": line, "cap_cents": out.CapCents, "enabled": out.Enabled})
	})
	return out, err
}

func centsCeil(usd float64) int { return int(math.Ceil(usd * 100)) }

func costSentence(items int, est EstUSD, kind string) string {
	what := "reads about %d posts"
	switch kind {
	case "transcribe":
		what = "transcribes about %d videos"
	case "ideas", "script", "judge":
		what = "makes about %d model calls"
	case "radar_x":
		what = "reads about %d tweets from your X watch list"
	case "radar_tiktok":
		what = "reads about %d trending TikTok hashtags"
	case "radar_producthunt":
		what = "reads about %d Product Hunt launches"
	}
	if est.Point <= 0 {
		return fmt.Sprintf("This run "+what+" at no cost.", items)
	}
	return fmt.Sprintf("This run "+what+" for %s to %s.", items, platform.Money(est.Low*100), platform.Money(est.High*100))
}
