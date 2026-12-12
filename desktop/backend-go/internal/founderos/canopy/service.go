//go:build !fos_hosted

package canopy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The status states (contract CanopyStatus.state).
const (
	StateReady        = "ready"
	StateStarting     = "starting"
	StateNotSetUp     = "not_set_up"
	StateNotInstalled = "not_installed"
	StateNotHere      = "not_available_here"
	StateOther        = "other_workspace"
	StateError        = "error"
)

// SecretHeader is what Canopy's RequireSharedSecret plug checks.
const SecretHeader = "x-canopy-secret"

// URLPath is where the SPA is served.
const URLPath = "/canopy/"

// Instance is one fos_canopy_instances row (base_url stays server-side).
type Instance struct {
	ID           uuid.UUID  `json:"id"`
	WorkspaceID  uuid.UUID  `json:"workspace_id"`
	Mode         string     `json:"mode"`
	BaseURL      string     `json:"-"`
	Version      string     `json:"version"`
	Status       string     `json:"status"`
	StatusReason *string    `json:"status_reason"`
	AttachedBy   string     `json:"attached_by"`
	CreatedAt    time.Time  `json:"created_at"`
	StatusAt     time.Time  `json:"status_at"`
	HealthAt     *time.Time `json:"health_at"`
}

// Status is GET /fos/canopy/status.
type Status struct {
	State    string     `json:"state"`
	Reason   *string    `json:"reason"`
	Version  *string    `json:"version"`
	URL      *string    `json:"url"`
	HealthAt *time.Time `json:"health_at"`
}

// Service is Canopy's FounderOS side.
type Service struct {
	d   *platform.Deps
	cfg Config
	hc  *http.Client
	now func() time.Time
	// getenv reads the install-level key fallbacks (tests replace it).
	getenv func(string) string

	mu     sync.Mutex
	health map[string]probe     // base_url -> the last probe
	pushed map[uuid.UUID]string // workspace -> fingerprint of the keys last pushed
}

type probe struct {
	ok     bool
	reason string
	at     time.Time
}

type depKey struct{}

// New builds the service on cfg.
func New(d *platform.Deps, cfg Config) *Service {
	return &Service{
		d: d, cfg: cfg,
		hc:     platform.RedactingClient(&http.Client{Timeout: 5 * time.Second}),
		now:    time.Now,
		getenv: os.Getenv,
		health: map[string]probe{},
		pushed: map[uuid.UUID]string{},
	}
}

// Attach makes the service from the environment and provides it on d.
func Attach(d *platform.Deps) *Service {
	s := New(d, ConfigFromEnv(os.Getenv))
	d.Provide(depKey{}, s)
	return s
}

// From returns the attached service, or nil.
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, ok := d.Lookup(depKey{})
	if !ok {
		return nil
	}
	s, _ := v.(*Service)
	return s
}

// Config is the service's wiring.
func (s *Service) Config() Config { return s.cfg }

func ptr(s string) *string { return &s }

// ---- the instance store (RLS: the caller's workspace only) ----

const instanceCols = `id, workspace_id, mode, base_url, version, status, status_reason, attached_by, created_at, status_at, health_at`

func scanInstance(row pgx.Row) (*Instance, error) {
	var in Instance
	if err := row.Scan(&in.ID, &in.WorkspaceID, &in.Mode, &in.BaseURL, &in.Version, &in.Status, &in.StatusReason,
		&in.AttachedBy, &in.CreatedAt, &in.StatusAt, &in.HealthAt); err != nil {
		return nil, err
	}
	return &in, nil
}

// Instance is the scope's workspace's Canopy, or nil.
func (s *Service) Instance(ctx context.Context) (*Instance, error) {
	var out *Instance
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		in, err := scanInstance(tx.QueryRow(ctx, `SELECT `+instanceCols+` FROM fos_canopy_instances WHERE workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid`))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		out = in
		return err
	})
	return out, err
}

// localTaken reports whether another of the install operator's workspaces
// holds this install's Canopy. The caller is the install operator (status
// asks only in operator mode), so this tells them only about their own
// workspaces; each read runs under RLS in that workspace's job scope.
func (s *Service) localTaken(ctx context.Context) (bool, error) {
	sc, _ := platform.ScopeFrom(ctx)
	ids, err := s.operatorWorkspaces(ctx)
	if err != nil {
		return false, err
	}
	for _, ws := range ids {
		if ws == sc.WorkspaceID {
			continue
		}
		in, err := s.Instance(platform.JobScope(ctx, ws, "canopy.status"))
		if err != nil {
			return false, err
		}
		if in != nil {
			return true, nil
		}
	}
	return false, nil
}

// operatorWorkspaces lists the install operator's workspace ids through the
// SECURITY DEFINER fos_is_operator (as burn.LocalWorkspace does). Only ids:
// every read after it runs in a JobScope.
func (s *Service) operatorWorkspaces(ctx context.Context) ([]uuid.UUID, error) {
	rows, err := s.d.DB.Query(ctx, `SELECT id FROM workspaces w WHERE fos_is_operator(w.owner_id) ORDER BY w.created_at, w.id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

var (
	errNotOperator = platform.Forbidden("not_operator", "Canopy runs on this Mac's own shell, so only the install operator can set it up, in the FounderOS app on this Mac.")
	errOther       = platform.Conflict("other_workspace", "Another of your workspaces holds this Mac's Canopy. Detach it there first; moving it resets Canopy's sessions (scripts/fos/canopy-db.sh --reset).")
)

// Attach records this install's Canopy for the scope's workspace. The
// caller has checked owner and operator. Repeating it returns the same row.
func (s *Service) Attach(ctx context.Context, userID string) (*Instance, error) {
	if s.cfg.Hosted() {
		return nil, platform.NotFound()
	}
	if ok, why := s.cfg.Installed(); !ok {
		return nil, platform.NotConfigured("Canopy", "/compute#canopy").WithDetail(map[string]string{"reason": why})
	}
	if !LoopbackURL(s.cfg.URL) {
		return nil, platform.BadRequest("not_loopback", "Canopy's address must be a loopback address in local mode.")
	}
	if cur, err := s.Instance(ctx); err != nil {
		return nil, err
	} else if cur != nil {
		return cur, nil
	}
	var out *Instance
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		in, err := scanInstance(tx.QueryRow(ctx, `
			INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by)
			VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, 'local', $1, $2, 'starting', $3)
			RETURNING `+instanceCols, s.cfg.URL, s.version(), userID))
		out = in
		return err
	})
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		if cur, cerr := s.Instance(ctx); cerr == nil && cur != nil {
			return cur, nil // a concurrent attach in this workspace won
		}
		return nil, errOther
	}
	if err != nil {
		return nil, err
	}
	_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicSettings, Type: "canopy.attached",
		SubjectKind: "canopy", SubjectID: out.ID.String(), Summary: "Attached this Mac's Canopy to the workspace.",
		Data: map[string]any{"version": out.Version}})
	s.Refresh(ctx, out)
	return out, nil
}

// Detach removes the scope's workspace's row. Canopy's own data stays.
func (s *Service) Detach(ctx context.Context) error {
	var id uuid.UUID
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `DELETE FROM fos_canopy_instances WHERE workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid RETURNING id`).Scan(&id)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return platform.NotFound()
	}
	if err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	s.mu.Lock()
	delete(s.pushed, sc.WorkspaceID)
	s.mu.Unlock()
	_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicSettings, Type: "canopy.detached",
		SubjectKind: "canopy", SubjectID: id.String(), Summary: "Detached Canopy from the workspace. Its sessions stay until its database is reset."})
	return nil
}

func (s *Service) version() string {
	if s.cfg.Version != "" {
		return s.cfg.Version
	}
	return "unknown"
}

// ---- status ----

// StatusFor answers GET /fos/canopy/status for a caller in the scope's
// workspace. operatorWhy is "" in local operator mode, else the sentence the
// launcher shows; demo is the workspace's demo flag.
func (s *Service) StatusFor(ctx context.Context, operatorWhy string, demo bool) (Status, error) {
	ver := ptr(s.version())
	if s.cfg.Version == "" {
		ver = nil
	}
	here := func(why string) Status { return Status{State: StateNotHere, Reason: ptr(why), Version: ver} }
	switch {
	case s.cfg.Hosted():
		return here("Canopy runs only on the owner's own Mac, in the FounderOS app, so it isn't part of a hosted server."), nil
	case demo:
		return here("Canopy isn't part of the demo workspace."), nil
	case operatorWhy != "":
		return here(operatorWhy), nil
	}
	if ok, why := s.cfg.Installed(); !ok {
		return Status{State: StateNotInstalled, Reason: ptr(why), Version: ver}, nil
	}
	in, err := s.Instance(ctx)
	if err != nil {
		return Status{}, err
	}
	if in == nil {
		taken, err := s.localTaken(ctx)
		if err != nil {
			return Status{}, err
		}
		if taken {
			return Status{State: StateOther, Reason: ptr("Another of your workspaces holds this Mac's Canopy. Switch to it, or detach it there first."), Version: ver}, nil
		}
		return Status{State: StateNotSetUp, Reason: ptr("Canopy is installed on this Mac but not set up for this workspace yet."), Version: ver}, nil
	}
	in = s.Refresh(ctx, in)
	st := Status{Version: ptr(in.Version), HealthAt: in.HealthAt}
	switch in.Status {
	case "ready":
		st.State, st.URL = StateReady, ptr(URLPath)
	case "starting":
		st.State = StateStarting
		st.Reason = in.StatusReason
	default:
		st.State = StateError
		st.Reason = in.StatusReason
		if st.Reason == nil {
			st.Reason = ptr("Canopy isn't answering.")
		}
	}
	return st, nil
}

// probeTTL is how long a health probe answers status reads.
const probeTTL = 10 * time.Second

// startingGrace is how long a new instance reads as starting, not error,
// while Canopy doesn't answer yet.
const startingGrace = 90 * time.Second

// Probe checks Canopy's health at base (cached for probeTTL).
func (s *Service) Probe(ctx context.Context, base string) (bool, string) {
	s.mu.Lock()
	p, ok := s.health[base]
	s.mu.Unlock()
	if ok && s.now().Sub(p.at) < probeTTL {
		return p.ok, p.reason
	}
	good, why := s.probe(ctx, base)
	s.mu.Lock()
	s.health[base] = probe{ok: good, reason: why, at: s.now()}
	s.mu.Unlock()
	return good, why
}

func (s *Service) probe(ctx context.Context, base string) (bool, string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/health", nil)
	if err != nil {
		return false, "Canopy's address is not a URL."
	}
	req.Header.Set(SecretHeader, s.cfg.Secret)
	res, err := s.hc.Do(req)
	if err != nil {
		return false, "Canopy isn't answering on " + hostOf(base) + "."
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	_ = res.Body.Close()
	switch {
	case res.StatusCode == http.StatusUnauthorized:
		return false, "Canopy refused FounderOS's shared secret. Restart Canopy with the CANOPY_SHARED_SECRET from .env.fos."
	case res.StatusCode >= 300:
		return false, fmt.Sprintf("Canopy's health check answered %d.", res.StatusCode)
	}
	return true, ""
}

func hostOf(base string) string {
	h := strings.TrimPrefix(strings.TrimPrefix(base, "http://"), "https://")
	return strings.TrimRight(h, "/")
}

// Refresh probes the instance and writes its status when it changed, and
// pushes the runtime keys when Canopy is up and they changed (W13-31).
func (s *Service) Refresh(ctx context.Context, in *Instance) *Instance {
	ok, why := s.Probe(ctx, in.BaseURL)
	status, reason := "ready", (*string)(nil)
	if !ok {
		status, reason = "error", ptr(why)
		if in.Status == "starting" && s.now().Sub(in.CreatedAt) < startingGrace {
			status = "starting"
		}
	}
	now := s.now().UTC()
	changed := status != in.Status || !sameStr(reason, in.StatusReason)
	healthStale := ok && (in.HealthAt == nil || now.Sub(*in.HealthAt) > time.Minute)
	if changed || healthStale {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE fos_canopy_instances SET status = $2, status_reason = $3,
				status_at = CASE WHEN status = $2 AND status_reason IS NOT DISTINCT FROM $3 THEN status_at ELSE now() END,
				health_at = CASE WHEN $4 THEN now() ELSE health_at END WHERE id = $1`, in.ID, status, reason, ok)
			return err
		})
		if err == nil {
			cp := *in
			cp.Status, cp.StatusReason = status, reason
			if changed {
				cp.StatusAt = now
			}
			if ok {
				cp.HealthAt = &now
			}
			in = &cp
		}
	}
	if ok {
		s.PushKeys(ctx, in.WorkspaceID, in.BaseURL, false)
	}
	return in
}

func sameStr(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// ---- runtime keys (W13-31, §11 Q2: FounderOS Connections owns them) ----

// RuntimeKey is one runtime credential FounderOS pushes into Canopy's Vault.
type RuntimeKey struct {
	Runtime string // Canopy's runtime type
	Field   string // the Vault field
	Slug    string // FounderOS's connection
	Name    string // the secret's name in that connection
	Env     string // the install-level fallback
}

// RuntimeKeys maps FounderOS's keys onto Canopy's runtimes. Only the
// Anthropic key has a FounderOS connection field today (connections "llm");
// the OpenAI and Gemini keys are read when stored under these names, and from
// the server's own environment otherwise.
var RuntimeKeys = []RuntimeKey{
	{Runtime: "claude-local", Field: "api_key", Slug: "llm", Name: "ANTHROPIC_API_KEY", Env: "ANTHROPIC_API_KEY"},
	{Runtime: "codex-local", Field: "api_key", Slug: "openai", Name: "OPENAI_API_KEY", Env: "OPENAI_API_KEY"},
	{Runtime: "gemini-local", Field: "api_key", Slug: "gemini", Name: "GEMINI_API_KEY", Env: "GEMINI_API_KEY"},
}

// keys reads the runtime keys for the scope's workspace.
func (s *Service) keys(ctx context.Context) map[string]string {
	out := map[string]string{}
	for _, k := range RuntimeKeys {
		v := ""
		if s.d.Secrets != nil {
			v, _, _ = s.d.Secrets.Get(ctx, k.Slug, k.Name)
		}
		if v == "" && k.Env != "" {
			v = strings.TrimSpace(s.getenv(k.Env))
		}
		if v != "" {
			out[k.Runtime] = v
		}
	}
	return out
}

func fingerprint(keys map[string]string) string {
	h := sha256.New()
	for _, k := range RuntimeKeys {
		h.Write([]byte(k.Runtime + "\x00" + keys[k.Runtime] + "\x00"))
	}
	return hex.EncodeToString(h.Sum(nil))
}

// PushKeys sends the workspace's runtime keys to Canopy's credentials API,
// server-side, when they changed since the last push (or always with force).
// It never logs a key or a response body.
func (s *Service) PushKeys(ctx context.Context, ws uuid.UUID, base string, force bool) {
	kctx := platform.JobScope(ctx, ws, "canopy.keys")
	keys := s.keys(kctx)
	fp := fingerprint(keys)
	s.mu.Lock()
	same := s.pushed[ws] == fp
	s.mu.Unlock()
	if same && !force {
		return
	}
	failed := 0
	for _, k := range RuntimeKeys {
		v, ok := keys[k.Runtime]
		if !ok {
			continue
		}
		body, _ := json.Marshal(map[string]any{"values": map[string]string{k.Field: v}})
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, base+"/api/v1/runtimes/"+k.Runtime+"/credentials", bytes.NewReader(body))
		if err != nil {
			failed++
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(SecretHeader, s.cfg.Secret)
		res, err := s.hc.Do(req)
		if err != nil {
			failed++
			s.d.Log.Warn("canopy: a runtime key push didn't reach Canopy", "runtime", k.Runtime)
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
		_ = res.Body.Close()
		if res.StatusCode >= 300 {
			failed++
			s.d.Log.Warn("canopy: Canopy refused a runtime key push", "runtime", k.Runtime, "status", res.StatusCode)
		}
	}
	if failed == 0 {
		s.mu.Lock()
		s.pushed[ws] = fp
		s.mu.Unlock()
		if len(keys) > 0 {
			s.d.Log.Info("canopy: runtime keys pushed", "runtimes", len(keys))
		}
	}
}

// ---- the background loop ----

// tickEvery is how often the loop probes Canopy and checks the keys.
const tickEvery = 30 * time.Second

// Start probes the attached instance and keeps the keys pushed until ctx
// ends: once on start, then every tickEvery. Nothing runs on a hosted
// server or without an installed Canopy.
func (s *Service) Start(ctx context.Context) {
	if s.cfg.Hosted() || s.d.DB == nil {
		return
	}
	if ok, _ := s.cfg.Installed(); !ok {
		return
	}
	go func() {
		t := time.NewTicker(tickEvery)
		defer t.Stop()
		for {
			s.Tick(ctx)
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
}

// Tick probes the local instance and pushes changed keys. The instance's
// workspace is found among the install operator's workspaces
// (operatorWorkspaces), each read in that workspace's job scope.
func (s *Service) Tick(ctx context.Context) {
	ids, err := s.operatorWorkspaces(ctx)
	if err != nil {
		return
	}
	for _, ws := range ids {
		jctx := platform.JobScope(ctx, ws, "canopy.tick")
		in, err := s.Instance(jctx)
		if err != nil || in == nil {
			continue
		}
		s.Refresh(jctx, in)
		return
	}
}
