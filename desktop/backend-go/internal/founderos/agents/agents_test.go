package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// M05-B01: migrations 180 to 182 and the private-row policies.

func TestM05Migrations(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_agents", "fos_agent_tools", "fos_department_people", "fos_threads", "fos_messages", "fos_agent_runs", "fos_run_steps"} {
		var rls, forced bool
		if err := e.pool.QueryRow(t.Context(), `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !forced {
			t.Fatalf("%s: RLS enabled %v forced %v", tbl, rls, forced)
		}
		if n := e.count(`SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'fos_app' AND table_name = $1`, tbl); n < 4 {
			t.Fatalf("%s: fos_app has %d grants", tbl, n)
		}
	}
	for tbl, pol := range map[string]string{"fos_threads": "fos_threads_private", "fos_messages": "fos_messages_parent", "fos_agent_runs": "fos_agent_runs_private", "fos_run_steps": "fos_run_steps_parent"} {
		if n := e.count(`SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relname = $1 AND p.polname = $2 AND NOT p.polpermissive`, tbl, pol); n != 1 {
			t.Fatalf("%s: restrictive policy %s missing", tbl, pol)
		}
	}
	tn := e.tenant("mig")
	bad := []string{
		`INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'Bad Slug', 'x')`,
		`INSERT INTO fos_agents (workspace_id, slug, name, tier) VALUES ($1, 'tier', 'x', 'boss')`,
		`INSERT INTO fos_agents (workspace_id, slug, name, max_steps) VALUES ($1, 'steps', 'x', 17)`,
		`INSERT INTO fos_threads (workspace_id, kind, owner_user_id) VALUES ($1, 'team', 'someone')`,
		`INSERT INTO fos_threads (workspace_id, kind) VALUES ($1, 'direct')`,
	}
	for _, q := range bad {
		if _, err := e.pool.Exec(t.Context(), q, tn.ws); err == nil {
			t.Fatalf("accepted: %s", q)
		}
	}
	e.exec(`INSERT INTO fos_threads (workspace_id, kind) VALUES ($1, 'team')`, tn.ws)
	if _, err := e.pool.Exec(t.Context(), `INSERT INTO fos_threads (workspace_id, kind) VALUES ($1, 'team')`, tn.ws); err == nil {
		t.Fatal("a second team thread was accepted")
	}
	if n := e.count(`SELECT count(*) FROM pg_constraint WHERE conname = 'fos_agents_computer_fk'`); n != 1 {
		t.Log("fos_computers (M06, 174) isn't there, so agents.computer_id has no FK yet")
	}
}

// asApp counts rows of q visible to fos_app as user in ws.
func (e *env) asApp(ws uuid.UUID, user, q string, args ...any) int {
	e.t.Helper()
	tx, err := e.pool.Begin(context.Background())
	if err != nil {
		e.t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err := tx.Exec(context.Background(), `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, ws.String(), user); err != nil {
		e.t.Fatal(err)
	}
	var n int
	if err := tx.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func TestDirectThreadPrivate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("private")
	a := e.agent(tn, "Confidant", "Listens", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "a secret plan")
	e.waitRun(*out.RunID)
	// The workspace owner, an admin and another member can't see it, by any route.
	for _, u := range []fostest.User{tn.owner, tn.admin, tn.manager} {
		for _, p := range []string{"/threads/" + th.ID.String() + "/messages", "/threads/" + th.ID.String() + "/stream"} {
			want(t, e.do(http.MethodGet, api+p, &u, tn.ws, nil), http.StatusNotFound)
		}
		want(t, e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &u, tn.ws, map[string]any{"content": "peek"}), http.StatusNotFound)
		r := e.do(http.MethodGet, api+"/threads?kind=direct", &u, tn.ws, nil)
		if strings.Contains(string(r.body), th.ID.String()) {
			t.Fatalf("%s lists another member's direct thread", u.Email)
		}
		if n := e.asApp(tn.ws, u.ID, `SELECT count(*) FROM fos_messages WHERE thread_id = $1`, th.ID); n != 0 {
			t.Fatalf("raw query as %s saw %d private messages", u.Email, n)
		}
		if n := e.asApp(tn.ws, u.ID, `SELECT count(*) FROM fos_threads WHERE id = $1`, th.ID); n != 0 {
			t.Fatal("raw query saw the private thread")
		}
	}
	if n := e.asApp(tn.ws, tn.member.ID, `SELECT count(*) FROM fos_messages WHERE thread_id = $1`, th.ID); n != 2 {
		t.Fatalf("the owner sees %d of their messages, want 2", n)
	}
	// Nobody can write a direct thread for someone else.
	if n := func() int {
		tx, _ := e.pool.Begin(t.Context())
		defer tx.Rollback(t.Context())
		_, _ = tx.Exec(t.Context(), `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, tn.ws.String(), tn.admin.ID)
		_, err := tx.Exec(t.Context(), `INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id) VALUES ($1, 'direct', $2, $3)`, tn.ws, a.ID, tn.member.ID)
		if err != nil {
			return 0
		}
		return 1
	}(); n != 0 {
		t.Fatal("fos_app inserted a direct thread owned by another member")
	}
}

func TestPrivateRunSteps(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("steps")
	a := e.agent(tn, "Quiet", "Works privately", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, `x [[tool:agents_test_read {"text":"private"}]]`)
	e.waitRun(*out.RunID)
	if n := e.asApp(tn.ws, tn.member.ID, `SELECT count(*) FROM fos_run_steps WHERE run_id = $1`, *out.RunID); n != 3 {
		t.Fatalf("owner sees %d steps, want 3", n)
	}
	for _, u := range []fostest.User{tn.owner, tn.admin} {
		if n := e.asApp(tn.ws, u.ID, `SELECT count(*) FROM fos_run_steps WHERE run_id = $1`, *out.RunID); n != 0 {
			t.Fatalf("%s sees %d steps of a private run", u.Email, n)
		}
		if n := e.asApp(tn.ws, u.ID, `SELECT count(*) FROM fos_agent_runs WHERE id = $1`, *out.RunID); n != 0 {
			t.Fatal("another member sees the private run")
		}
	}
	// A team-thread run is visible to everyone.
	team := e.team(tn, tn.member)
	out2 := e.post(tn, tn.member, team.ID, "@quiet hello team")
	e.waitRun(*out2.RunID)
	if n := e.asApp(tn.ws, tn.owner.ID, `SELECT count(*) FROM fos_run_steps WHERE run_id = $1`, *out2.RunID); n == 0 {
		t.Fatal("team run steps are hidden")
	}
}

// M05-B03: agents.

func TestAgentReportsToCycleRefused(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cycle")
	a := e.agent(tn, "A", "Top", "")
	b := e.agent(tn, "B", "Mid", "")
	c := e.agent(tn, "C", "Low", "")
	want(t, e.do(http.MethodPatch, api+"/agents/"+b.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": a.ID}), http.StatusOK)
	want(t, e.do(http.MethodPatch, api+"/agents/"+c.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": b.ID}), http.StatusOK)
	r := e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": c.ID})
	wantErr(t, r, http.StatusConflict, "reports_to_cycle")
	var body struct {
		Error struct{ Message string } `json:"error"`
	}
	r.json(t, &body)
	if body.Error.Message != "That would make A report to itself." {
		t.Fatalf("message %q", body.Error.Message)
	}
	wantErr(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": a.ID}), http.StatusConflict, "reports_to_cycle")
	// Clearing works with an explicit null.
	r = e.do(http.MethodPatch, api+"/agents/"+c.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": nil})
	want(t, r, http.StatusOK)
	var got agents.Agent
	r.json(t, &got)
	if got.ReportsTo != nil {
		t.Fatal("reports_to wasn't cleared")
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "A"}), http.StatusConflict, "slug_taken")
	want(t, e.do(http.MethodPost, api+"/agents", &tn.member, tn.ws, map[string]any{"name": "Nope"}), http.StatusForbidden)
	// Archiving needs admin.
	want(t, e.do(http.MethodPatch, api+"/agents/"+c.ID.String(), &tn.manager, tn.ws, map[string]any{"state": "archived"}), http.StatusForbidden)
	want(t, e.do(http.MethodPatch, api+"/agents/"+c.ID.String(), &tn.admin, tn.ws, map[string]any{"state": "archived"}), http.StatusOK)
}

func TestDerivedStatus(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("status")
	a := e.agent(tn, "Stat", "Has a status", "")
	status := func() string {
		r := e.do(http.MethodGet, api+"/agents/"+a.ID.String(), &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var got agents.Agent
		r.json(t, &got)
		return got.Status
	}
	// Every read tool is granted by default, the test's unconfigured one too.
	if s := status(); s != agents.StatusNeedsSetup {
		t.Fatalf("new agent holding an unconfigured read tool: %s", s)
	}
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	if s := status(); s != agents.StatusIdle {
		t.Fatalf("idle agent %s", s)
	}
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_unset"})
	if s := status(); s != agents.StatusNeedsSetup {
		t.Fatalf("with an unconfigured tool %s", s)
	}
	e.grant(tn, a.ID)
	e.exec(`UPDATE fos_agents SET last_run_ok = false WHERE id = $1`, a.ID)
	if s := status(); s != agents.StatusError {
		t.Fatalf("after a failed run %s", s)
	}
	e.exec(`INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) VALUES ($1, $2, 'manual', 'running')`, tn.ws, a.ID)
	if s := status(); s != agents.StatusRunning {
		t.Fatalf("with a run in flight %s", s)
	}
	want(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"state": "paused"}), http.StatusOK)
	if s := status(); s != agents.StatusPaused {
		t.Fatalf("paused %s", s)
	}
	// The roster filters on the derived status.
	r := e.do(http.MethodGet, api+"/agents?status=paused", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items []agents.AgentSummary `json:"items"`
	}
	r.json(t, &list)
	if len(list.Items) != 1 || list.Items[0].ID != a.ID {
		t.Fatalf("paused filter %+v", list.Items)
	}
	// No model provider: every agent needs setup.
	e2 := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{} })
	tn2 := e2.tenant("nomodel")
	b := e2.agent(tn2, "Unset", "No model", "")
	r = e2.do(http.MethodGet, api+"/agents/"+b.ID.String(), &tn2.member, tn2.ws, nil)
	var got agents.Agent
	r.json(t, &got)
	if got.Status != agents.StatusNeedsSetup {
		t.Fatalf("no model provider: %s", got.Status)
	}
}

func TestBuiltinAgentsCreated(t *testing.T) {
	e := newEnv(t)
	// A test-only built-in of the Studio module (M02 registers the real one,
	// key studio; this one must not clash with it).
	agents.RegisterBuiltin(e.d, agents.BuiltinAgent{Key: "studio_test", Module: "studio", Slug: "studio-test", Name: "Studio test", Role: "Video studio",
		Tools: []agents.BuiltinGrant{{Tool: "agents_test_write", AutoApprove: true}}})
	tn := e.tenant("builtins")
	r := e.do(http.MethodGet, api+"/agents", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items []agents.AgentSummary `json:"items"`
	}
	r.json(t, &list)
	slugs := map[string]bool{}
	for _, a := range list.Items {
		slugs[a.Slug] = a.Builtin
	}
	if !slugs["conductor"] || !slugs["studio-test"] {
		t.Fatalf("built-ins %v", slugs)
	}
	// Every agent listed on a new workspace is a built-in, whichever modules register them.
	for slug, builtin := range slugs {
		if !builtin {
			t.Fatalf("%s is listed on a new workspace but isn't a built-in", slug)
		}
	}
	// A built-in can be paused, never archived, and keeps its name.
	id := e.conductor(tn)
	wantErr(t, e.do(http.MethodPatch, api+"/agents/"+id.String(), &tn.owner, tn.ws, map[string]any{"state": "archived"}), http.StatusConflict, "builtin_locked")
	wantErr(t, e.do(http.MethodPatch, api+"/agents/"+id.String(), &tn.owner, tn.ws, map[string]any{"name": "Boss"}), http.StatusConflict, "builtin_locked")
	want(t, e.do(http.MethodPatch, api+"/agents/"+id.String(), &tn.owner, tn.ws, map[string]any{"state": "paused"}), http.StatusOK)
	// Every read tool is granted by default.
	r = e.do(http.MethodGet, api+"/agents/"+id.String(), &tn.member, tn.ws, nil)
	var c agents.Agent
	r.json(t, &c)
	has := map[string]bool{}
	for _, g := range c.Tools {
		has[g.ToolName] = true
	}
	if !has["agents_test_read"] || !has["settings_get_profile"] || has["agents_test_write"] {
		t.Fatalf("conductor grants %v", has)
	}
	// A module switched off creates no built-in.
	tn2 := e.tenant("studio-off")
	e.exec(`INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, 'studio', false)`, tn2.ws)
	platform.ForgetModules(tn2.ws)
	want(t, e.do(http.MethodGet, api+"/agents", &tn2.member, tn2.ws, nil), http.StatusOK)
	if n := e.count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND builtin_key LIKE 'studio%'`, tn2.ws); n != 0 {
		t.Fatal("a Studio built-in was created with Studio switched off")
	}
}

func TestFreshInstallOnlyBuiltins(t *testing.T) {
	pool := fostest.FreshInstall(t, "agents_fresh")
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.Fakes = map[string]bool{"llm": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	if n := countPool(t, pool, `SELECT count(*) FROM fos_agents`); n != 0 {
		t.Fatalf("a fresh install has %d agents", n)
	}
	u := fostest.NewUser(t, pool, "fresh")
	ws := fostest.NewWorkspace(t, pool, u, "Fresh")
	e := &env{t: t, pool: pool, d: d, engine: eng}
	want(t, e.do(http.MethodGet, api+"/threads/context", &u, ws, nil), http.StatusOK)
	d.WaitBackground()
	var keys []string
	rows, _ := pool.Query(t.Context(), `SELECT coalesce(builtin_key, '-') FROM fos_agents WHERE workspace_id = $1 ORDER BY 1`, ws)
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		keys = append(keys, k)
	}
	rows.Close()
	// Only built-ins may exist (D12): the Conductor and any module's own agent.
	hasConductor := false
	for _, k := range keys {
		if k == "-" {
			t.Fatalf("a new workspace has agents %v; only built-ins may exist (D12)", keys)
		}
		hasConductor = hasConductor || k == "conductor"
	}
	if !hasConductor {
		t.Fatalf("a new workspace has no Conductor: %v", keys)
	}
	agents.From(d).Wait()
}

func countPool(t *testing.T, pool *pgxpool.Pool, q string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(t.Context(), q).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// R12: default_auto_approve and locked grants.

func TestLockedGrant(t *testing.T) {
	e := newEnv(t)
	agents.RegisterTool(e.d, agents.Tool{Name: "studio_test_note", Module: "studio", Class: platform.ClassWrite, Args: echoArgs{},
		Description: "Save a note.", DefaultAutoApprove: true, Locked: true,
		Run: func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
			return agents.ToolResult{Summary: "saved"}, nil
		}})
	agents.RegisterBuiltin(e.d, agents.BuiltinAgent{Key: "studio_test", Module: "studio", Slug: "studio-test", Name: "Studio test",
		Tools: []agents.BuiltinGrant{{Tool: "studio_test_note"}}})
	tn := e.tenant("locked")
	want(t, e.do(http.MethodGet, api+"/agents", &tn.member, tn.ws, nil), http.StatusOK)
	var id uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT id FROM fos_agents WHERE workspace_id = $1 AND builtin_key = 'studio_test'`, tn.ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	var auto, locked bool
	if err := e.pool.QueryRow(t.Context(), `SELECT auto_approve, locked FROM fos_agent_tools WHERE agent_id = $1 AND tool_name = 'studio_test_note'`, id).Scan(&auto, &locked); err != nil {
		t.Fatal(err)
	}
	if !auto || !locked {
		t.Fatalf("studio_test_note on studio_test: auto %v locked %v", auto, locked)
	}
	// Nobody can change or drop it there.
	wantErr(t, e.do(http.MethodPut, api+"/agents/"+id.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []any{}}), http.StatusConflict, "grant_locked")
	wantErr(t, e.do(http.MethodPut, api+"/agents/"+id.String()+"/tools", &tn.owner, tn.ws,
		map[string]any{"grants": []map[string]any{{"tool_name": "studio_test_note", "auto_approve": false}}}), http.StatusConflict, "grant_locked")
	// Keeping every locked grant as it is, the rest can change. (The module's
	// other locked tools, such as Studio's own, stay on its built-ins too.)
	r := e.do(http.MethodGet, api+"/agents/"+id.String(), &tn.owner, tn.ws, nil)
	var cur agents.Agent
	r.json(t, &cur)
	keep := []map[string]any{{"tool_name": "agents_test_read"}}
	for _, g := range cur.Tools {
		if g.Locked {
			keep = append(keep, map[string]any{"tool_name": g.ToolName, "auto_approve": g.AutoApprove})
		}
	}
	want(t, e.do(http.MethodPut, api+"/agents/"+id.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": keep}), http.StatusOK)
	// On another agent the same tool is an ordinary grant.
	other := e.agent(tn, "Other", "Not studio", "")
	want(t, e.do(http.MethodPut, api+"/agents/"+other.ID.String()+"/tools", &tn.owner, tn.ws,
		map[string]any{"grants": []map[string]any{{"tool_name": "studio_test_note"}}}), http.StatusOK)
	want(t, e.do(http.MethodPut, api+"/agents/"+other.ID.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []any{}}), http.StatusOK)
}

// R3: a command on a computer is write when it runs, spend when it must wake.
func TestExecClass(t *testing.T) {
	if agents.ExecClass(true) != platform.ClassWrite || agents.ExecClass(false) != platform.ClassSpend {
		t.Fatal("ExecClass")
	}
	e := newEnv(t)
	running := true
	cents := 5.0
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_test_exec", Module: agents.Module, Class: platform.ClassWrite, Args: echoArgs{},
		Description: "Run a command.",
		ClassFor: func(agents.ToolCtx, json.RawMessage) (platform.ActionClass, error) {
			return agents.ExecClass(running), nil
		},
		Estimate: func(agents.ToolCtx, json.RawMessage) (agents.Estimate, error) {
			return agents.Estimate{Cents: &cents, Kind: platform.UsageCompute, Statement: "Waking the computer costs about $0.05."}, nil
		},
		Run: func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
			e.ran.add("agents_test_exec", nil)
			return agents.ToolResult{Summary: "ran"}, nil
		}})
	tn := e.tenant("exec")
	a := e.agent(tn, "Ops", "Runs commands", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_exec", AutoApprove: true})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, `x [[tool:agents_test_exec]]`)
	if st := e.waitRun(*out.RunID); st != agents.RunDone || e.ran.count("agents_test_exec") != 1 {
		t.Fatalf("running computer: run %s, ran %d", st, e.ran.count("agents_test_exec"))
	}
	running = false
	_, ap := e.pendingApproval(tn, th.ID, "agents_test_exec", "wake")
	var class string
	if err := e.pool.QueryRow(t.Context(), `SELECT action_class FROM fos_approvals WHERE id = $1`, ap).Scan(&class); err != nil {
		t.Fatal(err)
	}
	if class != "spend" {
		t.Fatalf("a wake asks as %s, want spend", class)
	}
	// ClassFor without an Estimate is a contract breach.
	defer func() {
		if recover() == nil {
			t.Fatal("RegisterTool accepted ClassFor without Estimate")
		}
	}()
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_bad_exec", Module: agents.Module, Class: platform.ClassWrite, Args: echoArgs{}, Description: "Bad.",
		ClassFor: func(agents.ToolCtx, json.RawMessage) (platform.ActionClass, error) { return platform.ClassSpend, nil },
		Run:      func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) { return agents.ToolResult{}, nil }})
}
