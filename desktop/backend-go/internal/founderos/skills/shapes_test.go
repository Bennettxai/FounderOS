package skills_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// M08-A01: every M08 response matches its schema in
// docs/founderos/openapi.yaml (the contract check covers route presence,
// x-action-class, x-min-role and Idempotency-Key).
func TestM08Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("shapes")
	sales := e.dept(tn, "Sales", 1)
	rep := e.agent(tn, "Rep", &sales)
	sk := e.create(tn, "shape-skill", "Shapes.", "Sales", "Calls")
	e.create(tn, "base", "Base.", "Sales", "Calls")
	e.link(tn, sk.Slug, rep.ID, "")
	run := e.say(tn, tn.member, rep.ID, `[[tool:skills_load {"slug":"shape-skill"}]]`)
	_ = run
	var imp skills.ImportCreated
	ir := e.importFolder(tn, &tn.manager, map[string]string{"f/fresh/SKILL.md": skillDoc("fresh", "Fresh.")})
	want(t, ir, http.StatusCreated)
	ir.json(t, &imp)

	P := api
	type call struct {
		method, path, specPath, code string
		u                            *fostest.User
		body                         any
		hdr                          map[string]string
	}
	m := &tn.manager
	calls := []call{
		{"GET", P + "/skills", P + "/skills", "200", nil, nil, nil},
		{"GET", P + "/skills/groups", P + "/skills/groups", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill", P + "/skills/{slug}", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill/files", P + "/skills/{slug}/files", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill/files/content?path=SKILL.md", P + "/skills/{slug}/files/content", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill/versions", P + "/skills/{slug}/versions", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill/versions/" + sk.CurrentSHA[:12], P + "/skills/{slug}/versions/{sha}", "200", nil, nil, nil},
		{"GET", P + "/skills/shape-skill/runs", P + "/skills/{slug}/runs", "200", nil, nil, nil},
		{"POST", P + "/skills/propose", P + "/skills/propose", "200", nil, map[string]any{"description": "Shape the calls"}, nil},
		{"POST", P + "/skills", P + "/skills", "201", m, map[string]any{"name": "second", "description": "Two.", "domain": "Sales", "group": "Calls"}, nil},
		{"POST", P + "/skills", P + "/skills", "409", m, map[string]any{"name": "second", "description": "Two.", "domain": "Sales", "group": "Calls"}, nil},
		{"PATCH", P + "/skills/second", P + "/skills/{slug}", "200", m, map[string]any{"status": "live"}, nil},
		{"POST", P + "/skills/shape-skill/deps", P + "/skills/{slug}/deps", "201", m, map[string]any{"builds_on": "base"}, nil},
		{"POST", P + "/skills/base/deps", P + "/skills/{slug}/deps", "409", m, map[string]any{"builds_on": "shape-skill"}, nil},
		{"POST", P + "/skills/second/agents", P + "/skills/{slug}/agents", "201", m, map[string]any{"agent_id": rep.ID.String()}, nil},
		{"POST", P + "/skills/shape-skill/reindex", P + "/skills/{slug}/reindex", "202", m, nil, nil},
		{"POST", P + "/skills/import/" + imp.ImportID.String() + "/commit", P + "/skills/import/{id}/commit", "200", m, map[string]any{}, nil},
		{"GET", P + "/skills/nope", P + "/skills/{slug}", "404", nil, nil, nil},
		{"GET", P + "/graph?view=skills", P + "/graph", "200", nil, nil, nil},
	}
	for _, c := range calls {
		u := c.u
		if u == nil {
			u = &tn.member
		}
		got := e.do(c.method, c.path, u, tn.ws, c.body, c.hdr)
		if fmt.Sprint(got.code) != c.code {
			t.Fatalf("%s %s: %d %s", c.method, c.path, got.code, got.body)
		}
		var v any
		if err := json.Unmarshal(got.body, &v); err != nil {
			t.Fatalf("%s %s: %v", c.method, c.path, err)
		}
		for _, bad := range sp.check(sp.response(c.specPath, c.method, c.code), v, c.method+" "+c.specPath) {
			t.Error(bad)
		}
	}
	// PUT body (200 and the 409 stale shape), and the import's own body.
	cur := e.get(tn, "shape-skill")
	for _, c := range []struct {
		ifMatch, code string
	}{{cur.CurrentSHA, "200"}, {cur.CurrentSHA, "409"}} {
		got := e.putBody(tn, "shape-skill", skillDoc("shape-skill", "Shapes again."), c.ifMatch)
		var v any
		_ = json.Unmarshal(got.body, &v)
		if fmt.Sprint(got.code) != c.code {
			t.Fatalf("put body: %d %s", got.code, got.body)
		}
		for _, bad := range sp.check(sp.response(P+"/skills/{slug}/body", "PUT", c.code), v, "PUT body "+c.code) {
			t.Error(bad)
		}
	}
	var v any
	_ = json.Unmarshal(ir.body, &v)
	for _, bad := range sp.check(sp.response(P+"/skills/import", "POST", "201"), v, "POST import") {
		t.Error(bad)
	}
}

// M08-A02: the §5.1 role matrix.
func TestM08RoleMatrix(t *testing.T) {
	e := newEnv(t)
	n := 0
	for _, r := range e.d.Routes.All() {
		if !strings.HasPrefix(r.Path, api+"/skills") || w07Routes[r.Method+" "+r.Path] {
			continue // W07's routes have their own matrix (TestW07RoleMatrix)
		}
		n++
		if r.Module != "skills" {
			t.Errorf("%s %s module %s", r.Method, r.Path, r.Module)
		}
		readOnly := r.Method == http.MethodGet || r.Path == api+"/skills/propose"
		wantMin := platform.RoleManager
		if readOnly {
			wantMin = platform.RoleMember
		}
		if r.MinRole != wantMin {
			t.Errorf("%s %s min role %s, want %s", r.Method, r.Path, r.MinRole, wantMin)
		}
		if (r.Class == platform.ClassRead) != readOnly {
			t.Errorf("%s %s class %s", r.Method, r.Path, r.Class)
		}
	}
	if n != 19 {
		t.Fatalf("%d M08 routes, want 19", n)
	}
	tn := e.tenant("roles")
	viewer := fostest.NewUser(t, e.pool, "roles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	a := e.agent(tn, "Roles agent", nil)
	i := 0
	for _, u := range []fostest.User{tn.member, tn.manager, tn.admin, tn.owner} {
		for _, p := range []string{"/skills", "/skills/groups", "/graph?view=skills"} {
			want(t, e.do(http.MethodGet, api+p, &u, tn.ws, nil), http.StatusOK)
		}
		want(t, e.do(http.MethodPost, api+"/skills/propose", &u, tn.ws, map[string]any{"description": "Anything at all"}), http.StatusOK)
		create := e.do(http.MethodPost, api+"/skills", &u, tn.ws, map[string]any{"name": fmt.Sprintf("by-%d", i), "description": "x", "domain": "A", "group": "B"})
		if u.ID == tn.member.ID {
			want(t, create, http.StatusForbidden)
			wantErr(t, e.do(http.MethodPost, api+"/skills/by-x/agents", &u, tn.ws, map[string]any{"agent_id": a.ID.String()}), http.StatusForbidden, "role_required")
		} else {
			want(t, create, http.StatusCreated)
			slug := fmt.Sprintf("by-%d", i)
			want(t, e.do(http.MethodPost, api+"/skills/"+slug+"/agents", &u, tn.ws, map[string]any{"agent_id": a.ID.String()}), http.StatusCreated)
			arch := e.do(http.MethodPatch, api+"/skills/"+slug, &u, tn.ws, map[string]any{"status": "archived"})
			if u.ID == tn.manager.ID {
				wantErr(t, arch, http.StatusForbidden, "role_required")
			} else {
				want(t, arch, http.StatusOK)
				want(t, e.do(http.MethodPatch, api+"/skills/"+slug, &u, tn.ws, map[string]any{"status": "live"}), http.StatusOK)
			}
		}
		i++
	}
	for _, p := range []string{"/skills", "/graph?view=skills"} {
		want(t, e.do(http.MethodGet, api+p, &viewer, tn.ws, nil), http.StatusForbidden)
	}
	want(t, e.do(http.MethodPost, api+"/skills/propose", &viewer, tn.ws, map[string]any{"description": "x"}), http.StatusForbidden)
}
