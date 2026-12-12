package brain_test

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// orgFixture is a small org: Sales (a lead, a worker, a person), Finance
// (one worker), Empty (no one), and one support agent with no department
// (plus the modules' built-in agents, also on the support ring).
type orgFixture struct {
	sales, finance, empty      uuid.UUID
	lead, worker, fin, support uuid.UUID
	person                     fostest.User
}

func (e *env) dept(tn tenant, name string, pos int) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_departments (workspace_id, name, slug, tagline, colour_token, position)
		VALUES ($1, $2, $3, $4, 'chart-1', $5) RETURNING id`, tn.ws, name, strings.ToLower(name)+"-"+uuid.NewString()[:6], name+" team", pos).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) agentRow(tn tenant, name string, dept *uuid.UUID, tier string, reports *uuid.UUID, tools ...string) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	slug := strings.ToLower(strings.ReplaceAll(name, " ", "-")) + "-" + uuid.NewString()[:6]
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agents (workspace_id, slug, name, role, department_id, tier, reports_to, charter, instructions)
		VALUES ($1, $2, $3, 'Role', $4, $5, $6, 'Charter of '||$3, 'Do the work.') RETURNING id`, tn.ws, slug, name, dept, tier, reports).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	for _, t := range tools {
		e.exec(`INSERT INTO fos_agent_tools (workspace_id, agent_id, tool_name) VALUES ($1, $2, $3)`, tn.ws, id, t)
	}
	return id
}

// liveAgents is how many agents the tree should draw: every agent in the
// registry that isn't archived (the built-ins of every module plus what the
// test made), so a module adding a built-in agent doesn't break the count.
func (e *env) liveAgents(tn tenant) int {
	e.t.Helper()
	return e.count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND state <> 'archived'`, tn.ws)
}

func (e *env) org(tn tenant) orgFixture {
	e.t.Helper()
	var o orgFixture
	o.sales = e.dept(tn, "Sales", 0)
	o.finance = e.dept(tn, "Finance", 1)
	o.empty = e.dept(tn, "Empty", 2)
	o.lead = e.agentRow(tn, "Sales Lead", &o.sales, "lead", nil, "brain_search", "brain_read")
	o.worker = e.agentRow(tn, "Prospector", &o.sales, "worker", &o.lead, "brain_search", "no_such_tool")
	o.fin = e.agentRow(tn, "Bookkeeper", &o.finance, "worker", nil, "brain_search")
	o.support = e.agentRow(tn, "Conductor", nil, "lead", nil, "brain_ask")
	o.person = fostest.NewUser(e.t, e.pool, "Dana Seller")
	// A department person is a workspace member; fos_app sees only members' names (W01-SEC-03d).
	fostest.AddMember(e.t, e.pool, tn.ws, o.person, "member")
	e.exec(`INSERT INTO fos_department_people (workspace_id, department_id, user_id, title) VALUES ($1, $2, $3, 'Head of sales')`, tn.ws, o.sales, o.person.ID)
	return o
}

func (p payload) node(id string) (n struct {
	ID       string         `json:"id"`
	Kind     string         `json:"kind"`
	Label    string         `json:"label"`
	ParentID *string        `json:"parent_id"`
	Ring     *int           `json:"ring"`
	Status   string         `json:"status"`
	Data     map[string]any `json:"data"`
}, ok bool) {
	for _, x := range p.Nodes {
		if x.ID == id {
			return x, true
		}
	}
	return n, false
}

func (p payload) hasEdge(src, dst, kind string) bool {
	for _, e := range p.Edges {
		if e.Source == src && e.Target == dst && e.Kind == kind {
			return true
		}
	}
	return false
}

// M07-B04: the knowledge view's shape on a fixture (§6.3).
func TestKnowledgeViewShape(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("shape")
	o := e.org(tn)
	ws := e.oeWS(tn)
	a := e.fake.Seed(ws, "Pricing policy", "The growth retainer costs 5000 a month.", "sales")
	b := e.fake.Seed(ws, "Onboarding checklist", "Kickoff call, shared drive, the pricing policy.", "sales")
	c := e.fake.Seed(ws, "Invoice rules", "Invoices go out on the first.", "finance")
	e.fake.AddEdge(ws, a, b, "shared_entity", "pricing")
	e.fake.AddEdge(ws, b, c, "cross_ref", "")
	p := e.graph(tn)

	if p.Meta.View != "knowledge" || p.Meta.ContentKey == "" || p.Meta.OE.State != brain.StateLive {
		t.Fatalf("meta %+v", p.Meta)
	}
	core, ok := p.node("core")
	if !ok || core.Kind != "core" || core.Label != "Brain" || core.Ring == nil || *core.Ring != 0 {
		t.Fatalf("core %+v", core)
	}
	sales := "department:" + o.sales.String()
	fin := "department:" + o.finance.String()
	for _, id := range []string{sales, fin} {
		d, ok := p.node(id)
		if !ok || d.Kind != "department" || *d.Ring != 1 {
			t.Fatalf("department %s %+v", id, d)
		}
		if !p.hasEdge("core", id, "pillar") {
			t.Fatalf("no pillar edge to %s", id)
		}
	}
	if _, drawn := p.node("department:" + o.empty.String()); drawn {
		t.Fatal("a department with no workers was drawn")
	}
	if len(p.Meta.Empty) != 1 || p.Meta.Empty[0]["label"] != "Empty" {
		t.Fatalf("empty departments %v", p.Meta.Empty)
	}
	d, _ := p.node(sales)
	if d.Data["lead_agent_id"] != "agent:"+o.lead.String() || d.Data["colour_token"] != "chart-1" || d.Data["tagline"] != "Sales team" {
		t.Fatalf("sales data %v", d.Data)
	}
	lead, _ := p.node("agent:" + o.lead.String())
	if lead.Kind != "agent" || *lead.Ring != 2 || lead.ParentID == nil || *lead.ParentID != sales || lead.Data["lead"] != true || lead.Data["tier"] != "lead" {
		t.Fatalf("lead %+v", lead)
	}
	for _, k := range []string{"charter", "instructions", "model", "tools", "skills", "reports_to", "computer_id", "last_run_at"} {
		if _, ok := lead.Data[k]; !ok {
			t.Fatalf("agent card field %s missing: %v", k, lead.Data)
		}
	}
	if !p.hasEdge("agent:"+o.worker.String(), "agent:"+o.lead.String(), "reports_to") {
		t.Fatal("no reports_to edge")
	}
	if !p.hasEdge("agent:"+o.worker.String(), sales, "member_of") {
		t.Fatal("no member_of edge")
	}
	person := "person:" + o.person.ID + "@" + o.sales.String()
	pn, ok := p.node(person)
	if !ok || pn.Kind != "person" || *pn.Ring != 2 || pn.Label != "Dana Seller" || pn.Data["title"] != "Head of sales" {
		t.Fatalf("person %+v", pn)
	}
	tool := "tool:brain_search@" + o.sales.String()
	tl, ok := p.node(tool)
	if !ok || tl.Kind != "tool" || *tl.Ring != 4 || tl.Data["module"] != "brain" || tl.Status != "idle" {
		t.Fatalf("tool %+v", tl)
	}
	if used, _ := tl.Data["used_by"].([]any); len(used) != 2 {
		t.Fatalf("brain_search used_by %v", tl.Data["used_by"])
	}
	if !p.hasEdge("agent:"+o.lead.String(), tool, "uses_tool") {
		t.Fatal("no uses_tool edge")
	}
	if _, ok := p.node("tool:no_such_tool@" + o.sales.String()); ok {
		t.Fatal("a grant for an unregistered tool was drawn")
	}
	// The core: folders by node, pages with their card fields, links.
	if got := len(p.kinds("knowledge_page")); got != 3 {
		t.Fatalf("pages %d", got)
	}
	pg, ok := p.node("kp:" + a)
	if !ok || pg.ParentID == nil || *pg.ParentID != "kf:sales" || pg.Data["uri"] == "" || pg.Data["title"] != "Pricing policy" {
		t.Fatalf("page %+v", pg)
	}
	for _, k := range []string{"abstract", "modified_at", "genre", "links", "words"} {
		if _, ok := pg.Data[k]; !ok {
			t.Fatalf("note card field %s missing", k)
		}
	}
	if !p.hasEdge("kp:"+a, "kf:sales", "member_of") || !p.hasEdge("kp:"+a, "kp:"+b, "related") || !p.hasEdge("kp:"+b, "kp:"+c, "cites") {
		t.Fatalf("knowledge edges %v", p.Edges)
	}
	if p.Meta.Counts["agent"] != e.liveAgents(tn) || p.Meta.Counts["department"] != 2 || p.Meta.Stats["signals"] == nil || *p.Meta.Stats["signals"] != 3 {
		t.Fatalf("counts %v stats %v", p.Meta.Counts, p.Meta.Stats)
	}
	// A refetch with nothing changed keeps the content key.
	if again := e.graph(tn); again.Meta.ContentKey != p.Meta.ContentKey {
		t.Fatal("content key changed without a change")
	}
}

// M07-B04: at most 120 pages, by degree, then word count, then id; every
// folder kept.
func TestDistilCap120(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("distil")
	ws := e.oeWS(tn)
	var ids []string
	for i := 0; i < 150; i++ {
		node := "inbox"
		if i%10 == 0 {
			node = fmt.Sprintf("folder%d", i/10)
		}
		ids = append(ids, e.fake.Seed(ws, fmt.Sprintf("Page %03d", i), "short", node))
	}
	// The last 10 pages are the best linked.
	hub := ids[149]
	for _, id := range ids[140:149] {
		e.fake.AddEdge(ws, hub, id, "shared_entity", "topic")
	}
	p := e.graph(tn)
	pages := p.kinds("knowledge_page")
	if len(pages) != brain.DistilPages {
		t.Fatalf("pages %d, want %d", len(pages), brain.DistilPages)
	}
	have := map[string]bool{}
	for _, id := range pages {
		have[id] = true
	}
	for _, id := range ids[140:150] {
		if !have["kp:"+id] {
			t.Fatalf("well-linked page %s was dropped", id)
		}
	}
	if got := len(p.kinds("knowledge_folder")); got < 16 {
		t.Fatalf("folders %d, want every one of the 16 kept", got)
	}
	// Ties fall back to id: with equal degree and words, the lowest ids stay.
	var kept []string
	for _, id := range ids[:140] {
		if have["kp:"+id] {
			kept = append(kept, id)
		}
	}
	sorted := append([]string(nil), kept...)
	sort.Strings(sorted)
	if len(kept) != 110 || strings.Join(kept, ",") != strings.Join(sorted, ",") || kept[0] != ids[0] {
		t.Fatalf("tie-break kept %d pages", len(kept))
	}
}

// M07-B04: the OE caps (5,000 contexts, 20,000 edges, 200 entities) are
// flagged in caps_hit.
func TestCapsFlagged(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("caps")
	ws := e.oeWS(tn)
	p := e.graph(tn)
	if p.Meta.CapsHit["contexts"] || p.Meta.CapsHit["edges"] || p.Meta.CapsHit["entities"] {
		t.Fatalf("caps on an empty brain %v", p.Meta.CapsHit)
	}
	var ids []string
	for i := 0; i < brain.CapContexts+1; i++ {
		ids = append(ids, e.fake.Seed(ws, fmt.Sprintf("Bulk %05d", i), "bulk", "inbox"))
	}
	for i := 0; i < brain.CapEdges+1; i++ {
		e.fake.AddEdge(ws, ids[i%len(ids)], ids[(i*7+1)%len(ids)], "shared_entity", fmt.Sprintf("entity-%d", i%(brain.CapEntities+1)))
	}
	e.advance(brain.ViewTTL + time.Second)
	p = e.graph(tn)
	if !p.Meta.CapsHit["contexts"] || !p.Meta.CapsHit["edges"] || !p.Meta.CapsHit["entities"] {
		t.Fatalf("caps %v, want all three flagged", p.Meta.CapsHit)
	}
	if got := len(p.kinds("knowledge_page")); got != brain.DistilPages {
		t.Fatalf("pages %d", got)
	}
}

// M07-B04: agents with no department sit on the support ring.
func TestSupportRingAgents(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("support")
	o := e.org(tn)
	gone := e.dept(tn, "Gone", 9)
	orphan := e.agentRow(tn, "Orphan", &gone, "worker", nil)
	e.exec(`DELETE FROM fos_departments WHERE id = $1`, gone)
	archived := e.agentRow(tn, "Retired", nil, "worker", nil)
	e.exec(`UPDATE fos_agents SET state = 'archived' WHERE id = $1`, archived)
	p := e.graph(tn)
	for _, id := range []uuid.UUID{o.support, orphan} {
		n, ok := p.node("agent:" + id.String())
		if !ok || n.Ring == nil || *n.Ring != 0 || n.ParentID != nil || n.Data["support"] != true {
			t.Fatalf("support agent %s %+v", id, n)
		}
		if p.hasEdge("agent:"+id.String(), "core", "member_of") {
			t.Fatal("support agents have no member_of edge")
		}
	}
	if _, ok := p.node("agent:" + archived.String()); ok {
		t.Fatal("an archived agent was drawn")
	}
	// The support agent's tool isn't drawn (no department to hold its copy).
	for _, id := range p.kinds("tool") {
		if strings.HasPrefix(id, "tool:brain_ask@") {
			t.Fatalf("support agent tool drawn: %s", id)
		}
	}
}

// M07-B04: the org rings draw even when OE is down (and when it isn't set
// up); the core carries the state and the real error.
func TestOrgRingsWhenOEDown(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("down")
	o := e.org(tn)
	_ = e.oeWS(tn)
	e.fake.Set(fakes.ScenarioError)
	p := e.graph(tn)
	if p.Meta.OE.State != brain.StateDown || p.Meta.OE.Error == nil || *p.Meta.OE.Error == "" {
		t.Fatalf("oe meta %+v", p.Meta.OE)
	}
	core, _ := p.node("core")
	if core.Status != brain.StateDown {
		t.Fatalf("core status %s", core.Status)
	}
	if _, ok := p.node("department:" + o.sales.String()); !ok || len(p.kinds("agent")) != e.liveAgents(tn) {
		t.Fatalf("org rings missing while OE is down: %v", p.Meta.Counts)
	}
	if len(p.kinds("knowledge_page")) != 0 || len(p.kinds("knowledge_folder")) != 0 {
		t.Fatal("knowledge drawn while OE is down with no snapshot")
	}
	for k, v := range p.Meta.Stats {
		if v != nil {
			t.Fatalf("stat %s = %d while down, want null", k, *v)
		}
	}

	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("none")
	o2 := e2.org(tn2)
	p = e2.graph(tn2)
	if p.Meta.OE.State != brain.StateNone {
		t.Fatalf("state %s", p.Meta.OE.State)
	}
	if _, ok := p.node("department:" + o2.finance.String()); !ok {
		t.Fatal("org rings missing while OE is not set up")
	}
}

// M07-B04: a tool shared by two departments is drawn once per department
// (tool:<name>@<dept>), so lines stay local.
func TestToolCopiesPerDepartment(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("toolcopies")
	o := e.org(tn)
	p := e.graph(tn)
	a, b := "tool:brain_search@"+o.sales.String(), "tool:brain_search@"+o.finance.String()
	if _, ok := p.node(a); !ok {
		t.Fatal("sales copy missing")
	}
	if _, ok := p.node(b); !ok {
		t.Fatal("finance copy missing")
	}
	if !p.hasEdge("agent:"+o.fin.String(), b, "uses_tool") || p.hasEdge("agent:"+o.fin.String(), a, "uses_tool") {
		t.Fatal("finance's agent should use only finance's copy")
	}
	n := 0
	for _, id := range p.kinds("tool") {
		if strings.HasPrefix(id, "tool:brain_search@") {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("%d copies of brain_search, want 2", n)
	}
}

// §9.2: GET /graph?view=knowledge p95 <= 150 ms on a cache hit, <= 2 s cold
// with the fake OE, at about 110 org and 120 knowledge nodes.
func TestGraphLatencyBudget(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("latency")
	var depts []uuid.UUID
	for i := 0; i < 6; i++ {
		depts = append(depts, e.dept(tn, fmt.Sprintf("Dept%d", i), i))
	}
	for i := 0; i < 30; i++ {
		d := depts[i%6]
		e.agentRow(tn, fmt.Sprintf("Agent %d", i), &d, "worker", nil, "brain_search", "brain_read", "settings_get_profile")
	}
	ws := e.oeWS(tn)
	var ids []string
	for i := 0; i < 140; i++ {
		ids = append(ids, e.fake.Seed(ws, fmt.Sprintf("Note %d", i), "a note about the business", fmt.Sprintf("n%d", i%8)))
	}
	for i := 0; i < 200; i++ {
		e.fake.AddEdge(ws, ids[i%140], ids[(i*13+5)%140], "shared_entity", "e")
	}
	start := time.Now()
	p := e.graph(tn)
	cold := time.Since(start)
	if cold > 2*time.Second {
		t.Fatalf("cold build %v, budget 2 s", cold)
	}
	var lat []time.Duration
	for i := 0; i < 60; i++ {
		s := time.Now()
		r := e.do(http.MethodGet, api+"/graph?view=knowledge", &tn.member, tn.ws, nil)
		lat = append(lat, time.Since(s))
		want(t, r, http.StatusOK)
	}
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	p95 := lat[len(lat)*95/100]
	t.Logf("GET /graph?view=knowledge: %d nodes, cold %v, cache-hit p95 %v", len(p.Nodes), cold, p95)
	if p95 > 150*time.Millisecond {
		t.Fatalf("cache-hit p95 %v, budget 150 ms", p95)
	}
}

// The knowledge view reads the real local engine: a note ingested through
// the API shows up as a page in the core.
func TestKnowledgeAgainstLiveOE(t *testing.T) {
	e := newEnv(t, liveOE(t))
	tn := e.tenant("live graph")
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "M07 live note", "text": "The M07 live test note about pricing the growth retainer."})
	want(t, r, http.StatusCreated)
	p := e.graph(tn)
	found := false
	for _, n := range p.Nodes {
		if n.Kind == "knowledge_page" && n.Data["title"] == "M07 live note" {
			found = true
		}
	}
	if !found || p.Meta.OE.State != brain.StateLive {
		t.Fatalf("live page missing (state %s, %d nodes)", p.Meta.OE.State, len(p.Nodes))
	}
}
