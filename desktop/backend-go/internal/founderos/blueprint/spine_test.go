package blueprint

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// W08-07: the compiler names the operator (the owner's person node) and the
// spine "Trace the chain" walks: operator to core, core to Conductor,
// Conductor to every department in their order. The operator stays a person
// node, drawn once.
func TestBlueprintOperatorAndSpine(t *testing.T) {
	f := newFixture()
	p := f.compile(t)
	core := CoreID(f.ws)
	cond := "agent:" + uid(20).String()
	sales, ops := "department:"+uid(10).String(), "department:"+uid(11).String()
	m := p.Meta.BlueprintSpineMeta
	if m == nil || m.OperatorID == nil || *m.OperatorID != "person:u1" {
		t.Fatalf("operator_id %+v, want person:u1 (the owner)", m)
	}
	want := []graph.SpineStep{
		{From: "person:u1", To: []string{core}},
		{From: core, To: []string{cond}},
		{From: cond, To: []string{sales, ops}},
	}
	if got, w := spineString(m.Spine), spineString(want); got != w {
		t.Fatalf("spine\n got %s\nwant %s", got, w)
	}
	// Every step names drawn nodes, and the operator is drawn exactly once.
	seen := map[string]int{}
	for _, n := range p.Nodes {
		seen[n.ID]++
	}
	for _, s := range m.Spine {
		for _, id := range append([]string{s.From}, s.To...) {
			if seen[id] != 1 {
				t.Fatalf("spine names %s, drawn %d times", id, seen[id])
			}
		}
	}

	// The JSON is the contract's: operator_id and spine in meta.
	b, _ := json.Marshal(p.Meta)
	var raw map[string]any
	_ = json.Unmarshal(b, &raw)
	if raw["operator_id"] != "person:u1" {
		t.Fatalf("meta.operator_id %v", raw["operator_id"])
	}
	if steps, _ := raw["spine"].([]any); len(steps) != 3 {
		t.Fatalf("meta.spine %v", raw["spine"])
	}

	// No owner node: operator_id is null and the spine starts at the core.
	f = newFixture()
	f.people = f.people[1:]
	m = f.compile(t).Meta.BlueprintSpineMeta
	if m.OperatorID != nil || len(m.Spine) == 0 || m.Spine[0].From != core {
		t.Fatalf("no owner: %+v", m)
	}
	b, _ = json.Marshal(f.compile(t).Meta)
	if !strings.Contains(string(b), `"operator_id":null`) {
		t.Fatalf("operator_id is not null in %s", b)
	}

	// No Conductor: the core reaches the departments itself.
	f = newFixture()
	f.agents = f.agents[1:]
	m = f.compile(t).Meta.BlueprintSpineMeta
	if got, w := spineString(m.Spine), spineString([]graph.SpineStep{{From: "person:u1", To: []string{core}}, {From: core, To: []string{sales, ops}}}); got != w {
		t.Fatalf("no Conductor\n got %s\nwant %s", got, w)
	}

	// A fresh install: the core alone, an empty spine (never null).
	f = newFixture()
	f.depts, f.agents, f.people = nil, nil, nil
	m = f.compile(t).Meta.BlueprintSpineMeta
	if m.OperatorID != nil || m.Spine == nil || len(m.Spine) != 0 {
		t.Fatalf("fresh install: %+v", m)
	}
}

func spineString(s []graph.SpineStep) string {
	parts := make([]string, 0, len(s))
	for _, st := range s {
		parts = append(parts, st.From+">"+strings.Join(st.To, ","))
	}
	return strings.Join(parts, " | ")
}
