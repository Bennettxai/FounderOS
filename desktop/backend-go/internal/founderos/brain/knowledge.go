package brain

import (
	"context"
	"sort"
	"strconv"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ViewKnowledge is the knowledge view's name.
const ViewKnowledge = "knowledge"

// knowledgeTopics make the org part stale (§6.3). Departments are edited in
// Settings, so its topic counts too.
var knowledgeTopics = []platform.Topic{platform.TopicAgents, platform.TopicSkills, platform.TopicCompute, platform.TopicBrain, platform.TopicSettings}

func registerKnowledgeView(d *platform.Deps, s *Service) {
	graph.RegisterView(d, graph.View{Name: ViewKnowledge, Module: Module, Topics: knowledgeTopics, TTL: ViewTTL, Build: s.buildKnowledge})
}

func ring(n int) *int { return &n }

// Node ids (§6.3).
func deptNodeID(id uuid.UUID) string               { return "department:" + id.String() }
func agentNodeID(id uuid.UUID) string              { return "agent:" + id.String() }
func personNodeID(user string, d uuid.UUID) string { return "person:" + user + "@" + d.String() }
func toolNodeID(name string, d uuid.UUID) string   { return "tool:" + name + "@" + d.String() }
func folderNodeID(slug string) string              { return "kf:" + slug }
func pageNodeID(id string) string                  { return "kp:" + id }

// buildKnowledge is the knowledge view (§6.3): org rings from Postgres, the
// core from OE (live, or the snapshot), with the OE state model in meta.
// The org rings draw whatever the OE state is.
func (s *Service) buildKnowledge(ctx context.Context, in graph.Input) (graph.Payload, error) {
	var o org
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		o, err = loadOrg(ctx, tx)
		return err
	}); err != nil {
		return graph.Payload{}, err
	}
	r, err := s.read(ctx)
	if err != nil {
		return graph.Payload{}, err
	}
	p := graph.Payload{Nodes: []graph.Node{}, Edges: []graph.Edge{}}
	core := graph.Node{ID: "core", Kind: graph.KindCore, Label: "Brain", Ring: ring(0), Status: r.state.State,
		Data: map[string]any{"state": r.state.State, "error": r.state.Error}}
	p.Nodes = append(p.Nodes, core)

	s.orgPart(ctx, o, &p)
	if r.know != nil {
		knowledgePart(r.know, &p)
	}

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
	return p, nil
}

// toolInfo is what the org rings show of an agent tool.
type toolInfo struct {
	known      bool
	module     string
	class      string
	desc       string
	configured bool
	setup      string
}

// orgKit builds agent nodes the same way for every view that draws the org
// (knowledge, brain, focus): status from M05's rules, model, tools.
type orgKit struct {
	tool      func(name string) toolInfo
	agentNode func(a orgAgent, parent *string, rg int, support, lead bool) graph.Node
}

func (s *Service) newOrgKit(ctx context.Context) *orgKit {
	models := map[llm.Role]string{}
	modelReady := false
	if l := llm.From(s.d); l != nil {
		models = l.Models()
		modelReady = l.ProviderFor(ctx) != ""
	}
	sc, _ := platform.ScopeFrom(ctx)
	tc := agents.ToolCtx{Ctx: ctx, WorkspaceID: sc.WorkspaceID.String(), UserID: sc.UserID, Deps: s.d}
	toolCache := map[string]toolInfo{}
	k := &orgKit{}
	k.tool = func(name string) toolInfo {
		if ti, ok := toolCache[name]; ok {
			return ti
		}
		ti := toolInfo{}
		if t, ok := agents.LookupTool(s.d, name); ok {
			ti = toolInfo{known: true, module: t.Module, class: string(t.Class), desc: t.Description, configured: true}
			if t.Configured != nil {
				ti.configured, ti.setup = t.Configured(tc)
			}
		}
		toolCache[name] = ti
		return ti
	}
	k.agentNode = func(a orgAgent, parent *string, rg int, support, lead bool) graph.Node {
		status := agentStatus(a, modelReady, func(n string) (bool, bool) { ti := k.tool(n); return ti.known, ti.configured })
		model := ""
		if a.ModelOver != nil {
			model = *a.ModelOver
		} else {
			model = models[llm.Role(a.ModelRole)]
		}
		var reports *string
		if a.ReportsTo != nil {
			id := agentNodeID(*a.ReportsTo)
			reports = &id
		}
		dept := any(nil)
		if a.DeptID != nil {
			dept = a.DeptID.String()
		}
		tools := a.Tools
		if tools == nil {
			tools = []string{}
		}
		return graph.Node{ID: agentNodeID(a.ID), Kind: graph.KindAgent, Label: a.Name, ParentID: parent, Ring: ring(rg), Status: status,
			Data: map[string]any{
				"agent_id": a.ID.String(), "slug": a.Slug, "role": a.Role, "tier": a.Tier, "lead": lead, "support": support,
				"department_id": dept, "reports_to": reports, "model": model, "model_role": a.ModelRole, "charter": a.Charter,
				"instructions": a.Instr, "computer_id": a.ComputerID, "owner_user_id": a.OwnerID, "state": a.State,
				"builtin_key": a.Builtin, "last_run_at": a.LastRunAt, "last_run_ok": a.LastRunOK, "tools": tools, "skills": []string{},
			}}
	}
	return k
}

// orgPart adds departments, workers, tools and the support ring.
func (s *Service) orgPart(ctx context.Context, o org, p *graph.Payload) {
	kit := s.newOrgKit(ctx)
	tool, agentNode := kit.tool, kit.agentNode

	byDept := map[uuid.UUID][]orgAgent{}
	drawn := map[uuid.UUID]bool{}
	for _, a := range o.agents {
		if a.DeptID != nil {
			byDept[*a.DeptID] = append(byDept[*a.DeptID], a)
		}
	}
	peopleBy := map[uuid.UUID][]orgPerson{}
	for _, pp := range o.people {
		peopleBy[pp.DeptID] = append(peopleBy[pp.DeptID], pp)
	}
	known := map[uuid.UUID]bool{}
	for _, d := range o.depts {
		known[d.ID] = true
	}
	owned := map[string][]string{} // user id -> agent node ids
	for _, a := range o.agents {
		if a.OwnerID != nil {
			owned[*a.OwnerID] = append(owned[*a.OwnerID], agentNodeID(a.ID))
		}
	}

	for _, d := range o.depts {
		agentsIn := byDept[d.ID]
		people := peopleBy[d.ID]
		if len(agentsIn) == 0 && len(people) == 0 {
			p.Meta.EmptyDepartments = append(p.Meta.EmptyDepartments, graph.Ref{ID: deptNodeID(d.ID), Label: d.Name})
			continue
		}
		did := deptNodeID(d.ID)
		var lead *orgAgent
		for i := range agentsIn {
			if agentsIn[i].Tier == "lead" {
				lead = &agentsIn[i]
				break
			}
		}
		var leadID any
		if lead != nil {
			leadID = agentNodeID(lead.ID)
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: did, Kind: graph.KindDepartment, Label: d.Name, Ring: ring(1), Status: "idle",
			Data: map[string]any{"department_id": d.ID.String(), "slug": d.Slug, "tagline": d.Tagline, "colour_token": d.Colour,
				"position": d.Position, "lead_agent_id": leadID, "agents": len(agentsIn), "people": len(people)}})
		p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: did, Kind: graph.EdgePillar})

		toolsUsed := map[string][]string{}
		for _, a := range agentsIn {
			isLead := lead != nil && lead.ID == a.ID
			p.Nodes = append(p.Nodes, agentNode(a, &did, 2, false, isLead))
			drawn[a.ID] = true
			p.Edges = append(p.Edges, graph.Edge{Source: agentNodeID(a.ID), Target: did, Kind: graph.EdgeMemberOf})
			for _, t := range a.Tools {
				toolsUsed[t] = append(toolsUsed[t], agentNodeID(a.ID))
			}
		}
		for _, pp := range people {
			label := pp.UserID
			if pp.Name != nil && *pp.Name != "" {
				label = *pp.Name
			} else if pp.Email != nil && *pp.Email != "" {
				label = *pp.Email
			}
			ownedBy := owned[pp.UserID]
			if ownedBy == nil {
				ownedBy = []string{}
			}
			pid := personNodeID(pp.UserID, d.ID)
			p.Nodes = append(p.Nodes, graph.Node{ID: pid, Kind: graph.KindPerson, Label: label, ParentID: &did, Ring: ring(2), Status: "idle",
				Data: map[string]any{"user_id": pp.UserID, "department_id": d.ID.String(), "title": pp.Title, "name": pp.Name, "email": pp.Email, "agents_owned": ownedBy}})
			p.Edges = append(p.Edges, graph.Edge{Source: pid, Target: did, Kind: graph.EdgeMemberOf})
		}
		names := make([]string, 0, len(toolsUsed))
		for n := range toolsUsed {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			ti := tool(n)
			if !ti.known {
				continue // a grant whose module no longer registers the tool
			}
			tid := toolNodeID(n, d.ID)
			status := "idle"
			if !ti.configured {
				status = "needs_setup"
			}
			var setup any
			if ti.setup != "" {
				setup = ti.setup
			}
			p.Nodes = append(p.Nodes, graph.Node{ID: tid, Kind: graph.KindTool, Label: n, ParentID: &did, Ring: ring(4), Status: status,
				Data: map[string]any{"name": n, "module": ti.module, "class": ti.class, "description": ti.desc, "configured": ti.configured,
					"setup_href": setup, "used_by": toolsUsed[n]}})
			for _, a := range toolsUsed[n] {
				p.Edges = append(p.Edges, graph.Edge{Source: a, Target: tid, Kind: graph.EdgeUsesTool})
			}
		}
	}
	// The support ring: agents with no department (the Conductor, module
	// agents), and agents whose department is gone.
	for _, a := range o.agents {
		if a.DeptID != nil && known[*a.DeptID] {
			continue
		}
		p.Nodes = append(p.Nodes, agentNode(a, nil, 0, true, false))
		drawn[a.ID] = true
	}
	for _, a := range o.agents {
		if a.ReportsTo != nil && drawn[a.ID] && drawn[*a.ReportsTo] {
			p.Edges = append(p.Edges, graph.Edge{Source: agentNodeID(a.ID), Target: agentNodeID(*a.ReportsTo), Kind: graph.EdgeReportsTo})
		}
	}
}

// agentStatus mirrors M05's derived status (§4 of M05: never stored):
// paused, running, needs_setup (no model, or a granted tool not set up),
// error (the last run failed), else idle.
func agentStatus(a orgAgent, modelReady bool, tool func(string) (known, configured bool)) string {
	switch {
	case a.State == "paused":
		return "paused"
	case a.Running:
		return "running"
	case !modelReady:
		return "needs_setup"
	}
	for _, t := range a.Tools {
		if k, c := tool(t); k && !c {
			return "needs_setup"
		}
	}
	if a.LastRunOK != nil && !*a.LastRunOK {
		return "error"
	}
	return "idle"
}

// knowledgePart adds the core's folders and pages (§6.3).
func knowledgePart(k *Knowledge, p *graph.Payload) {
	have := map[string]bool{}
	for _, f := range k.Folders {
		have[f.Slug] = true
	}
	for _, f := range k.Folders {
		var parent *string
		if f.ParentSlug != nil && have[*f.ParentSlug] {
			id := folderNodeID(*f.ParentSlug)
			parent = &id
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: folderNodeID(f.Slug), Kind: graph.KindKnowledgeFolder, Label: f.Name, ParentID: parent, Status: "idle",
			Data: map[string]any{"slug": f.Slug, "oe_kind": f.Kind, "signal_count": f.SignalCount}})
	}
	for _, pg := range k.Pages {
		var parent *string
		if pg.Node != "" && have[pg.Node] {
			id := folderNodeID(pg.Node)
			parent = &id
		}
		id := pageNodeID(pg.ID)
		p.Nodes = append(p.Nodes, graph.Node{ID: id, Kind: graph.KindKnowledgePage, Label: titleOr(pg.Title, pg.URI), ParentID: parent, Status: "idle",
			Data: map[string]any{"title": pg.Title, "uri": pg.URI, "genre": pg.Genre, "abstract": pg.Abstract, "modified_at": pg.ModifiedAt,
				"node": pg.Node, "links": pg.Links, "words": pg.Words}})
		if parent != nil {
			p.Edges = append(p.Edges, graph.Edge{Source: id, Target: *parent, Kind: graph.EdgeMemberOf})
		}
	}
	for _, e := range k.Edges {
		ed := graph.Edge{Source: pageNodeID(e.Source), Target: pageNodeID(e.Target), Kind: e.Kind}
		if e.Entity != "" {
			ed.Data = map[string]any{"entity": e.Entity}
		}
		p.Edges = append(p.Edges, ed)
	}
}
