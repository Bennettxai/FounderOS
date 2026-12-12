package brain_test

import (
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
)

func num(v any) int {
	f, _ := v.(float64)
	return int(f)
}

// W06-16: view=brain applies the rest caps server-side: 6 agents per
// department (the lead first, the true count in data.agents), 4 skills per
// agent, 24 canopy files per mapped department, and at most 96 core dots.
func TestBrainViewCaps(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("caps")
	sales := e.dept(tn, "Sales", 0)
	lead := e.agentRow(tn, "Zed Lead", &sales, "lead", nil)
	var workers []uuid.UUID
	for i := 0; i < 7; i++ {
		workers = append(workers, e.agentRow(tn, fmt.Sprintf("Worker %d", i), &sales, "worker", nil))
	}
	for i := 0; i < 6; i++ {
		e.link(tn, lead, e.skill(tn, fmt.Sprintf("caps-%d", i)))
	}
	ws := e.oeWS(tn)
	for i := 0; i < 30; i++ {
		e.fake.Seed(ws, "Sales note "+itoa(i), "A sales note.", "sales")
	}
	for i := 0; i < 120; i++ {
		e.fake.Seed(ws, "Inbox note "+itoa(i), "An inbox note.", "inbox")
	}

	p, m := e.view(tn, "brain")
	did := "department:" + sales.String()
	agents := p.childrenOf(did, "agent")
	sort.Strings(agents)
	wantAgents := []string{"agent:" + lead.String()}
	for _, w := range workers[:5] {
		wantAgents = append(wantAgents, "agent:"+w.String())
	}
	sort.Strings(wantAgents)
	if strings.Join(agents, ",") != strings.Join(wantAgents, ",") {
		t.Fatalf("agents %v, want the lead and Worker 0 to 4 %v", agents, wantAgents)
	}
	dn, _ := p.node(did)
	if num(dn.Data["agents"]) != 8 || num(dn.Data["agents_shown"]) != 6 || dn.Data["lead_agent_id"] != "agent:"+lead.String() {
		t.Fatalf("department data %v", dn.Data)
	}
	skills := p.childrenOf(did, "skill")
	sort.Strings(skills)
	if len(skills) != 4 || skills[0] != "skill:caps-0@"+sales.String() || skills[3] != "skill:caps-3@"+sales.String() {
		t.Fatalf("skills %v, want caps-0 to caps-3", skills)
	}
	for _, ed := range p.Edges {
		if strings.Contains(ed.Target, "caps-4") || strings.Contains(ed.Target, "caps-5") || strings.Contains(ed.Source, "caps-4") {
			t.Fatalf("an edge to a capped skill: %+v", ed)
		}
	}
	if m.Caps["agents_per_department"] != 6 || m.Caps["skills_per_agent"] != 4 || m.Caps["files_per_department"] != 24 {
		t.Fatalf("caps %v", m.Caps)
	}
	d, ok := m.dept(sales)
	if !ok || d.OENode == nil || *d.OENode != "sales" || d.Mapping != brain.MapName || d.FilesTotal == nil || *d.FilesTotal != 30 || d.FilesShown != 24 {
		t.Fatalf("department meta %+v", d)
	}
	canopy := 0
	for _, n := range p.Nodes {
		if n.Kind == "knowledge_page" && n.Data["placement"] == "canopy" {
			canopy++
			if n.Data["department_id"] != sales.String() {
				t.Fatalf("canopy page outside Sales: %v", n.Data)
			}
		}
	}
	if canopy != 24 {
		t.Fatalf("%d canopy files, want 24", canopy)
	}
	dots := len(p.kinds("knowledge_folder")) + len(p.pagesWhere("placement", "core"))
	if dots > 96 || dots < 90 {
		t.Fatalf("%d core dots, want the 96 cap filled", dots)
	}
	if m.Core == nil || m.Core.PagesTotal == nil || *m.Core.PagesTotal != 150 || *m.Core.PagesInCore != 126 {
		t.Fatalf("core meta %+v", m.Core)
	}
}

// W06-16: view=brain_core draws at most 1,000 pages, the most-linked first,
// with their links, and reports the true total.
func TestBrainCoreCap1000(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("core")
	ws := e.oeWS(tn)
	var ids []string
	for i := 0; i < 1100; i++ {
		ids = append(ids, e.fake.Seed(ws, "Note "+itoa(i), "Text.", []string{"sales", "inbox", "research", "ops"}[i%4]))
	}
	// The last ten are the most linked: they must be drawn.
	hubs := ids[1090:]
	for i, h := range hubs {
		e.fake.AddEdge(ws, h, hubs[(i+1)%len(hubs)], "shared_entity", "pricing")
	}
	p, m := e.view(tn, "brain_core")
	pages := p.kinds("knowledge_page")
	if len(pages) != 1000 || m.PagesDrawn == nil || *m.PagesDrawn != 1000 || m.PagesTotal == nil || *m.PagesTotal != 1100 {
		t.Fatalf("%d pages, meta drawn %v total %v", len(pages), m.PagesDrawn, m.PagesTotal)
	}
	for _, h := range hubs {
		if _, ok := p.node("kp:" + h); !ok {
			t.Fatalf("hub %s not drawn", h)
		}
	}
	related := 0
	for _, ed := range p.Edges {
		if ed.Kind == "related" {
			related++
		}
	}
	if related != len(hubs) {
		t.Fatalf("%d related edges, want %d", related, len(hubs))
	}
	if len(p.kinds("knowledge_folder")) < 4 || len(p.kinds("agent")) != 0 || len(p.kinds("core")) != 0 {
		t.Fatalf("dive kinds %v", p.Meta.Counts)
	}
}

// W06-16: knowledge, brain and brain_core share one OE read per workspace
// per 60 s.
func TestOneOEReadForThreeViews(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("one")
	e.org(tn)
	e.seed(tn, 3, "sales")
	g0, w0 := e.fake.Calls("/api/graph"), e.fake.Calls("/api/workspace")
	_ = e.graph(tn)
	e.view(tn, "brain")
	e.view(tn, "brain_core")
	if g, w := e.fake.Calls("/api/graph")-g0, e.fake.Calls("/api/workspace")-w0; g != 1 || w != 1 {
		t.Fatalf("three views made %d graph and %d workspace reads, want 1 and 1", g, w)
	}
	e.advance(brain.ViewTTL + time.Second)
	_ = e.graph(tn)
	e.view(tn, "brain")
	e.view(tn, "brain_core")
	if g := e.fake.Calls("/api/graph") - g0; g != 2 {
		t.Fatalf("after the TTL: %d graph reads in all, want 2", g)
	}
}

// W06-16: both views pass the graph service's validation and the contract;
// view=knowledge keeps its 2.0 contract (no W06 meta, no W06 page fields).
func TestBrainViewValidates(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("valid")
	o := e.org(tn)
	e.link(tn, o.lead, e.skill(tn, "valid-skill", "sales"))
	ws := e.oeWS(tn)
	var ids []string
	for i := 0; i < 8; i++ {
		ids = append(ids, e.fake.Seed(ws, "Valid "+itoa(i), "Text.", []string{"sales", "inbox"}[i%2]))
	}
	e.fake.AddEdge(ws, ids[0], ids[1], "shared_entity", "growth")
	e.fake.AddEdge(ws, ids[0], ids[2], "cross_ref", "")

	for _, view := range []string{"brain", "brain_core"} {
		r := e.do("GET", api+"/graph?view="+view, &tn.member, tn.ws, nil)
		want(t, r, 200)
		var v any
		r.json(t, &v)
		for _, bad := range sp.check(sp.response(api+"/graph", "GET", "200"), v, view) {
			t.Error(bad)
		}
		var p payload
		r.json(t, &p)
		have := map[string]bool{}
		for _, n := range p.Nodes {
			if have[n.ID] {
				t.Fatalf("%s: duplicate node %s", view, n.ID)
			}
			have[n.ID] = true
		}
		for _, n := range p.Nodes {
			if n.ParentID != nil && !have[*n.ParentID] {
				t.Fatalf("%s: %s has parent %s, which isn't drawn", view, n.ID, *n.ParentID)
			}
			var sch string
			switch n.Kind {
			case "knowledge_page":
				sch = "BrainPageData"
			case "knowledge_folder":
				sch = "BrainFolderData"
			case "department":
				sch = "BrainDepartmentData"
			default:
				continue
			}
			var d any = map[string]any(n.Data)
			for _, bad := range sp.check(sp.resolve("#/components/schemas/"+sch), d, view+" "+n.ID) {
				t.Error(bad)
			}
		}
		for _, ed := range p.Edges {
			if !have[ed.Source] || !have[ed.Target] {
				t.Fatalf("%s: edge %+v doesn't land", view, ed)
			}
		}
	}

	r := e.do("GET", api+"/graph?view=knowledge", &tn.member, tn.ws, nil)
	want(t, r, 200)
	var raw struct {
		Meta  map[string]any `json:"meta"`
		Nodes []struct {
			Kind string         `json:"kind"`
			Data map[string]any `json:"data"`
		} `json:"nodes"`
	}
	r.json(t, &raw)
	for _, k := range []string{"departments", "caps", "core", "pages_total", "pages_drawn"} {
		if _, ok := raw.Meta[k]; ok {
			t.Fatalf("view=knowledge meta has W06's %s", k)
		}
	}
	for _, n := range raw.Nodes {
		if n.Kind == "knowledge_page" {
			for _, k := range []string{"degree", "placement", "department_id"} {
				if _, ok := n.Data[k]; ok {
					t.Fatalf("view=knowledge page has W06's %s", k)
				}
			}
		}
	}
	var v any
	r.json(t, &v)
	for _, bad := range sp.check(sp.response(api+"/graph", "GET", "200"), v, "knowledge") {
		t.Error(bad)
	}
}

// W06-16: every page carries degree (its links), modified_at, its
// department and its placement.
func TestPageDegreeAndModified(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("degree")
	sales := e.dept(tn, "Sales", 0)
	ws := e.oeWS(tn)
	a := e.fake.Seed(ws, "A", "Text.", "sales")
	b := e.fake.Seed(ws, "B", "Text.", "sales")
	c := e.fake.Seed(ws, "C", "Text.", "sales")
	x := e.fake.Seed(ws, "X", "Text.", "inbox")
	e.fake.AddEdge(ws, a, b, "shared_entity", "growth")
	e.fake.AddEdge(ws, a, c, "cross_ref", "")
	e.fake.AddEdge(ws, a, b, "shared_entity", "again") // the same pair counts once

	for _, view := range []string{"brain", "brain_core"} {
		p, _ := e.view(tn, view)
		for id, deg := range map[string]int{a: 2, b: 1, c: 1, x: 0} {
			n, ok := p.node("kp:" + id)
			if !ok {
				t.Fatalf("%s: page %s missing", view, id)
			}
			if num(n.Data["degree"]) != deg {
				t.Fatalf("%s: %s degree %v, want %d", view, id, n.Data["degree"], deg)
			}
			mod, _ := n.Data["modified_at"].(string)
			at, err := time.Parse(time.RFC3339Nano, mod)
			if err != nil || time.Since(at) > time.Minute {
				t.Fatalf("%s: %s modified_at %q", view, id, mod)
			}
		}
		na, _ := p.node("kp:" + a)
		nx, _ := p.node("kp:" + x)
		if na.Data["department_id"] != sales.String() || na.Data["placement"] != "canopy" {
			t.Fatalf("%s: a %v", view, na.Data)
		}
		if nx.Data["department_id"] != nil || nx.Data["placement"] != "core" {
			t.Fatalf("%s: x %v", view, nx.Data)
		}
	}
}

// W06-16: the org draws whatever the OE state is: every department and its
// agents while OE is down (no files, null counts) and while it isn't set up.
func TestBrainViewOrgWhenOEDown(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("down")
	o := e.org(tn)
	_ = e.oeWS(tn)
	e.fake.Set(fakes.ScenarioError)
	p, m := e.view(tn, "brain")
	if m.OE.State != brain.StateDown {
		t.Fatalf("state %s", m.OE.State)
	}
	for _, d := range []uuid.UUID{o.sales, o.finance, o.empty} {
		if _, ok := p.node("department:" + d.String()); !ok {
			t.Fatalf("department %s missing while OE is down", d)
		}
		md, ok := m.dept(d)
		if !ok || md.FilesTotal != nil || md.FilesShown != 0 || md.Mapping != brain.MapNone {
			t.Fatalf("department meta %+v", md)
		}
	}
	if len(p.childrenOf("department:"+o.sales.String(), "agent")) != 2 {
		t.Fatal("Sales's agents missing while OE is down")
	}
	if len(p.kinds("knowledge_page")) != 0 || len(p.kinds("knowledge_folder")) != 0 {
		t.Fatal("files drawn while OE is down with no snapshot")
	}
	if m.Core == nil || m.Core.PagesTotal != nil || m.Core.PagesInCore != nil {
		t.Fatalf("core meta %+v, want nulls", m.Core)
	}
	pc, mc := e.view(tn, "brain_core")
	if len(pc.Nodes) != 0 || mc.PagesTotal != nil || mc.PagesDrawn == nil || *mc.PagesDrawn != 0 {
		t.Fatalf("dive while down: %d nodes, meta %+v", len(pc.Nodes), mc)
	}

	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("none")
	o2 := e2.org(tn2)
	p, m = e2.view(tn2, "brain")
	if m.OE.State != brain.StateNone {
		t.Fatalf("state %s", m.OE.State)
	}
	if _, ok := p.node("department:" + o2.empty.String()); !ok || len(p.childrenOf("department:"+o2.finance.String(), "agent")) != 1 {
		t.Fatal("org missing while OE is not set up")
	}
}

// W06-16: M08's contributor puts skills on ring 3 of the Brain: one node per
// department, used_by its agents, reads edges to the folders it reads.
func TestBrainViewHasSkillRing(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("ring")
	o := e.org(tn)
	shared := e.skill(tn, "follow-up", "sales")
	own := e.skill(tn, "price-check")
	e.link(tn, o.lead, shared)
	e.link(tn, o.worker, shared)
	e.link(tn, o.lead, own)
	e.seed(tn, 2, "sales")
	p, _ := e.view(tn, "brain")
	did := "department:" + o.sales.String()
	sid := "skill:follow-up@" + o.sales.String()
	n, ok := p.node(sid)
	if !ok || n.Ring == nil || *n.Ring != 3 || n.ParentID == nil || *n.ParentID != did {
		t.Fatalf("shared skill %+v", n)
	}
	if !p.hasEdge("agent:"+o.lead.String(), sid, "uses_skill") || !p.hasEdge("agent:"+o.worker.String(), sid, "uses_skill") {
		t.Fatal("uses_skill edges missing")
	}
	if !p.hasEdge(sid, "kf:sales", "reads") {
		t.Fatal("the declared read of sales isn't drawn")
	}
	if len(p.childrenOf(did, "skill")) != 2 {
		t.Fatalf("Sales skills %v", p.childrenOf(did, "skill"))
	}
}

// W06-18 (D18): a mapped department's 24 most-linked files sit in the
// canopy and the other 6 in the core; an unmapped folder's files are only
// ever core.
func TestFilesPlacementD18(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("d18")
	sales := e.dept(tn, "Sales", 0)
	ws := e.oeWS(tn)
	var ids []string
	for i := 0; i < 30; i++ {
		ids = append(ids, e.fake.Seed(ws, "Sales "+itoa(i), "Text.", "sales"))
	}
	var misc []string
	for i := 0; i < 5; i++ {
		misc = append(misc, e.fake.Seed(ws, "Misc "+itoa(i), "Text.", "misc"))
	}
	// The last 10 are the most linked, so they lead the canopy.
	for i := 20; i < 30; i++ {
		for j := 1; j <= 3; j++ {
			e.fake.AddEdge(ws, ids[i], ids[(i+j-20)%10+20], "shared_entity", "x"+itoa(j))
		}
	}
	p, m := e.view(tn, "brain_core")
	canopy, core := 0, 0
	for _, id := range ids {
		n, ok := p.node("kp:" + id)
		if !ok {
			t.Fatalf("page %s missing from the dive", id)
		}
		if n.Data["department_id"] != sales.String() {
			t.Fatalf("Sales page %s has department %v", id, n.Data["department_id"])
		}
		switch n.Data["placement"] {
		case "canopy":
			canopy++
		case "core":
			core++
		}
	}
	if canopy != 24 || core != 6 {
		t.Fatalf("Sales: %d canopy and %d core, want 24 and 6", canopy, core)
	}
	for _, id := range ids[20:] {
		if n, _ := p.node("kp:" + id); n.Data["placement"] != "canopy" {
			t.Fatalf("most-linked page %s is %v", id, n.Data["placement"])
		}
	}
	for _, id := range misc {
		if n, _ := p.node("kp:" + id); n.Data["placement"] != "core" || n.Data["department_id"] != nil {
			t.Fatalf("unmapped page %s: %v", id, n.Data)
		}
	}
	_ = m
	pb, mb := e.view(tn, "brain")
	if got := len(pb.pagesWhere("placement", "canopy")); got != 24 {
		t.Fatalf("brain view canopy %d", got)
	}
	for _, id := range misc {
		if n, ok := pb.node("kp:" + id); ok && n.Data["placement"] != "core" {
			t.Fatalf("unmapped page %s in the canopy", id)
		}
	}
	if d, _ := mb.dept(sales); d.FilesTotal == nil || *d.FilesTotal != 30 || d.FilesShown != 24 {
		t.Fatalf("Sales meta %+v", d)
	}
}
