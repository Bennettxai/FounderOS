package blueprint

import (
	"fmt"
	"sort"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// index reads a compiled payload for describeScope, find and the
// inspector.
type index struct {
	p          graph.Payload
	nodes      map[string]*graph.Node
	groups     map[string]*graph.Group
	containers map[string]*graph.Container
	out, in    map[string][]graph.Edge
	groupNode  map[string]string // node id -> the group it heads
	core       string
}

func newIndex(p graph.Payload) *index {
	x := &index{p: p, nodes: map[string]*graph.Node{}, groups: map[string]*graph.Group{}, containers: map[string]*graph.Container{},
		out: map[string][]graph.Edge{}, in: map[string][]graph.Edge{}, groupNode: map[string]string{}}
	for i := range p.Nodes {
		n := &p.Nodes[i]
		x.nodes[n.ID] = n
		if n.Kind == graph.KindCore {
			x.core = n.ID
		}
	}
	for i := range p.Meta.Groups {
		g := &p.Meta.Groups[i]
		x.groups[g.ID] = g
		if g.NodeID != nil {
			x.groupNode[*g.NodeID] = g.ID
		}
	}
	for i := range p.Meta.Containers {
		c := &p.Meta.Containers[i]
		x.containers[c.ID] = c
	}
	for _, e := range p.Edges {
		x.out[e.Source] = append(x.out[e.Source], e)
		x.in[e.Target] = append(x.in[e.Target], e)
	}
	return x
}

// Kind labels.
var kindLabels = map[string]string{
	graph.KindCore: "Workspace", graph.KindDepartment: "Department", graph.KindAgent: "Agent", graph.KindPerson: "Person",
	graph.KindSkill: "Skill", graph.KindConnector: "Connector", graph.KindModel: "Model", graph.KindComputer: "Machine",
	graph.KindStore: "Store", graph.KindDaemon: "Daemon", "group": "Group", "container": "Container",
}

// KindLabel is a kind's name in words.
func KindLabel(k string) string {
	if l, ok := kindLabels[k]; ok {
		return l
	}
	return upperFirst(kindWords(k))
}

// StatusLabel is the §5.1 label: connector configured is Key saved, skill
// configured is Draft.
func StatusLabel(kind, status string) string {
	switch status {
	case StatusLive:
		return "Live"
	case StatusConfigured:
		switch kind {
		case graph.KindConnector:
			return "Key saved"
		case graph.KindSkill:
			return "Draft"
		}
		return "Configured"
	case StatusError:
		return "Error"
	case StatusNotSetUp:
		return "Not set up"
	case StatusOff:
		return "Off"
	}
	return upperFirst(kindWords(status))
}

func str(m map[string]any, k string) string {
	v, _ := m[k].(string)
	return v
}

func factsOf(n *graph.Node) map[string]string {
	out := map[string]string{}
	switch f := n.Data["facts"].(type) {
	case map[string]string:
		for k, v := range f {
			out[k] = v
		}
	case map[string]any:
		for k, v := range f {
			if s, ok := v.(string); ok {
				out[k] = s
			}
		}
	}
	return out
}

func (x *index) item(n *graph.Node) ScopeItem {
	st, reason := n.Status, str(n.Data, "status_reason")
	return ScopeItem{ID: n.ID, Name: n.Label, Kind: n.Kind, Status: &st, StatusReason: &reason, What: firstNonEmpty(str(n.Data, "sub"), KindLabel(n.Kind)), Facts: factsOf(n)}
}

// path is the chain from the top (the workspace) down to id: thing, its
// groups, its container, the workspace (§3.4 Trace to the top).
func (x *index) path(id string) []PathStep {
	var up []PathStep
	add := func(id, label, kind string) { up = append(up, PathStep{ID: id, Label: label, Kind: kind}) }
	container := ""
	groupID := ""
	if n, ok := x.nodes[id]; ok {
		add(n.ID, n.Label, n.Kind)
		groupID = str(n.Data, "group_id")
		if gid, heads := x.groupNode[id]; heads && groupID == "" {
			groupID = ""
			container = x.groups[gid].ContainerID
		}
		if c := str(n.Data, "container_id"); c != "" {
			container = c
		}
	} else if g, ok := x.groups[id]; ok {
		add(g.ID, g.Label, "group")
		if g.ParentID != nil {
			groupID = *g.ParentID
		}
		container = g.ContainerID
	} else if c, ok := x.containers[id]; ok {
		container = c.ID
	}
	for seen := 0; groupID != "" && seen < 16; seen++ {
		g, ok := x.groups[groupID]
		if !ok {
			break
		}
		add(g.ID, g.Label, "group")
		container = g.ContainerID
		groupID = ""
		if g.ParentID != nil {
			groupID = *g.ParentID
		}
	}
	if c, ok := x.containers[container]; ok && c.ID != CWorkspace {
		if c.NodeID == nil || *c.NodeID != id {
			if c.NodeID != nil {
				if n, ok := x.nodes[*c.NodeID]; ok {
					add(n.ID, n.Label, n.Kind)
				}
			} else {
				add(c.ID, c.Label, "container")
			}
		}
	}
	if x.core != "" && id != x.core {
		add(x.core, x.nodes[x.core].Label, graph.KindCore)
	}
	for i, j := 0, len(up)-1; i < j; i, j = i+1, j-1 {
		up[i], up[j] = up[j], up[i]
	}
	return up
}

func labels(p []PathStep) []string {
	out := make([]string, len(p))
	for i, s := range p {
		out[i] = s.Label
	}
	return out
}

// thingsIn lists every node inside a group (and its child groups), the
// group's own heading node excluded.
func (x *index) thingsIn(gid string) []*graph.Node {
	var out []*graph.Node
	seen := map[string]bool{}
	var walk func(id string, depth int)
	walk = func(id string, depth int) {
		g, ok := x.groups[id]
		if !ok || depth > 8 {
			return
		}
		for _, m := range g.Members {
			if n, ok := x.nodes[m]; ok && !seen[m] {
				seen[m] = true
				out = append(out, n)
			}
		}
		for _, c := range x.p.Meta.Groups {
			if c.ParentID != nil && *c.ParentID == id {
				walk(c.ID, depth+1)
				if c.NodeID != nil {
					if n, ok := x.nodes[*c.NodeID]; ok && !seen[n.ID] {
						seen[n.ID] = true
						out = append(out, n)
					}
				}
			}
		}
	}
	walk(gid, 0)
	return out
}

// thingsOnContainer lists what a container holds: its groups' things, and
// for a machine the agents that run on it.
func (x *index) thingsOnContainer(cid string) []*graph.Node {
	c, ok := x.containers[cid]
	if !ok {
		return nil
	}
	var out []*graph.Node
	seen := map[string]bool{}
	for _, gid := range c.Members {
		for _, n := range x.thingsIn(gid) {
			if !seen[n.ID] {
				seen[n.ID] = true
				out = append(out, n)
			}
		}
	}
	if c.NodeID != nil {
		for _, e := range x.in[*c.NodeID] {
			if e.Kind == graph.EdgeRunsOn {
				if n, ok := x.nodes[e.Source]; ok && !seen[n.ID] {
					seen[n.ID] = true
					out = append(out, n)
				}
			}
		}
	}
	return out
}

func (x *index) relLine(prefix string, e graph.Edge, out bool) string {
	other := e.Target
	arrow := "→"
	if !out {
		other, arrow = e.Source, "←"
	}
	n, ok := x.nodes[other]
	if !ok {
		return ""
	}
	line := fmt.Sprintf("%s %s: %s (%s, %s)", arrow, kindWords(e.Kind), n.Label, KindLabel(n.Kind), StatusLabel(n.Kind, n.Status))
	if prefix != "" {
		line = prefix + " " + line
	}
	return line
}

func thing(n *graph.Node) ScopeThing {
	return ScopeThing{ID: n.ID, Name: n.Label, Kind: n.Kind, Status: n.Status}
}

// describe is describeScope (§6.5). ok false: id is not in the graph.
func (x *index) describe(id string) (Scope, bool) {
	if id == "" {
		s := Scope{Scope: "the whole system", Kind: "whole", Containers: []ScopeContainer{}}
		for _, c := range x.p.Meta.Containers {
			sc := ScopeContainer{Name: c.Label, What: containerWhat(c), Holds: []string{}}
			for _, gid := range c.Members {
				if g, ok := x.groups[gid]; ok {
					h := fmt.Sprintf("%s (%d)", g.Label, len(x.thingsIn(gid)))
					if g.Unavailable != nil {
						h = fmt.Sprintf("%s (source unavailable: %s)", g.Label, *g.Unavailable)
					}
					sc.Holds = append(sc.Holds, h)
				}
			}
			if c.NodeID != nil {
				var on []string
				for _, e := range x.in[*c.NodeID] {
					if e.Kind == graph.EdgeRunsOn {
						if n, ok := x.nodes[e.Source]; ok && n.Kind == graph.KindAgent {
							on = append(on, n.Label)
						}
					}
				}
				sort.Strings(on)
				if len(on) > 0 {
					sc.Holds = append(sc.Holds, "Agents that run here: "+strings.Join(on, ", "))
				}
			}
			s.Containers = append(s.Containers, sc)
		}
		return s, true
	}
	p := x.path(id)
	var s Scope
	var inside []*graph.Node
	var rels []string
	if n, ok := x.nodes[id]; ok {
		it := x.item(n)
		s = Scope{Scope: n.Label, Kind: n.Kind, Path: labels(p), Item: &it}
		switch {
		case n.Kind == graph.KindCore:
			inside = x.thingsOnContainer(CWorkspace)
		case str(n.Data, "container_id") != "":
			inside = x.thingsOnContainer(str(n.Data, "container_id"))
		case x.groupNode[id] != "":
			inside = x.thingsIn(x.groupNode[id])
		}
		for _, e := range x.out[id] {
			if l := x.relLine("", e, true); l != "" {
				rels = append(rels, l)
			}
		}
		for _, e := range x.in[id] {
			if l := x.relLine("", e, false); l != "" {
				rels = append(rels, l)
			}
		}
	} else if g, ok := x.groups[id]; ok {
		inside = x.thingsIn(id)
		what := fmt.Sprintf("A group of %d things.", len(inside))
		if g.Unavailable != nil {
			what = "Source unavailable: " + *g.Unavailable
		}
		s = Scope{Scope: g.Label, Kind: "group", Path: labels(p), Item: &ScopeItem{ID: g.ID, Name: g.Label, Kind: "group", What: what, Facts: map[string]string{}}}
		rels = x.crossing(inside)
	} else if c, ok := x.containers[id]; ok {
		inside = x.thingsOnContainer(id)
		s = Scope{Scope: c.Label, Kind: "machine", Path: labels(p), Item: &ScopeItem{ID: c.ID, Name: c.Label, Kind: "container", What: containerWhat(*c), Facts: map[string]string{}}}
		if c.Kind != ContainerMachine {
			s.Kind = "group"
		}
		rels = x.crossing(inside)
	} else {
		return Scope{}, false
	}
	sort.SliceStable(inside, func(i, j int) bool { return inside[i].Label < inside[j].Label })
	if len(inside) > ScopeInside {
		s.InsideMore = len(inside) - ScopeInside
		inside = inside[:ScopeInside]
	}
	for _, n := range inside {
		s.Inside = append(s.Inside, thing(n))
	}
	if len(rels) > ScopeRelations {
		s.RelMore = len(rels) - ScopeRelations
		rels = rels[:ScopeRelations]
	}
	s.Relations = rels
	return s, true
}

// crossing lists the edges from things inside a scope to things outside it.
func (x *index) crossing(inside []*graph.Node) []string {
	set := map[string]bool{}
	for _, n := range inside {
		set[n.ID] = true
	}
	var out []string
	for _, n := range inside {
		for _, e := range x.out[n.ID] {
			if !set[e.Target] {
				if l := x.relLine(n.Label, e, true); l != "" {
					out = append(out, l)
				}
			}
		}
		for _, e := range x.in[n.ID] {
			if !set[e.Source] {
				if l := x.relLine(n.Label, e, false); l != "" {
					out = append(out, l)
				}
			}
		}
	}
	return out
}

func containerWhat(c graph.Container) string {
	switch c.Kind {
	case ContainerWorkspace:
		return "The workspace: its departments, agents, skills and people."
	case ContainerCloud:
		return "Outside this install: connectors, models and cloud stores."
	}
	if c.ID == CInstall {
		return "This install's machine: its stores and daemons."
	}
	return "A machine in the Compute registry."
}

// Text renders a scope as the plain context Ask and the chat dock read.
func (s Scope) Text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Scope: %s\n", s.Scope)
	if len(s.Path) > 0 {
		fmt.Fprintf(&b, "Path: %s\n", strings.Join(s.Path, " > "))
	}
	if s.Item != nil {
		st := ""
		if s.Item.Status != nil {
			st = ", " + StatusLabel(s.Item.Kind, *s.Item.Status)
			if s.Item.StatusReason != nil && *s.Item.StatusReason != "" {
				st += " (" + *s.Item.StatusReason + ")"
			}
		}
		fmt.Fprintf(&b, "Item: %s, %s%s. What: %s\n", s.Item.Name, KindLabel(s.Item.Kind), st, s.Item.What)
		if len(s.Item.Facts) > 0 {
			var fs []string
			for _, k := range sortedKeys(s.Item.Facts) {
				fs = append(fs, k+": "+s.Item.Facts[k])
			}
			fmt.Fprintf(&b, "Facts: %s\n", strings.Join(fs, "; "))
		}
	}
	for _, c := range s.Containers {
		fmt.Fprintf(&b, "- %s: %s Holds: %s\n", c.Name, c.What, firstNonEmpty(strings.Join(c.Holds, ", "), "nothing yet"))
	}
	if len(s.Inside) > 0 {
		fmt.Fprintf(&b, "Inside (%d):\n", len(s.Inside)+s.InsideMore)
		for _, t := range s.Inside {
			fmt.Fprintf(&b, "- %s (%s, %s)\n", t.Name, KindLabel(t.Kind), StatusLabel(t.Kind, t.Status))
		}
		if s.InsideMore > 0 {
			fmt.Fprintf(&b, "- and %d more\n", s.InsideMore)
		}
	}
	if len(s.Relations) > 0 {
		fmt.Fprintf(&b, "Relations (%d):\n", len(s.Relations)+s.RelMore)
		for _, r := range s.Relations {
			fmt.Fprintf(&b, "%s\n", r)
		}
		if s.RelMore > 0 {
			fmt.Fprintf(&b, "and %d more\n", s.RelMore)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

// find matches names, sublines and facts (§3.4 Search), at most FindMax.
func (x *index) find(q, kind string) []Hit {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return []Hit{}
	}
	type scored struct {
		n     *graph.Node
		score int
	}
	var hits []scored
	for i := range x.p.Nodes {
		n := &x.p.Nodes[i]
		if kind != "" && n.Kind != kind {
			continue
		}
		name := strings.ToLower(n.Label)
		score := -1
		switch {
		case name == q:
			score = 0
		case strings.HasPrefix(name, q):
			score = 1
		case strings.Contains(name, q):
			score = 2
		case strings.Contains(strings.ToLower(str(n.Data, "sub")), q):
			score = 3
		default:
			for k, v := range factsOf(n) {
				if strings.Contains(strings.ToLower(k+" "+v), q) {
					score = 4
					break
				}
			}
		}
		if score >= 0 {
			hits = append(hits, scored{n, score})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score < hits[j].score
		}
		return hits[i].n.Label < hits[j].n.Label
	})
	out := []Hit{}
	for _, h := range hits {
		if len(out) == FindMax {
			break
		}
		p := x.path(h.n.ID)
		out = append(out, Hit{ID: h.n.ID, Label: h.n.Label, Kind: h.n.Kind, Status: h.n.Status, Path: labels(p)})
	}
	return out
}

// detail is the inspector's node detail (§5.2). ok false: unknown id.
func (x *index) detail(id string) (NodeDetail, bool) {
	sc, ok := x.describe(id)
	if !ok {
		return NodeDetail{}, false
	}
	d := NodeDetail{Path: x.path(id), Relations: map[string][]Relation{}, ScopeText: sc.Text(), Problems: []graph.Problem{}, Inside: nonNilThings(sc.Inside)}
	if sc.Item != nil {
		d.Node = *sc.Item
	}
	if n, ok := x.nodes[id]; ok {
		if h := str(n.Data, "href"); h != "" {
			d.Href = &h
		}
		if s := str(n.Data, "source"); s != "" {
			d.Source = &s
		}
		add := func(e graph.Edge, out bool) {
			other, dir := e.Target, "out"
			if !out {
				other, dir = e.Source, "in"
			}
			o, ok := x.nodes[other]
			if !ok {
				return
			}
			d.Relations[e.Kind] = append(d.Relations[e.Kind], Relation{Dir: dir, OtherID: other, Label: o.Label, Kind: o.Kind, Status: o.Status})
		}
		for _, e := range x.out[id] {
			add(e, true)
		}
		for _, e := range x.in[id] {
			add(e, false)
		}
		for k := range d.Relations {
			rs := d.Relations[k]
			sort.SliceStable(rs, func(i, j int) bool {
				if rs[i].Dir != rs[j].Dir {
					return rs[i].Dir > rs[j].Dir // out first
				}
				return rs[i].Label < rs[j].Label
			})
		}
	}
	for _, p := range x.p.Meta.Problems {
		if (p.NodeID != nil && *p.NodeID == id) || (p.Edge != nil && (p.Edge.Source == id || p.Edge.Target == id)) {
			d.Problems = append(d.Problems, p)
		}
	}
	return d, true
}

func nonNilThings(v []ScopeThing) []ScopeThing {
	if v == nil {
		return []ScopeThing{}
	}
	return v
}
