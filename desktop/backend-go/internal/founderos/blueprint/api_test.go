package blueprint_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/blueprint"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type world struct {
	tn          tenant
	sales, ops  uuid.UUID
	rep, closer agents.Agent
	planner     agents.Agent
	skill       string
}

func (e *env) world(name string) world {
	tn := e.tenant(name)
	w := world{tn: tn}
	w.sales = e.dept(tn, "Sales", 1)
	w.ops = e.dept(tn, "Ops", 2)
	w.rep = e.agent(tn, "Rep", &w.sales)
	w.closer = e.agent(tn, "Closer", &w.sales)
	w.planner = e.agent(tn, "Planner", &w.ops)
	w.skill = e.skill(tn, "Cold call", "Sales", "Calls").Slug
	e.link(tn, w.skill, w.rep.ID)
	want(e.t, e.do(http.MethodPost, api+"/agents/people", &tn.manager, tn.ws,
		map[string]any{"department_id": w.sales.String(), "user_id": tn.member.ID, "title": "SDR"}, map[string]string{"Idempotency-Key": "seat-" + name}), http.StatusCreated)
	return w
}

func has(p graph.Payload, s, t, k string) bool {
	for _, e := range p.Edges {
		if e.Source == s && e.Target == t && e.Kind == k {
			return true
		}
	}
	return false
}

// M09-B03: GET /graph?view=blueprint compiles every registry of the real
// stack, each row once, and passes the §7.4 contract.
func TestCompileBlueprint(t *testing.T) {
	e := newEnv(t)
	w := e.world("compile")
	tn := w.tn
	p := e.graph(tn, blueprint.View)
	if err := graph.Validate(p); err != nil {
		t.Fatal(err)
	}
	seen := map[string]int{}
	for _, n := range p.Nodes {
		seen[n.ID]++
		if seen[n.ID] > 1 {
			t.Fatalf("%s twice", n.ID)
		}
	}
	// Every agent the Agents page lists (built-ins included).
	list, _, err := e.a.ListAgents(tn.ctx(tn.owner, platform.RoleOwner), agents.AgentFilter{}, platform.Page{Limit: 200})
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range list {
		if seen["agent:"+a.ID.String()] != 1 {
			t.Errorf("agent %s (%s) missing", a.Name, a.Status)
		}
	}
	for _, id := range []string{
		"core:" + tn.ws.String(), "department:" + w.sales.String(), "department:" + w.ops.String(), "skill:" + w.skill,
		"person:" + tn.owner.ID, "person:" + tn.admin.ID, "person:" + tn.manager.ID, "person:" + tn.member.ID,
		"computer:install", "store:postgres", "store:storage", "store:oe", "model:claude-sonnet-5-5",
	} {
		if seen[id] != 1 {
			t.Errorf("%s missing", id)
		}
	}
	rep := "agent:" + w.rep.ID.String()
	for _, x := range []struct{ s, t, k string }{
		{"core:" + tn.ws.String(), "department:" + w.sales.String(), graph.EdgePillar},
		{rep, "department:" + w.sales.String(), graph.EdgeMemberOf},
		{rep, "skill:" + w.skill, graph.EdgeUsesSkill},
		{rep, "model:claude-sonnet-5-5", graph.EdgeUses},
		{"person:" + tn.member.ID, "department:" + w.sales.String(), graph.EdgeMemberOf},
		{"store:postgres", "computer:install", graph.EdgeRunsOn},
	} {
		if !has(p, x.s, x.t, x.k) {
			t.Errorf("missing %s -%s-> %s", x.s, x.k, x.t)
		}
	}
	var conductor bool
	for _, n := range p.Nodes {
		if n.Kind == graph.KindAgent && n.Data["builtin_key"] == "conductor" {
			conductor = has(p, "core:"+tn.ws.String(), n.ID, graph.EdgePillar)
		}
		if n.Kind == graph.KindModel && n.Status != blueprint.StatusConfigured {
			t.Errorf("model %s on the stub is %s, want configured", n.ID, n.Status)
		}
		if n.Kind == graph.KindStore && n.ID == "store:oe" && n.Status == blueprint.StatusLive {
			t.Error("the OE fake reads Live")
		}
	}
	if !conductor {
		t.Error("no pillar edge to the Conductor")
	}
	for _, s := range p.Meta.Sources {
		if s.State != "ok" {
			t.Errorf("source %s: %v", s.Registry, *s.Error)
		}
	}
	if len(p.Meta.Problems) != 0 {
		t.Errorf("problems %+v", p.Meta.Problems)
	}
	if p.Meta.CompiledAt == nil || len(p.Meta.Containers) < 3 || p.Meta.Containers[0].ID != blueprint.CWorkspace {
		t.Fatalf("meta %+v", p.Meta.Containers)
	}
	var sum blueprint.Summary
	r := e.do(http.MethodGet, api+"/blueprint/summary", &tn.member, tn.ws, nil)
	want(t, r, 200)
	r.json(t, &sum)
	if sum.Agents != len(list) || sum.Machines != 1 || sum.Components != len(p.Nodes)-1 {
		t.Fatalf("summary %+v", sum)
	}
}

// M09-B03: the cached compile is rebuilt when an agents, skills, compute,
// brain or connections event lands, and not on other topics.
func TestCacheInvalidation(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cache")
	gs := graph.From(e.d)
	e.graph(tn, blueprint.View)
	e.graph(tn, blueprint.View) // built-ins written on the first read move the agents topic once
	base := gs.Builds(blueprint.View)
	e.graph(tn, blueprint.View)
	if gs.Builds(blueprint.View) != base {
		t.Fatal("a cached read rebuilt")
	}
	ctx := tn.ctx(tn.owner, platform.RoleOwner)
	for _, topic := range []platform.Topic{platform.TopicAgents, platform.TopicSkills, platform.TopicCompute, platform.TopicBrain, platform.TopicConnections} {
		if _, err := e.d.Activity.Record(ctx, e.pool, platform.Entry{Topic: topic, Type: "test.touch", Summary: "Touch."}); err != nil {
			t.Fatal(err)
		}
		e.graph(tn, blueprint.View)
		base++
		if got := gs.Builds(blueprint.View); got != base {
			t.Fatalf("topic %s: builds %d, want %d", topic, got, base)
		}
	}
	if _, err := e.d.Activity.Record(ctx, e.pool, platform.Entry{Topic: platform.TopicStudio, Type: "test.touch", Summary: "Touch."}); err != nil {
		t.Fatal(err)
	}
	e.graph(tn, blueprint.View)
	if gs.Builds(blueprint.View) != base {
		t.Fatal("a studio event rebuilt the blueprint")
	}
	// Recompile (manager) drops the cache entry.
	want(t, e.do(http.MethodPost, api+"/blueprint/recompile", &tn.member, tn.ws, nil), http.StatusForbidden)
	want(t, e.do(http.MethodPost, api+"/blueprint/recompile", &tn.manager, tn.ws, nil), http.StatusAccepted)
	e.graph(tn, blueprint.View)
	if gs.Builds(blueprint.View) != base+1 {
		t.Fatal("recompile did not rebuild")
	}
}

// M09-B05: one skills source: a skill made and archived through M08 is
// present, then absent, in both the skills tree and the Blueprint.
func TestSkillsSameSourceAsSkillsTree(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("same")
	slug := e.skill(tn, "Sync check", "Ops", "Checks").Slug
	inSkills := func() bool {
		for _, n := range e.graph(tn, "skills").Nodes {
			if n.Kind == graph.KindSkill && n.Data["slug"] == slug {
				return true
			}
		}
		return false
	}
	inBlueprint := func() bool {
		n, ok := nodeIDs(e.graph(tn, blueprint.View), graph.KindSkill)["skill:"+slug]
		return ok && n.Data["slug"] == slug
	}
	if !inSkills() || !inBlueprint() {
		t.Fatalf("new skill: skills %v blueprint %v", inSkills(), inBlueprint())
	}
	want(t, e.do(http.MethodPatch, api+"/skills/"+slug, &tn.admin, tn.ws, map[string]any{"status": "archived"}), http.StatusOK)
	if inSkills() || inBlueprint() {
		t.Fatalf("archived skill: skills %v blueprint %v", inSkills(), inBlueprint())
	}
}

// M09-B06: no secret, key value or last4 reaches the graph, the scope or
// the inspector.
func TestScopeHasNoSecrets(t *testing.T) {
	e := newEnv(t)
	w := e.world("secrets")
	tn := w.tn
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { rw.WriteHeader(http.StatusUnauthorized) }))
	defer srv.Close()
	connections.From(e.d).SetBase("attio", srv.URL)
	const secret = "qq-attio-SECRET-9876-zz"
	want(t, e.do(http.MethodPut, api+"/connections/attio/secrets", &tn.admin, tn.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": secret}}), http.StatusOK)
	connections.From(e.d).Wait()
	e.graph(tn, blueprint.View) // drop the pre-secret cache through the connections topic
	bodies := []string{}
	r := e.do(http.MethodGet, api+"/graph?view=blueprint", &tn.member, tn.ws, nil)
	bodies = append(bodies, string(r.body))
	if _, ok := nodeIDs(mustGraph(t, r), graph.KindConnector)["connector:attio"]; !ok {
		t.Fatal("the saved connector is not drawn")
	}
	for _, id := range []string{"", "connector:attio", "agent:" + w.rep.ID.String(), blueprint.GConnectors} {
		r := e.do(http.MethodGet, api+"/blueprint/nodes/"+url.PathEscape(firstNon(id, blueprint.CCloud)), &tn.member, tn.ws, nil)
		bodies = append(bodies, string(r.body))
		sc, err := e.s.Scope(tn.ctx(tn.member, platform.RoleMember), id)
		if err != nil {
			t.Fatal(err)
		}
		bodies = append(bodies, sc.Text())
	}
	for _, b := range bodies {
		if strings.Contains(b, "SECRET-9876") || strings.Contains(b, secret[len(secret)-4:]) || strings.Contains(strings.ToLower(b), "attio_api_key") {
			t.Fatalf("a secret leaked: %s", b)
		}
	}
}

func firstNon(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func mustGraph(t *testing.T, r resp) graph.Payload {
	t.Helper()
	want(t, r, 200)
	var p graph.Payload
	r.json(t, &p)
	return p
}

func ask(e *env, tn tenant, u *fostest.User, q string, selected *string, key string) resp {
	body := map[string]any{"question": q}
	if selected != nil {
		body["selected"] = *selected
	}
	return e.do(http.MethodPost, api+"/blueprint/ask", u, tn.ws, body, map[string]string{"Idempotency-Key": key})
}

// M09-B08: the model sees only the selected scope's context; the answer is
// stripped of markdown, stored per user, and logged once.
func TestAskGrounded(t *testing.T) {
	e := newEnv(t)
	w := e.world("ask")
	tn := w.tn
	e.rec.reply = "**Rep** runs in `Sales` and uses Cold call."
	rep := "agent:" + w.rep.ID.String()
	r := ask(e, tn, &tn.member, "What does Rep do, and is it wired?", &rep, "ask-1")
	want(t, r, http.StatusOK)
	var out blueprint.AskResult
	r.json(t, &out)
	if out.Text != "Rep runs in Sales and uses Cold call." || out.Scope != "Rep" || out.Model != "claude-sonnet-5-5" || out.AskID == uuid.Nil {
		t.Fatalf("answer %+v", out)
	}
	turn := e.rec.last()
	if turn.MaxTokens != blueprint.AskMaxTokens || len(turn.Tools) != 0 {
		t.Fatalf("turn max %d tools %d", turn.MaxTokens, len(turn.Tools))
	}
	if !strings.Contains(turn.System, "CONTEXT\nScope: Rep") || !strings.Contains(turn.System, "uses skill: ") || !strings.Contains(turn.System, "90 words") {
		t.Fatalf("system:\n%s", turn.System)
	}
	if strings.Contains(turn.System, "Planner") || strings.Contains(turn.System, "Ops") {
		t.Fatalf("context outside the scope:\n%s", turn.System)
	}
	if !strings.Contains(turn.Messages[0].Text(), "What does Rep do") {
		t.Fatalf("message %q", turn.Messages[0].Text())
	}
	if e.count(`SELECT count(*) FROM fos_blueprint_asks WHERE workspace_id = $1 AND usage_event_id IS NOT NULL`, tn.ws) != 1 ||
		e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'blueprint.ask'`, tn.ws) != 1 ||
		e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND module = 'blueprint'`, tn.ws) != 1 {
		t.Fatal("ask, activity or usage row missing")
	}
	// The same Idempotency-Key replays; no second call.
	want(t, ask(e, tn, &tn.member, "What does Rep do, and is it wired?", &rep, "ask-1"), http.StatusOK)
	if e.rec.calls.Load() != 1 {
		t.Fatalf("calls %d", e.rec.calls.Load())
	}
	// The whole system, with the deterministic stub naming the scope.
	e.rec.reply = "stub"
	r = ask(e, tn, &tn.member, "What is not wired yet?", nil, "ask-2")
	want(t, r, http.StatusOK)
	r.json(t, &out)
	if out.Scope != "the whole system" || !strings.Contains(out.Text, "the whole system") {
		t.Fatalf("whole %+v", out)
	}
	// Asks are private to the asker.
	var list struct {
		Items []blueprint.Ask `json:"items"`
	}
	r = e.do(http.MethodGet, api+"/blueprint/asks", &tn.member, tn.ws, nil)
	want(t, r, 200)
	r.json(t, &list)
	if len(list.Items) != 2 || list.Items[0].Question != "What is not wired yet?" || list.Items[1].ScopeID == nil || *list.Items[1].ScopeID != rep {
		t.Fatalf("asks %+v", list.Items)
	}
	r = e.do(http.MethodGet, api+"/blueprint/asks?limit=1", &tn.member, tn.ws, nil)
	var page struct {
		Items      []blueprint.Ask `json:"items"`
		NextCursor *string         `json:"next_cursor"`
	}
	r.json(t, &page)
	if len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("page %+v", page)
	}
	r = e.do(http.MethodGet, api+"/blueprint/asks?limit=1&cursor="+url.QueryEscape(*page.NextCursor), &tn.member, tn.ws, nil)
	r.json(t, &page)
	if len(page.Items) != 1 || page.Items[0].ScopeLabel != "Rep" {
		t.Fatalf("page 2 %+v", page)
	}
	r = e.do(http.MethodGet, api+"/blueprint/asks", &tn.manager, tn.ws, nil)
	r.json(t, &list)
	if len(list.Items) != 0 {
		t.Fatal("another member's asks are visible")
	}
	// Validation and unknown scopes.
	code, _, _ := ask(e, tn, &tn.member, "hi", nil, "ask-3").errCode(t)
	if code != "invalid_question" {
		t.Fatalf("short question %s", code)
	}
	bad := "agent:" + uuid.NewString()
	if r := ask(e, tn, &tn.member, "What is this?", &bad, "ask-4"); r.code != http.StatusNotFound {
		t.Fatalf("unknown scope %d", r.code)
	}
}

// M09-B08: no model provider answers 503 not_configured with the Set up link.
func TestAskNotConfigured(t *testing.T) {
	e := newEnv(t, noLLM)
	tn := e.tenant("nollm")
	r := ask(e, tn, &tn.member, "What is not wired yet?", nil, "nc-1")
	want(t, r, http.StatusServiceUnavailable)
	code, msg, setup := r.errCode(t)
	if code != "not_configured" || setup != "/connections#llm" || msg != "Ask needs a model key." {
		t.Fatalf("%s %s %s", code, msg, setup)
	}
}

// M09-B08: a hard budget refuses the ask with 409 before any model call.
func TestAskBudgetExceeded(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("budget")
	e.exec(`INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, hard_stop) VALUES ($1, 'kind', 'llm', 0, true)`, tn.ws)
	r := ask(e, tn, &tn.member, "What is not wired yet?", nil, "b-1")
	want(t, r, http.StatusConflict)
	if code, _, _ := r.errCode(t); code != "budget_exceeded" {
		t.Fatalf("code %s", code)
	}
	if e.rec.calls.Load() != 0 {
		t.Fatal("the model was called")
	}
}

type detail struct {
	Node struct {
		ID, Name, Kind string
		Status         *string `json:"status"`
	} `json:"node"`
	Path      []blueprint.PathStep            `json:"path"`
	Relations map[string][]blueprint.Relation `json:"relations"`
	ScopeText string                          `json:"scope_text"`
	Href      *string                         `json:"href"`
	Problems  []graph.Problem                 `json:"problems"`
}

func (e *env) detail(tn tenant, id string) (detail, int) {
	r := e.do(http.MethodGet, api+"/blueprint/nodes/"+url.PathEscape(id), &tn.member, tn.ws, nil)
	var d detail
	if r.code == 200 {
		r.json(e.t, &d)
	}
	return d, r.code
}

// M09-B09: relations grouped by edge kind; the owning page per kind.
func TestNodeDetail(t *testing.T) {
	e := newEnv(t)
	w := e.world("detail")
	tn := w.tn
	rep := "agent:" + w.rep.ID.String()
	d, code := e.detail(tn, rep)
	if code != 200 {
		t.Fatalf("code %d", code)
	}
	if d.Node.Name != "Rep" || d.Node.Status == nil || d.ScopeText == "" || len(d.Problems) != 0 {
		t.Fatalf("detail %+v", d)
	}
	if r := d.Relations[graph.EdgeMemberOf]; len(r) != 1 || r[0].Label != "Sales" || r[0].Dir != "out" {
		t.Fatalf("member_of %+v", r)
	}
	if r := d.Relations[graph.EdgeUsesSkill]; len(r) != 1 || r[0].OtherID != "skill:"+w.skill {
		t.Fatalf("uses_skill %+v", r)
	}
	if len(d.Relations[graph.EdgeUses]) == 0 {
		t.Fatal("no uses relations")
	}
	var path []string
	for _, s := range d.Path {
		path = append(path, s.Label)
	}
	if strings.Join(path, ">") != "blueprint detail>Departments>Sales>Rep" {
		t.Fatalf("path %v", path)
	}
	hrefs := map[string]string{
		rep:                              "/agents?agent=" + w.rep.ID.String(),
		"skill:" + w.skill:               "/skills/" + w.skill,
		"department:" + w.sales.String(): "/agents?dept=" + w.sales.String(),
		"person:" + tn.member.ID:         "/settings#members",
		"model:claude-sonnet-5-5":        "/settings#models",
	}
	for id, h := range hrefs {
		d, code := e.detail(tn, id)
		if code != 200 || d.Href == nil || *d.Href != h {
			t.Errorf("%s: %d %v want %s", id, code, d.Href, h)
		}
	}
	if d, code := e.detail(tn, "store:postgres"); code != 200 || d.Href != nil || len(d.Relations[graph.EdgeRunsOn]) != 1 {
		t.Fatalf("store %d %+v", code, d)
	}
	sales, _ := e.detail(tn, "department:"+w.sales.String())
	if len(sales.Relations[graph.EdgeMemberOf]) != 3 { // Rep, Closer and the seated member
		t.Fatalf("sales members %+v", sales.Relations)
	}
	if d, code := e.detail(tn, blueprint.GDepartments); code != 200 || d.Node.Kind != "group" {
		t.Fatalf("group %d %+v", code, d.Node)
	}
	if _, code := e.detail(tn, "agent:"+uuid.NewString()); code != 404 {
		t.Fatalf("unknown %d", code)
	}
}

// M09-B10: the three read tools.
func TestBlueprintToolsRead(t *testing.T) {
	e := newEnv(t)
	w := e.world("tools")
	tn := w.tn
	tc := agents.ToolCtx{Ctx: tn.ctx(tn.owner, platform.RoleOwner), WorkspaceID: tn.ws.String(), UserID: tn.owner.ID, Deps: e.d}
	run := func(name, args string) agents.ToolResult {
		tool, ok := agents.LookupTool(e.d, name)
		if !ok || tool.Class != platform.ClassRead || tool.Module != blueprint.Module {
			t.Fatalf("%s: %+v", name, tool)
		}
		res, err := tool.Run(tc, json.RawMessage(args))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return res
	}
	res := run("blueprint_scope", `{"id":"agent:`+w.rep.ID.String()+`"}`)
	if !strings.Contains(res.Summary, "Rep") || !strings.Contains(res.Data.(map[string]any)["text"].(string), "member of: Sales") {
		t.Fatalf("scope %+v", res)
	}
	if res := run("blueprint_scope", `{}`); !strings.Contains(res.Summary, "the whole system") {
		t.Fatalf("whole %+v", res)
	}
	res = run("blueprint_find", `{"q":"rep","kind":"agent"}`)
	if hits := res.Data.(map[string]any)["hits"].([]blueprint.Hit); len(hits) != 1 || hits[0].Label != "Rep" {
		t.Fatalf("find %+v", res.Data)
	}
	res = run("blueprint_problems", `{}`)
	if !strings.HasPrefix(res.Summary, "0 problems, 0 sources unavailable") {
		t.Fatalf("problems %+v", res)
	}
}

// M09-B07: migration 209 applies the §6.2 contract; asks and prefs are
// private to their user; fos_job_health is the only window on the queue.
func TestM09Migrations(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	for tbl, private := range map[string]string{"fos_blueprint_prefs": "fos_blueprint_prefs_own", "fos_blueprint_asks": "fos_blueprint_asks_private"} {
		var rls, forced bool
		if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil || !rls || !forced {
			t.Fatalf("%s rls %v forced %v %v", tbl, rls, forced, err)
		}
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND ((polname = 'fos_workspace_isolation' AND polpermissive) OR (polname = $2 AND NOT polpermissive))`, tbl, private).Scan(&n); err != nil || n != 2 {
			t.Fatalf("%s policies %d %v", tbl, n, err)
		}
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE tablename = $1 AND indexdef LIKE '%(workspace_id%'`, tbl).Scan(&n); err != nil || n == 0 {
			t.Fatalf("%s: no workspace_id-led index", tbl)
		}
	}
	var grants int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.role_table_grants WHERE table_name = 'fos_blueprint_asks' AND grantee = 'fos_app' AND privilege_type IN ('UPDATE','DELETE')`).Scan(&grants)
	if grants != 0 {
		t.Fatal("asks are not append-only for fos_app")
	}
	var exec bool
	if err := pool.QueryRow(ctx, `SELECT has_function_privilege('fos_app', 'fos_job_health(text[])', 'EXECUTE')`).Scan(&exec); err != nil || !exec {
		t.Fatalf("fos_job_health grant %v %v", exec, err)
	}
	owner := fostest.NewUser(t, pool, "m09-mig")
	ws := fostest.NewWorkspace(t, pool, owner, "m09 mig")
	for _, q := range []string{
		`INSERT INTO fos_blueprint_prefs (workspace_id, user_id, level) VALUES ($1, 'u', 4)`,
		`INSERT INTO fos_blueprint_asks (workspace_id, user_id, question, scope_label, answer, model) VALUES ($1, 'u', 'hi', 'x', 'a', 'm')`,
		`INSERT INTO fos_blueprint_asks (workspace_id, user_id, question, scope_label, answer, model) VALUES ($1, 'u', repeat('q', 601), 'x', 'a', 'm')`,
	} {
		if _, err := pool.Exec(ctx, q, ws); err == nil {
			t.Fatalf("check did not hold: %s", q)
		}
	}
}

// M09 §5.2: prefs per user, validated.
func TestPrefs(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("prefs")
	var p blueprint.Prefs
	r := e.do(http.MethodGet, api+"/blueprint/prefs", &tn.member, tn.ws, nil)
	want(t, r, 200)
	r.json(t, &p)
	if p.Level != 2 || len(p.HiddenKinds) != 0 || !p.InspectorOpen {
		t.Fatalf("defaults %+v", p)
	}
	r = e.do(http.MethodPut, api+"/blueprint/prefs", &tn.member, tn.ws, map[string]any{"level": 3, "hidden_kinds": []string{"skill", "skill", "daemon"}, "inspector_open": false})
	want(t, r, 200)
	r.json(t, &p)
	if p.Level != 3 || strings.Join(p.HiddenKinds, ",") != "daemon,skill" || p.InspectorOpen {
		t.Fatalf("put %+v", p)
	}
	r = e.do(http.MethodPut, api+"/blueprint/prefs", &tn.member, tn.ws, map[string]any{"level": 1})
	r.json(t, &p)
	if p.Level != 1 || len(p.HiddenKinds) != 2 {
		t.Fatalf("partial put %+v", p)
	}
	r = e.do(http.MethodGet, api+"/blueprint/prefs", &tn.manager, tn.ws, nil)
	r.json(t, &p)
	if p.Level != 2 {
		t.Fatal("prefs leak between users")
	}
	want(t, e.do(http.MethodPut, api+"/blueprint/prefs", &tn.member, tn.ws, map[string]any{"level": 4}), 400)
	want(t, e.do(http.MethodPut, api+"/blueprint/prefs", &tn.member, tn.ws, map[string]any{"hidden_kinds": []string{"core"}}), 400)
}

// M09-B01: only started components are registered: Build registers the
// machine and the stores whose clients started; job daemons appear only
// once a job worker registers their handlers.
func TestServicesOnlyStarted(t *testing.T) {
	e := newEnv(t)
	slugs := map[string]bool{}
	for _, s := range e.d.Services.ComponentSlugs() {
		slugs[s] = true
	}
	for _, s := range []string{"install", "postgres", "storage", "oe"} {
		if !slugs[s] {
			t.Errorf("%s not registered", s)
		}
	}
	for _, s := range []string{"redis", "cintel", "miosa", "event-hub", "job:fos-links-repair"} {
		if slugs[s] {
			t.Errorf("%s registered but never started", s)
		}
	}
	founderos.Install(e.d)
	defer founderos.Install(nil)
	var registered []string
	founderos.RegisterJobs(func(jobType string, _ func(context.Context, map[string]interface{}) (interface{}, error)) {
		registered = append(registered, jobType)
	})
	slugs = map[string]bool{}
	for _, s := range e.d.Services.ComponentSlugs() {
		slugs[s] = true
	}
	if len(registered) == 0 {
		t.Fatal("no job types")
	}
	for _, jt := range registered {
		if !slugs["job:"+jt] {
			t.Errorf("job daemon %s missing", jt)
		}
	}
	tn := e.tenant("started")
	daemons := nodeIDs(e.graph(tn, blueprint.View), graph.KindDaemon)
	n, ok := daemons["daemon:job:fos-links-repair"]
	if !ok || n.Status != blueprint.StatusConfigured {
		t.Fatalf("links daemon %+v (never run is configured)", n)
	}
}

// M09-B01: a check that does not answer in 1.5 s is error, "No answer in
// 1.5 s", and answers are reused for 30 s.
func TestServiceHealthTimeout(t *testing.T) {
	s := platform.NewServices(time.Now)
	calls := 0
	s.RegisterComponent(platform.Component{Slug: "slow", Kind: platform.ComponentStore, Label: "Slow store", Health: func(ctx context.Context) platform.ComponentHealth {
		calls++
		<-ctx.Done()
		return platform.ComponentHealth{State: platform.ComponentLive}
	}})
	s.RegisterComponent(platform.Component{Slug: "fake", Kind: platform.ComponentStore, Label: "Fake store", Health: func(context.Context) platform.ComponentHealth {
		return platform.ComponentHealth{State: platform.ComponentLive, Fake: true}
	}})
	start := time.Now()
	got := s.Components(context.Background(), false)
	if el := time.Since(start); el < 1400*time.Millisecond || el > 3*time.Second {
		t.Fatalf("took %v", el)
	}
	byslug := map[string]platform.ComponentStatus{}
	for _, c := range got {
		byslug[c.Slug] = c
	}
	if c := byslug["slow"]; c.State != platform.ComponentError || c.Reason != "No answer in 1.5 s." {
		t.Fatalf("slow %+v", c)
	}
	if c := byslug["fake"]; c.State != platform.ComponentConfigured {
		t.Fatalf("a fake read %s", c.State)
	}
	s.Components(context.Background(), false)
	if calls != 1 {
		t.Fatalf("not cached: %d calls", calls)
	}
}
