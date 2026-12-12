package brain

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strconv"
	"sync"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The W06 views (W06-16). view names follow the graph service's [a-z_] rule.
const (
	ViewBrain     = "brain"
	ViewBrainCore = "brain_core"
)

func registerBrainViews(d *platform.Deps, s *Service) {
	graph.RegisterView(d, graph.View{Name: ViewBrain, Module: Module, Topics: knowledgeTopics, TTL: ViewTTL, Build: s.buildBrain})
	graph.RegisterView(d, graph.View{Name: ViewBrainCore, Module: Module, Topics: knowledgeTopics, TTL: ViewTTL, Build: s.buildBrainCore})
}

var capOnce sync.Map // *platform.Deps -> *sync.Once

// registerSkillCap adds the 4-skills-per-agent cap after every other
// contributor of the brain views. M08's knowledge contributor (the skill
// ring) is registered at Attach time, after this package's, so the cap is
// registered when the routes are mounted, which is after every Attach.
func registerSkillCap(d *platform.Deps) {
	o, _ := capOnce.LoadOrStore(d, &sync.Once{})
	o.(*sync.Once).Do(func() {
		graph.RegisterContributor(d, ViewBrain, capSkills)
		graph.RegisterContributor(d, ViewBrainCore, capSkills)
	})
}

// tierRank orders agents as the page does (brain-radial.ts): the lead
// first, then lead, specialist and worker tiers, then name, then id.
var tierRank = map[string]int{"lead": 0, "specialist": 1, "worker": 2}

func rankOf(t string) int {
	if r, ok := tierRank[t]; ok {
		return r
	}
	return 3
}

// agentsInOrder sorts a department's agents in draw order and returns the
// lead the page puts first.
func agentsInOrder(as []orgAgent) (*orgAgent, []orgAgent) {
	out := append([]orgAgent(nil), as...)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Name < out[j].Name || (out[i].Name == out[j].Name && out[i].ID.String() < out[j].ID.String())
	})
	var lead *orgAgent
	for i := range out {
		if out[i].Tier == "lead" {
			l := out[i]
			lead = &l
			break
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if lead != nil && (a.ID == lead.ID) != (b.ID == lead.ID) {
			return a.ID == lead.ID
		}
		if rankOf(a.Tier) != rankOf(b.Tier) {
			return rankOf(a.Tier) < rankOf(b.Tier)
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return agentNodeID(a.ID) < agentNodeID(b.ID)
	})
	return lead, out
}

// orgLayer adds view=brain's org: every department as a seat (with or
// without agents), at most limit agents each in draw order, and the support
// agents. People and tools aren't on the Brain (W06 §6.1).
func (s *Service) orgLayer(ctx context.Context, o org, p *graph.Payload, limit int) {
	kit := s.newOrgKit(ctx)
	byDept := map[uuid.UUID][]orgAgent{}
	known := map[uuid.UUID]bool{}
	for _, d := range o.depts {
		known[d.ID] = true
	}
	for _, a := range o.agents {
		if a.DeptID != nil && known[*a.DeptID] {
			byDept[*a.DeptID] = append(byDept[*a.DeptID], a)
		}
	}
	for _, d := range o.depts {
		did := deptNodeID(d.ID)
		lead, as := agentsInOrder(byDept[d.ID])
		shown := min(limit, len(as))
		var leadID any
		if lead != nil {
			leadID = agentNodeID(lead.ID)
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: did, Kind: graph.KindDepartment, Label: d.Name, Ring: ring(1), Status: "idle",
			Data: map[string]any{"department_id": d.ID.String(), "slug": d.Slug, "tagline": d.Tagline, "colour_token": d.Colour,
				"position": d.Position, "lead_agent_id": leadID, "agents": len(as), "agents_shown": shown}})
		p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: did, Kind: graph.EdgePillar})
		for _, a := range as[:shown] {
			p.Nodes = append(p.Nodes, kit.agentNode(a, &did, 2, false, lead != nil && lead.ID == a.ID))
			p.Edges = append(p.Edges, graph.Edge{Source: agentNodeID(a.ID), Target: did, Kind: graph.EdgeMemberOf})
		}
	}
	for _, a := range o.agents {
		if a.DeptID != nil && known[*a.DeptID] {
			continue
		}
		p.Nodes = append(p.Nodes, kit.agentNode(a, nil, 0, true, false))
	}
}

// folderNodes adds every folder of the read, with its department.
func folderNodes(c *corpus, pl *placement, p *graph.Payload) {
	have := map[string]bool{}
	for _, f := range c.folders {
		have[f.Slug] = true
	}
	for _, f := range c.folders {
		var parent *string
		if f.ParentSlug != nil && have[*f.ParentSlug] {
			id := folderNodeID(*f.ParentSlug)
			parent = &id
		}
		var dept any
		if d := pl.folder[f.Slug]; d != nil {
			dept = d.String()
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: folderNodeID(f.Slug), Kind: graph.KindKnowledgeFolder, Label: orStr(f.Name, f.Slug), ParentID: parent, Status: "idle",
			Data: map[string]any{"slug": f.Slug, "oe_kind": f.Kind, "signal_count": f.SignalCount, "context_count": c.folderCounts[f.Slug], "department_id": dept}})
	}
}

// pageNode is a knowledge_page with W06's data: the knowledge view's
// fields plus degree, department_id and placement.
func pageNode(pg cpage, pl *placement) graph.Node {
	var parent *string
	if pg.Node != "" {
		id := folderNodeID(pg.Node)
		parent = &id
	}
	var dept, mod any
	if d := pl.dept[pg.ID]; d != nil {
		dept = d.String()
	}
	if !pg.mod.IsZero() {
		mod = pg.ModifiedAt
	}
	placement := pl.place[pg.ID]
	if placement == "" {
		placement = PlaceCore
	}
	return graph.Node{ID: pageNodeID(pg.ID), Kind: graph.KindKnowledgePage, Label: titleOr(pg.Title, pg.URI), ParentID: parent, Status: "idle",
		Data: map[string]any{"title": pg.Title, "uri": pg.URI, "genre": pg.Genre, "abstract": pg.Abstract, "modified_at": mod,
			"node": pg.Node, "links": pg.Links, "words": pg.Words, "degree": pg.Links, "department_id": dept, "placement": placement}}
}

func addPage(p *graph.Payload, n graph.Node) {
	p.Nodes = append(p.Nodes, n)
	if n.ParentID != nil {
		p.Edges = append(p.Edges, graph.Edge{Source: n.ID, Target: *n.ParentID, Kind: graph.EdgeMemberOf})
	}
}

// oeMeta is the OE part of a brain view's meta (as the knowledge view's).
func oeMeta(r *reading, p *graph.Payload) {
	p.Meta.OE = &graph.OEMeta{State: r.state.State, AgeS: r.state.AgeS, CapturedAt: r.state.CapturedAt, KeywordOnly: r.state.KeywordOnly,
		Degraded: nonNil(r.state.Degraded), Warnings: nonNil(r.state.Warnings), Error: r.state.Error}
	p.Meta.Stats = map[string]*int64{
		"signals": r.stats.Signals, "contexts": r.stats.Contexts, "entities": r.stats.Entities,
		"edges": r.stats.Edges, "memories": r.stats.Memories, "claims_pending": r.stats.ClaimsPending,
	}
	if r.know != nil {
		p.Meta.CapsHit = r.know.Caps
		p.Meta.KeyParts = []string{r.know.Host, r.know.LatestModified, strconv.Itoa(r.know.TotalPages)}
	}
}

// placementKey adds the drawn pages' departments and placements to the
// content key: a remap moves files between departments without changing
// any id, and the page must lay out again.
func placementKey(p *graph.Payload) string {
	var xs []string
	for _, n := range p.Nodes {
		if n.Kind != graph.KindKnowledgePage && n.Kind != graph.KindKnowledgeFolder {
			continue
		}
		d, _ := n.Data["department_id"].(string)
		pl, _ := n.Data["placement"].(string)
		xs = append(xs, n.ID+"|"+d+"|"+pl)
	}
	sort.Strings(xs)
	h := sha256.New()
	for _, x := range xs {
		h.Write([]byte(x))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// loadBrainOrg reads the org and the mapping rows in one transaction.
func (s *Service) loadBrainOrg(ctx context.Context) (org, map[uuid.UUID]mapRow, error) {
	var o org
	var rows map[uuid.UUID]mapRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if o, err = loadOrg(ctx, tx); err != nil {
			return err
		}
		rows, err = loadDeptMap(ctx, tx)
		return err
	})
	return o, rows, err
}

// buildBrain is view=brain (W06-16, W06-18): the rest set with the caps
// applied here, so the page never receives more than it draws. The org
// draws whatever the OE state is.
func (s *Service) buildBrain(ctx context.Context, in graph.Input) (graph.Payload, error) {
	o, rows, err := s.loadBrainOrg(ctx)
	if err != nil {
		return graph.Payload{}, err
	}
	r, err := s.read(ctx)
	if err != nil {
		return graph.Payload{}, err
	}
	c := r.corpus
	m := resolveMap(o.depts, rows, r.folders())
	pl := place(m, c, s.d.Now())

	p := graph.Payload{Nodes: []graph.Node{}, Edges: []graph.Edge{}}
	p.Nodes = append(p.Nodes, graph.Node{ID: "core", Kind: graph.KindCore, Label: "Brain", Ring: ring(0), Status: r.state.State,
		Data: map[string]any{"state": r.state.State, "error": r.state.Error}})
	s.orgLayer(ctx, o, &p, CapAgentsPerDept)

	bm := &graph.BrainMeta{Departments: []graph.BrainDepartment{},
		Caps: graph.BrainCaps{AgentsPerDepartment: CapAgentsPerDept, SkillsPerAgent: CapSkillsPerAgent, FilesPerDepartment: CapFilesPerDept}}
	for _, d := range o.depts {
		res := m.res[d.ID]
		bd := graph.BrainDepartment{ID: d.ID.String(), Mapping: res.Source, FilesTotal: filesTotal(m, c, pl, d.ID), FilesShown: pl.canopy[d.ID]}
		if res.Node != "" {
			n := res.Node
			bd.OENode = &n
		}
		bm.Departments = append(bm.Departments, bd)
	}
	if c != nil {
		folderNodes(c, pl, &p)
		// The canopy: each mapped department's most-linked files.
		canopy := 0
		for _, d := range o.depts {
			for _, pg := range pl.files[d.ID] {
				if pl.place[pg.ID] == PlaceCanopy {
					addPage(&p, pageNode(pg, pl))
					canopy++
				}
			}
		}
		// The core constellation: folders plus core files, at most 96 dots.
		budget := CapCoreDots - len(c.folders)
		core := make([]cpage, 0, len(c.pages))
		for _, pg := range c.pages {
			if pl.place[pg.ID] != PlaceCanopy {
				core = append(core, pg)
			}
		}
		mostLinked(core)
		for i := 0; i < budget && i < len(core); i++ {
			addPage(&p, pageNode(core[i], pl))
		}
		total := c.total
		inCore := c.total - canopy
		if inCore < 0 {
			inCore = 0
		}
		bm.Core = graph.BrainCore{PagesTotal: &total, PagesInCore: &inCore}
	}
	p.Meta.BrainMeta = bm
	oeMeta(r, &p)
	p.Meta.KeyParts = append(p.Meta.KeyParts, placementKey(&p))
	return p, nil
}

// buildBrainCore is view=brain_core (W06-16): the core dive. Every folder
// and at most 1,000 pages, most-linked first, with their related and cites
// links. The org layer comes from view=brain, which the page already holds;
// M08's contributor is registered here too and adds skills only beside
// agents, so it adds nothing to the dive.
func (s *Service) buildBrainCore(ctx context.Context, in graph.Input) (graph.Payload, error) {
	r, err := s.read(ctx)
	if err != nil {
		return graph.Payload{}, err
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return graph.Payload{}, err
	}
	c, pl := r.corpus, st.pl
	p := graph.Payload{Nodes: []graph.Node{}, Edges: []graph.Edge{}}
	cm := &graph.BrainCoreMeta{}
	if c != nil {
		folderNodes(c, pl, &p)
		pages := append([]cpage(nil), c.pages...)
		mostLinked(pages)
		if len(pages) > CapCorePages {
			pages = pages[:CapCorePages]
		}
		drawn := make(map[string]bool, len(pages))
		for _, pg := range pages {
			addPage(&p, pageNode(pg, pl))
			drawn[pg.ID] = true
		}
		for _, e := range c.edges {
			if drawn[e.Source] && drawn[e.Target] {
				ed := graph.Edge{Source: pageNodeID(e.Source), Target: pageNodeID(e.Target), Kind: e.Kind}
				if e.Entity != "" {
					ed.Data = map[string]any{"entity": e.Entity}
				}
				p.Edges = append(p.Edges, ed)
			}
		}
		total := c.total
		cm.PagesTotal = &total
		cm.PagesDrawn = len(pages)
	}
	p.Meta.BrainCoreMeta = cm
	oeMeta(r, &p)
	p.Meta.KeyParts = append(p.Meta.KeyParts, placementKey(&p))
	return p, nil
}

// capSkills keeps at most 4 skills per drawn agent, chosen as the page
// chooses them (brain-radial.ts): each skill sits at its primary owner (the
// drawn agent that uses it with the lowest slug), and an owner keeps its
// first 4 by skill slug. A skill no drawn agent owns isn't drawn. Edges to
// a dropped skill go with it.
func capSkills(_ context.Context, _ graph.Input, p *graph.Payload) error {
	slug := func(n graph.Node) string {
		if s, ok := n.Data["slug"].(string); ok && s != "" {
			return s
		}
		if s, ok := n.Data["name"].(string); ok && s != "" {
			return s
		}
		return n.Label
	}
	agentSlug := map[string]string{}
	for _, n := range p.Nodes {
		if n.Kind == graph.KindAgent {
			agentSlug[n.ID] = slug(n)
		}
	}
	owners := map[string][]string{}
	for _, e := range p.Edges {
		if e.Kind == graph.EdgeUsesSkill {
			if _, ok := agentSlug[e.Source]; ok {
				owners[e.Target] = append(owners[e.Target], e.Source)
			}
		}
	}
	byOwner := map[string][]graph.Node{}
	for _, n := range p.Nodes {
		if n.Kind != graph.KindSkill {
			continue
		}
		os := owners[n.ID]
		if len(os) == 0 {
			continue
		}
		sort.Slice(os, func(i, j int) bool {
			if agentSlug[os[i]] != agentSlug[os[j]] {
				return agentSlug[os[i]] < agentSlug[os[j]]
			}
			return os[i] < os[j]
		})
		byOwner[os[0]] = append(byOwner[os[0]], n)
	}
	keep := map[string]bool{}
	for _, list := range byOwner {
		sort.Slice(list, func(i, j int) bool {
			if slug(list[i]) != slug(list[j]) {
				return slug(list[i]) < slug(list[j])
			}
			return list[i].ID < list[j].ID
		})
		for i := 0; i < len(list) && i < CapSkillsPerAgent; i++ {
			keep[list[i].ID] = true
		}
	}
	dropped := map[string]bool{}
	nodes := p.Nodes[:0]
	for _, n := range p.Nodes {
		if n.Kind == graph.KindSkill && !keep[n.ID] {
			dropped[n.ID] = true
			continue
		}
		nodes = append(nodes, n)
	}
	p.Nodes = nodes
	if len(dropped) == 0 {
		return nil
	}
	edges := p.Edges[:0]
	for _, e := range p.Edges {
		if !dropped[e.Source] && !dropped[e.Target] {
			edges = append(edges, e)
		}
	}
	p.Edges = edges
	return nil
}
