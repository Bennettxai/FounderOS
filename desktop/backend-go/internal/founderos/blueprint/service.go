package blueprint

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Topics invalidate the compiled graph (§4, §11 Q5).
var Topics = []platform.Topic{platform.TopicAgents, platform.TopicSkills, platform.TopicCompute, platform.TopicBrain, platform.TopicConnections}

// SetupLLM is the Set up href when Ask has no model provider.
const SetupLLM = "/connections#llm"

// Service is M09 on a Deps.
type Service struct {
	d *platform.Deps

	mu      sync.RWMutex
	src     *Sources // nil: LiveSources
	timeout time.Duration
	fresh   atomic.Bool // the next compile re-runs the component checks
}

type depKey struct{}

var attachMu sync.Mutex

// Attach puts the service on d and registers view=blueprint.
func Attach(d *platform.Deps) *Service {
	attachMu.Lock()
	defer attachMu.Unlock()
	if v, ok := d.Lookup(depKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d}
	d.Provide(depKey{}, s)
	graph.RegisterView(d, graph.View{Name: View, Module: Module, Topics: Topics, TTL: CacheTTL, Build: s.build})
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	v, ok := d.Lookup(depKey{})
	if !ok {
		return nil
	}
	return v.(*Service)
}

// SetSources replaces the registries the compiler reads (tests: fake
// registries). nil restores LiveSources.
func (s *Service) SetSources(src *Sources) {
	s.mu.Lock()
	s.src = src
	s.mu.Unlock()
}

// SetTimeout changes each contributor's budget (tests).
func (s *Service) SetTimeout(d time.Duration) {
	s.mu.Lock()
	s.timeout = d
	s.mu.Unlock()
}

func (s *Service) sources() (Sources, time.Duration) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t := s.timeout
	if s.src != nil {
		return *s.src, t
	}
	src := LiveSources(s.d)
	fresh := s.fresh.Swap(false)
	src.Services = func(ctx context.Context) ([]platform.ComponentStatus, error) {
		return s.d.Services.Components(ctx, fresh), nil
	}
	return src, t
}

// build is the graph service's builder for view=blueprint.
func (s *Service) build(ctx context.Context, in graph.Input) (graph.Payload, error) {
	src, timeout := s.sources()
	return Compile(ctx, inputFor(in.Workspace, s.d.Now()), Contributors(src), timeout), nil
}

// Graph is the compiled (cached) blueprint for the scope's workspace.
func (s *Service) Graph(ctx context.Context) (graph.Payload, error) {
	return graph.From(s.d).Get(ctx, View)
}

func (s *Service) index(ctx context.Context) (*index, error) {
	p, err := s.Graph(ctx)
	if err != nil {
		return nil, err
	}
	return newIndex(p), nil
}

// Summary is GET /blueprint/summary.
func (s *Service) Summary(ctx context.Context) (Summary, error) {
	p, err := s.Graph(ctx)
	if err != nil {
		return Summary{}, err
	}
	return SummaryOf(p), nil
}

// SummaryOf counts a payload for the header subline.
func SummaryOf(p graph.Payload) Summary {
	var out Summary
	for _, n := range p.Nodes {
		switch n.Kind {
		case graph.KindCore:
			continue
		case graph.KindAgent:
			out.Agents++
		case graph.KindDaemon:
			out.Daemons++
		case graph.KindComputer:
			out.Machines++
		}
		out.Components++
	}
	for _, pr := range p.Meta.Problems {
		if pr.Code != ProblemSourceFailed {
			out.Problems++
		}
	}
	for _, src := range p.Meta.Sources {
		if src.State != "ok" {
			out.Failing++
		}
	}
	if p.Meta.CompiledAt != nil {
		out.CompiledAt = *p.Meta.CompiledAt
	} else {
		out.CompiledAt = p.Meta.BuiltAt
	}
	return out
}

// Node is GET /blueprint/nodes/:id.
func (s *Service) Node(ctx context.Context, id string) (NodeDetail, error) {
	x, err := s.index(ctx)
	if err != nil {
		return NodeDetail{}, err
	}
	d, ok := x.detail(id)
	if !ok {
		return NodeDetail{}, platform.NotFound()
	}
	return d, nil
}

// Scope is describeScope for id ("" is the whole system).
func (s *Service) Scope(ctx context.Context, id string) (Scope, error) {
	x, err := s.index(ctx)
	if err != nil {
		return Scope{}, err
	}
	sc, ok := x.describe(id)
	if !ok {
		return Scope{}, platform.NotFound()
	}
	return sc, nil
}

// Find is the search behind blueprint_find.
func (s *Service) Find(ctx context.Context, q, kind string) ([]Hit, error) {
	x, err := s.index(ctx)
	if err != nil {
		return nil, err
	}
	return x.find(q, kind), nil
}

// Problems are the current validation problems and unavailable sources.
func (s *Service) Problems(ctx context.Context) ([]graph.Problem, []graph.SourceState, error) {
	p, err := s.Graph(ctx)
	if err != nil {
		return nil, nil, err
	}
	var bad []graph.SourceState
	for _, src := range p.Meta.Sources {
		if src.State != "ok" {
			bad = append(bad, src)
		}
	}
	probs := p.Meta.Problems
	if probs == nil {
		probs = []graph.Problem{}
	}
	if bad == nil {
		bad = []graph.SourceState{}
	}
	return probs, bad, nil
}

// Recompile drops the cache entry; the next read compiles fresh, with
// fresh component checks.
func (s *Service) Recompile(ctx context.Context) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return platform.ErrNoScope
	}
	s.fresh.Store(true)
	graph.From(s.d).Invalidate(sc.WorkspaceID, View)
	return nil
}

// ---- Ask (§6.5) ----

// AskSystem is the ported system prompt.
const AskSystem = `You answer questions about one FounderOS install, using only the CONTEXT below. The context was compiled from the running system a moment ago.
If the context does not say, say so plainly. Never invent numbers, files, keys or status.
Be direct and short: 90 words at most unless asked for a list. Plain text only, no markdown. Name components by their names.`

// AskMaxTokens caps the answer.
const AskMaxTokens = 300

// Ask answers one question through one model call grounded in the
// selected scope.
func (s *Service) Ask(ctx context.Context, in AskInput) (AskResult, error) {
	q := strings.TrimSpace(in.Question)
	if n := len([]rune(q)); n < 3 || n > 600 {
		return AskResult{}, platform.BadRequest("invalid_question", "Ask a question of 3 to 600 characters.")
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || sc.UserID == "" {
		return AskResult{}, platform.Unauthorized("unauthenticated", "Sign in to ask the Blueprint.")
	}
	l := llm.From(s.d)
	if l == nil || l.ProviderFor(ctx) == "" {
		return AskResult{}, &platform.Error{Status: 503, Code: "not_configured", Message: "Ask needs a model key.", Setup: SetupLLM}
	}
	// The spend gate answers before anything runs (409 over budget, 412 confirm).
	resv, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{
		Scope:     platform.SpendScope{Kind: platform.UsageLLM, Module: Module, UserID: sc.UserID},
		Statement: "Asking the Blueprint makes one model call, which costs money.", Confirmed: in.Confirmed, Live: !l.StubFor(ctx),
		TTL: time.Minute,
	})
	if err != nil {
		return AskResult{}, err
	}
	_ = s.d.Spend.Release(ctx, resv)

	id := ""
	if in.Selected != nil {
		id = strings.TrimSpace(*in.Selected)
	}
	scope, err := s.Scope(ctx, id)
	if err != nil {
		return AskResult{}, err
	}
	res, err := l.Run(ctx, llm.Request{
		Role: llm.RoleAgent, MaxSteps: 1, MaxTokens: AskMaxTokens, Confirmed: in.Confirmed,
		System:   AskSystem + "\n\nCONTEXT\n" + scope.Text(),
		Messages: []llm.Message{llm.UserText("Question about " + scope.Scope + ": " + q)},
		Source:   llm.Source{Module: Module, UserID: sc.UserID},
	})
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) {
			return AskResult{}, pe
		}
		return AskResult{}, platform.UpstreamFailed("The model provider", err)
	}
	text := StripMarkdown(res.Text)
	if text == "" {
		text = "The model gave no answer."
	}
	if len(text) > 8000 {
		text = text[:8000]
	}
	row := askRow{ws: sc.WorkspaceID, user: sc.UserID, question: q, scopeLabel: clip(scope.Scope, 300), answer: text, model: firstNonEmpty(res.Model, "unknown")}
	if id != "" {
		row.scopeID = &id
	}
	if len(res.UsageEventIDs) > 0 {
		u := res.UsageEventIDs[0]
		row.usageEvent = &u
	}
	var a Ask
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if a, err = insertAsk(ctx, tx, row); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicActivity, Type: "blueprint.ask", SubjectKind: "blueprint_ask",
			SubjectID: a.ID.String(), Summary: clip("Asked the Blueprint about "+scope.Scope+".", 500),
			Data: map[string]any{"scope_id": row.scopeID, "model": row.model}})
		return err
	}); err != nil {
		return AskResult{}, err
	}
	return AskResult{Text: text, Scope: scope.Scope, Model: row.model, AskID: a.ID}, nil
}

var (
	mdFence   = regexp.MustCompile("(?s)```[a-zA-Z0-9]*\n?(.*?)```")
	mdHeading = regexp.MustCompile(`(?m)^\s{0,3}#{1,6}\s+`)
	mdBullet  = regexp.MustCompile(`(?m)^\s*[-*+]\s+`)
	mdQuote   = regexp.MustCompile(`(?m)^\s*>\s?`)
	mdLink    = regexp.MustCompile(`\[([^\]]+)\]\([^)]*\)`)
	mdEmph    = regexp.MustCompile(`(\*\*|__|\*|_|` + "`" + `)([^*_` + "`" + `]+)(\*\*|__|\*|_|` + "`" + `)`)
)

// StripMarkdown turns a model's answer into plain text (§6.5 step 3).
func StripMarkdown(s string) string {
	s = mdFence.ReplaceAllString(s, "$1")
	s = mdHeading.ReplaceAllString(s, "")
	s = mdBullet.ReplaceAllString(s, "")
	s = mdQuote.ReplaceAllString(s, "")
	s = mdLink.ReplaceAllString(s, "$1")
	for i := 0; i < 3; i++ {
		s = mdEmph.ReplaceAllString(s, "$2")
	}
	return strings.TrimSpace(s)
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

// Asks is GET /blueprint/asks: the caller's own asks, newest first.
func (s *Service) Asks(ctx context.Context, p platform.Page) ([]Ask, *string, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var after struct {
		At time.Time `json:"a"`
		ID uuid.UUID `json:"i"`
	}
	var at *time.Time
	var aid *uuid.UUID
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
		at, aid = &after.At, &after.ID
	}
	var out []Ask
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listAsks(ctx, tx, sc.WorkspaceID, sc.UserID, at, aid, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		c := platform.EncodeCursor(map[string]any{"a": last.CreatedAt, "i": last.ID})
		next = &c
	}
	return out, next, nil
}

// ---- prefs ----

// GetPrefs is GET /blueprint/prefs.
func (s *Service) GetPrefs(ctx context.Context) (Prefs, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var p Prefs
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = getPrefs(ctx, tx, sc.WorkspaceID, sc.UserID)
		return err
	})
	return p, err
}

var hideable = map[string]bool{
	graph.KindDepartment: true, graph.KindAgent: true, graph.KindPerson: true, graph.KindSkill: true, graph.KindConnector: true,
	graph.KindModel: true, graph.KindComputer: true, graph.KindStore: true, graph.KindDaemon: true,
}

// PutPrefs is PUT /blueprint/prefs.
func (s *Service) PutPrefs(ctx context.Context, in PrefsInput) (Prefs, error) {
	sc, _ := platform.ScopeFrom(ctx)
	if in.Level != nil && (*in.Level < 1 || *in.Level > 3) {
		return Prefs{}, platform.BadRequest("invalid_level", "level is 1, 2 or 3.")
	}
	if in.HiddenKinds != nil {
		seen := map[string]bool{}
		for _, k := range *in.HiddenKinds {
			if !hideable[k] {
				return Prefs{}, platform.BadRequest("invalid_hidden_kinds", "hidden_kinds names node kinds the Blueprint draws (not core): "+k+" isn't one.")
			}
			seen[k] = true
		}
		ks := sortedKeys(seen)
		in.HiddenKinds = &ks
	}
	var p Prefs
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getPrefs(ctx, tx, sc.WorkspaceID, sc.UserID)
		if err != nil {
			return err
		}
		if in.Level != nil {
			cur.Level = *in.Level
		}
		if in.HiddenKinds != nil {
			cur.HiddenKinds = *in.HiddenKinds
		}
		if in.InspectorOpen != nil {
			cur.InspectorOpen = *in.InspectorOpen
		}
		p, err = putPrefs(ctx, tx, sc.WorkspaceID, sc.UserID, cur)
		return err
	})
	return p, err
}

// ---- job daemons (§6.2) ----

// JobHealth is the daemon check for one job type on upstream's queue:
// disabled schedule is off; last run failed is error; last run ok within 2
// x its interval is live; registered and never run is configured.
func JobHealth(pool *pgxpool.Pool, jobType string, now func() time.Time) platform.ComponentCheck {
	return func(ctx context.Context) platform.ComponentHealth {
		if pool == nil {
			return platform.ComponentHealth{State: platform.ComponentError, Reason: "The database is not connected."}
		}
		runs, err := JobRuns(ctx, pool, []string{jobType})
		if err != nil {
			return platform.ComponentHealth{State: platform.ComponentError, Reason: "Could not read its runs: " + err.Error()}
		}
		r := runs[jobType]
		if r.Scheduled && !r.Active {
			return platform.ComponentHealth{State: platform.ComponentOff, Reason: "Its schedule is switched off."}
		}
		var interval time.Duration
		if r.SchedLastRun != nil && r.SchedNextRun != nil && r.SchedNextRun.After(*r.SchedLastRun) {
			interval = r.SchedNextRun.Sub(*r.SchedLastRun)
		}
		switch {
		case r.LastFailed != nil && (r.LastOK == nil || r.LastFailed.After(*r.LastOK)):
			return platform.HealthFromRun(now(), interval, *r.LastFailed, true, false, r.LastError)
		case r.LastOK != nil:
			return platform.HealthFromRun(now(), interval, *r.LastOK, true, true, "")
		}
		return platform.HealthFromRun(now(), interval, time.Time{}, false, false, "")
	}
}
