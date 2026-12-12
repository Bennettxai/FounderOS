package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // IANA names validate the same on every machine

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Connections is what Settings needs from M10: the honest state of one
// connection slug. M10 provides it with UseConnections; without it Settings
// reports only what it can see itself (an install key is Key saved, never Live).
type Connections interface {
	Status(ctx context.Context, slug string) (ConnectionStatus, error)
}

// ConnectionStatus is one slug's state in the M10 wording.
type ConnectionStatus struct {
	State  string // live, key_saved, error, not_set_up
	Usable bool
	Fake   bool
	Detail string
}

// ModelCatalog lists a provider's live models (M12-B10: the select shows
// them when the provider is Live). nil means no live list.
type ModelCatalog interface {
	Models(ctx context.Context, provider string) ([]string, error)
}

// Prices gives the per-million-token price of a model from llm/prices.go;
// ok false means "Rate not given".
type Prices func(model string) (in, out float64, ok bool)

// Scanner runs the upstream Gmail scan for a user and returns the upstream
// onboarding session id whose metadata it wrote (M12 §6 fos-onboarding-scan).
type Scanner interface {
	Scan(ctx context.Context, userID string, progress func(read int, total *int)) (sessionID uuid.UUID, err error)
}

// ScanInput is everything the profile model sees: aggregates only, never a
// subject or body (TestScanNeverSendsBodies).
type ScanInput struct {
	Emails        int64              `json:"emails"`
	SenderDomains map[string]float64 `json:"sender_domains"`
	Tools         map[string]float64 `json:"tools_detected"`
	Topics        map[string]float64 `json:"topics"`
	Categories    map[string]float64 `json:"categories"`
	FirstAt       *time.Time         `json:"first_at"`
	LastAt        *time.Time         `json:"last_at"`
	Workspace     string             `json:"workspace_name"`
}

// Profiler turns scan aggregates into a draft business profile. The llm layer
// provides it (llm.Run, role cheap, module settings, max_steps 1); it returns
// the model's raw JSON, which Settings checks against the schema.
type Profiler interface {
	Profile(ctx context.Context, in ScanInput) (json.RawMessage, error)
	// Estimate is the cost in cents of one Profile call over in; nil when the
	// model's price isn't known ("Cost not given").
	Estimate(ctx context.Context, in ScanInput) (cents *float64, err error)
}

// SessionInvalidator drops cached sessions of a user (upstream's Redis
// session cache) so a revoked session stops working at once.
type SessionInvalidator interface {
	InvalidateUserSessions(ctx context.Context, userID string) error
}

// Service is M12's logic. One per Deps (From).
type Service struct {
	d   *platform.Deps
	env func(string) string

	mu        sync.RWMutex
	steps     []Step
	refs      []DepartmentRefs
	teardown  []TeardownStep
	conns     Connections
	catalog   ModelCatalog
	prices    Prices
	scanner   Scanner
	profiler  Profiler
	sessCache SessionInvalidator

	setupCache sync.Map // workspace -> setupCacheEntry
	pwLimit    *attemptLimiter
	scans      *scanBroker
	jobs       sync.WaitGroup
}

type svcKey struct{}

// From returns the Settings service on d, creating it on first use so other
// modules can register steps, refs and teardown steps in any order.
func From(d *platform.Deps) *Service {
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, env: os.Getenv, pwLimit: newAttemptLimiter(5, 15*time.Minute), scans: newScanBroker()}
	s.scanner = upstreamScanner{s: s}
	if key := d.Config.LLM.AnthropicKey; key != "" {
		s.catalog = &anthropicCatalog{d: d, key: key, hc: platform.OutboundClient("llm", 10*time.Second)}
	}
	s.registerOwnSteps()
	d.Provide(svcKey{}, s)
	return s
}

// RegisterStep adds a bring-up step (modules call it from Register). A
// duplicate id panics at boot.
func RegisterStep(d *platform.Deps, st Step) { From(d).RegisterStep(st) }

// RegisterStep adds a bring-up step.
func (s *Service) RegisterStep(st Step) {
	if st.ID == "" || st.Phase < 1 || st.Phase > 4 || st.Title == "" || (st.Kind != StepAuto && st.Kind != StepManual) {
		panic(fmt.Sprintf("settings: bad bring-up step %+v", st))
	}
	if st.Kind == StepAuto && st.Verify == nil {
		panic(fmt.Sprintf("settings: auto step %s has no Verify", st.ID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.steps {
		if x.ID == st.ID {
			panic(fmt.Sprintf("settings: bring-up step %s registered twice", st.ID))
		}
	}
	s.steps = append(s.steps, st)
}

// Steps returns the registered steps by phase, then registration order.
func (s *Service) Steps() []Step {
	s.mu.RLock()
	out := append([]Step(nil), s.steps...)
	s.mu.RUnlock()
	sort.SliceStable(out, func(i, j int) bool { return out[i].Phase < out[j].Phase })
	return out
}

// RegisterDepartmentRefs lets a module block deleting a department its rows
// point at (409 "Move its 3 agents first").
func RegisterDepartmentRefs(d *platform.Deps, r DepartmentRefs) {
	s := From(d)
	s.mu.Lock()
	s.refs = append(s.refs, r)
	s.mu.Unlock()
}

// RegisterTeardown adds an external resource to the workspace delete.
func RegisterTeardown(d *platform.Deps, t TeardownStep) {
	s := From(d)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.teardown {
		if x.Name == t.Name {
			panic("settings: teardown step " + t.Name + " registered twice")
		}
	}
	s.teardown = append(s.teardown, t)
	sort.SliceStable(s.teardown, func(i, j int) bool { return s.teardown[i].Order < s.teardown[j].Order })
}

// UseConnections wires M10's connection status.
func UseConnections(d *platform.Deps, c Connections) {
	s := From(d)
	s.mu.Lock()
	s.conns = c
	s.mu.Unlock()
}

// UseModelCatalog wires a live model list.
func UseModelCatalog(d *platform.Deps, c ModelCatalog) {
	s := From(d)
	s.mu.Lock()
	s.catalog = c
	s.mu.Unlock()
}

// UsePrices wires llm/prices.go.
func UsePrices(d *platform.Deps, p Prices) { s := From(d); s.mu.Lock(); s.prices = p; s.mu.Unlock() }

// UseScanner wires the upstream Gmail scan.
func UseScanner(d *platform.Deps, sc Scanner) {
	s := From(d)
	s.mu.Lock()
	s.scanner = sc
	s.mu.Unlock()
}

// UseProfiler wires the profile model (the llm layer).
func UseProfiler(d *platform.Deps, p Profiler) {
	s := From(d)
	s.mu.Lock()
	s.profiler = p
	s.mu.Unlock()
}

// UseSessionCache wires upstream's session cache invalidation.
func UseSessionCache(d *platform.Deps, c SessionInvalidator) {
	s := From(d)
	s.mu.Lock()
	s.sessCache = c
	s.mu.Unlock()
}

// Wait blocks until background jobs (scans, teardowns) finish. Tests use it.
func (s *Service) Wait() { s.jobs.Wait() }

func (s *Service) now() time.Time { return s.d.Now().UTC() }

func (s *Service) tx(ctx context.Context, fn platform.TxFunc) error { return s.d.Tx(ctx, fn) }

func scope(ctx context.Context) platform.Scope {
	sc, _ := platform.ScopeFrom(ctx)
	return sc
}

func (s *Service) activity(ctx context.Context, tx pgx.Tx, typ, subjectKind, subjectID, summary string, data any) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
		Topic: platform.TopicSettings, Type: "settings." + typ,
		SubjectKind: subjectKind, SubjectID: subjectID, Summary: summary, Data: data,
	})
	return err
}

func (s *Service) connection(ctx context.Context, slug string) ConnectionStatus {
	s.mu.RLock()
	c := s.conns
	s.mu.RUnlock()
	if c != nil {
		st, err := c.Status(ctx, slug)
		if err == nil {
			return st
		}
		return ConnectionStatus{State: "error", Detail: err.Error()}
	}
	return s.ownConnectionGuess(ctx, slug)
}

// ownConnectionGuess is used only until M10 is wired: the platform service
// registry's honest state (a fake shows Key saved, never Live), else Not set up.
func (s *Service) ownConnectionGuess(ctx context.Context, slug string) ConnectionStatus {
	if st, ok := s.serviceStatus(ctx, slug); ok {
		return st
	}
	return ConnectionStatus{State: "not_set_up"}
}

func (s *Service) store() *storage.Store { return storage.From(s.d) }

func trimPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

func strPtr(v string) *string { return &v }

// maskEmail keeps the first letter and the domain: "a***@example.com".
func maskEmail(e string) string {
	at := strings.LastIndex(e, "@")
	if at <= 0 {
		return "***"
	}
	return e[:1] + "***" + e[at:]
}
