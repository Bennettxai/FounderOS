package skills_test

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// M08-B09 and B10: the view=skills builder, the view=knowledge
// contributor, and observed reads.

type gpayload struct {
	Nodes []graph.Node   `json:"nodes"`
	Edges []graph.Edge   `json:"edges"`
	Meta  map[string]any `json:"meta"`
	byID  map[string]int
}

func (e *env) graph(tn tenant, view string) gpayload {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/graph?view="+view, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var p gpayload
	r.json(e.t, &p)
	if err := graph.Validate(graph.Payload{Nodes: p.Nodes, Edges: p.Edges}); err != nil {
		e.t.Fatalf("validation: %v", err)
	}
	p.byID = map[string]int{}
	for i, n := range p.Nodes {
		p.byID[n.ID] = i
	}
	return p
}

func (p gpayload) node(id string) (graph.Node, bool) {
	i, ok := p.byID[id]
	if !ok {
		return graph.Node{}, false
	}
	return p.Nodes[i], true
}

func (p gpayload) has(src, dst, kind string) bool {
	for _, e := range p.Edges {
		if e.Source == src && e.Target == dst && e.Kind == kind {
			return true
		}
	}
	return false
}

func (p gpayload) ids(kind string) []string {
	var out []string
	for _, n := range p.Nodes {
		if n.Kind == kind {
			out = append(out, n.ID)
		}
	}
	sort.Strings(out)
	return out
}

func agentID(id uuid.UUID) string { return "agent:" + id.String() }
func skillID(slug, sector string) string {
	return "skill:" + slug + "@" + sector
}

func TestSkillsViewShape(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("shape")
	sales := e.dept(tn, "Sales", 1)
	e.dept(tn, "Empty", 2)
	rep := e.agent(tn, "Rep", &sales)
	e.create(tn, "pitch", "Pitch the offer.", "Sales", "Calls")
	e.create(tn, "lonely", "Nobody uses this.", "Ops", "Admin")
	e.create(tn, "old", "Archived.", "Ops", "Admin")
	e.link(tn, "pitch", rep.ID, "")
	want(t, e.do(http.MethodPatch, api+"/skills/old", &tn.admin, tn.ws, map[string]any{"status": "archived"}), http.StatusOK)
	p := e.graph(tn, "skills")
	core, ok := p.node("core")
	if !ok || core.Kind != "core" || *core.Ring != 0 {
		t.Fatalf("core %+v", core)
	}
	did := "department:" + sales.String()
	if d, ok := p.node(did); !ok || *d.Ring != 1 || !p.has("core", did, "pillar") {
		t.Fatalf("department %+v", d)
	}
	a, ok := p.node(agentID(rep.ID))
	if !ok || *a.Ring != 1 || a.ParentID == nil || *a.ParentID != did || !p.has(agentID(rep.ID), did, "member_of") {
		t.Fatalf("agent %+v", a)
	}
	if sl, _ := a.Data["skills"].([]any); len(sl) != 1 || sl[0] != "pitch" {
		t.Fatalf("agent skills %v", a.Data["skills"])
	}
	sk, ok := p.node(skillID("pitch", sales.String()))
	if !ok || *sk.Ring != 2 || sk.Status != "draft" || sk.Data["group"] != "Sales/Calls" || len(sk.Data["version"].(string)) != 12 || !p.has(agentID(rep.ID), sk.ID, "uses_skill") {
		t.Fatalf("skill %+v", sk)
	}
	if daily, _ := sk.Data["runs_daily"].([]any); len(daily) != 30 {
		t.Fatalf("runs_daily %v", sk.Data["runs_daily"])
	}
	if _, ok := p.node(skillID("lonely", "unassigned")); !ok {
		t.Fatalf("unused skill not in Unassigned: %v", p.ids("skill"))
	}
	for _, id := range p.ids("skill") {
		if strings.HasPrefix(id, "skill:old@") {
			t.Fatal("an archived skill is drawn")
		}
	}
	for _, n := range p.Nodes {
		if n.Kind == "tool" {
			t.Fatal("tools are drawn in the skills view")
		}
	}
	// The Conductor (no department) sits in Support.
	support := 0
	for _, n := range p.Nodes {
		if n.Kind == "agent" && n.Data["sector"] == "support" {
			support++
		}
	}
	if support == 0 {
		t.Fatal("no Support sector")
	}
	meta := p.Meta
	stats := meta["stats"].(map[string]any)
	if stats["skills"].(float64) != 2 || stats["linked"].(float64) != 1 || stats["unused"].(float64) != 1 || stats["drafts"].(float64) != 2 {
		t.Fatalf("stats %v", stats)
	}
	if empty, _ := meta["empty_departments"].([]any); len(empty) != 1 {
		t.Fatalf("empty departments %v", meta["empty_departments"])
	}
	// A link invalidates the cached view.
	e.link(tn, "lonely", rep.ID, "")
	p = e.graph(tn, "skills")
	if _, ok := p.node(skillID("lonely", sales.String())); !ok {
		t.Fatal("the view didn't refresh after a link")
	}
}

func TestSkillDepthByDependency(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("depth")
	sales := e.dept(tn, "Sales", 1)
	rep := e.agent(tn, "Rep", &sales)
	for _, n := range []string{"close", "pitch", "research", "sources", "deep-one"} {
		e.create(tn, n, n+".", "Sales", "Calls")
	}
	// close -> pitch -> research -> sources -> deep-one; close is linked
	want(t, e.dep(tn, "close", "pitch"), http.StatusCreated)
	want(t, e.dep(tn, "pitch", "research"), http.StatusCreated)
	want(t, e.dep(tn, "research", "sources"), http.StatusCreated)
	want(t, e.dep(tn, "sources", "deep-one"), http.StatusCreated)
	e.link(tn, "close", rep.ID, "")
	p := e.graph(tn, "skills")
	sec := sales.String()
	for slug, wantDepth := range map[string]int{"close": 0, "pitch": 1, "research": 2, "sources": 3, "deep-one": 4} {
		n, ok := p.node(skillID(slug, sec))
		if !ok {
			t.Fatalf("%s not drawn in Sales", slug)
		}
		ringWant := 2 + min(wantDepth, 2)
		if int(n.Data["depth"].(float64)) != wantDepth || *n.Ring != ringWant {
			t.Fatalf("%s depth %v ring %d, want %d ring %d", slug, n.Data["depth"], *n.Ring, wantDepth, ringWant)
		}
	}
	if !p.has(skillID("close", sec), skillID("pitch", sec), "depends_on") || !p.has(skillID("sources", sec), skillID("deep-one", sec), "depends_on") {
		t.Fatal("no depends_on edges")
	}
	// The smallest depth wins: linking research directly makes it depth 0.
	e.link(tn, "research", rep.ID, "")
	p = e.graph(tn, "skills")
	if n, _ := p.node(skillID("research", sec)); int(n.Data["depth"].(float64)) != 0 {
		t.Fatalf("research depth %v", n.Data["depth"])
	}
	if n, _ := p.node(skillID("sources", sec)); int(n.Data["depth"].(float64)) != 1 {
		t.Fatalf("sources depth %v", n.Data["depth"])
	}
	// Nothing reached by a sector sits in Unassigned, rooted at depth 0.
	if len(p.ids("skill")) != 5 {
		t.Fatalf("skills %v", p.ids("skill"))
	}
}

func TestSkillDedupePerSector(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dedupe")
	sales, ops := e.dept(tn, "Sales", 1), e.dept(tn, "Ops", 2)
	r1, r2, o1 := e.agent(tn, "Rep One", &sales), e.agent(tn, "Rep Two", &sales), e.agent(tn, "Operator", &ops)
	e.create(tn, "shared", "Shared.", "M", "V")
	for _, a := range []uuid.UUID{r1.ID, r2.ID, o1.ID} {
		e.link(tn, "shared", a, "")
	}
	p := e.graph(tn, "skills")
	var copies []string
	for _, id := range p.ids("skill") {
		if strings.HasPrefix(id, "skill:shared@") {
			copies = append(copies, id)
		}
	}
	if len(copies) != 2 {
		t.Fatalf("copies %v, want one per sector", copies)
	}
	n, _ := p.node(skillID("shared", sales.String()))
	ub, _ := n.Data["used_by"].([]any)
	if len(ub) != 2 || !p.has(agentID(r1.ID), n.ID, "uses_skill") || !p.has(agentID(r2.ID), n.ID, "uses_skill") || p.has(agentID(o1.ID), n.ID, "uses_skill") {
		t.Fatalf("sales copy %+v", n.Data)
	}
}

func (e *env) oeWS(tn tenant) string {
	e.t.Helper()
	_, ws, err := links.From(e.d).OE(tn.ctx())
	if err != nil {
		e.t.Fatal(err)
	}
	return ws
}

func TestKnowledgeViewHasSkillRing(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("kring")
	ws := e.oeWS(tn)
	e.fake.Seed(ws, "Q3 numbers", "Revenue and burn.", "finance")
	e.fake.Seed(ws, "Pitch deck", "The deck.", "sales")
	sales := e.dept(tn, "Sales", 1)
	rep := e.agent(tn, "Rep", &sales)
	e.create(tn, "weekly", "Weekly update.", "Fundraising", "Updates")
	sk := e.get(tn, "weekly")
	want(t, e.putBody(tn, "weekly", skillDoc("weekly", "Weekly update.", "reads: [finance, no-such-folder]"), sk.CurrentSHA), http.StatusOK)
	e.link(tn, "weekly", rep.ID, "")
	e.create(tn, "unlinked", "Not drawn in knowledge.", "Ops", "Admin")
	p := e.graph(tn, "knowledge")
	id := skillID("weekly", sales.String())
	n, ok := p.node(id)
	if !ok || n.Kind != "skill" || *n.Ring != 3 || n.ParentID == nil || *n.ParentID != "department:"+sales.String() || n.Data["group"] != "Fundraising/Updates" {
		t.Fatalf("skill ring node %+v (%v)", n, p.ids("skill"))
	}
	if !p.has(agentID(rep.ID), id, "uses_skill") || !p.has(id, "kf:finance", "reads") || p.has(id, "kf:sales", "reads") {
		t.Fatal("edges")
	}
	if a, _ := p.node(agentID(rep.ID)); a.Data["skills"] == nil || len(a.Data["skills"].([]any)) != 1 {
		t.Fatalf("agent card skills %v", a.Data["skills"])
	}
	for _, x := range p.ids("skill") {
		if strings.HasPrefix(x, "skill:unlinked@") {
			t.Fatal("an unlinked skill is in the knowledge ring")
		}
	}
	// The skill page lists the unknown reads slug.
	got := e.get(tn, "weekly")
	if len(got.Reads) != 2 || got.Reads[0].Known == nil || !*got.Reads[0].Known || *got.Reads[1].Known {
		t.Fatalf("reads %+v", got.Reads)
	}
	found := false
	for _, w := range got.Warnings {
		found = found || strings.Contains(w, "no-such-folder")
	}
	if !found {
		t.Fatalf("warnings %v", got.Warnings)
	}
}

func TestObservedReadsTop5Over30Days(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("observed")
	ws := e.oeWS(tn)
	folders := []string{"f1", "f2", "f3", "f4", "f5", "f6", "f7"}
	for _, f := range folders {
		e.fake.Seed(ws, "Doc in "+f, "text", f)
	}
	sales := e.dept(tn, "Sales", 1)
	rep := e.agent(tn, "Rep", &sales)
	sk := e.create(tn, "researcher", "Research.", "Sales", "Research")
	e.link(tn, "researcher", rep.ID, "")
	// Runs with brain_search and brain_read steps: f1 x6, f2 x5, f3 x4, f4 x3,
	// f5 x2, f6 x1; f7 only in a run older than 30 days.
	mkRun := func(at time.Time, nodes ...string) uuid.UUID {
		var run uuid.UUID
		if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status, ok) VALUES ($1, $2, 'manual', 'done', true) RETURNING id`, tn.ws, rep.ID).Scan(&run); err != nil {
			t.Fatal(err)
		}
		var results []map[string]any
		for _, n := range nodes {
			results = append(results, map[string]any{"uri": "optimal://" + ws + "/" + n + "/signals/sig_1", "title": n})
		}
		res, _ := json.Marshal(map[string]any{"query": "q", "results": results})
		e.exec(`INSERT INTO fos_run_steps (workspace_id, run_id, seq, kind, tool_name, status, result) VALUES ($1, $2, 1, 'tool', 'brain_search', 'ok', $3)`, tn.ws, run, res)
		e.exec(`INSERT INTO fos_run_steps (workspace_id, run_id, seq, kind, tool_name, status, args) VALUES ($1, $2, 2, 'tool', 'brain_read', 'ok', $3)`, tn.ws, run,
			`{"uri":"optimal://`+ws+`/`+nodes[0]+`/signals/sig_2"}`)
		e.exec(`INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id, at) VALUES ($1, $2, $3, $4, $5, $6)`, tn.ws, sk.ID, sk.CurrentSHA, rep.ID, run, at)
		return run
	}
	now := e.now
	counts := map[string]int{"f1": 6, "f2": 5, "f3": 4, "f4": 3, "f5": 2, "f6": 1}
	for f, n := range counts {
		for i := 0; i < n; i++ {
			mkRun(now.Add(-time.Duration(i+1)*time.Hour), f)
		}
	}
	mkRun(now.Add(-31*24*time.Hour), "f7")
	mkRun(now.Add(-31*24*time.Hour), "f7")
	mkRun(now.Add(-31*24*time.Hour), "f7")
	// A run still going isn't read yet.
	var live uuid.UUID
	_ = e.pool.QueryRow(context.Background(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) VALUES ($1, $2, 'manual', 'running') RETURNING id`, tn.ws, rep.ID).Scan(&live)
	e.exec(`INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id, at) VALUES ($1, $2, $3, $4, $5, $6)`, tn.ws, sk.ID, sk.CurrentSHA, rep.ID, live, now)

	e.s.RefreshReadNodes(platform.WithScope(context.Background(), platform.Scope{WorkspaceID: tn.ws, Actor: platform.ActorSystem, ActorID: "test"}))
	if e.count(`SELECT count(*) FROM fos_skill_runs WHERE run_id = $1 AND read_nodes IS NULL`, live) != 1 {
		t.Fatal("a running run's reads were filled")
	}
	// f7's runs are outside the window, so the sweep skips them.
	if e.count(`SELECT count(*) FROM fos_skill_runs WHERE skill_id = $1 AND read_nodes IS NOT NULL`, sk.ID) != 21 {
		t.Fatalf("filled %d runs", e.count(`SELECT count(*) FROM fos_skill_runs WHERE skill_id = $1 AND read_nodes IS NOT NULL`, sk.ID))
	}
	p := e.graph(tn, "knowledge")
	id := skillID("researcher", sales.String())
	var got []string
	for _, ed := range p.Edges {
		if ed.Source == id && ed.Kind == "reads" {
			got = append(got, strings.TrimPrefix(ed.Target, "kf:"))
		}
	}
	sort.Strings(got)
	if strings.Join(got, ",") != "f1,f2,f3,f4,f5" {
		t.Fatalf("observed reads %v, want the top 5 over 30 days", got)
	}
	if skills.FolderOfURI("optimal://ws/f9/signals/x") != "f9" || skills.FolderOfURI("https://x/y") != "" {
		t.Fatal("FolderOfURI")
	}
}
