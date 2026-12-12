package usage_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type sent struct {
	to    []string
	typ   string
	title string
}

type fakeNotifier struct {
	mu   sync.Mutex
	sent []sent
}

func (f *fakeNotifier) Notify(_ context.Context, _ uuid.UUID, to []string, typ, title, _, _ string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, sent{to, typ, title})
	ids := make([]string, len(to))
	for i := range to {
		ids[i] = uuid.NewString()
	}
	return ids, nil
}

func (f *fakeNotifier) all() []sent {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]sent(nil), f.sent...)
}

type env struct {
	t       *testing.T
	pool    *pgxpool.Pool
	d       *platform.Deps
	u       *usage.Service
	c       *compute.Service
	fake    *miosa.Fake
	notes   *fakeNotifier
	engine  *gin.Engine
	mu      sync.Mutex
	now     time.Time
	ws      uuid.UUID
	owner   fostest.User
	admin   fostest.User
	manager fostest.User
	member  fostest.User
}

func newEnv(t *testing.T, mods ...func(*platform.Config)) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "usage-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true}
	for _, m := range mods {
		m(&cfg)
	}
	e := &env{t: t, pool: pool, now: time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC), notes: &fakeNotifier{}}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Now = e.clock
	e.d, e.u, e.c, e.fake = d, usage.From(d), compute.From(d), compute.FakeOf(d)
	if e.fake != nil {
		e.fake.Now = e.clock
	}
	e.u.SetNotifier(e.notes)
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "use-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "usage "+t.Name())
	e.admin, e.manager, e.member = fostest.NewUser(t, pool, "use-admin"), fostest.NewUser(t, pool, "use-manager"), fostest.NewUser(t, pool, "use-member")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	fostest.AddMember(t, pool, e.ws, e.manager, "manager")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	usage.OnlyWorkspaces(e.u, e.ws)
	return e
}

func (e *env) clock() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.now
}

func (e *env) set(t time.Time) {
	e.mu.Lock()
	e.now = t
	e.mu.Unlock()
}

func (e *env) ctx() context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
}

func (e *env) job() context.Context { return platform.JobScope(context.Background(), e.ws, "test") }

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (e *env) budget(kind string, id *string, capC int64, alert int, hard bool) uuid.UUID {
	e.t.Helper()
	var bid uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, e.ws, kind, id, capC, alert, hard).Scan(&bid); err != nil {
		e.t.Fatal(err)
	}
	return bid
}

func (e *env) spend(kind string, cents float64, mods ...func(*platform.UsageEvent)) {
	e.t.Helper()
	ev := platform.UsageEvent{Kind: platform.UsageKind(kind), Unit: "item", Quantity: 1, CostCents: &cents}
	for _, m := range mods {
		m(&ev)
	}
	if _, err := e.u.Record(e.ctx(), ev); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) computer(name string, assignKind string, assignID *string) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, size, assigned_kind, assigned_id)
		VALUES ($1, 'miosa_computer', $2, $3, 'running', 'small', $4, $5) RETURNING id`, e.ws, name, "cmp_"+uuid.NewString()[:8], assignKind, assignID).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

type resp struct {
	status int
	body   map[string]any
	raw    string
}

func (e *env) call(method, path string, u *fostest.User, body any) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

func f(v float64) *float64 { return &v }
func str(s string) *string { return &s }

func wantErr(t *testing.T, err error, status int, code string) *platform.Error {
	t.Helper()
	pe := platform.AsError(err)
	if err == nil || pe.Status != status || pe.Code != code {
		t.Fatalf("want %d %s, got %v", status, code, err)
	}
	return pe
}

// ---- M11-B01 ----

func TestM11Migrations(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_usage_rollups", "fos_budget_alerts", "fos_spend_estimates", "fos_credit_snapshots", "fos_usage_provider_marks", "fos_billing_accounts", "fos_billing_invoices"} {
		var rls, force bool
		if err := e.pool.QueryRow(context.Background(), `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &force); err != nil || !rls || !force {
			t.Errorf("%s: rls %v force %v %v", tbl, rls, force, err)
		}
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents, alert_pct) VALUES ($1, 'workspace', 1000, 100)`, e.ws); err == nil {
		t.Error("alert_pct 100 accepted (M11 wants 1 to 99)")
	}
	e.budget("module", str("studio"), 1000, 80, true)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents) VALUES ($1, 'module', 'studio', 2000)`, e.ws); err == nil {
		t.Error("a second budget on one scope was accepted")
	}
	var col bool
	_ = e.pool.QueryRow(context.Background(), `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'fos_spend_reservations' AND column_name = 'key')`).Scan(&col)
	if !col {
		t.Error("fos_spend_reservations.key missing")
	}
}

func TestUsageRLS(t *testing.T) {
	e := newEnv(t)
	e.spend("other", 100)
	other := fostest.NewWorkspace(t, e.pool, e.owner, "usage B")
	ctx := platform.JobScope(context.Background(), other, "t")
	m, err := e.u.MonthSpend(ctx, "workspace", "")
	if err != nil || m.Cents == nil || *m.Cents != 0 || m.KnownCents != 0 {
		t.Fatalf("workspace B sees A's spend: %+v %v", m, err)
	}
}

// ---- M11-B02 ----

func TestRecordNullCostStaysNull(t *testing.T) {
	e := newEnv(t)
	if _, err := e.u.Record(e.ctx(), platform.UsageEvent{Kind: platform.UsageApify, Unit: "item", Quantity: 3}); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND cost_cents IS NULL`, e.ws); n != 1 {
		t.Fatalf("null cost rows %d", n)
	}
	m, _ := e.u.MonthSpend(e.ctx(), "workspace", "")
	if m.Cents != nil || m.UnknownCount != 1 {
		t.Fatalf("all-unknown month %+v: cents must be null, never 0", m)
	}
	e.spend("other", 250)
	m, _ = e.u.MonthSpend(e.ctx(), "workspace", "")
	if m.Cents == nil || *m.Cents != 250 || m.UnknownCount != 1 {
		t.Fatalf("partial month %+v", m)
	}
}

func TestNoZeroForUnknown(t *testing.T) {
	e := newEnv(t)
	_, _ = e.u.Record(e.ctx(), platform.UsageEvent{Kind: platform.UsageCompute, Unit: "hour", Quantity: 1})
	items, _ := e.u.ListBudgets(e.ctx())
	_ = items
	bid := e.budget("kind", str("compute"), 1000, 80, true)
	r := e.call(http.MethodGet, "/api/v1/fos/usage/budgets", &e.owner, nil)
	for _, it := range r.body["items"].([]any) {
		m := it.(map[string]any)
		if m["id"] == bid.String() {
			sp := m["spent"].(map[string]any)
			if sp["cents"] != nil || sp["unknown_count"].(float64) != 1 || m["pct"] != nil {
				t.Fatalf("unknown spend shown as a number: %v", m)
			}
		}
	}
}

func TestAppendOnly(t *testing.T) {
	e := newEnv(t)
	e.spend("other", 5)
	tx, err := e.pool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	_, _ = tx.Exec(context.Background(), `SET LOCAL ROLE fos_app`)
	_, _ = tx.Exec(context.Background(), `SELECT set_config('app.workspace_id', $1, true)`, e.ws.String())
	if _, err := tx.Exec(context.Background(), `UPDATE fos_usage_events SET cost_cents = 0`); err == nil {
		t.Fatal("fos_usage_events accepted an update")
	}
}

func TestRecordFillsComputerAssignment(t *testing.T) {
	e := newEnv(t)
	agent := uuid.New()
	cStudio := e.computer("studio-box", "studio", nil)
	cAgent := e.computer("agent-box", "agent", str(agent.String()))
	cPerson := e.computer("person-box", "person", str(e.member.ID))
	for _, id := range []uuid.UUID{cStudio, cAgent, cPerson} {
		id := id
		_, err := e.u.Record(platform.JobScope(context.Background(), e.ws, "t"), platform.UsageEvent{Kind: platform.UsageCompute, Unit: "hour", Quantity: 1, CostCents: f(10), ComputerID: &id})
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(id uuid.UUID, module string, agentWant, userWant *string) {
		var mod, ag, us *string
		_ = e.pool.QueryRow(context.Background(), `SELECT module, agent_id::text, user_id FROM fos_usage_events WHERE computer_id = $1`, id).Scan(&mod, &ag, &us)
		if mod == nil || *mod != module || (agentWant == nil) != (ag == nil) || (userWant == nil) != (us == nil) ||
			(agentWant != nil && *ag != *agentWant) || (userWant != nil && *us != *userWant) {
			t.Errorf("computer %s: module %v agent %v user %v", id, mod, ag, us)
		}
	}
	check(cStudio, "studio", nil, nil)
	check(cAgent, "compute", str(agent.String()), nil)
	check(cPerson, "compute", nil, str(e.member.ID))
}

func TestRollupEqualsEvents(t *testing.T) {
	e := newEnv(t)
	r := rand.New(rand.NewSource(7))
	kinds := []string{"llm", "compute", "apify", "other"}
	base := time.Date(2026, 11, 3, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 120; i++ {
		ev := platform.UsageEvent{Kind: platform.UsageKind(kinds[r.Intn(len(kinds))]), Unit: "item", Quantity: float64(r.Intn(5)),
			At: base.Add(time.Duration(r.Intn(72*60)) * time.Minute), Module: []string{"", "studio", "compute"}[r.Intn(3)]}
		if r.Intn(4) > 0 {
			ev.CostCents = f(float64(r.Intn(100000)) / 100)
		}
		if r.Intn(3) == 0 {
			ev.Credits = f(float64(r.Intn(50)))
		}
		if _, err := e.u.Record(e.ctx(), ev); err != nil {
			t.Fatal(err)
		}
	}
	var evSum, roSum float64
	var evUnknown, roUnknown, evN, roN int
	_ = e.pool.QueryRow(context.Background(), `SELECT coalesce(sum(cost_cents),0)::float8, count(*) FILTER (WHERE cost_cents IS NULL), count(*) FROM fos_usage_events WHERE workspace_id = $1`, e.ws).Scan(&evSum, &evUnknown, &evN)
	_ = e.pool.QueryRow(context.Background(), `SELECT coalesce(sum(known_cents),0)::float8, coalesce(sum(unknown_count),0), coalesce(sum(event_count),0) FROM fos_usage_rollups WHERE workspace_id = $1`, e.ws).Scan(&roSum, &roUnknown, &roN)
	if evSum != roSum || evUnknown != roUnknown || evN != roN {
		t.Fatalf("events %v/%d/%d, rollups %v/%d/%d", evSum, evUnknown, evN, roSum, roUnknown, roN)
	}
	// Per kind and hour too.
	if n := e.count(`SELECT count(*) FROM (
		SELECT kind, date_trunc('hour', at, 'UTC') h, sum(coalesce(cost_cents,0)) c FROM fos_usage_events WHERE workspace_id = $1 GROUP BY 1, 2
		EXCEPT SELECT kind, hour, sum(known_cents) FROM fos_usage_rollups WHERE workspace_id = $1 GROUP BY 1, 2) d`, e.ws); n != 0 {
		t.Fatalf("%d kind-hour buckets differ", n)
	}
	m, _ := e.u.MonthSpend(e.ctx(), "workspace", "")
	if m.KnownCents != round4(evSum) || m.UnknownCount != evUnknown {
		t.Fatalf("month %+v vs events %v %d", m, evSum, evUnknown)
	}
}

func round4(v float64) float64 { return float64(int64(v*10000+0.5)) / 10000 }

func TestLLMRowHasModelAndTokens(t *testing.T) {
	e := newEnv(t)
	l := llm.From(e.d)
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
	if _, err := l.Run(ctx, llm.Request{Role: llm.RoleCheap, Messages: []llm.Message{llm.UserText("hello there")}, Source: llm.Source{Module: "chat"}}); err != nil {
		t.Fatal(err)
	}
	var model *string
	var in, out *int64
	if err := e.pool.QueryRow(context.Background(), `SELECT model, tokens_in, tokens_out FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm'`, e.ws).Scan(&model, &in, &out); err != nil {
		t.Fatal(err)
	}
	if model == nil || *model == "" || in == nil || out == nil {
		t.Fatalf("llm row model %v tokens %v %v", model, in, out)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_rollups WHERE workspace_id = $1 AND kind = 'llm' AND model IS NOT NULL AND tokens_in IS NOT NULL`, e.ws); n != 1 {
		t.Fatalf("llm rollup rows %d", n)
	}
}

// ---- M11-B03 ----

func reserve(e *env, sc platform.SpendScope, est *float64, confirmed bool) (*platform.Reservation, error) {
	return e.d.Spend.Reserve(e.ctx(), platform.SpendRequest{Scope: sc, EstimateCents: est, Confirmed: confirmed})
}

func TestGateChecksEveryMatchingBudget(t *testing.T) {
	e := newEnv(t)
	cid := e.computer("gate", "studio", nil)
	e.budget("workspace", nil, 100000, 80, true)
	e.budget("module", str("studio"), 1000, 80, true)
	e.budget("computer", str(cid.String()), 5000, 80, true)
	e.budget("kind", str("compute"), 100000, 80, true)
	e.spend("compute", 900, func(ev *platform.UsageEvent) { ev.Module = "studio" })
	_, err := reserve(e, platform.SpendScope{Kind: platform.UsageCompute, Module: "studio", ComputerID: &cid}, f(200), true)
	pe := wantErr(t, err, 409, "budget_exceeded")
	if !strings.Contains(pe.Message, "Studio budget") {
		t.Fatalf("the studio budget wasn't the one: %s", pe.Message)
	}
	// A scope that misses the studio budget passes.
	if _, err := reserve(e, platform.SpendScope{Kind: platform.UsageCompute, Module: "compute"}, f(200), true); err != nil {
		t.Fatal(err)
	}
}

func TestHeldCountsTowardCap(t *testing.T) {
	e := newEnv(t)
	e.budget("workspace", nil, 1000, 80, true)
	if _, err := reserve(e, platform.SpendScope{Kind: platform.UsageOther}, f(700), true); err != nil {
		t.Fatal(err)
	}
	_, err := reserve(e, platform.SpendScope{Kind: platform.UsageOther}, f(400), true)
	wantErr(t, err, 409, "budget_exceeded")
}

func TestHardStop409Sentence(t *testing.T) {
	e := newEnv(t)
	cid := e.computer("Render box", "none", nil)
	e.budget("computer", str(cid.String()), 5000, 80, true)
	e.spend("compute", 4820, func(ev *platform.UsageEvent) { ev.ComputerID = &cid })
	_, err := reserve(e, platform.SpendScope{Kind: platform.UsageCompute, ComputerID: &cid}, f(500), true)
	pe := wantErr(t, err, 409, "budget_exceeded")
	if pe.Message != "This would pass the budget for Render box: $48.20 of $50.00 used this month." {
		t.Fatalf("sentence %q", pe.Message)
	}
	e.budget("module", str("studio"), 5000, 80, true)
	e.spend("compute", 4820, func(ev *platform.UsageEvent) { ev.Module = "studio" })
	_, err = reserve(e, platform.SpendScope{Kind: platform.UsageCompute, Module: "studio"}, f(500), true)
	if pe := wantErr(t, err, 409, "budget_exceeded"); pe.Message != "This would pass the Studio budget: $48.20 of $50.00 used this month." {
		t.Fatalf("studio sentence %q", pe.Message)
	}
}

func TestSoftCapForcesAgentApproval(t *testing.T) {
	e := newEnv(t)
	agent := uuid.New()
	e.budget("workspace", nil, 1000, 80, false)
	e.budget("agent", str(agent.String()), 100000, 80, true)
	e.spend("other", 950)
	d, err := e.u.Decide(e.ctx(), platform.SpendScope{Kind: platform.UsageOther, AgentID: &agent}, f(100))
	if err != nil || d.AutoApprove || d.Refused || !strings.Contains(d.Reason, "isn't a hard stop") {
		t.Fatalf("soft cap: %+v %v", d, err)
	}
	// A person passing a soft cap gets the sentence on the 412.
	_, err = reserve(e, platform.SpendScope{Kind: platform.UsageOther}, f(100), false)
	if pe := wantErr(t, err, 412, "confirm_required"); !strings.Contains(pe.Message, "This passes the workspace budget ($10.00). It isn't a hard stop.") {
		t.Fatalf("412 %q", pe.Message)
	}
}

func TestAgentAutoApproveAtAlertLevel(t *testing.T) {
	e := newEnv(t)
	agent := uuid.New()
	e.budget("agent", str(agent.String()), 1000, 80, true)
	e.spend("other", 700, func(ev *platform.UsageEvent) { ev.AgentID = &agent })
	sc := platform.SpendScope{Kind: platform.UsageOther, AgentID: &agent}
	if d, _ := e.u.Decide(e.ctx(), sc, f(100)); !d.AutoApprove {
		t.Fatalf("700 + 100 under 800: %+v", d)
	}
	if d, _ := e.u.Decide(e.ctx(), sc, f(150)); d.AutoApprove || d.Refused {
		t.Fatalf("700 + 150 over 800 must ask: %+v", d)
	}
	if d, _ := e.u.Decide(e.ctx(), sc, f(400)); !d.Refused {
		t.Fatalf("past the hard cap: %+v", d)
	}
}

func TestNoAgentBudgetAlwaysAsks(t *testing.T) {
	e := newEnv(t)
	agent := uuid.New()
	d, err := e.u.Decide(e.ctx(), platform.SpendScope{Kind: platform.UsageOther, AgentID: &agent}, f(1))
	if err != nil || d.AutoApprove || !strings.Contains(d.Reason, "no budget") {
		t.Fatalf("no budget: %+v %v", d, err)
	}
}

func TestNullEstimateRule(t *testing.T) {
	e := newEnv(t)
	e.budget("workspace", nil, 1000, 80, true)
	e.spend("other", 900)
	if _, err := reserve(e, platform.SpendScope{Kind: platform.UsageOther}, nil, true); err != nil {
		t.Fatalf("under the cap a null estimate runs: %v", err)
	}
	_, err := reserve(e, platform.SpendScope{Kind: platform.UsageOther}, nil, false)
	if pe := platform.AsError(err); pe.Status == 412 && !strings.Contains(pe.Message, "the cap is checked after it runs") {
		t.Fatalf("412 without the after-check line: %q", pe.Message)
	}
	e.spend("other", 100)
	_, err = reserve(e, platform.SpendScope{Kind: platform.UsageOther}, nil, true)
	wantErr(t, err, 409, "budget_exceeded")
}

func TestMonthInWorkspaceTZ(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_workspace_profile (workspace_id, timezone) VALUES ($1, 'Asia/Kolkata')`, e.ws)
	// Kolkata is UTC+5:30: November starts at 2026-10-31 18:30 UTC.
	e.spend("other", 100, func(ev *platform.UsageEvent) { ev.At = time.Date(2026, 10, 31, 18, 15, 0, 0, time.UTC) }) // October there
	e.spend("other", 200, func(ev *platform.UsageEvent) { ev.At = time.Date(2026, 10, 31, 18, 45, 0, 0, time.UTC) }) // November, in the half-hour edge
	e.spend("other", 400, func(ev *platform.UsageEvent) { ev.At = time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC) })
	m, err := e.u.MonthSpend(e.ctx(), "workspace", "")
	if err != nil || m.KnownCents != 600 {
		t.Fatalf("Kolkata November %+v %v, want 600", m, err)
	}
	start, _ := usage.MonthBounds(e.clock(), mustLoc("Asia/Kolkata"))
	if !start.Equal(time.Date(2026, 10, 31, 18, 30, 0, 0, time.UTC)) {
		t.Fatalf("month start %s", start.UTC())
	}
}

func mustLoc(n string) *time.Location {
	l, err := time.LoadLocation(n)
	if err != nil {
		panic(err)
	}
	return l
}

// ---- M11-B04 ----

func TestExpireHeldAfter24h(t *testing.T) {
	e := newEnv(t)
	r, err := reserve(e, platform.SpendScope{Kind: platform.UsageOther}, f(10), true)
	if err != nil {
		t.Fatal(err)
	}
	e.set(e.clock().Add(23 * time.Hour))
	e.u.ExpireOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE id = $1 AND state = 'held'`, r.ID); n != 1 {
		t.Fatal("expired before 24 h")
	}
	e.set(e.clock().Add(2 * time.Hour))
	e.u.ExpireOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE id = $1 AND state = 'expired'`, r.ID); n != 1 {
		t.Fatal("still held after 25 h")
	}
}

func TestCalibrationEMA(t *testing.T) {
	e := newEnv(t)
	key := "compute:miosa_sandbox:small:hour"
	for i := 0; i < 2; i++ {
		r, err := e.u.Reserve(e.ctx(), platform.SpendRequest{Scope: platform.SpendScope{Kind: platform.UsageCompute}, EstimateCents: f(100), Confirmed: true}, key)
		if err != nil {
			t.Fatal(err)
		}
		if err := e.d.Spend.Settle(e.ctx(), r, f(150), nil); err != nil {
			t.Fatal(err)
		}
	}
	var ratio float64
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT ratio::float8, samples FROM fos_spend_estimates WHERE workspace_id = $1 AND key = $2`, e.ws, key).Scan(&ratio, &n)
	// 1 -> 0.3*1.5 + 0.7*1 = 1.15 -> 0.3*1.5 + 0.7*1.15 = 1.255
	if n != 2 || ratio != 1.255 {
		t.Fatalf("ratio %v after %d samples, want 1.255 after 2", ratio, n)
	}
	if err := e.u.Calibrate(e.ctx(), "llm:claude-haiku-5-5:call", 10, 5); err != nil {
		t.Fatal(err)
	}
	_ = e.pool.QueryRow(context.Background(), `SELECT ratio::float8 FROM fos_spend_estimates WHERE workspace_id = $1 AND key = 'llm:claude-haiku-5-5:call'`, e.ws).Scan(&ratio)
	if ratio != 0.85 {
		t.Fatalf("direct calibrate ratio %v, want 0.85", ratio)
	}
}

func TestEstimateIgnoresRatioUnder5Samples(t *testing.T) {
	e := newEnv(t)
	key := "apify:posts"
	for i := 0; i < 4; i++ {
		_ = e.u.Calibrate(e.ctx(), key, 100, 200)
	}
	if v, _ := e.u.Estimate(e.ctx(), key, 100); v != 100 {
		t.Fatalf("4 samples applied a ratio: %v", v)
	}
	_ = e.u.Calibrate(e.ctx(), key, 100, 200)
	v, _ := e.u.Estimate(e.ctx(), key, 100)
	if v <= 100 {
		t.Fatalf("5 samples: %v", v)
	}
	r := e.call(http.MethodGet, "/api/v1/fos/usage/budgets", &e.owner, nil)
	if r.status != 200 {
		t.Fatal(r.raw)
	}
}

// ---- M11-B05 ----

func TestAlertOncePerPeriod(t *testing.T) {
	e := newEnv(t)
	bid := e.budget("workspace", nil, 1000, 80, true)
	e.spend("other", 500)
	if len(e.notes.all()) != 0 {
		t.Fatal("alerted below the level")
	}
	e.spend("other", 350) // 85 %
	e.spend("other", 10)
	e.u.SweepAlerts(context.Background())
	got := e.notes.all()
	if len(got) != 1 || got[0].typ != usage.NotifyAlert {
		t.Fatalf("alerts %+v", got)
	}
	e.spend("other", 200) // over the cap
	e.u.SweepAlerts(context.Background())
	if got = e.notes.all(); len(got) != 2 || got[1].typ != usage.NotifyCap {
		t.Fatalf("cap %+v", got)
	}
	if n := e.count(`SELECT count(*) FROM fos_budget_alerts WHERE budget_id = $1`, bid); n != 2 {
		t.Fatalf("alert rows %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'budget.alert'`, e.ws); n != 2 {
		t.Fatalf("budget.alert events %d", n)
	}
	// Next month it may fire again.
	e.set(time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC))
	e.spend("other", 900)
	if got = e.notes.all(); len(got) != 3 {
		t.Fatalf("a new period didn't alert: %+v", got)
	}
}

func TestCapNotifiesOwnersAdminsAndAgentOwner(t *testing.T) {
	e := newEnv(t)
	var agent uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agents (workspace_id, slug, name, owner_user_id) VALUES ($1, 'cap-agent', 'Cap agent', $2) RETURNING id`, e.ws, e.member.ID).Scan(&agent); err != nil {
		t.Skipf("fos_agents (M05) not available: %v", err)
	}
	e.budget("agent", str(agent.String()), 1000, 80, true)
	e.spend("other", 1000, func(ev *platform.UsageEvent) { ev.AgentID = &agent })
	var cap *sent
	for _, s := range e.notes.all() {
		s := s
		if s.typ == usage.NotifyCap {
			cap = &s
		}
	}
	if cap == nil {
		t.Fatal("no cap notification")
	}
	want := map[string]bool{e.owner.ID: true, e.admin.ID: true, e.member.ID: true}
	if len(cap.to) != 3 {
		t.Fatalf("recipients %v", cap.to)
	}
	for _, u := range cap.to {
		if !want[u] {
			t.Fatalf("notified %s (managers aren't): %v", u, cap.to)
		}
	}
	if !strings.Contains(cap.title, "Budget for Cap agent") {
		t.Fatalf("title %q", cap.title)
	}
}

func TestCreditsLowUses24hBurn(t *testing.T) {
	e := newEnv(t)
	// 99,310 credits (the fixture) at 5,000 cents/h is under 20 h: low.
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, cost_cents_per_hour) VALUES ($1, 'miosa_sandbox', 'burner', 'sbx_burn', 'running', 5000)`, e.ws)
	if err := e.u.PullOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	low := 0
	for _, s := range e.notes.all() {
		if s.typ == usage.NotifyLow {
			low++
		}
	}
	if low != 1 {
		t.Fatalf("low warnings %d", low)
	}
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'credits.low'`, e.ws); n != 1 {
		t.Fatalf("credits.low fired %d times in a day", n)
	}
	// At 100 cents/h the balance lasts 993 h: no warning.
	e2 := newEnv(t)
	e2.exec(`INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, cost_cents_per_hour) VALUES ($1, 'miosa_sandbox', 'slow', 'sbx_slow', 'running', 100)`, e2.ws)
	_ = e2.u.PullOnce(context.Background())
	if n := e2.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'credits.low'`, e2.ws); n != 0 {
		t.Fatal("warned with 993 hours left")
	}
}

// ---- M11-B06 ----

func session(id, comp string, credits float64, started time.Time, ended *time.Time) miosa.UsageSession {
	s := started.Format(time.RFC3339)
	out := miosa.UsageSession{ID: id, ComputerID: comp, StartedAt: &s, CreditsUsed: &credits}
	if ended != nil {
		e := ended.Format(time.RFC3339)
		out.EndedAt = &e
	}
	return out
}

func TestPullWritesSessionDeltasOnce(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, assigned_kind) VALUES ($1, 'miosa_computer', 'pulled', 'cmp_pull', 'running', 'studio')`, e.ws)
	start := e.clock().Add(-2 * time.Hour)
	e.fake.AddSession(session("ses_a", "cmp_pull", 10, start, nil))
	_ = e.u.PullOnce(context.Background())
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND provider = 'miosa' AND credits = 10 AND cost_cents = 10 AND module = 'studio'`, e.ws); n != 1 {
		t.Fatalf("first delta rows %d", n)
	}
	e.fake.AddSession(session("ses_a", "cmp_pull", 15, start, nil))
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND provider = 'miosa'`, e.ws); n != 2 {
		t.Fatalf("rows after the second delta %d", n)
	}
	var sum float64
	_ = e.pool.QueryRow(context.Background(), `SELECT sum(credits)::float8 FROM fos_usage_events WHERE workspace_id = $1 AND provider = 'miosa'`, e.ws).Scan(&sum)
	if sum != 15 {
		t.Fatalf("credits recorded %v, want 15", sum)
	}
	var unmapped *float64
	_ = e.pool.QueryRow(context.Background(), `SELECT unmapped_credits::float8 FROM fos_credit_snapshots WHERE workspace_id = $1 ORDER BY polled_at DESC, id LIMIT 1`, e.ws).Scan(&unmapped)
	if unmapped == nil || *unmapped != 42 { // the fixture's ses_1 maps to no workspace
		t.Fatalf("unmapped %v", unmapped)
	}
}

func TestPullFollowsResizedIds(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, provider_id, provider_prev_ids, status) VALUES ($1, 'miosa_computer', 'resized', 'cmp_new', '{cmp_old}', 'running')`, e.ws)
	e.fake.AddSession(session("ses_old", "cmp_old", 7, e.clock().Add(-time.Hour), nil))
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events e JOIN fos_computers c ON c.id = e.computer_id WHERE e.workspace_id = $1 AND c.name = 'resized' AND e.credits = 7`, e.ws); n != 1 {
		t.Fatalf("old-id session not attributed: %d", n)
	}
}

func TestPullSettlesHoldOnSessionEnd(t *testing.T) {
	e := newEnv(t)
	var cid uuid.UUID
	_ = e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status) VALUES ($1, 'miosa_computer', 'ending', 'cmp_end', 'running') RETURNING id`, e.ws).Scan(&cid)
	r, err := reserve(e, platform.SpendScope{Kind: platform.UsageCompute, ComputerID: &cid}, f(16), true)
	if err != nil {
		t.Fatal(err)
	}
	ended := e.clock().Add(-10 * time.Minute)
	e.fake.AddSession(session("ses_end", "cmp_end", 20, e.clock().Add(-2*time.Hour), &ended))
	_ = e.u.PullOnce(context.Background())
	var state string
	var settled *float64
	_ = e.pool.QueryRow(context.Background(), `SELECT state, settled_cents::float8 FROM fos_spend_reservations WHERE id = $1`, r.ID).Scan(&state, &settled)
	if state != "settled" || settled == nil || *settled != 20 {
		t.Fatalf("hold %s %v", state, settled)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_provider_marks WHERE workspace_id = $1 AND ref = 'session:ses_end' AND closed`, e.ws); n != 1 {
		t.Fatal("mark not closed")
	}
}

func TestDerivedNeedsRateElseNull(t *testing.T) {
	e := newEnv(t)
	var rated, unrated uuid.UUID
	_ = e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, cost_cents_per_hour) VALUES ($1, 'miosa_sandbox', 'rated', 'sbx_r', 'running', 12) RETURNING id`, e.ws).Scan(&rated)
	_ = e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status) VALUES ($1, 'miosa_sandbox', 'unrated', 'sbx_u', 'running') RETURNING id`, e.ws).Scan(&unrated)
	for _, id := range []uuid.UUID{rated, unrated} {
		e.exec(`INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, from_status, to_status, source) VALUES ($1, $2, $3, 'making', 'running', 'action')`, e.ws, id, e.clock().Add(-3*time.Hour))
	}
	_ = e.u.PullOnce(context.Background()) // fixes the mode (no sandbox sessions: derived) at 12:00
	e.set(e.clock().Add(2*time.Hour + 5*time.Minute))
	_ = e.u.PullOnce(context.Background())
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE computer_id = $1 AND cost_cents = 12 AND quantity = 1 AND provider_ref LIKE 'derived:%'`, rated); n != 2 {
		t.Fatalf("rated derived hours %d, want 2", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE computer_id = $1 AND cost_cents IS NULL AND provider_ref LIKE 'derived:%'`, unrated); n != 2 {
		t.Fatalf("unrated derived hours %d (cost must be null, never guessed)", n)
	}
}

func TestModeStopsDoubleCount(t *testing.T) {
	e := newEnv(t)
	var sb uuid.UUID
	_ = e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, cost_cents_per_hour) VALUES ($1, 'miosa_sandbox', 'locked', 'sbx_lock', 'running', 10) RETURNING id`, e.ws).Scan(&sb)
	e.exec(`INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, to_status, source) VALUES ($1, $2, $3, 'running', 'action')`, e.ws, sb, e.clock().Add(-time.Hour))
	_ = e.u.PullOnce(context.Background()) // derived mode fixed for sandboxes
	e.fake.AddSession(session("ses_sb", "sbx_lock", 50, e.clock().Add(-time.Hour), nil))
	e.set(e.clock().Add(time.Hour + time.Minute))
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE computer_id = $1 AND provider_ref LIKE 'session:%'`, sb); n != 0 {
		t.Fatal("a session counted the hours the derived mode already counts")
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE computer_id = $1 AND provider_ref LIKE 'derived:%'`, sb); n != 1 {
		t.Fatalf("derived hours %d", n)
	}
}

func TestNotConfiguredWritesNothing(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{} })
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status) VALUES ($1, 'miosa_computer', 'x', 'cmp_x', 'running')`, e.ws)
	_ = e.u.PullOnce(context.Background())
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("events %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_credit_snapshots WHERE workspace_id = $1 AND state = 'not_set_up'`, e.ws); n != 1 {
		t.Fatalf("not_set_up snapshots %d, want one a day", n)
	}
	e.set(e.clock().Add(25 * time.Hour))
	_ = e.u.PullOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_credit_snapshots WHERE workspace_id = $1`, e.ws); n != 2 {
		t.Fatalf("snapshots after a day %d", n)
	}
}

// ---- M11-A01 / A02 ----

func TestBudgetRoutes(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodPost, "/api/v1/fos/usage/budgets", &e.admin, map[string]any{"scope_kind": "module", "scope_id": "studio", "cap_cents": 5000})
	if r.status != 201 || r.body["label"] != "Studio budget" || r.body["alert_pct"].(float64) != 80 || r.body["hard_stop"] != true || r.body["level"] != "ok" {
		t.Fatalf("create: %d %s", r.status, r.raw)
	}
	id := r.body["id"].(string)
	for _, bad := range []map[string]any{
		{"scope_kind": "module", "scope_id": "studio", "cap_cents": 50},
		{"scope_kind": "module", "scope_id": "studio", "cap_cents": 5000, "alert_pct": 100},
		{"scope_kind": "galaxy", "cap_cents": 5000},
		{"scope_kind": "agent", "cap_cents": 5000},
	} {
		if r := e.call(http.MethodPost, "/api/v1/fos/usage/budgets", &e.admin, bad); r.status != 400 {
			t.Errorf("%v: %d", bad, r.status)
		}
	}
	if r := e.call(http.MethodPost, "/api/v1/fos/usage/budgets", &e.admin, map[string]any{"scope_kind": "computer", "scope_id": uuid.NewString(), "cap_cents": 5000}); r.status != 404 {
		t.Errorf("missing target: %d", r.status)
	}
	if r := e.call(http.MethodPost, "/api/v1/fos/usage/budgets", &e.admin, map[string]any{"scope_kind": "module", "scope_id": "studio", "cap_cents": 9000}); r.status != 409 || !strings.Contains(r.raw, "budget_exists") {
		t.Errorf("duplicate: %d %s", r.status, r.raw)
	}
	p := e.call(http.MethodPatch, "/api/v1/fos/usage/budgets/"+id, &e.admin, map[string]any{"cap_cents": 6000, "hard_stop": false})
	if p.status != 200 || p.body["cap_cents"].(float64) != 6000 || p.body["hard_stop"] != false {
		t.Fatalf("patch: %d %s", p.status, p.raw)
	}
	l := e.call(http.MethodGet, "/api/v1/fos/usage/budgets", &e.manager, nil)
	if l.status != 200 || len(l.body["items"].([]any)) != 1 {
		t.Fatalf("list: %s", l.raw)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'budget.changed'`, e.ws); n != 2 {
		t.Fatalf("budget.changed events %d", n)
	}
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/budgets/"+id, &e.admin, nil); d.status != 204 {
		t.Fatalf("delete %d", d.status)
	}
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/budgets/"+id, &e.admin, nil); d.status != 404 {
		t.Fatalf("second delete %d", d.status)
	}
}

func TestUsagePermissionMatrix(t *testing.T) {
	e := newEnv(t)
	e.budget("workspace", nil, 1000, 80, true)
	mine := e.budget("person", str(e.member.ID), 1000, 80, true)
	body := map[string]any{"scope_kind": "kind", "scope_id": "llm", "cap_cents": 1000}
	type row struct {
		u        *fostest.User
		list     int
		create   int
		listSize int
	}
	for _, r := range []row{{&e.member, 200, 403, 1}, {&e.manager, 200, 403, 2}, {&e.admin, 200, 201, 2}, {&e.owner, 200, 409, 3}} {
		l := e.call(http.MethodGet, "/api/v1/fos/usage/budgets", r.u, nil)
		if l.status != r.list || len(l.body["items"].([]any)) != r.listSize {
			t.Errorf("list as %s: %d with %d items", r.u.Email, l.status, len(l.body["items"].([]any)))
		}
		if c := e.call(http.MethodPost, "/api/v1/fos/usage/budgets", r.u, body); c.status != r.create {
			t.Errorf("create as %s: %d %s", r.u.Email, c.status, c.raw)
		}
		if r.u == &e.member {
			items := l.body["items"].([]any)
			if items[0].(map[string]any)["id"] != mine.String() {
				t.Error("a member saw a budget that isn't theirs")
			}
		}
	}
	if r := e.call(http.MethodPatch, "/api/v1/fos/usage/budgets/"+mine.String(), &e.manager, map[string]any{"cap_cents": 2000}); r.status != 403 {
		t.Errorf("manager patch %d", r.status)
	}
	if r := e.call(http.MethodDelete, "/api/v1/fos/usage/budgets/"+mine.String(), &e.member, nil); r.status != 403 {
		t.Errorf("member delete %d", r.status)
	}
}

func TestUsageSSE(t *testing.T) {
	e := newEnv(t)
	sub := e.d.Events.Subscribe(e.ws)
	defer sub.Close()
	e.spend("other", 1)
	e.spend("llm", 1) // within 2 s: coalesced
	got := map[string]int{}
	timeout := time.After(time.Second)
loop:
	for {
		select {
		case ev := <-sub.C:
			if ev.Topic == platform.TopicUsage {
				got[ev.Type]++
			}
		case <-timeout:
			break loop
		}
	}
	if got["usage.recorded"] != 1 {
		t.Fatalf("usage.recorded %d, want 1 per 2 s", got["usage.recorded"])
	}
	e.call(http.MethodPost, "/api/v1/fos/usage/budgets", &e.admin, map[string]any{"scope_kind": "workspace", "cap_cents": 100})
	deadline := time.After(time.Second)
	for {
		select {
		case ev := <-sub.C:
			if ev.Topic == platform.TopicUsage && ev.Type == "budget.changed" {
				return
			}
		case <-deadline:
			t.Fatal("no budget.changed")
		}
	}
}

func TestBudgetLineForComputeConfirm(t *testing.T) {
	e := newEnv(t)
	e.budget("module", str("studio"), 5000, 80, true)
	e.spend("compute", 4820, func(ev *platform.UsageEvent) { ev.Module = "studio" })
	line, ok := e.u.BudgetLine(e.ctx(), platform.SpendScope{Kind: platform.UsageCompute, Module: "studio"})
	if !ok || line != "Studio budget: $48.20 of $50.00 used this month." {
		t.Fatalf("line %q %v", line, ok)
	}
	if _, ok := e.u.BudgetLine(e.ctx(), platform.SpendScope{Kind: platform.UsageCompute, Module: "compute"}); ok {
		t.Fatal("a budget line for a scope with no budget at its alert level")
	}
}
