package blueprint

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// Compile runs cs and assembles the blueprint payload (§6.1 to §6.4):
// containers (workspace, this install, each M06 computer by name, cloud),
// groups, things and edges, with the sources' states and validation
// problems in meta. It never fails: a failing contributor leaves its source
// unavailable, and problems never stop the render.
func Compile(ctx context.Context, in Input, cs []Contributor, timeout time.Duration) graph.Payload {
	if timeout <= 0 {
		timeout = ContributorTimeout
	}
	return assemble(in, runContributors(ctx, in, cs, timeout))
}

// structural groups, before any registry's own groups.
func structuralGroups() []graph.Group {
	g := func(id, label, container string, parent *string, level int, kinds ...string) graph.Group {
		return graph.Group{ID: id, Label: label, ContainerID: container, ParentID: parent, Level: level, KindFilter: kinds, Members: []string{}}
	}
	return []graph.Group{
		g(GDepartments, "Departments", CWorkspace, nil, 1, graph.KindDepartment, graph.KindAgent),
		g(GUnassigned, "Unassigned agents", CWorkspace, graph.Ptr(GDepartments), 2, graph.KindAgent),
		g(GSkills, "Skills", CWorkspace, nil, 1, graph.KindSkill),
		g(GPeople, "People", CWorkspace, nil, 3, graph.KindPerson),
		g(GStores, "Stores", CInstall, nil, 1, graph.KindStore),
		g(GDaemons, "Daemons", CInstall, nil, 1, graph.KindDaemon),
		g(GConnectors, "Connectors", CCloud, nil, 1, graph.KindConnector),
		g(GModels, "Models", CCloud, nil, 1, graph.KindModel),
		g(GCloudStores, "Cloud stores", CCloud, nil, 1, graph.KindStore),
	}
}

// registryOfKind is the registry a node kind comes from (for edges into a
// failed source). Computers come from two registries: M06 and this
// install's machine (services).
func registryOfID(id string) []string {
	k, rest, _ := strings.Cut(id, ":")
	switch k {
	case graph.KindCore:
		return []string{RegWorkspace}
	case graph.KindDepartment:
		return []string{RegDepartments}
	case graph.KindAgent:
		return []string{RegAgents}
	case graph.KindPerson:
		return []string{RegPeople}
	case graph.KindSkill:
		return []string{RegSkills}
	case graph.KindConnector:
		return []string{RegConnectors}
	case graph.KindModel:
		return []string{RegModels}
	case graph.KindComputer:
		if rest == "install" {
			return []string{RegServices}
		}
		return []string{RegComputers}
	case graph.KindStore, graph.KindDaemon:
		return []string{RegServices}
	}
	return nil
}

func assemble(in Input, results []result) graph.Payload {
	now := in.Now.UTC()
	groups := structuralGroups()
	var containers []graph.Container
	var nodes []graph.Node
	var edges []graph.Edge
	optional := map[string]bool{}
	failed := map[string]string{}
	sources := make([]graph.SourceState, 0, len(results))
	for _, r := range results {
		st := graph.SourceState{Registry: r.c.Name(), State: "ok", Groups: nonNil(r.c.Groups())}
		if r.err != nil {
			msg := r.err.Error()
			st.State, st.Error = "unavailable", &msg
			failed[r.c.Name()] = msg
			sources = append(sources, st)
			continue
		}
		st.Rows = r.part.Rows
		sources = append(sources, st)
		nodes = append(nodes, r.part.Nodes...)
		edges = append(edges, r.part.Edges...)
		groups = append(groups, r.part.Groups...)
		containers = append(containers, r.part.Containers...)
		for id := range r.part.Optional {
			optional[id] = true
		}
	}

	// The workspace's pillar edges: the core to each department and to the
	// Conductor, read from the rows the other contributors drew.
	core := CoreID(in.Workspace)
	for _, n := range nodes {
		switch {
		case n.Kind == graph.KindDepartment:
			edges = append(edges, graph.Edge{Source: core, Target: n.ID, Kind: graph.EdgePillar})
		case n.Kind == graph.KindAgent && n.Data["builtin_key"] == "conductor":
			edges = append(edges, graph.Edge{Source: core, Target: n.ID, Kind: graph.EdgePillar})
		}
	}

	// Optional nodes (not set up, used by nothing) are not drawn.
	if len(optional) > 0 {
		used := map[string]bool{}
		for _, e := range edges {
			used[e.Source], used[e.Target] = true, true
		}
		kept := nodes[:0:0]
		for _, n := range nodes {
			if optional[n.ID] && !used[n.ID] {
				continue
			}
			kept = append(kept, n)
		}
		nodes = kept
	}

	skip := func(id string) bool {
		for _, reg := range registryOfID(id) {
			if _, bad := failed[reg]; bad {
				return true
			}
		}
		return false
	}
	problems := Validate(nodes, edges, skip)
	for reg, msg := range failed {
		problems = append(problems, graph.Problem{Code: ProblemSourceFailed, Message: "The " + reg + " source is unavailable: " + msg})
	}
	sort.SliceStable(problems, func(i, j int) bool { return problems[i].Code < problems[j].Code })
	nodes, edges = sanitize(nodes, edges)

	// Groups: unique by id (a registry's own groups after the structural
	// ones), members from each node's group_id.
	gi := map[string]int{}
	gs := make([]graph.Group, 0, len(groups))
	for _, g := range groups {
		if _, dup := gi[g.ID]; dup {
			continue
		}
		if g.Members == nil {
			g.Members = []string{}
		}
		gi[g.ID] = len(gs)
		gs = append(gs, g)
	}
	for i := range nodes {
		gid, _ := nodes[i].Data["group_id"].(string)
		if gid == "" {
			continue
		}
		j, ok := gi[gid]
		if !ok && nodes[i].Kind == graph.KindAgent {
			// The department's group is missing (its source failed): the
			// agent stays under Departments.
			gid, j, ok = GDepartments, gi[GDepartments], true
			nodes[i].Data["group_id"] = gid
		}
		if !ok {
			nodes[i].Data["group_id"] = ""
			continue
		}
		gs[j].Members = append(gs[j].Members, nodes[i].ID)
	}
	for reg, msg := range failed {
		for _, r := range results {
			if r.c.Name() != reg {
				continue
			}
			for _, gid := range r.c.Groups() {
				if j, ok := gi[gid]; ok {
					m := msg
					gs[j].Unavailable = &m
				}
			}
		}
	}
	gs = pruneGroups(gs)

	// Containers in order: workspace, this install, computers by name, cloud.
	nodeSet := map[string]bool{}
	for _, n := range nodes {
		nodeSet[n.ID] = true
	}
	ws := graph.Container{ID: CWorkspace, Kind: ContainerWorkspace, Label: "Workspace", Members: []string{}}
	for _, n := range nodes {
		if n.ID == core {
			ws.Label = n.Label
			ws.NodeID = graph.Ptr(core)
		}
	}
	install := graph.Container{ID: CInstall, Kind: ContainerMachine, Label: "This install", Members: []string{}}
	if nodeSet[InstallID] {
		install.NodeID = graph.Ptr(InstallID)
	}
	sort.SliceStable(containers, func(i, j int) bool { return containers[i].Label < containers[j].Label })
	ordered := append([]graph.Container{ws, install}, containers...)
	ordered = append(ordered, graph.Container{ID: CCloud, Kind: ContainerCloud, Label: "Cloud", Members: []string{}})
	out := make([]graph.Container, 0, len(ordered))
	for _, c := range ordered {
		for _, g := range gs {
			if g.ContainerID == c.ID && g.ParentID == nil {
				c.Members = append(c.Members, g.ID)
			}
		}
		if len(c.Members) == 0 && c.NodeID == nil {
			continue // nothing there (cloud on a fresh install)
		}
		o := len(out)
		c.Order = &o
		out = append(out, c)
	}

	keyParts := make([]string, 0, len(gs))
	for _, g := range gs {
		keyParts = append(keyParts, g.ID+"="+strings.Join(g.Members, ","))
	}
	return graph.Payload{Nodes: nodes, Edges: edges, Meta: graph.Meta{
		CompiledAt: &now, Containers: out, Groups: gs, Problems: problems, Sources: sources, KeyParts: keyParts,
		Stats: map[string]*int64{}, BlueprintSpineMeta: spineOf(nodes, edges, core),
	}}
}

// spineOf is the chain of command (W08-07): the operator (the owner's person
// node, the first by name when several people own the workspace) commands the
// workspace's core, the core routes to Conductor (the agent with a pillar
// edge from the core), and Conductor to each department in the order the
// departments were read. With no Conductor the core reaches the departments
// itself; with no owner node the spine starts at the core. It reads only the
// compiled nodes and edges, so a failed source shortens it and never adds a
// step to a node that isn't drawn.
func spineOf(nodes []graph.Node, edges []graph.Edge, core string) *graph.BlueprintSpineMeta {
	out := &graph.BlueprintSpineMeta{Spine: []graph.SpineStep{}}
	drawn := map[string]bool{}
	for _, n := range nodes {
		drawn[n.ID] = true
	}
	for _, n := range nodes {
		if n.Kind == graph.KindPerson && factsOf(&n)["role"] == "owner" {
			out.OperatorID = graph.Ptr(n.ID)
			break
		}
	}
	if !drawn[core] {
		return out
	}
	if out.OperatorID != nil {
		out.Spine = append(out.Spine, graph.SpineStep{From: *out.OperatorID, To: []string{core}})
	}
	conductor := ""
	var depts []string
	for _, e := range edges {
		if e.Source != core || e.Kind != graph.EdgePillar || !drawn[e.Target] {
			continue
		}
		if strings.HasPrefix(e.Target, graph.KindAgent+":") {
			if conductor == "" {
				conductor = e.Target
			}
		} else if strings.HasPrefix(e.Target, graph.KindDepartment+":") {
			depts = append(depts, e.Target)
		}
	}
	router := core
	if conductor != "" {
		out.Spine = append(out.Spine, graph.SpineStep{From: core, To: []string{conductor}})
		router = conductor
	}
	if len(depts) > 0 {
		out.Spine = append(out.Spine, graph.SpineStep{From: router, To: depts})
	}
	return out
}

// pruneGroups drops groups with nothing in them (no members, no kept child
// groups) unless their source failed, so an unavailable group still shows.
func pruneGroups(gs []graph.Group) []graph.Group {
	for {
		children := map[string]int{}
		for _, g := range gs {
			if g.ParentID != nil {
				children[*g.ParentID]++
			}
		}
		kept := gs[:0:0]
		for _, g := range gs {
			if len(g.Members) == 0 && children[g.ID] == 0 && g.Unavailable == nil && g.NodeID == nil {
				continue
			}
			kept = append(kept, g)
		}
		if len(kept) == len(gs) {
			return kept
		}
		gs = kept
	}
}

// workspaceOf is the compile input for a graph build.
func inputFor(ws uuid.UUID, now time.Time) Input { return Input{Workspace: ws, Now: now} }
