package blueprint

import (
	"fmt"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// edgeKinds is the §6.4 table: which node kinds each edge kind may join.
var edgeKinds = map[string]struct{ from, to []string }{
	graph.EdgePillar:     {[]string{graph.KindCore}, []string{graph.KindDepartment, graph.KindAgent}},
	graph.EdgeMemberOf:   {[]string{graph.KindAgent, graph.KindPerson}, []string{graph.KindDepartment}},
	graph.EdgeReportsTo:  {[]string{graph.KindAgent}, []string{graph.KindAgent, graph.KindPerson}},
	graph.EdgeUsesSkill:  {[]string{graph.KindAgent}, []string{graph.KindSkill}},
	graph.EdgeUses:       {[]string{graph.KindAgent, graph.KindDaemon}, []string{graph.KindConnector, graph.KindModel, graph.KindStore}},
	graph.EdgeRunsOn:     {[]string{graph.KindAgent, graph.KindDaemon, graph.KindStore}, []string{graph.KindComputer}},
	graph.EdgeReads:      {[]string{graph.KindAgent, graph.KindDaemon}, []string{graph.KindStore}},
	graph.EdgeDeliversTo: {[]string{graph.KindAgent, graph.KindDaemon}, []string{graph.KindStore, graph.KindPerson}},
}

// drawnKinds are the node kinds this view draws (§5.1).
var drawnKinds = map[string]bool{
	graph.KindCore: true, graph.KindDepartment: true, graph.KindAgent: true, graph.KindPerson: true, graph.KindSkill: true,
	graph.KindConnector: true, graph.KindModel: true, graph.KindComputer: true, graph.KindStore: true, graph.KindDaemon: true,
}

func in(v string, set []string) bool {
	for _, s := range set {
		if s == v {
			return true
		}
	}
	return false
}

// Problem codes.
const (
	ProblemDuplicateID  = "duplicate_id"
	ProblemDangling     = "dangling_edge"
	ProblemSelfEdge     = "self_edge"
	ProblemEdgeKind     = "edge_kind_not_allowed"
	ProblemUnknownKind  = "unknown_kind"
	ProblemSourceFailed = "source_unavailable"
)

// Validate is the §6.4 pass (a port of GladOS validateGraph plus the kind
// table). It returns problems and never panics: node ids are unique, every
// edge endpoint exists, no self edges, and each edge kind joins only the
// kinds the table allows. Duplicate edges are not problems; they collapse.
// skip reports endpoints whose registry failed: an edge into a failed
// source is expected and not a problem.
func Validate(nodes []graph.Node, edges []graph.Edge, skip func(id string) bool) []graph.Problem {
	out := []graph.Problem{}
	kind := make(map[string]string, len(nodes))
	for _, n := range nodes {
		id := n.ID
		if _, dup := kind[id]; dup {
			out = append(out, graph.Problem{Code: ProblemDuplicateID, Message: fmt.Sprintf("Two things share the id %s.", id), NodeID: &id})
			continue
		}
		kind[id] = n.Kind
		if !drawnKinds[n.Kind] {
			out = append(out, graph.Problem{Code: ProblemUnknownKind, Message: fmt.Sprintf("%s has kind %q, which the Blueprint does not draw.", n.Label, n.Kind), NodeID: &id})
		}
	}
	for _, e := range edges {
		e := e
		sk, sok := kind[e.Source]
		tk, tok := kind[e.Target]
		switch {
		case e.Source == e.Target:
			id := e.Source
			out = append(out, graph.Problem{Code: ProblemSelfEdge, Message: fmt.Sprintf("%s has a %s edge to itself.", e.Source, kindWords(e.Kind)), NodeID: &id, Edge: &e})
		case !sok || !tok:
			missing := e.Target
			var at *string
			if !sok {
				missing = e.Source
				if tok {
					t := e.Target
					at = &t
				}
			} else {
				s := e.Source
				at = &s
			}
			if skip != nil && skip(missing) {
				continue
			}
			out = append(out, graph.Problem{Code: ProblemDangling, Message: fmt.Sprintf("A %s edge points at %s, which is not in the system.", kindWords(e.Kind), missing), NodeID: at, Edge: &e})
		default:
			rule, ok := edgeKinds[e.Kind]
			if !ok || !in(sk, rule.from) || !in(tk, rule.to) {
				s := e.Source
				out = append(out, graph.Problem{Code: ProblemEdgeKind, Message: fmt.Sprintf("A %s edge can't join a %s to a %s.", kindWords(e.Kind), kindWords(sk), kindWords(tk)), NodeID: &s, Edge: &e})
			}
		}
	}
	return out
}

func kindWords(k string) string { return strings.ReplaceAll(k, "_", " ") }

// sanitize keeps what the §7.4 contract can carry: unique nodes, edges
// between two drawn nodes, no self edges, one edge per (source, target,
// kind), and only §7.4 edge kinds. Problems were already recorded.
func sanitize(nodes []graph.Node, edges []graph.Edge) ([]graph.Node, []graph.Edge) {
	seen := make(map[string]bool, len(nodes))
	outN := make([]graph.Node, 0, len(nodes))
	for _, n := range nodes {
		if seen[n.ID] {
			continue
		}
		seen[n.ID] = true
		outN = append(outN, n)
	}
	known := map[string]bool{}
	for _, k := range graph.EdgeKinds {
		known[k] = true
	}
	type key struct{ s, t, k string }
	dup := map[key]bool{}
	outE := make([]graph.Edge, 0, len(edges))
	for _, e := range edges {
		k := key{e.Source, e.Target, e.Kind}
		if dup[k] || e.Source == e.Target || !seen[e.Source] || !seen[e.Target] || !known[e.Kind] {
			continue
		}
		dup[k] = true
		outE = append(outE, e)
	}
	return outN, outE
}
