package home_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/home"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
	"gopkg.in/yaml.v3"
)

// Home on the real stack: founderos.Build, the real providers over every
// module, Postgres with RLS, and the upstream session middleware.

type env struct {
	t       *testing.T
	pool    *pgxpool.Pool
	d       *platform.Deps
	engine  *gin.Engine
	ws      uuid.UUID
	owner   fostest.User
	admin   fostest.User
	manager fostest.User
	member  fostest.User
}

func newEnv(t *testing.T) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "home-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true, "stripe": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	// These tests check what each section says, not how fast: a generous
	// budget keeps a loaded machine (the full parallel suite) from turning a
	// slow section into a timeout. The 800 ms budget itself is proven on
	// fakes (TestHomeSectionIsolation) and the speed by TestHomeP95.
	home.From(d).Budget = 30 * time.Second
	e := &env{t: t, pool: pool, d: d, engine: gin.New()}
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "home-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "home "+t.Name())
	e.admin, e.manager, e.member = fostest.NewUser(t, pool, "home-admin"), fostest.NewUser(t, pool, "home-manager"), fostest.NewUser(t, pool, "home-member")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	fostest.AddMember(t, pool, e.ws, e.manager, "manager")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	return e
}

type resp struct {
	status int
	raw    string
	body   map[string]any
}

func (e *env) call(method, path string, u fostest.User, body any) resp {
	return e.callWS(method, path, u, body, e.ws)
}

func (e *env) callWS(method, path string, u fostest.User, body any, ws uuid.UUID) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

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

func (e *env) scope(u fostest.User, role platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: u.ID, Role: role})
}

func sections(r resp) map[string]any {
	s, _ := r.body["sections"].(map[string]any)
	return s
}

func section(r resp, name string) map[string]any {
	s, _ := sections(r)[name].(map[string]any)
	return s
}

// ---- M01-B01 ----

func TestHomePrefsUserScoped(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodPut, "/api/v1/fos/home/prefs", e.member, map[string]any{"hidden_cards": []string{"team", "outputs"}, "tour_done": true})
	if r.status != 200 {
		t.Fatalf("put %d %s", r.status, r.raw)
	}
	if got := e.call(http.MethodGet, "/api/v1/fos/home/prefs", e.member, nil); fmt.Sprint(got.body["hidden_cards"]) != "[outputs team]" || got.body["tour_done_at"] == nil {
		t.Fatalf("member's own prefs %s", got.raw)
	}
	// Another member of the same workspace sees only their own (default) row.
	if got := e.call(http.MethodGet, "/api/v1/fos/home/prefs", e.manager, nil); fmt.Sprint(got.body["hidden_cards"]) != "[]" || got.body["tour_done_at"] != nil {
		t.Fatalf("manager sees %s", got.raw)
	}
	// RLS, not the query: as fos_app with the workspace set and another user, the row is invisible.
	ctx := e.scope(e.manager, platform.RoleOwner)
	var n int
	if err := platform.WithWorkspaceTx(ctx, e.pool, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_home_prefs`).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("another user read %d prefs rows", n)
	}
	// And a write for someone else is refused by the policy.
	err := platform.WithWorkspaceTx(ctx, e.pool, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_home_prefs (workspace_id, user_id) VALUES ($1, $2)`, e.ws, e.member.ID)
		return err
	})
	if err == nil {
		t.Fatal("wrote another user's prefs")
	}
	// Only the three hideable cards can be hidden.
	if r := e.call(http.MethodPut, "/api/v1/fos/home/prefs", e.member, map[string]any{"hidden_cards": []string{"spend"}}); r.status != 400 || !strings.Contains(r.raw, "card_not_hideable") {
		t.Fatalf("hiding spend: %d %s", r.status, r.raw)
	}
	// A hidden card is omitted from the aggregate.
	got := e.call(http.MethodGet, "/api/v1/fos/home", e.member, nil)
	if _, ok := sections(got)["team"]; ok {
		t.Fatalf("hidden team card is still there: %v", sections(got))
	}
	if _, ok := sections(got)["needs_you"]; !ok {
		t.Fatal("needs_you missing")
	}
	// tour_done false clears it.
	if r := e.call(http.MethodPut, "/api/v1/fos/home/prefs", e.member, map[string]any{"tour_done": false}); r.body["tour_done_at"] != nil || fmt.Sprint(r.body["hidden_cards"]) != "[outputs team]" {
		t.Fatalf("clear tour %s", r.raw)
	}
}

func TestHomeOtherWorkspace404(t *testing.T) {
	e := newEnv(t)
	other := fostest.NewUser(t, e.pool, "home-b")
	wsB := fostest.NewWorkspace(t, e.pool, other, "home B "+t.Name())
	for _, p := range []string{"/api/v1/fos/home", "/api/v1/fos/home/prefs"} {
		if r := e.callWS(http.MethodGet, p, e.member, nil, wsB); r.status != 404 {
			t.Fatalf("%s with B's workspace: %d", p, r.status)
		}
	}
}

// ---- M01-B02 ----

func TestEveryHomeSourceProvided(t *testing.T) {
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	got := home.Provided(d)
	if fmt.Sprint(got) != fmt.Sprint(home.SourceNames) {
		t.Fatalf("provided %v, want every contract %v", got, home.SourceNames)
	}
	want := map[string]string{
		home.SrcTasks: "agents", home.SrcRuns: "agents", home.SrcDeliverables: "agents", home.SrcTeam: "agents",
		home.SrcCompute: "compute", home.SrcRenders: "studio", home.SrcBrief: "studio", home.SrcUsage: "usage",
		home.SrcSetup: "settings", home.SrcProfile: "settings",
		// W04: each module's home_source_w04.go adapter.
		home.SrcBusiness: "funnel", home.SrcAudience: "contentlab", home.SrcBrain: "brain", home.SrcAgentsLive: "agents",
		home.SrcBurn: "usage", home.SrcUsageMonth: "usage", home.SrcConnSummary: "",
	}
	for src, mod := range want {
		if by := home.ProvidedBy(d, src); by != mod {
			t.Errorf("%s provided by %q, want %q", src, by, mod)
		}
	}
	found := false
	for _, v := range graph.From(d).Views() {
		found = found || v == home.ViewTeam
	}
	if !found {
		t.Fatal("view=team is not registered")
	}
}

func TestModuleOffOmitsSection(t *testing.T) {
	e := newEnv(t)
	before := e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil)
	for _, s := range []string{"needs_you", "done_today", "spend", "computers", "team", "outputs", "quick_actions", "checklist"} {
		if _, ok := sections(before)[s]; !ok {
			t.Fatalf("owner on a fresh workspace has no %s: %s", s, before.raw)
		}
	}
	for _, m := range []string{"compute", "usage", "agents", "studio"} {
		e.exec(`INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, $2, false)
			ON CONFLICT (workspace_id, module) DO UPDATE SET enabled = false`, e.ws, m)
	}
	platform.ForgetModules(e.ws)
	after := e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil)
	for _, s := range []string{"computers", "spend", "team", "outputs", "done_today", "quick_actions"} {
		if _, ok := sections(after)[s]; ok {
			t.Errorf("%s is shown with its module off", s)
		}
	}
	if _, ok := sections(after)["needs_you"]; !ok {
		t.Error("needs_you (platform approvals) went with the modules")
	}
	// W04: the business sections follow their own modules.
	for _, s := range []string{"revenue", "inbound", "by_category", "brain", "audience", "agents", "agents_live", "usage"} {
		if _, ok := sections(before)[s]; !ok {
			t.Fatalf("owner on a fresh workspace has no %s", s)
		}
	}
	for _, m := range []string{"funnel", "brain", "contentlab"} {
		e.exec(`INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, $2, false)
			ON CONFLICT (workspace_id, module) DO UPDATE SET enabled = false`, e.ws, m)
	}
	platform.ForgetModules(e.ws)
	after = e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil)
	for _, s := range []string{"revenue", "inbound", "by_category", "brain", "audience", "agents", "agents_live", "usage"} {
		if _, ok := sections(after)[s]; ok {
			t.Errorf("%s is shown with its module off", s)
		}
	}
}

// ---- M01-B03 ----

func TestTeamView(t *testing.T) {
	e := newEnv(t)
	var sales, ops, lead, rep, idle, comp uuid.UUID
	q := func(dst *uuid.UUID, sql string, args ...any) {
		t.Helper()
		if err := e.pool.QueryRow(context.Background(), sql, args...).Scan(dst); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	q(&sales, `INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, 'Sales', 'sales', 1) RETURNING id`, e.ws)
	q(&ops, `INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, 'Ops', 'ops', 2) RETURNING id`, e.ws)
	q(&comp, `INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Team Mac', 'running') RETURNING id`, e.ws)
	q(&lead, `INSERT INTO fos_agents (workspace_id, slug, name, department_id, tier) VALUES ($1, 'lead', 'Lead', $2, 'lead') RETURNING id`, e.ws, sales)
	q(&rep, `INSERT INTO fos_agents (workspace_id, slug, name, department_id, reports_to, computer_id) VALUES ($1, 'rep', 'Rep', $2, $3, $4) RETURNING id`, e.ws, sales, lead, comp)
	q(&idle, `INSERT INTO fos_agents (workspace_id, slug, name, department_id) VALUES ($1, 'idle', 'Idle', $2) RETURNING id`, e.ws, ops)
	e.exec(`INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) VALUES ($1, $2, 'manual', 'running')`, e.ws, rep)
	e.exec(`INSERT INTO fos_department_people (workspace_id, department_id, user_id) VALUES ($1, $2, $3)`, e.ws, ops, e.member.ID)

	r := e.call(http.MethodGet, "/api/v1/fos/graph?view=team", e.member, nil)
	if r.status != 200 {
		t.Fatalf("graph %d %s", r.status, r.raw)
	}
	var p graph.Payload
	if err := json.Unmarshal([]byte(r.raw), &p); err != nil {
		t.Fatal(err)
	}
	if err := graph.Validate(p); err != nil {
		t.Fatal(err)
	}
	byID := map[string]graph.Node{}
	kinds := map[string]bool{}
	for _, n := range p.Nodes {
		byID[n.ID] = n
		kinds[n.Kind] = true
	}
	for _, k := range []string{"core", "department", "agent", "person", "computer"} {
		if !kinds[k] {
			t.Errorf("no %s node", k)
		}
	}
	has := func(src, dst, kind string) bool {
		for _, ed := range p.Edges {
			if ed.Source == src && ed.Target == dst && ed.Kind == kind {
				return true
			}
		}
		return false
	}
	ag := func(id uuid.UUID) string { return "agent:" + id.String() }
	dp := func(id uuid.UUID) string { return "department:" + id.String() }
	for _, c := range []struct{ s, d, k string }{
		{"core", dp(sales), "pillar"}, {"core", dp(ops), "pillar"},
		{ag(rep), dp(sales), "member_of"}, {ag(idle), dp(ops), "member_of"},
		{ag(rep), ag(lead), "reports_to"}, {ag(rep), "computer:" + comp.String(), "runs_on"},
		{"person:" + e.member.ID + "@" + ops.String(), dp(ops), "member_of"},
	} {
		if !has(c.s, c.d, c.k) {
			t.Errorf("missing edge %s -%s-> %s", c.s, c.k, c.d)
		}
	}
	if n := byID[ag(rep)]; n.Status != "running" || n.ParentID == nil || *n.ParentID != dp(sales) || n.Data["href"] != "/agents?agent="+rep.String() {
		t.Fatalf("rep node %+v", n)
	}
	if byID[dp(sales)].Data["position"] != float64(1) {
		t.Fatalf("department data %+v", byID[dp(sales)].Data)
	}
	// The card's counts come from the same payload.
	c := section(e.call(http.MethodGet, "/api/v1/fos/home?sections=team", e.member, nil), "team")
	data, _ := c["data"].(map[string]any)
	if c["state"] != "ready" || data["departments"] != float64(2) || data["running"] != float64(1) || data["people"] != float64(1) {
		t.Fatalf("team card %v", c)
	}

	// Cached until the agents topic moves.
	builds := graph.From(e.d).Builds(home.ViewTeam)
	e.call(http.MethodGet, "/api/v1/fos/graph?view=team", e.member, nil)
	if graph.From(e.d).Builds(home.ViewTeam) != builds {
		t.Fatal("rebuilt with nothing changed")
	}
	e.exec(`INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'agents', 'agent.updated')`, e.ws)
	e.call(http.MethodGet, "/api/v1/fos/graph?view=team", e.member, nil)
	if graph.From(e.d).Builds(home.ViewTeam) != builds+1 {
		t.Fatal("an agents event did not invalidate view=team")
	}
}

// ---- M01-B04 ----

func TestNeedsYouRoleFilter(t *testing.T) {
	e := newEnv(t)
	ins := func(summary, minRole, byKind, byID string) string {
		var id string
		if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_approvals (workspace_id, kind, action_class, summary, requested_by_kind, requested_by_id, min_role, expires_at)
			VALUES ($1, 'test.kind', 'write', $2, $3, $4, $5, now() + interval '2 days') RETURNING id::text`, e.ws, summary, byKind, byID, minRole).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	adminOnly := ins("Admin decides", "admin", "agent", uuid.NewString())
	anyone := ins("Anyone decides", "member", "system", "job")
	ownerOnlyMine := ins("Mine, owner decides", "owner", "user", e.member.ID)
	rows := func(u fostest.User) map[string][]any {
		r := e.call(http.MethodGet, "/api/v1/fos/home?sections=needs_you", u, nil)
		data, _ := section(r, "needs_you")["data"].(map[string]any)
		out := map[string][]any{}
		list, _ := data["rows"].([]any)
		for _, x := range list {
			m := x.(map[string]any)
			out[m["id"].(string)], _ = m["actions"].([]any)
		}
		if int(data["total"].(float64)) != len(list) {
			t.Fatalf("total %v rows %d", data["total"], len(list))
		}
		return out
	}
	member := rows(e.member)
	if _, ok := member[adminOnly]; ok || len(member) != 2 {
		t.Fatalf("member sees %v", member)
	}
	if len(member[anyone]) != 2 || len(member[ownerOnlyMine]) != 0 {
		t.Fatalf("member's actions %v", member)
	}
	admin := rows(e.admin)
	if len(admin[adminOnly]) != 2 || len(admin[anyone]) != 2 {
		t.Fatalf("admin sees %v", admin)
	}
	if _, ok := admin[ownerOnlyMine]; ok {
		t.Fatal("admin sees an owner-only approval that isn't theirs")
	}
	if owner := rows(e.owner); len(owner) != 3 {
		t.Fatalf("owner sees %v", owner)
	}
	// A decision through the platform route takes the row off Needs you.
	key := uuid.NewString()
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/fos/approvals/"+anyone+"/reject", strings.NewReader(`{"reason":"Not now"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(e.owner.Cookie())
		req.Header.Set(platform.WorkspaceHeader, e.ws.String())
		w := httptest.NewRecorder()
		e.engine.ServeHTTP(w, req)
		if w.Code >= 500 {
			t.Fatalf("approve %d %s", w.Code, w.Body.String())
		}
	}
	if _, ok := rows(e.owner)[anyone]; ok {
		t.Fatal("a decided approval is still in Needs you")
	}
}

// ---- M01-B09 ----

func TestHomeSampleNeverWrittenDB(t *testing.T) {
	e := newEnv(t)
	tables := []string{"fos_activity", "fos_home_prefs", "fos_approvals", "fos_agents", "fos_setup_checks"}
	counts := func() string {
		var parts []string
		for _, tb := range tables {
			parts = append(parts, fmt.Sprintf("%s=%d", tb, e.count(`SELECT count(*) FROM `+tb+` WHERE workspace_id = $1`, e.ws)))
		}
		return strings.Join(parts, " ")
	}
	// A workspace's first request runs the platform's first-seen hooks in the
	// background (service links may log links.degraded). They aren't Home's
	// writes, so let them finish on a non-Home request before measuring.
	if r := e.call(http.MethodGet, "/api/v1/fos/system", e.owner, nil); r.status >= 500 {
		t.Fatalf("system %d %s", r.status, r.raw)
	}
	e.d.WaitBackground()
	before := counts()
	r := e.call(http.MethodGet, "/api/v1/fos/home?sample=1", e.owner, nil)
	if r.status != 200 || r.body["sample"] != true || len(sections(r)) != len(home.Sections) {
		t.Fatalf("sample %d %s", r.status, r.raw)
	}
	e.d.WaitBackground()
	if after := counts(); after != before {
		t.Fatalf("sample mode wrote: %s -> %s", before, after)
	}
}

// ---- M01-A02 ----

func TestHomeSummaryTool(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_approvals (workspace_id, kind, action_class, summary, requested_by_kind, min_role, expires_at)
		VALUES ($1, 'test.kind', 'spend', 'Render v2', 'system', 'member', now() + interval '2 days')`, e.ws)
	tool, ok := agents.LookupTool(e.d, "home_summary")
	if !ok || tool.Class != platform.ClassRead {
		t.Fatalf("home_summary %v %+v", ok, tool)
	}
	run := func(u fostest.User, role platform.Role) home.Summary {
		res, err := tool.Run(agents.ToolCtx{Ctx: e.scope(u, role), WorkspaceID: e.ws.String(), UserID: u.ID, Deps: e.d}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return res.Data.(home.Summary)
	}
	mgr := run(e.manager, platform.RoleManager)
	if mgr.NeedsYou == nil || mgr.NeedsYou.Total != 1 || mgr.NeedsYou.Top[0].Title != "Render v2" || mgr.Spend == nil || mgr.DoneToday == nil {
		t.Fatalf("manager summary %+v", mgr)
	}
	if mem := run(e.member, platform.RoleMember); mem.Spend != nil || mem.NeedsYou == nil {
		t.Fatalf("member summary carries spend: %+v", mem.Spend)
	}
}

// ---- M01-A01: the contract ----

type spec struct{ doc map[string]any }

func loadSpec(t *testing.T) spec {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return spec{doc: doc}
}

func (s spec) resolve(ref string) map[string]any {
	var cur any = s.doc
	for _, part := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		cur = cur.(map[string]any)[part]
	}
	return cur.(map[string]any)
}

func (s spec) op(path, method string) map[string]any {
	return s.doc["paths"].(map[string]any)[path].(map[string]any)[strings.ToLower(method)].(map[string]any)
}

func (s spec) response(path, method string) map[string]any {
	resp := s.op(path, method)["responses"].(map[string]any)["200"].(map[string]any)
	return resp["content"].(map[string]any)["application/json"].(map[string]any)["schema"].(map[string]any)
}

var timeRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`)

// check validates v against sch: the subset of JSON Schema the contract
// uses (the M05 shape checker, plus allOf).
func (s spec) check(sch map[string]any, v any, at string) []string {
	if sch == nil {
		return nil
	}
	if ref, ok := sch["$ref"].(string); ok {
		return s.check(s.resolve(ref), v, at)
	}
	if all, ok := sch["allOf"].([]any); ok {
		var out []string
		for _, a := range all {
			out = append(out, s.check(a.(map[string]any), v, at)...)
		}
		return out
	}
	for _, k := range []string{"oneOf", "anyOf"} {
		if alts, ok := sch[k].([]any); ok {
			for _, a := range alts {
				if len(s.check(a.(map[string]any), v, at)) == 0 {
					return nil
				}
			}
			return []string{fmt.Sprintf("%s: %v matches none of %s", at, v, k)}
		}
	}
	var types []string
	switch t := sch["type"].(type) {
	case string:
		types = []string{t}
	case []any:
		for _, x := range t {
			types = append(types, x.(string))
		}
	}
	if len(types) > 0 && !typeOK(types, v) {
		return []string{fmt.Sprintf("%s: %T %v is not %v", at, v, v, types)}
	}
	var out []string
	if e, ok := sch["enum"].([]any); ok {
		found := false
		for _, x := range e {
			if x == v {
				found = true
			}
		}
		if !found {
			out = append(out, fmt.Sprintf("%s: %v not in %v", at, v, e))
		}
	}
	if str, ok := v.(string); ok && sch["format"] == "date-time" && !timeRe.MatchString(str) {
		out = append(out, fmt.Sprintf("%s: %q is not a date-time", at, str))
	}
	switch x := v.(type) {
	case map[string]any:
		props, _ := sch["properties"].(map[string]any)
		if req, ok := sch["required"].([]any); ok {
			for _, k := range req {
				if _, has := x[k.(string)]; !has {
					out = append(out, fmt.Sprintf("%s: missing %s", at, k))
				}
			}
		}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if ps, ok := props[k].(map[string]any); ok {
				out = append(out, s.check(ps, x[k], at+"."+k)...)
			} else if ap, ok := sch["additionalProperties"].(bool); ok && !ap && props != nil {
				out = append(out, fmt.Sprintf("%s: undocumented field %s", at, k))
			}
		}
	case []any:
		if items, ok := sch["items"].(map[string]any); ok {
			for i, it := range x {
				out = append(out, s.check(items, it, fmt.Sprintf("%s[%d]", at, i))...)
			}
		}
	}
	return out
}

func typeOK(types []string, v any) bool {
	for _, t := range types {
		switch t {
		case "null":
			if v == nil {
				return true
			}
		case "string":
			if _, ok := v.(string); ok {
				return true
			}
		case "boolean":
			if _, ok := v.(bool); ok {
				return true
			}
		case "integer":
			if f, ok := v.(float64); ok && f == float64(int64(f)) {
				return true
			}
		case "number":
			if _, ok := v.(float64); ok {
				return true
			}
		case "object":
			if _, ok := v.(map[string]any); ok {
				return true
			}
		case "array":
			if _, ok := v.([]any); ok {
				return true
			}
		}
	}
	return false
}

func TestHomeRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	sp := loadSpec(t)
	n := 0
	for _, r := range e.d.Routes.All() {
		if r.Module != home.Module {
			continue
		}
		n++
		op := sp.op(r.Path, r.Method)
		if op["x-action-class"] != string(r.Class) || op["x-min-role"] != r.MinRole.String() {
			t.Errorf("%s %s: contract %v/%v, route %s/%s", r.Method, r.Path, op["x-action-class"], op["x-min-role"], r.Class, r.MinRole)
		}
	}
	if n != 3 {
		t.Fatalf("%d home routes, want 3", n)
	}
}

func TestHomeShapes(t *testing.T) {
	e := newEnv(t)
	sp := loadSpec(t)
	e.exec(`INSERT INTO fos_approvals (workspace_id, kind, action_class, summary, requested_by_kind, min_role, expires_at, estimate_cents)
		VALUES ($1, 'test.kind', 'spend', 'Render v2', 'system', 'member', now() + interval '2 days', 140)`, e.ws)
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Shape Mac', 'running')`, e.ws)
	for _, c := range []struct {
		path string
		u    fostest.User
	}{
		{"/api/v1/fos/home", e.owner}, {"/api/v1/fos/home", e.member}, {"/api/v1/fos/home?sample=1", e.owner},
	} {
		r := e.call(http.MethodGet, c.path, c.u, nil)
		if r.status != 200 {
			t.Fatalf("%s %d %s", c.path, r.status, r.raw)
		}
		var v any
		_ = json.Unmarshal([]byte(r.raw), &v)
		if errs := sp.check(sp.response("/api/v1/fos/home", "GET"), v, "HomePayload"); len(errs) > 0 {
			t.Fatalf("%s: %s\n%s", c.path, strings.Join(errs, "\n"), r.raw)
		}
	}
	r := e.call(http.MethodGet, "/api/v1/fos/home/prefs", e.owner, nil)
	var v any
	_ = json.Unmarshal([]byte(r.raw), &v)
	if errs := sp.check(sp.response("/api/v1/fos/home/prefs", "GET"), v, "HomePrefs"); len(errs) > 0 {
		t.Fatal(strings.Join(errs, "\n"))
	}
	// The checker catches drift.
	bad := map[string]any{"as_of": "x", "sample": "yes"}
	if errs := sp.check(sp.response("/api/v1/fos/home", "GET"), bad, "bad"); len(errs) < 3 {
		t.Fatalf("drift not caught: %v", errs)
	}
}

// TestHomeFreshInstall: a fresh workspace's Home is every card empty or not
// configured (never a number from nowhere). No timing in it.
func TestHomeFreshInstall(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil)
	if r.status != 200 {
		t.Fatalf("%d: %s", r.status, r.raw)
	}
	for name, raw := range sections(r) {
		s := raw.(map[string]any)
		switch s["state"] {
		case "empty", "not_configured":
		case "ready":
			if name != "quick_actions" && name != "checklist" {
				t.Errorf("%s is ready on a fresh install: %v", name, s)
			}
		default:
			t.Errorf("%s is %v: %v", name, s["state"], s["error"])
		}
	}
	if sl, _ := r.body["status_line"].([]any); len(sl) != 0 {
		t.Fatalf("status line %v", sl)
	}
}

// TestHomeP95 (§5.3, X31): GET /home answers in under 300 ms at p95 with
// the fakes, on a workspace with data in every section. The strict budget
// is asserted when FOS_PERF_STRICT=1 (the P10 perf pass runs it serially);
// the default run, which shares the machine with every other package,
// asserts a generous ceiling so load can't flake it. Warmed up first, then
// 40 samples taken one after another inside t.Run.
func TestHomeP95(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_approvals (workspace_id, kind, action_class, summary, requested_by_kind, min_role, expires_at)
		VALUES ($1, 'test.kind', 'spend', 'Render v2', 'system', 'member', now() + interval '2 days')`, e.ws)
	e.exec(`INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'P95 Mac', 'running')`, e.ws)
	e.exec(`INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, 'Sales', 'sales', 1)`, e.ws)
	for i := 0; i < 5; i++ {
		e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil) // warm the graph, module and connection caches
	}
	budget := 3 * time.Second
	if os.Getenv("FOS_PERF_STRICT") == "1" {
		budget = 300 * time.Millisecond
	}
	t.Run("p95", func(t *testing.T) {
		var d []time.Duration
		for i := 0; i < 40; i++ {
			start := time.Now()
			if r := e.call(http.MethodGet, "/api/v1/fos/home", e.owner, nil); r.status != 200 {
				t.Fatalf("%d %s", r.status, r.raw)
			}
			d = append(d, time.Since(start))
		}
		sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
		p95 := d[len(d)*95/100]
		t.Logf("GET /home p50 %s, p95 %s over %d calls (budget %s)", d[len(d)/2], p95, len(d), budget)
		if p95 > budget {
			t.Fatalf("p95 %s, want under %s", p95, budget)
		}
	})
}
