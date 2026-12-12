package blueprint_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// W08-25: view=blueprint's meta carries operator_id and spine, and the
// payload still matches BlueprintGraph in docs/founderos/openapi.yaml. The
// operator is the owner's person node; the spine runs from it to the core
// and on down, and names only this workspace's nodes.
func TestW08Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	w := e.world("w08shapes")
	other := e.world("w08other")
	r := e.do(http.MethodGet, api+"/graph?view=blueprint", &w.tn.member, w.tn.ws, nil)
	if r.code != http.StatusOK {
		t.Fatalf("graph %d %s", r.code, r.body)
	}
	var v any
	_ = json.Unmarshal(r.body, &v)
	if errs := sp.check(sp.resolve("#/components/schemas/BlueprintGraph"), v, "graph?view=blueprint"); len(errs) > 0 {
		t.Fatalf("%s", strings.Join(errs, "\n"))
	}
	var g struct {
		Nodes []struct {
			ID   string `json:"id"`
			Kind string `json:"kind"`
		} `json:"nodes"`
		Meta struct {
			OperatorID *string `json:"operator_id"`
			Spine      []struct {
				From string   `json:"from"`
				To   []string `json:"to"`
			} `json:"spine"`
		} `json:"meta"`
	}
	r.json(t, &g)
	drawn := map[string]bool{}
	core := ""
	for _, n := range g.Nodes {
		drawn[n.ID] = true
		if n.Kind == "core" {
			core = n.ID
		}
	}
	op := "person:" + w.tn.owner.ID
	if g.Meta.OperatorID == nil || *g.Meta.OperatorID != op {
		t.Fatalf("operator_id %v, want %s", g.Meta.OperatorID, op)
	}
	if len(g.Meta.Spine) == 0 || g.Meta.Spine[0].From != op || len(g.Meta.Spine[0].To) != 1 || g.Meta.Spine[0].To[0] != core {
		t.Fatalf("spine %+v does not start operator > core (%s)", g.Meta.Spine, core)
	}
	for _, s := range g.Meta.Spine {
		for _, id := range append([]string{s.From}, s.To...) {
			if !drawn[id] {
				t.Fatalf("spine names %s, which is not a node of this workspace", id)
			}
			if strings.Contains(id, other.tn.ws.String()) || strings.Contains(id, other.tn.owner.ID) {
				t.Fatalf("spine leaks workspace B: %s", id)
			}
		}
	}
}
