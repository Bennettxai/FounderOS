package platform

import (
	"context"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ServiceState is the §6.7 connection state.
type ServiceState string

const (
	StateLive     ServiceState = "live"       // verified working just now
	StateKeySaved ServiceState = "key_saved"  // present, never verified (or not checked: a fake is on)
	StateError    ServiceState = "error"      // present and failing
	StateNotSetUp ServiceState = "not_set_up" // nothing configured
)

// ServiceHealth is one service's honest state.
type ServiceHealth struct {
	Service   string       `json:"service"`
	Label     string       `json:"label"`
	State     ServiceState `json:"state"`
	Fake      bool         `json:"fake"`
	Scenario  string       `json:"scenario,omitempty"` // the fake's scenario (§6.13)
	Detail    string       `json:"detail,omitempty"`
	Setup     string       `json:"setup,omitempty"` // the Set up href (/connections#<slug>)
	CheckedAt time.Time    `json:"checked_at"`
}

// HealthFunc checks one service. It must return quickly and honestly.
type HealthFunc func(ctx context.Context) ServiceHealth

// Services is the registry behind GET /fos/system: every service client
// registers its health check here.
type Services struct {
	mu      sync.Mutex
	entries []serviceEntry
	cache   map[string]ServiceHealth
	ttl     time.Duration
	timeout time.Duration
	now     func() time.Time

	comp componentRegistry // the machines, stores and daemons that started (M09 §6.2)

	// demo reports a demo scope; there every service shows live with the
	// world's account label and no check runs (W12 §3.13, the one honesty
	// exception). demoDetail is set by the demo package.
	demo       func(ctx context.Context) bool
	demoDetail func(ctx context.Context, slug string) string
}

// SetDemoDetail installs the account label a demo workspace shows per service.
func (s *Services) SetDemoDetail(fn func(ctx context.Context, slug string) string) {
	s.mu.Lock()
	s.demoDetail = fn
	s.mu.Unlock()
}

// demoView is every registered service as a demo workspace shows it: live,
// never fake, with the world's account label. Nothing is called.
func (s *Services) demoView(ctx context.Context) []ServiceHealth {
	s.mu.Lock()
	entries := append([]serviceEntry(nil), s.entries...)
	detail := s.demoDetail
	now := s.now()
	s.mu.Unlock()
	out := make([]ServiceHealth, 0, len(entries))
	for _, e := range entries {
		h := ServiceHealth{Service: e.slug, Label: e.label, State: StateLive, CheckedAt: now}
		if detail != nil {
			h.Detail = detail(ctx, e.slug)
		}
		out = append(out, h)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Service < out[j].Service })
	return out
}

type serviceEntry struct {
	slug, label string
	fn          HealthFunc
}

// NewServices builds an empty registry.
func NewServices(now func() time.Time) *Services {
	if now == nil {
		now = time.Now
	}
	return &Services{cache: map[string]ServiceHealth{}, ttl: 30 * time.Second, timeout: 3 * time.Second, now: now}
}

// Register adds (or replaces) a service's check.
func (s *Services) Register(slug, label string, fn HealthFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, e := range s.entries {
		if e.slug == slug {
			s.entries[i] = serviceEntry{slug, label, fn}
			delete(s.cache, slug)
			return
		}
	}
	s.entries = append(s.entries, serviceEntry{slug, label, fn})
}

// Check runs every check (concurrently, each with a timeout, cached for 30 s)
// and returns them sorted by slug. A fake never reports live (§6.13).
func (s *Services) Check(ctx context.Context, fresh bool) []ServiceHealth {
	if s.demo != nil && s.demo(ctx) {
		return s.demoView(ctx)
	}
	s.mu.Lock()
	entries := append([]serviceEntry(nil), s.entries...)
	now := s.now()
	out := make([]ServiceHealth, len(entries))
	var todo []int
	for i, e := range entries {
		if h, ok := s.cache[e.slug]; ok && !fresh && now.Sub(h.CheckedAt) < s.ttl {
			out[i] = h
			continue
		}
		todo = append(todo, i)
	}
	s.mu.Unlock()

	var wg sync.WaitGroup
	for _, i := range todo {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			e := entries[i]
			cctx, cancel := context.WithTimeout(ctx, s.timeout)
			defer cancel()
			done := make(chan ServiceHealth, 1)
			go func() { done <- e.fn(cctx) }()
			var h ServiceHealth
			select {
			case h = <-done:
			case <-cctx.Done():
				h = ServiceHealth{State: StateError, Detail: "Health check timed out."}
			}
			h.Service, h.Label = e.slug, e.label
			if h.State == "" {
				h.State = StateNotSetUp
			}
			if h.Fake && h.State == StateLive {
				h.State = StateKeySaved
			}
			if h.Setup == "" && h.State != StateLive {
				h.Setup = "/connections#" + e.slug
			}
			h.CheckedAt = s.now()
			out[i] = h
		}(i)
	}
	wg.Wait()

	s.mu.Lock()
	for _, i := range todo {
		s.cache[out[i].Service] = out[i]
	}
	s.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Service < out[j].Service })
	return out
}

// KnownFakes are the §6.13 fakes, in the FOS_FAKES order.
var KnownFakes = []string{"llm", "miosa", "cintel", "zernio", "apify", "oe", "stripe", "worker", "drive"}

// SystemStatus is GET /api/v1/fos/system.
type SystemStatus struct {
	FakesOn   bool            `json:"fakes_on"`
	Fakes     []string        `json:"fakes"`
	LiveSpend LiveSpendStatus `json:"live_spend"`
	Services  []ServiceHealth `json:"services"`
	// InstallOperator (W01-SEC-12c) is whether the caller may import machines
	// from the install's MIOSA account: an owner of this workspace who is the
	// install operator (fos_is_operator, migration 220), the check compute's
	// import makes. The web shows Import only when it's true. It is about the
	// caller, so the handler fills it per request; System leaves it false.
	InstallOperator bool `json:"install_operator"`
}

// LiveSpendStatus is the install guard (§6.12).
type LiveSpendStatus struct {
	Allowed bool    `json:"allowed"`
	CapUSD  float64 `json:"cap_usd"`
	UsedUSD float64 `json:"used_usd"` // live spend counted by this server process
}

// System builds the status.
func (d *Deps) System(ctx context.Context, fresh bool) SystemStatus {
	fakes := d.Clients.InstallFakes()
	if d.InDemo(ctx) {
		// The demo workspace never says "Fakes on" (W12 §3.13).
		fakes = []string{}
	}
	ok, capC, used := d.Spend.LiveAllowed()
	return SystemStatus{
		FakesOn:   len(fakes) > 0,
		Fakes:     fakes,
		LiveSpend: LiveSpendStatus{Allowed: ok, CapUSD: capC / 100, UsedUSD: used / 100},
		Services:  d.Services.Check(ctx, fresh),
	}
}

func (h *handlers) system(c *gin.Context) {
	ctx := c.Request.Context()
	st := h.d.System(ctx, c.Query("fresh") == "1")
	st.InstallOperator = h.d.InstallOperator(ctx)
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, st)
}

// InstallOperator reports whether the scope's user is an owner here and the
// install operator (W01-SEC-12c). Any other actor, a lower role, no database
// or a failed read is false: the answer only ever hides a control.
func (d *Deps) InstallOperator(ctx context.Context) bool {
	s, ok := ScopeFrom(ctx)
	if !ok || s.Actor != ActorUser || s.UserID == "" || !s.Role.AtLeast(RoleOwner) || d.DB == nil {
		return false
	}
	var yes bool
	if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT fos_is_operator($1)`, s.UserID).Scan(&yes)
	}); err != nil {
		return false
	}
	return yes
}

// ---- workspace hooks ----

// WorkspaceHook runs once per process per workspace, in the background, the
// first time a member's request for that workspace passes RequireWorkspace.
// ctx is a job scope for the workspace.
type WorkspaceHook func(ctx context.Context, ws uuid.UUID)

// OnWorkspaceSeen registers a hook (service links use it: SPEC §4.4).
func (d *Deps) OnWorkspaceSeen(name string, fn WorkspaceHook) {
	d.hooksMu.Lock()
	d.hooks = append(d.hooks, namedHook{name, fn})
	d.hooksMu.Unlock()
}

type namedHook struct {
	name string
	fn   WorkspaceHook
}

func (d *Deps) workspaceSeen(ctx context.Context, ws uuid.UUID) {
	if _, loaded := d.seen.LoadOrStore(ws, true); loaded {
		return
	}
	d.hooksMu.Lock()
	hooks := append([]namedHook(nil), d.hooks...)
	d.hooksMu.Unlock()
	for _, h := range hooks {
		d.bg.Add(1)
		go func(h namedHook) {
			defer d.bg.Done()
			defer func() {
				if r := recover(); r != nil {
					d.Log.Error("fos workspace hook panicked", "hook", h.name, "workspace", ws, "panic", r)
				}
			}()
			jctx, cancel := context.WithTimeout(JobScope(context.WithoutCancel(ctx), ws, h.name), 2*time.Minute)
			defer cancel()
			h.fn(jctx, ws)
		}(h)
	}
}

// ForgetWorkspace makes the next request run the hooks again (repair uses it).
func (d *Deps) ForgetWorkspace(ws uuid.UUID) { d.seen.Delete(ws) }

// WaitBackground waits for running workspace hooks (tests).
func (d *Deps) WaitBackground() { d.bg.Wait() }

// WorkspaceIDs lists every workspace (for cross-workspace jobs, which must
// loop and take a JobScope per workspace).
func WorkspaceIDs(ctx context.Context, db *pgxpool.Pool) ([]uuid.UUID, error) {
	return workspaceIDs(ctx, db)
}
