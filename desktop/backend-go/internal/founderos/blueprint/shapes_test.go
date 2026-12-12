package blueprint_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/blueprint"
)

// M09-A01: every M09 response matches its schema in
// docs/founderos/openapi.yaml, and view=blueprint matches BlueprintGraph.
func TestM09Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	w := e.world("shapes")
	tn := w.tn
	e.rec.reply = "Rep is wired."
	rep := "agent:" + w.rep.ID.String()
	P := api + "/blueprint"
	type call struct {
		method, path, specPath, code string
		body                         any
		hdr                          map[string]string
	}
	calls := []call{
		{"GET", P + "/summary", P + "/summary", "200", nil, nil},
		{"GET", P + "/nodes/" + url.PathEscape(rep), P + "/nodes/{id}", "200", nil, nil},
		{"GET", P + "/nodes/" + url.PathEscape(blueprint.GDepartments), P + "/nodes/{id}", "200", nil, nil},
		{"GET", P + "/nodes/store:postgres", P + "/nodes/{id}", "200", nil, nil},
		{"POST", P + "/ask", P + "/ask", "200", map[string]any{"question": "What does Rep do?", "selected": rep}, map[string]string{"Idempotency-Key": "shape-1"}},
		{"GET", P + "/asks", P + "/asks", "200", nil, nil},
		{"GET", P + "/prefs", P + "/prefs", "200", nil, nil},
		{"PUT", P + "/prefs", P + "/prefs", "200", map[string]any{"level": 3}, nil},
	}
	for _, c := range calls {
		r := e.do(c.method, c.path, &tn.member, tn.ws, c.body, c.hdr)
		if r.code != atoi(c.code) {
			t.Fatalf("%s %s: %d %s", c.method, c.path, r.code, r.body)
		}
		sch := sp.response(c.specPath, c.method, c.code)
		if sch == nil {
			t.Fatalf("%s %s: no schema for %s", c.method, c.specPath, c.code)
		}
		var v any
		_ = json.Unmarshal(r.body, &v)
		if errs := sp.check(sch, v, c.method+" "+c.specPath); len(errs) > 0 {
			t.Errorf("%s", strings.Join(errs, "\n"))
		}
	}
	r := e.do(http.MethodPost, P+"/recompile", &tn.manager, tn.ws, nil)
	var v any
	_ = json.Unmarshal(r.body, &v)
	if errs := sp.check(sp.response(P+"/recompile", "POST", "202"), v, "recompile"); r.code != 202 || len(errs) > 0 {
		t.Errorf("recompile %d %v", r.code, errs)
	}
	r = e.do(http.MethodGet, api+"/graph?view=blueprint", &tn.member, tn.ws, nil)
	_ = json.Unmarshal(r.body, &v)
	if errs := sp.check(sp.resolve("#/components/schemas/BlueprintGraph"), v, "graph?view=blueprint"); len(errs) > 0 {
		t.Errorf("%s", strings.Join(errs, "\n"))
	}
}

func atoi(s string) int {
	n := 0
	for _, c := range s {
		n = n*10 + int(c-'0')
	}
	return n
}
