package brain_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func mustUUID(t *testing.T, s string) uuid.UUID {
	t.Helper()
	id, err := uuid.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// W06-53: every W06 response matches its schema in the bundled contract,
// including the brain views' meta and the brain.learned event's data.
func TestW06Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("w06shapes")
	o := e.org(tn)
	e.link(tn, o.lead, e.skill(tn, "shape-skill", "sales"))
	ws := e.oeWS(tn)
	a := e.fake.Seed(ws, "Shape A", "Text.", "sales")
	b := e.fake.Seed(ws, "Shape B", "Text.", "sales")
	e.fake.Seed(ws, "Shape C", "Text.", "inbox")
	e.fake.AddEdge(ws, a, b, "shared_entity", "growth")
	_ = e.state(tn)
	want(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Shape note", "text": "A note."}), http.StatusCreated)
	e.fake.FailRoute("/api/ingest", 500)
	want(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Shape fail", "text": "x"}), http.StatusBadGateway)
	e.fake.FailRoute("/api/ingest", 0)

	P := api
	d := o.sales.String()
	calls := []struct {
		method, path, specPath, code string
		user                         fostest.User
		body                         any
	}{
		{"GET", P + "/graph?view=brain", P + "/graph", "200", tn.member, nil},
		{"GET", P + "/graph?view=brain_core", P + "/graph", "200", tn.member, nil},
		{"GET", P + "/brain/state", P + "/brain/state", "200", tn.member, nil},
		{"GET", P + "/brain/focus/" + d, P + "/brain/focus/{department_id}", "200", tn.member, nil},
		{"GET", P + "/brain/focus/" + o.empty.String(), P + "/brain/focus/{department_id}", "200", tn.member, nil},
		{"GET", P + "/brain/learned", P + "/brain/learned", "200", tn.member, nil},
		{"GET", P + "/brain/learned?limit=1&department_id=" + d, P + "/brain/learned", "200", tn.member, nil},
		{"GET", P + "/brain/coverage", P + "/brain/coverage", "200", tn.member, nil},
		{"GET", P + "/brain/mapping", P + "/brain/mapping", "200", tn.admin, nil},
		{"PUT", P + "/brain/mapping/" + o.finance.String(), P + "/brain/mapping/{department_id}", "200", tn.owner, map[string]any{"mode": "node", "oe_node": "inbox"}},
		{"PUT", P + "/brain/mapping/" + o.empty.String(), P + "/brain/mapping/{department_id}", "409", tn.owner, map[string]any{"mode": "node", "oe_node": "inbox"}},
		{"PUT", P + "/brain/mapping/" + o.empty.String(), P + "/brain/mapping/{department_id}", "400", tn.owner, map[string]any{"mode": "node", "oe_node": "nowhere"}},
		{"PUT", P + "/brain/mapping/" + o.empty.String(), P + "/brain/mapping/{department_id}", "403", tn.admin, map[string]any{"mode": "none"}},
		{"GET", P + "/brain/focus/" + uuid.NewString(), P + "/brain/focus/{department_id}", "404", tn.member, nil},
		{"GET", P + "/brain/learned?limit=99", P + "/brain/learned", "400", tn.member, nil},
	}
	for _, c := range calls {
		got := e.do(c.method, c.path, &c.user, tn.ws, c.body)
		if fmt.Sprint(got.code) != c.code {
			t.Fatalf("%s %s: %d %s", c.method, c.path, got.code, got.body)
		}
		var v any
		if err := json.Unmarshal(got.body, &v); err != nil {
			t.Fatalf("%s %s: %v", c.method, c.path, err)
		}
		sch := sp.response(c.specPath, c.method, c.code)
		if sch == nil {
			t.Fatalf("%s %s %s: no schema in the contract", c.method, c.specPath, c.code)
		}
		for _, bad := range sp.check(sch, v, c.method+" "+c.path) {
			t.Error(bad)
		}
	}
	del := e.do(http.MethodDelete, P+"/brain/mapping/"+o.finance.String(), &tn.owner, tn.ws, nil)
	want(t, del, http.StatusNoContent)
	if len(del.body) != 0 {
		t.Fatalf("204 with a body: %s", del.body)
	}
	if sp.op(P+"/brain/mapping/{department_id}", "DELETE")["responses"].(map[string]any)["204"] == nil {
		t.Fatal("DELETE 204 isn't documented")
	}
	// The brain.learned event's data.
	evs := e.activities(tn, "brain.learned")
	if len(evs) == 0 {
		t.Fatal("no brain.learned event")
	}
	for _, ev := range evs {
		raw, _ := json.Marshal(ev)
		var v any
		_ = json.Unmarshal(raw, &v)
		for _, bad := range sp.check(sp.resolve("#/components/schemas/BrainLearnedEvent"), v, "brain.learned") {
			t.Error(bad)
		}
	}
}

// W06-54: mapping writes are owner only, every other W06 route is member
// read; a viewer gets nothing.
func TestW06RoleMatrix(t *testing.T) {
	e := newEnv(t)
	found := map[string]platform.RouteInfo{}
	for _, r := range e.d.Routes.All() {
		if w06Routes[r.Method+" "+r.Path] {
			found[r.Method+" "+r.Path] = r
		}
	}
	if len(found) != len(w06Routes) {
		t.Fatalf("%d W06 routes registered, want %d: %v", len(found), len(w06Routes), found)
	}
	for k, r := range found {
		wantMin, wantClass := platform.RoleMember, platform.ClassRead
		if strings.Contains(k, "/brain/mapping/") {
			wantMin, wantClass = platform.RoleOwner, platform.ClassWrite
		}
		if r.MinRole != wantMin || r.Class != wantClass || r.Module != "brain" || r.Kind != platform.KindSession {
			t.Errorf("%s: min %s class %s module %s kind %v", k, r.MinRole, r.Class, r.Module, r.Kind)
		}
		if strings.HasPrefix(k, "PUT ") && !r.Idempotent {
			t.Errorf("%s doesn't take Idempotency-Key", k)
		}
	}

	tn := e.tenant("w06roles")
	o := e.org(tn)
	e.seed(tn, 2, "sales")
	viewer := fostest.NewUser(t, e.pool, "w06roles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	reads := []string{"/brain/focus/" + o.sales.String(), "/brain/learned", "/brain/coverage", "/brain/mapping", "/graph?view=brain", "/graph?view=brain_core"}
	for _, u := range []fostest.User{tn.member, tn.manager, tn.admin, tn.owner} {
		for _, p := range reads {
			want(t, e.do(http.MethodGet, api+p, &u, tn.ws, nil), http.StatusOK)
		}
	}
	for _, p := range reads {
		wantErr(t, e.do(http.MethodGet, api+p, &viewer, tn.ws, nil), http.StatusForbidden, "role_required")
	}
	for _, u := range []fostest.User{viewer, tn.member, tn.manager, tn.admin} {
		wantErr(t, e.do(http.MethodPut, api+"/brain/mapping/"+o.sales.String(), &u, tn.ws, map[string]any{"mode": "none"}), http.StatusForbidden, "role_required")
		wantErr(t, e.do(http.MethodDelete, api+"/brain/mapping/"+o.sales.String(), &u, tn.ws, nil), http.StatusForbidden, "role_required")
	}
	want(t, e.do(http.MethodPut, api+"/brain/mapping/"+o.sales.String(), &tn.owner, tn.ws, map[string]any{"mode": "none"}, map[string]string{"Idempotency-Key": "w06-roles-1"}), http.StatusOK)
	want(t, e.do(http.MethodPut, api+"/brain/mapping/"+o.sales.String(), &tn.owner, tn.ws, map[string]any{"mode": "none"}, map[string]string{"Idempotency-Key": "w06-roles-1"}), http.StatusOK)
	want(t, e.do(http.MethodDelete, api+"/brain/mapping/"+o.sales.String(), &tn.owner, tn.ws, nil), http.StatusNoContent)
}

// W06-54: a member of workspace A never sees B's mapping, learned items or
// coverage, and B's departments are 404 from A.
func TestW06TenancyIsolation(t *testing.T) {
	e := newEnv(t)
	type side struct {
		tn     tenant
		sales  string
		marker string
	}
	var sides [2]side
	for i, name := range []string{"iso-a", "iso-b"} {
		tn := e.tenant(name)
		marker := fmt.Sprintf("W06ISO%s", strings.ToUpper(name[4:]))
		sales := e.deptSlug(tn, "Sales "+marker, "sales-"+strings.ToLower(marker), 0)
		ws := e.oeWS(tn)
		e.fake.Seed(ws, "Note "+marker, "Text "+marker, "alpha")
		_ = e.state(tn)
		want(t, e.setMapping(tn, tn.owner, sales, map[string]any{"mode": "node", "oe_node": "alpha"}), http.StatusOK)
		want(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Ingest " + marker, "text": "Hello."}), http.StatusCreated)
		sides[i] = side{tn: tn, sales: sales.String(), marker: marker}
	}
	for i, me := range sides {
		other := sides[1-i]
		for _, p := range []string{"/brain/mapping", "/brain/learned", "/brain/coverage", "/brain/focus/" + me.sales, "/graph?view=brain", "/graph?view=brain_core"} {
			r := e.do(http.MethodGet, api+p, &me.tn.member, me.tn.ws, nil)
			want(t, r, http.StatusOK)
			body := string(r.body)
			if strings.Contains(body, other.marker) || strings.Contains(body, other.sales) || strings.Contains(body, other.tn.ws.String()) {
				t.Fatalf("%s as %s shows the other workspace's data: %s", p, me.marker, body)
			}
			if p != "/brain/focus/"+me.sales && p != "/graph?view=brain_core" && !strings.Contains(body, me.marker) && !strings.Contains(body, me.sales) {
				t.Fatalf("%s as %s doesn't show its own data: %s", p, me.marker, body)
			}
		}
		wantErr(t, e.do(http.MethodGet, api+"/brain/focus/"+other.sales, &me.tn.member, me.tn.ws, nil), http.StatusNotFound, "not_found")
		wantErr(t, e.setMapping(me.tn, me.tn.owner, mustUUID(t, other.sales), map[string]any{"mode": "none"}), http.StatusNotFound, "not_found")
		// The other workspace's own member, asking with A's workspace id, is not a member there.
		wantErr(t, e.do(http.MethodGet, api+"/brain/mapping", &other.tn.member, me.tn.ws, nil), http.StatusNotFound, "not_found")
	}
}
