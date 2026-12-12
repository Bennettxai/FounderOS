package blueprint

import (
	"context"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// fixture is a set of fake registries (M09-B02): 2 departments, 5 agents
// including Conductor, 3 people, 6 skills, 4 connectors, 2 models, 2
// computers and the test process's services.
type fixture struct {
	ws        uuid.UUID
	depts     []DepartmentRow
	agents    []AgentRow
	people    []PersonRow
	skills    []SkillRow
	conns     []ConnectorRow
	models    ModelSource
	computers []ComputerRow
	services  []platform.ComponentStatus
	fail      map[string]error
	slow      map[string]bool
}

func uid(n int) uuid.UUID { return uuid.MustParse(fmt.Sprintf("00000000-0000-0000-0000-%012d", n)) }

func newFixture() *fixture {
	f := &fixture{ws: uid(1), fail: map[string]error{}, slow: map[string]bool{}}
	sales, ops := uid(10), uid(11)
	f.depts = []DepartmentRow{{ID: sales, Name: "Sales", Slug: "sales", Position: 1}, {ID: ops, Name: "Ops", Slug: "ops", Position: 2}}
	mac := uid(30)
	box := uid(31)
	cond := uid(20)
	f.agents = []AgentRow{
		{ID: cond, Name: "Conductor", Slug: "conductor", Status: "idle", BuiltinKey: "conductor", ModelRole: "router"},
		{ID: uid(21), Name: "Rep", Slug: "rep", Status: "running", DepartmentID: &sales, ReportsTo: &cond, Skills: []string{"cold-call", "follow-up"}, Connectors: []string{"attio"}, ModelRole: "agent", ComputerID: &mac},
		{ID: uid(22), Name: "Closer", Slug: "closer", Status: "needs_setup", DepartmentID: &sales, Connectors: []string{"gmail"}, ModelOverride: "claude-haiku-5-5"},
		{ID: uid(23), Name: "Planner", Slug: "planner", Status: "paused", DepartmentID: &ops, Skills: []string{"plan"}},
		{ID: uid(24), Name: "Helper", Slug: "helper", Status: "error"},
		{ID: uid(25), Name: "Gone", Slug: "gone", Status: "archived"},
	}
	f.people = []PersonRow{
		{UserID: "u1", Name: "Brody", Role: "owner", Status: "active", Departments: []uuid.UUID{sales}},
		{UserID: "u2", Name: "Ana", Role: "manager", Status: "active"},
		{UserID: "u3", Name: "Bo", Role: "member", Status: "active", Departments: []uuid.UUID{ops}},
		{UserID: "u4", Name: "Pending", Role: "member", Status: "pending"},
	}
	f.skills = []SkillRow{
		{Slug: "cold-call", Name: "Cold call", Domain: "Sales", Group: "Calls", Status: "live"},
		{Slug: "follow-up", Name: "Follow up", Domain: "Sales", Group: "Calls", Status: "live"},
		{Slug: "proposal", Name: "Proposal", Domain: "Sales", Group: "Docs", Status: "draft"},
		{Slug: "plan", Name: "Plan", Domain: "Ops", Group: "Planning", Status: "live"},
		{Slug: "review", Name: "Review", Domain: "Ops", Group: "Planning", Status: "live"},
		{Slug: "notes", Name: "Notes", Domain: "General", Group: "Uncategorised", Status: "draft"},
		{Slug: "old", Name: "Old", Domain: "General", Group: "Uncategorised", Status: "archived"},
	}
	f.conns = []ConnectorRow{
		{Slug: "attio", Name: "Attio", Kind: "service", State: "live"},
		{Slug: "gmail", Name: "Gmail", Kind: "oauth", State: "not_set_up"},
		{Slug: "stripe", Name: "Stripe", Kind: "service", State: "key_saved"},
		{Slug: "slack", Name: "Slack", Kind: "oauth", State: "error", Detail: "Token revoked."},
		{Slug: "notion", Name: "Notion", Kind: "service", State: "not_set_up"}, // unused: not drawn
		{Slug: "docs", Name: "Docs", Kind: "catalogue"},
	}
	f.models = ModelSource{Provider: "anthropic", State: "live", Roles: map[string]string{"agent": "claude-sonnet-5-5", "router": "claude-haiku-5-5", "cheap": "claude-haiku-5-5", "deep": "claude-sonnet-5-5"}}
	f.computers = []ComputerRow{
		{ID: mac, Name: "Studio Mac", Kind: "own_machine", Status: "running"},
		{ID: box, Name: "Agent box", Kind: "miosa_computer", Status: "asleep", AssignedKind: "agent", AssignedID: uid(24).String()},
		{ID: uid(32), Name: "Old box", Kind: "miosa_sandbox", Status: "gone"},
	}
	now := time.Now()
	f.services = []platform.ComponentStatus{
		{Slug: "install", Kind: platform.ComponentMachine, Label: "test-host", State: platform.ComponentLive, CheckedAt: now},
		{Slug: "postgres", Kind: platform.ComponentStore, Label: "BusinessOS database", Where: platform.WhereInstall, State: platform.ComponentLive, CheckedAt: now},
		{Slug: "storage", Kind: platform.ComponentStore, Label: "Media storage", Where: platform.WhereCloud, State: platform.ComponentLive, CheckedAt: now},
		{Slug: "job:fos-links-repair", Kind: platform.ComponentDaemon, Label: "Service links repair", Where: platform.WhereInstall,
			Reads: []string{"postgres"}, Writes: []string{"postgres"}, Uses: []string{"stripe"}, State: platform.ComponentConfigured, CheckedAt: now},
	}
	return f
}

func (f *fixture) sources() Sources {
	get := func(name string, ctx context.Context) error {
		if f.slow[name] {
			<-ctx.Done()
			return ctx.Err()
		}
		return f.fail[name]
	}
	return Sources{
		Workspace: func(ctx context.Context) (WorkspaceRow, error) {
			return WorkspaceRow{ID: f.ws, Name: "Acme"}, get(RegWorkspace, ctx)
		},
		Departments: func(ctx context.Context) ([]DepartmentRow, error) { return f.depts, get(RegDepartments, ctx) },
		Agents:      func(ctx context.Context) ([]AgentRow, error) { return f.agents, get(RegAgents, ctx) },
		People:      func(ctx context.Context) ([]PersonRow, error) { return f.people, get(RegPeople, ctx) },
		Skills:      func(ctx context.Context) ([]SkillRow, error) { return f.skills, get(RegSkills, ctx) },
		Connectors:  func(ctx context.Context) ([]ConnectorRow, error) { return f.conns, get(RegConnectors, ctx) },
		Models:      func(ctx context.Context) (ModelSource, error) { return f.models, get(RegModels, ctx) },
		Computers:   func(ctx context.Context) ([]ComputerRow, error) { return f.computers, get(RegComputers, ctx) },
		Services: func(ctx context.Context) ([]platform.ComponentStatus, error) {
			return f.services, get(RegServices, ctx)
		},
	}
}

func (f *fixture) compile(t *testing.T) graph.Payload {
	t.Helper()
	return Compile(context.Background(), Input{Workspace: f.ws, Now: time.Now()}, Contributors(f.sources()), 300*time.Millisecond)
}

func ids(p graph.Payload, kind string) []string {
	var out []string
	for _, n := range p.Nodes {
		if n.Kind == kind {
			out = append(out, n.ID)
		}
	}
	sort.Strings(out)
	return out
}

func node(p graph.Payload, id string) *graph.Node {
	for i := range p.Nodes {
		if p.Nodes[i].ID == id {
			return &p.Nodes[i]
		}
	}
	return nil
}

func hasEdge(p graph.Payload, s, t, k string) bool {
	for _, e := range p.Edges {
		if e.Source == s && e.Target == t && e.Kind == k {
			return true
		}
	}
	return false
}

func eq(t *testing.T, what string, got, want []string) {
	t.Helper()
	sort.Strings(want)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("%s:\n got %v\nwant %v", what, got, want)
	}
}

// M09-B02: every registry row appears exactly once as <kind>:<id>, and
// counts per kind match.
func TestContributorsComplete(t *testing.T) {
	f := newFixture()
	p := f.compile(t)
	if err := graph.Validate(p); err != nil {
		t.Fatalf("payload fails the §7.4 contract: %v", err)
	}
	seen := map[string]int{}
	for _, n := range p.Nodes {
		seen[n.ID]++
	}
	for id, n := range seen {
		if n != 1 {
			t.Fatalf("%s drawn %d times", id, n)
		}
	}
	eq(t, "core", ids(p, graph.KindCore), []string{"core:" + f.ws.String()})
	eq(t, "departments", ids(p, graph.KindDepartment), []string{"department:" + uid(10).String(), "department:" + uid(11).String()})
	var wantAgents []string
	for _, a := range f.agents {
		if a.Status != "archived" {
			wantAgents = append(wantAgents, "agent:"+a.ID.String())
		}
	}
	eq(t, "agents", ids(p, graph.KindAgent), wantAgents)
	eq(t, "people", ids(p, graph.KindPerson), []string{"person:u1", "person:u2", "person:u3"})
	eq(t, "skills", ids(p, graph.KindSkill), []string{"skill:cold-call", "skill:follow-up", "skill:proposal", "skill:plan", "skill:review", "skill:notes"})
	// gmail is not set up but Closer uses it, so it is drawn; notion is not.
	eq(t, "connectors", ids(p, graph.KindConnector), []string{"connector:attio", "connector:gmail", "connector:stripe", "connector:slack"})
	eq(t, "models", ids(p, graph.KindModel), []string{"model:claude-sonnet-5-5", "model:claude-haiku-5-5"})
	eq(t, "computers", ids(p, graph.KindComputer), []string{"computer:" + uid(30).String(), "computer:" + uid(31).String(), "computer:install"})
	eq(t, "stores", ids(p, graph.KindStore), []string{"store:postgres", "store:storage"})
	eq(t, "daemons", ids(p, graph.KindDaemon), []string{"daemon:job:fos-links-repair"})

	// Counts in meta.sources match the rows read.
	rows := map[string]int{}
	for _, s := range p.Meta.Sources {
		if s.State != "ok" {
			t.Fatalf("source %s %s", s.Registry, *s.Error)
		}
		rows[s.Registry] = s.Rows
	}
	want := map[string]int{RegWorkspace: 1, RegDepartments: 2, RegAgents: 5, RegPeople: 3, RegSkills: 6, RegConnectors: 3, RegModels: 2, RegComputers: 2, RegServices: 4}
	for k, v := range want {
		if rows[k] != v {
			t.Fatalf("source %s rows %d, want %d (%v)", k, rows[k], v, rows)
		}
	}
	if len(p.Meta.Problems) != 0 {
		t.Fatalf("fixture has problems: %+v", p.Meta.Problems)
	}

	rep, cond := "agent:"+uid(21).String(), "agent:"+uid(20).String()
	core := "core:" + f.ws.String()
	for _, e := range []struct{ s, t, k string }{
		{core, "department:" + uid(10).String(), graph.EdgePillar},
		{core, cond, graph.EdgePillar},
		{rep, "department:" + uid(10).String(), graph.EdgeMemberOf},
		{rep, cond, graph.EdgeReportsTo},
		{rep, "skill:cold-call", graph.EdgeUsesSkill},
		{rep, "connector:attio", graph.EdgeUses},
		{rep, "model:claude-sonnet-5-5", graph.EdgeUses},
		{rep, "computer:" + uid(30).String(), graph.EdgeRunsOn},
		{"agent:" + uid(24).String(), "computer:" + uid(31).String(), graph.EdgeRunsOn},
		{"agent:" + uid(22).String(), "model:claude-haiku-5-5", graph.EdgeUses},
		{"person:u1", "department:" + uid(10).String(), graph.EdgeMemberOf},
		{"store:postgres", "computer:install", graph.EdgeRunsOn},
		{"daemon:job:fos-links-repair", "store:postgres", graph.EdgeReads},
		{"daemon:job:fos-links-repair", "store:postgres", graph.EdgeDeliversTo},
		{"daemon:job:fos-links-repair", "connector:stripe", graph.EdgeUses},
	} {
		if !hasEdge(p, e.s, e.t, e.k) {
			t.Errorf("missing edge %s -%s-> %s", e.s, e.k, e.t)
		}
	}
	if hasEdge(p, "store:storage", "computer:install", graph.EdgeRunsOn) {
		t.Fatal("a cloud store runs on this install")
	}
	// Status mapping (§6.1) and the honest labels.
	for id, st := range map[string]string{
		rep: StatusLive, "agent:" + uid(22).String(): StatusNotSetUp, "agent:" + uid(23).String(): StatusOff, "agent:" + uid(24).String(): StatusError,
		"skill:proposal": StatusConfigured, "connector:stripe": StatusConfigured, "connector:gmail": StatusNotSetUp, "connector:slack": StatusError,
		"computer:" + uid(31).String(): StatusOff, "daemon:job:fos-links-repair": StatusConfigured, "model:claude-sonnet-5-5": StatusLive,
	} {
		n := node(p, id)
		if n == nil || n.Status != st {
			t.Errorf("%s status %+v, want %s", id, n, st)
			continue
		}
		if str(n.Data, "status_reason") == "" {
			t.Errorf("%s has no status_reason", id)
		}
	}
	if StatusLabel(graph.KindConnector, StatusConfigured) != "Key saved" || StatusLabel(graph.KindSkill, StatusConfigured) != "Draft" {
		t.Fatal("configured labels")
	}
	m := node(p, "model:claude-haiku-5-5")
	if facts := factsOf(m); facts["roles"] != "router, cheap" {
		t.Fatalf("haiku roles %v", facts)
	}
}

// M09-B03: one contributor errors (or overruns its budget): its source is
// unavailable with the real error, its groups say so, and the rest
// compile.
func TestPartialSource(t *testing.T) {
	f := newFixture()
	f.fail[RegSkills] = errors.New("skills store offline")
	f.slow[RegPeople] = true
	p := f.compile(t)
	if err := graph.Validate(p); err != nil {
		t.Fatal(err)
	}
	if len(ids(p, graph.KindSkill)) != 0 || len(ids(p, graph.KindPerson)) != 0 {
		t.Fatal("a failed source still drew nodes")
	}
	if len(ids(p, graph.KindAgent)) != 5 || len(ids(p, graph.KindDepartment)) != 2 {
		t.Fatal("the rest did not compile")
	}
	states := map[string]graph.SourceState{}
	for _, s := range p.Meta.Sources {
		states[s.Registry] = s
	}
	if s := states[RegSkills]; s.State != "unavailable" || s.Error == nil || *s.Error != "skills store offline" {
		t.Fatalf("skills source %+v", s)
	}
	if s := states[RegPeople]; s.State != "unavailable" || s.Error == nil || !strings.Contains(*s.Error, "No answer in 0.3 s") {
		t.Fatalf("people source %+v", s)
	}
	groups := map[string]graph.Group{}
	for _, g := range p.Meta.Groups {
		groups[g.ID] = g
	}
	if g, ok := groups[GSkills]; !ok || g.Unavailable == nil || *g.Unavailable != "skills store offline" {
		t.Fatalf("skills group %+v", g)
	}
	if g, ok := groups[GPeople]; !ok || g.Unavailable == nil {
		t.Fatalf("people group %+v", g)
	}
	// Edges into the failed skills source are expected, not dangling problems.
	for _, pr := range p.Meta.Problems {
		if pr.Code == ProblemDangling {
			t.Fatalf("edge into a failed source reported as a problem: %+v", pr)
		}
	}
	if SummaryOf(p).Failing != 2 {
		t.Fatalf("failing %d", SummaryOf(p).Failing)
	}
}

// M09-B04: dangling edge, duplicate id, self edge and runs_on to a skill
// each give one problem; the fixture graph gives none.
func TestValidateGraph(t *testing.T) {
	f := newFixture()
	p := f.compile(t)
	if got := Validate(p.Nodes, p.Edges, nil); len(got) != 0 {
		t.Fatalf("fixture problems %+v", got)
	}
	n := func(id, kind string) graph.Node { return graph.Node{ID: id, Kind: kind, Label: id} }
	nodes := []graph.Node{n("agent:a", "agent"), n("agent:b", "agent"), n("skill:s", "skill"), n("department:d", "department")}
	cases := []struct {
		name  string
		nodes []graph.Node
		edges []graph.Edge
		code  string
	}{
		{"dangling", nodes, []graph.Edge{{Source: "agent:a", Target: "connector:missing", Kind: "uses"}}, ProblemDangling},
		{"duplicate", append(append([]graph.Node{}, nodes...), n("agent:a", "agent")), nil, ProblemDuplicateID},
		{"self", nodes, []graph.Edge{{Source: "agent:a", Target: "agent:a", Kind: "reports_to"}}, ProblemSelfEdge},
		{"runs_on skill", nodes, []graph.Edge{{Source: "agent:a", Target: "skill:s", Kind: "runs_on"}}, ProblemEdgeKind},
	}
	for _, c := range cases {
		got := Validate(c.nodes, c.edges, nil)
		if len(got) != 1 || got[0].Code != c.code {
			t.Errorf("%s: %+v", c.name, got)
		}
	}
	// Duplicate edges collapse, they are not problems.
	dup := []graph.Edge{{Source: "agent:a", Target: "department:d", Kind: "member_of"}, {Source: "agent:a", Target: "department:d", Kind: "member_of"}}
	if got := Validate(nodes, dup, nil); len(got) != 0 {
		t.Fatalf("duplicate edge %+v", got)
	}
	if _, es := sanitize(nodes, dup); len(es) != 1 {
		t.Fatalf("duplicate edges kept: %d", len(es))
	}
	// Problems never stop the render: a bad registry row compiles with a problem.
	f.agents = append(f.agents, AgentRow{ID: uid(26), Name: "Orphan", Status: "idle", ComputerID: graph.Ptr(uid(99))})
	p = f.compile(t)
	if err := graph.Validate(p); err != nil {
		t.Fatal(err)
	}
	if len(p.Meta.Problems) != 1 || p.Meta.Problems[0].Code != ProblemDangling || *p.Meta.Problems[0].NodeID != "agent:"+uid(26).String() {
		t.Fatalf("problems %+v", p.Meta.Problems)
	}
}

// M09-B05: with empty registries the graph holds only the core, this
// install's machine and the services that started.
func TestFreshInstallGraph(t *testing.T) {
	f := newFixture()
	f.depts, f.agents, f.people, f.skills, f.computers = nil, nil, nil, nil, nil
	for i := range f.conns {
		f.conns[i].State = "not_set_up"
	}
	f.models = ModelSource{State: "not_set_up", Roles: map[string]string{"agent": "claude-sonnet-5-5"}}
	f.services = f.services[:2] // the machine and the database
	p := f.compile(t)
	var got []string
	for _, n := range p.Nodes {
		got = append(got, n.ID)
	}
	eq(t, "fresh install", sorted(got), []string{"core:" + f.ws.String(), "computer:install", "store:postgres"})
	var cs []string
	for _, c := range p.Meta.Containers {
		cs = append(cs, c.ID)
	}
	if strings.Join(cs, ",") != CWorkspace+","+CInstall {
		t.Fatalf("containers %v", cs)
	}
}

func sorted(v []string) []string { sort.Strings(v); return v }

// M09-B05: no graph.Node literal with a constant Label anywhere in the
// package: every node comes from a registry row.
func TestNoNodeLiterals(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	fset := token.NewFileSet()
	checked := 0
	for _, fn := range files {
		if strings.HasSuffix(fn, "_test.go") {
			continue
		}
		src, err := os.ReadFile(fn)
		if err != nil {
			t.Fatal(err)
		}
		f, err := parser.ParseFile(fset, fn, src, 0)
		if err != nil {
			t.Fatal(err)
		}
		checked++
		ast.Inspect(f, func(n ast.Node) bool {
			cl, ok := n.(*ast.CompositeLit)
			if !ok {
				return true
			}
			isNode := false
			switch tp := cl.Type.(type) {
			case *ast.SelectorExpr:
				isNode = tp.Sel.Name == "Node" || tp.Sel.Name == "NodeSpec"
			case *ast.Ident:
				isNode = tp.Name == "NodeSpec"
			}
			if !isNode {
				return true
			}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				if k, ok := kv.Key.(*ast.Ident); ok && k.Name == "Label" {
					if _, lit := kv.Value.(*ast.BasicLit); lit {
						t.Errorf("%s: a node with a constant label (hand-listed)", fset.Position(cl.Pos()))
					}
				}
			}
			return true
		})
	}
	if checked < 5 {
		t.Fatalf("checked %d files", checked)
	}
}

// M09-B05: the contributors are exactly the §6.1 registries.
func TestEveryRegistryContributes(t *testing.T) {
	var got []string
	for _, c := range Contributors(newFixture().sources()) {
		got = append(got, c.Name())
	}
	want := []string{"workspace", "departments", "agents", "people", "skills", "connectors", "models", "computers", "services"}
	if strings.Join(got, ",") != strings.Join(want, ",") || strings.Join(Registries, ",") != strings.Join(want, ",") {
		t.Fatalf("contributors %v", got)
	}
}

// M09-B06: containers in order: workspace, this install, computers by
// name, cloud; groups sit in their containers.
func TestHierarchyContainers(t *testing.T) {
	p := newFixture().compile(t)
	var got []string
	for i, c := range p.Meta.Containers {
		if c.Order == nil || *c.Order != i {
			t.Fatalf("order of %s: %v", c.ID, c.Order)
		}
		got = append(got, c.Label)
	}
	if strings.Join(got, "|") != "Acme|This install|Agent box|Studio Mac|Cloud" {
		t.Fatalf("containers %v", got)
	}
	gs := map[string]graph.Group{}
	for _, g := range p.Meta.Groups {
		gs[g.ID] = g
	}
	for id, c := range map[string]string{GPeople: CWorkspace, GDepartments: CWorkspace, GSkills: CWorkspace, GStores: CInstall, GDaemons: CInstall, GConnectors: CCloud, GModels: CCloud, GCloudStores: CCloud} {
		if gs[id].ContainerID != c {
			t.Errorf("%s in %q", id, gs[id].ContainerID)
		}
	}
	if gs[GPeople].Level != 3 || gs[GDepartments].Level != 1 || gs[deptGroupID(uid(10))].Level != 2 {
		t.Fatal("levels")
	}
	if g := gs[deptGroupID(uid(10))]; len(g.Members) != 2 || g.NodeID == nil {
		t.Fatalf("sales group %+v", g)
	}
	if g := gs[GUnassigned]; len(g.Members) != 2 { // Conductor and Helper
		t.Fatalf("unassigned %+v", g)
	}
}

// M09-B06: 61 relations give 60; inside caps at 60 too.
func TestDescribeScopeCaps(t *testing.T) {
	f := newFixture()
	f.skills = nil
	var links []string
	for i := 0; i < 61; i++ {
		slug := fmt.Sprintf("s%02d", i)
		f.skills = append(f.skills, SkillRow{Slug: slug, Name: slug, Domain: "D", Group: "G", Status: "live"})
		links = append(links, slug)
	}
	f.agents[1].Skills = links
	f.agents[1].Connectors = nil
	x := newIndex(f.compile(t))
	sc, ok := x.describe("agent:" + uid(21).String())
	if !ok {
		t.Fatal("not found")
	}
	if len(sc.Relations) != ScopeRelations || sc.RelMore == 0 {
		t.Fatalf("relations %d more %d", len(sc.Relations), sc.RelMore)
	}
	g, _ := x.describe(skillGroupID("D", "G"))
	if len(g.Inside) != ScopeInside || g.InsideMore != 1 {
		t.Fatalf("inside %d more %d", len(g.Inside), g.InsideMore)
	}
	whole, _ := x.describe("")
	if whole.Scope != "the whole system" || len(whole.Containers) != 5 {
		t.Fatalf("whole %+v", whole)
	}
	if !strings.Contains(sc.Text(), "→ uses skill: s00 (Skill, Live)") {
		t.Fatalf("relation line format:\n%s", sc.Text())
	}
	if p := strings.Join(sc.Path, " > "); p != "Acme > Departments > Sales > Rep" {
		t.Fatalf("path %s", p)
	}
}

func TestFindAndStrip(t *testing.T) {
	x := newIndex(newFixture().compile(t))
	hits := x.find("rep", "")
	if len(hits) == 0 || hits[0].Label != "Rep" || strings.Join(hits[0].Path, ">") != "Acme>Departments>Sales>Rep" {
		t.Fatalf("hits %+v", hits)
	}
	if got := x.find("calls", graph.KindSkill); len(got) != 2 {
		t.Fatalf("fact match %+v", got)
	}
	if got := StripMarkdown("## Answer\n**Rep** uses `Attio` and [Gmail](http://x).\n- one"); got != "Answer\nRep uses Attio and Gmail.\none" {
		t.Fatalf("strip %q", got)
	}
}

func TestComponentHealthMapping(t *testing.T) {
	now := time.Now()
	if h := platform.HealthFromRun(now, time.Hour, time.Time{}, false, false, ""); h.State != platform.ComponentConfigured {
		t.Fatal(h)
	}
	if h := platform.HealthFromRun(now, time.Hour, now.Add(-time.Minute), true, false, "boom"); h.State != platform.ComponentError || !strings.Contains(h.Reason, "boom") {
		t.Fatal(h)
	}
	if h := platform.HealthFromRun(now, time.Hour, now.Add(-90*time.Minute), true, true, ""); h.State != platform.ComponentLive {
		t.Fatal(h)
	}
	if h := platform.HealthFromRun(now, time.Hour, now.Add(-3*time.Hour), true, true, ""); h.State != platform.ComponentError {
		t.Fatal(h)
	}
}
