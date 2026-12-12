package brain_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M07-A02: the §5.1 role matrix. Every member role may read, search, ask,
// browse files and ingest; retrying someone else's failed ingest needs
// manager. A viewer (no member role) is refused everything.
func TestM07RoleMatrix(t *testing.T) {
	e := newEnv(t)
	wantMin := map[string]platform.Role{}
	for _, r := range e.d.Routes.All() {
		if w06Routes[r.Method+" "+r.Path] {
			continue // W06's routes have their own matrix (TestW06RoleMatrix)
		}
		if r.Path == api+"/brain/events" || r.Path == api+"/brain/replay" {
			continue // 2.2 B's K6 routes have their own matrix (brainevents TestBInstrumentRoleMatrix)
		}
		if strings.HasPrefix(r.Path, api+"/brain") || r.Path == api+"/graph" {
			wantMin[r.Method+" "+r.Path] = r.MinRole
			if r.MinRole != platform.RoleMember {
				t.Errorf("%s %s min role %s, want member (§5.1)", r.Method, r.Path, r.MinRole)
			}
			if r.Module != "brain" && r.Path != api+"/graph" {
				t.Errorf("%s %s module %s", r.Method, r.Path, r.Module)
			}
		}
	}
	if len(wantMin) != 17 {
		t.Fatalf("%d M07 routes, want 17 (16 brain + graph)", len(wantMin))
	}

	tn := e.tenant("roles")
	e.seed(tn, 1, "inbox")
	viewer := fostest.NewUser(t, e.pool, "roles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	for _, u := range []fostest.User{tn.member, tn.manager, tn.admin, tn.owner} {
		for _, p := range []string{"/brain/state", "/brain/stats", "/brain/nodes", "/brain/search?q=growth", "/brain/ingests", "/brain/asks", "/graph?view=knowledge"} {
			if r := e.do(http.MethodGet, api+p, &u, tn.ws, nil); r.code != http.StatusOK {
				t.Fatalf("%s: GET %s = %d %s", u.Email, p, r.code, r.body)
			}
		}
		r := e.do(http.MethodPost, api+"/brain/ingest/text", &u, tn.ws, map[string]any{"title": "By " + u.Email, "text": "Hello."})
		want(t, r, http.StatusCreated)
	}
	for _, p := range []string{"/brain/state", "/brain/search?q=x", "/graph?view=knowledge"} {
		if r := e.do(http.MethodGet, api+p, &viewer, tn.ws, nil); r.code != http.StatusForbidden {
			t.Fatalf("viewer GET %s = %d", p, r.code)
		}
	}
	if r := e.do(http.MethodPost, api+"/brain/ingest/text", &viewer, tn.ws, map[string]any{"title": "x", "text": "y"}); r.code != http.StatusForbidden {
		t.Fatalf("viewer ingest = %d", r.code)
	}

	// Retry: the member who made it, or a manager and above; not another member.
	e.fake.FailRoute("/api/ingest", 500)
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Fails", "text": "Nope."})
	want(t, r, http.StatusBadGateway)
	e.fake.FailRoute("/api/ingest", 0)
	var id string
	if err := e.pool.QueryRow(t.Context(), `SELECT id::text FROM fos_brain_ingests WHERE workspace_id = $1 AND status = 'failed'`, tn.ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	other := fostest.NewUser(t, e.pool, "roles-other")
	fostest.AddMember(t, e.pool, tn.ws, other, "member")
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingests/"+id+"/retry", &other, tn.ws, nil), http.StatusForbidden, "role_required")
	want(t, e.do(http.MethodPost, api+"/brain/ingests/"+id+"/retry", &tn.member, tn.ws, nil), http.StatusAccepted)
	e.s.Wait()
	e.fake.FailRoute("/api/ingest", 500)
	r = e.do(http.MethodPost, api+"/brain/ingest/text", &tn.manager, tn.ws, map[string]any{"title": "Fails again", "text": "Nope."})
	want(t, r, http.StatusBadGateway)
	e.fake.FailRoute("/api/ingest", 0)
	if err := e.pool.QueryRow(t.Context(), `SELECT id::text FROM fos_brain_ingests WHERE workspace_id = $1 AND status = 'failed'`, tn.ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	for _, u := range []fostest.User{tn.admin} {
		want(t, e.do(http.MethodPost, api+"/brain/ingests/"+id+"/retry", &u, tn.ws, nil), http.StatusAccepted)
	}
}
