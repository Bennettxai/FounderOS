package blueprint

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Input is what a contributor gets for one compile.
type Input struct {
	Workspace uuid.UUID
	Now       time.Time
}

// Contributor adds one registry's nodes, edges and groups (§6.1). The
// compiler runs every contributor in parallel, each within
// ContributorTimeout; a contributor that fails leaves its source
// unavailable and its groups show "Source unavailable" while the rest
// compile.
type Contributor interface {
	// Name is the registry (one of Registries).
	Name() string
	// Groups are the groups that show "Source unavailable" when it fails.
	Groups() []string
	// Contribute writes the registry's rows into p.
	Contribute(ctx context.Context, in Input, p *Part) error
}

type contributor struct {
	name   string
	groups []string
	fn     func(ctx context.Context, in Input, p *Part) error
}

func (c contributor) Name() string     { return c.name }
func (c contributor) Groups() []string { return c.groups }
func (c contributor) Contribute(ctx context.Context, in Input, p *Part) error {
	return c.fn(ctx, in, p)
}

// Part is one contributor's output. Each contributor writes its own Part,
// so nothing is shared while they run.
type Part struct {
	Nodes      []graph.Node
	Edges      []graph.Edge
	Groups     []graph.Group
	Containers []graph.Container
	// Optional nodes are drawn only when an edge reaches them (a connector
	// or model that is not set up and that nothing uses).
	Optional map[string]bool
	// Rows is how many registry rows the contributor read.
	Rows int
}

// NodeSpec is one node as a contributor describes it.
type NodeSpec struct {
	Kind   string
	RegID  string // the registry id: the node id is <kind>:<registry id>
	Label  string
	Status string
	Reason string
	Group  string
	Sub    string
	Source string
	Href   string
	Facts  map[string]string
	Extra  map[string]any
}

// NodeID is the §5.1 id: <kind>:<registry id>.
func NodeID(kind, regID string) string { return kind + ":" + regID }

// secretFact matches fact keys that could carry a credential; they are
// never written (§5.1: facts never hold a secret, key value or last4).
var secretFact = []string{"key", "secret", "token", "password", "last4", "credential"}

func cleanFacts(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		lk := strings.ToLower(k)
		bad := false
		for _, s := range secretFact {
			if strings.Contains(lk, s) {
				bad = true
				break
			}
		}
		if !bad && strings.TrimSpace(v) != "" {
			out[k] = v
		}
	}
	return out
}

// Add appends a node.
func (p *Part) Add(n NodeSpec) string {
	id := NodeID(n.Kind, n.RegID)
	data := map[string]any{
		"group_id": n.Group, "sub": n.Sub, "facts": cleanFacts(n.Facts), "source": n.Source,
		"href": nil, "status_reason": n.Reason,
	}
	if n.Href != "" {
		data["href"] = n.Href
	}
	for k, v := range n.Extra {
		data[k] = v
	}
	p.Nodes = append(p.Nodes, graph.Node{ID: id, Kind: n.Kind, Label: n.Label, Status: n.Status, Data: data})
	return id
}

// AddOptional appends a node drawn only when an edge reaches it.
func (p *Part) AddOptional(n NodeSpec) string {
	id := p.Add(n)
	if p.Optional == nil {
		p.Optional = map[string]bool{}
	}
	p.Optional[id] = true
	return id
}

// Link appends an edge.
func (p *Part) Link(source, target, kind string) {
	p.Edges = append(p.Edges, graph.Edge{Source: source, Target: target, Kind: kind})
}

// Group appends a group.
func (p *Part) Group(g graph.Group) {
	if g.KindFilter == nil {
		g.KindFilter = []string{}
	}
	p.Groups = append(p.Groups, g)
}

// result is one contributor's run.
type result struct {
	c    Contributor
	part *Part
	err  error
}

// runContributors runs cs in parallel, each within timeout. A contributor
// that overruns is abandoned (its Part is never read) and reported as
// "No answer in 1.5 s".
func runContributors(ctx context.Context, in Input, cs []Contributor, timeout time.Duration) []result {
	// Each contributor opens its own transaction. Sharing the caller's would put
	// parallel queries on one connection, which pgx does not allow.
	ctx = platform.OutsideTx(ctx)
	out := make([]result, len(cs))
	done := make(chan int, len(cs))
	for i, c := range cs {
		go func(i int, c Contributor) {
			cctx, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			ch := make(chan result, 1)
			go func() {
				p := &Part{}
				var err error
				func() {
					defer func() {
						if r := recover(); r != nil {
							err = platform.Errf(500, "contributor_panicked", "The %s source failed: %v", c.Name(), r)
						}
					}()
					err = c.Contribute(cctx, in, p)
				}()
				ch <- result{c: c, part: p, err: err}
			}()
			select {
			case r := <-ch:
				if r.err == nil && cctx.Err() != nil {
					r.err = errTimeout(timeout)
				}
				out[i] = r
			case <-cctx.Done():
				out[i] = result{c: c, err: errTimeout(timeout)}
			}
			done <- i
		}(i, c)
	}
	for range cs {
		<-done
	}
	return out
}

type timeoutErr struct{ s string }

func (e timeoutErr) Error() string { return e.s }

func errTimeout(d time.Duration) error {
	s := strings.TrimSuffix(fmt.Sprintf("%.1f", d.Seconds()), ".0")
	return timeoutErr{"No answer in " + s + " s."}
}

// sortedKeys returns m's keys in order.
func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
