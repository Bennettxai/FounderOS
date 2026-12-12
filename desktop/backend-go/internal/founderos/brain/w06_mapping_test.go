package brain_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

type mappingItem struct {
	DepartmentID string  `json:"department_id"`
	Mode         string  `json:"mode"`
	OENode       *string `json:"oe_node"`
	Resolved     *string `json:"resolved"`
	Source       string  `json:"source"`
}

type mappingBody struct {
	Items []mappingItem `json:"items"`
	Nodes []struct {
		Slug string `json:"slug"`
		Name string `json:"name"`
	} `json:"nodes"`
}

func (e *env) mapping(tn tenant, u fostest.User) mappingBody {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/mapping", &u, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b mappingBody
	r.json(e.t, &b)
	return b
}

func (b mappingBody) item(id uuid.UUID) mappingItem {
	for _, it := range b.Items {
		if it.DepartmentID == id.String() {
			return it
		}
	}
	return mappingItem{}
}

func (e *env) setMapping(tn tenant, u fostest.User, dept uuid.UUID, body map[string]any) resp {
	e.t.Helper()
	return e.do(http.MethodPut, api+"/brain/mapping/"+dept.String(), &u, tn.ws, body)
}

func s(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

// W06-17: the resolver tries the owner's choice, a case-insensitive name
// match against a top-level node, the department slug equal to the node
// slug, else unmapped; a node maps to at most one department; DELETE goes
// back to automatic matching.
func TestDeptMapResolution(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("resolve")
	ws := e.oeWS(tn)
	for _, n := range []string{"sales-playbooks", "finance", "marketing", "ops"} {
		e.fake.Seed(ws, "Doc in "+n, "Text.", n)
	}
	sales := e.deptSlug(tn, "Sales", "sales", 0)          // nothing matches: the owner maps it
	finance := e.deptSlug(tn, "FINANCE", "money", 1)      // a name match, any case
	ops := e.deptSlug(tn, "Operations", "ops", 2)         // a slug match
	legal := e.deptSlug(tn, "Legal", "legal", 3)          // nothing at all
	marketing := e.deptSlug(tn, "Marketing", "mkt", 4)    // a name match the owner turns off
	company := e.deptSlug(tn, "Sales-playbooks", "sp", 5) // a name match on a node the owner gives Sales

	type exp struct {
		mode, resolved, source string
	}
	check := func(step string, want map[uuid.UUID]exp) {
		t.Helper()
		b := e.mapping(tn, tn.member)
		for id, w := range want {
			it := b.item(id)
			if it.Mode != w.mode || s(it.Resolved) != w.resolved || it.Source != w.source {
				t.Fatalf("%s: %s = mode %s resolved %s source %s, want %+v", step, id, it.Mode, s(it.Resolved), it.Source, w)
			}
		}
	}
	check("automatic", map[uuid.UUID]exp{
		sales:     {"auto", "<nil>", brain.MapNone},
		finance:   {"auto", "finance", brain.MapName},
		ops:       {"auto", "ops", brain.MapSlug},
		legal:     {"auto", "<nil>", brain.MapNone},
		marketing: {"auto", "marketing", brain.MapName},
		company:   {"auto", "sales-playbooks", brain.MapName},
	})
	b := e.mapping(tn, tn.member)
	if len(b.Nodes) < 5 {
		t.Fatalf("nodes %v", b.Nodes)
	}

	// Override: the owner's choice wins over another department's name match.
	r := e.setMapping(tn, tn.owner, sales, map[string]any{"mode": "node", "oe_node": "sales-playbooks"})
	want(t, r, http.StatusOK)
	var it mappingItem
	r.json(t, &it)
	if it.Mode != "node" || s(it.OENode) != "sales-playbooks" || s(it.Resolved) != "sales-playbooks" || it.Source != brain.MapOwner {
		t.Fatalf("PUT answered %+v", it)
	}
	// Override to none.
	want(t, e.setMapping(tn, tn.owner, marketing, map[string]any{"mode": "none"}), http.StatusOK)
	check("overrides", map[uuid.UUID]exp{
		sales:     {"node", "sales-playbooks", brain.MapOwner},
		company:   {"auto", "<nil>", brain.MapNone},
		marketing: {"none", "<nil>", brain.MapNone},
		finance:   {"auto", "finance", brain.MapName},
	})
	// Sales's canopy follows the mapping after the brain event.
	p, m := e.view(tn, "brain")
	if d, _ := m.dept(sales); s(d.OENode) != "sales-playbooks" || d.Mapping != brain.MapOwner || d.FilesShown != 1 {
		t.Fatalf("brain meta for Sales %+v", d)
	}
	if got := p.pagesWhere("department_id", sales.String()); len(got) != 1 {
		t.Fatalf("Sales's files %v", got)
	}

	// The owner takes finance for Legal: Finance falls to its slug, which matches nothing.
	want(t, e.setMapping(tn, tn.owner, legal, map[string]any{"mode": "node", "oe_node": "finance"}), http.StatusOK)
	check("taken from a name match", map[uuid.UUID]exp{
		legal:   {"node", "finance", brain.MapOwner},
		finance: {"auto", "<nil>", brain.MapNone},
	})
	// Back to automatic matching.
	for _, d := range []uuid.UUID{legal, marketing, sales} {
		want(t, e.do(http.MethodDelete, api+"/brain/mapping/"+d.String(), &tn.owner, tn.ws, nil), http.StatusNoContent)
	}
	want(t, e.do(http.MethodDelete, api+"/brain/mapping/"+legal.String(), &tn.owner, tn.ws, nil), http.StatusNoContent) // nothing to clear
	check("cleared", map[uuid.UUID]exp{
		sales:     {"auto", "<nil>", brain.MapNone},
		finance:   {"auto", "finance", brain.MapName},
		legal:     {"auto", "<nil>", brain.MapNone},
		marketing: {"auto", "marketing", brain.MapName},
		company:   {"auto", "sales-playbooks", brain.MapName},
	})
	if n := len(e.activities(tn, "brain.mapping_changed")); n != 6 {
		t.Fatalf("%d mapping activities, want 6 (3 sets, 3 clears)", n)
	}
}

// W06-17: a node another department holds by the owner's choice is 409
// node_taken, naming that department; an unknown node is 400.
func TestDeptMapUniqueNode409(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("unique")
	other := e.tenant("unique-other")
	ws := e.oeWS(tn)
	e.fake.Seed(ws, "A", "Text.", "alpha")
	e.fake.Seed(ws, "B", "Text.", "beta")
	sales := e.deptSlug(tn, "Sales", "sales", 0)
	finance := e.deptSlug(tn, "Finance", "finance", 1)
	foreign := e.deptSlug(other, "Foreign", "foreign", 0)

	want(t, e.setMapping(tn, tn.owner, sales, map[string]any{"mode": "node", "oe_node": "alpha"}), http.StatusOK)
	want(t, e.setMapping(tn, tn.owner, sales, map[string]any{"mode": "node", "oe_node": "alpha"}), http.StatusOK) // the same again
	r := e.setMapping(tn, tn.owner, finance, map[string]any{"mode": "node", "oe_node": "alpha"})
	wantErr(t, r, http.StatusConflict, "node_taken")
	var body struct {
		Error struct {
			Message string         `json:"message"`
			Detail  map[string]any `json:"detail"`
		} `json:"error"`
	}
	r.json(t, &body)
	if body.Error.Detail["department_id"] != sales.String() || body.Error.Detail["name"] != "Sales" || !strings.Contains(body.Error.Message, "Sales") {
		t.Fatalf("409 doesn't name the holder: %s", r.body)
	}
	wantErr(t, e.setMapping(tn, tn.owner, finance, map[string]any{"mode": "node", "oe_node": "nowhere"}), http.StatusBadRequest, "unknown_node")
	wantErr(t, e.setMapping(tn, tn.owner, finance, map[string]any{"mode": "node"}), http.StatusBadRequest, "oe_node_required")
	wantErr(t, e.setMapping(tn, tn.owner, finance, map[string]any{"mode": "maybe"}), http.StatusBadRequest, "invalid_mode")
	wantErr(t, e.setMapping(tn, tn.owner, foreign, map[string]any{"mode": "none"}), http.StatusNotFound, "not_found")
	wantErr(t, e.do(http.MethodDelete, api+"/brain/mapping/"+foreign.String(), &tn.owner, tn.ws, nil), http.StatusNotFound, "not_found")
	want(t, e.setMapping(tn, tn.owner, finance, map[string]any{"mode": "node", "oe_node": "beta"}), http.StatusOK)
	// The index holds it too, under any API.
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_brain_dept_map SET oe_node_slug = 'alpha' WHERE department_id = $1`, finance); err == nil {
		t.Fatal("two departments hold alpha")
	}
	if n := e.count(`SELECT count(*) FROM fos_brain_dept_map WHERE workspace_id = $1`, other.ws); n != 0 {
		t.Fatalf("a write landed in the other workspace: %d", n)
	}
}

// W06-17: mapping writes are owner only; admins see the mapping read-only.
func TestDeptMapOwnerOnly(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("owner")
	ws := e.oeWS(tn)
	e.fake.Seed(ws, "A", "Text.", "alpha")
	sales := e.deptSlug(tn, "Sales", "sales", 0)
	for _, u := range []fostest.User{tn.admin, tn.manager, tn.member} {
		wantErr(t, e.setMapping(tn, u, sales, map[string]any{"mode": "node", "oe_node": "alpha"}), http.StatusForbidden, "role_required")
		wantErr(t, e.do(http.MethodDelete, api+"/brain/mapping/"+sales.String(), &u, tn.ws, nil), http.StatusForbidden, "role_required")
		if b := e.mapping(tn, u); len(b.Items) == 0 {
			t.Fatalf("%s can't read the mapping", u.Email)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_brain_dept_map WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatalf("a refused write landed: %d rows", n)
	}
	want(t, e.setMapping(tn, tn.owner, sales, map[string]any{"mode": "node", "oe_node": "alpha"}), http.StatusOK)
	if it := e.mapping(tn, tn.admin).item(sales); it.Mode != "node" || s(it.Resolved) != "alpha" {
		t.Fatalf("admin reads %+v", it)
	}
	var setBy string
	if err := e.pool.QueryRow(context.Background(), `SELECT set_by FROM fos_brain_dept_map WHERE department_id = $1`, sales).Scan(&setBy); err != nil || setBy != tn.owner.ID {
		t.Fatalf("set_by %q (%v), want the owner", setBy, err)
	}
	want(t, e.do(http.MethodDelete, api+"/brain/mapping/"+sales.String(), &tn.owner, tn.ws, nil), http.StatusNoContent)
}

// W06-17: migration 240 follows the §6 rules: RLS forced with the workspace
// policy, a workspace_id-led key, fos_app grants, and its checks.
func TestW06Migration(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	var rls, forced bool
	if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'fos_brain_dept_map'`).Scan(&rls, &forced); err != nil || !rls || !forced {
		t.Fatalf("rls %v forced %v (%v)", rls, forced, err)
	}
	var pol int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_policy WHERE polrelid = 'fos_brain_dept_map'::regclass AND polname = 'fos_workspace_isolation'`).Scan(&pol); err != nil || pol != 1 {
		t.Fatalf("workspace policy %d (%v)", pol, err)
	}
	var grants int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.role_table_grants WHERE table_name = 'fos_brain_dept_map' AND grantee = 'fos_app' AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')`).Scan(&grants); err != nil || grants != 4 {
		t.Fatalf("fos_app grants %d (%v)", grants, err)
	}
	owner := fostest.NewUser(t, pool, "w06-mig-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "w06 mig")
	var dept uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Mig', 'mig') RETURNING id`, ws).Scan(&dept); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, set_by) VALUES ($1, $2, 'node', 'x')`,
		`INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by) VALUES ($1, $2, 'none', 'a', 'x')`,
		`INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by) VALUES ($1, $2, 'auto', 'a', 'x')`,
		`INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by) VALUES ($1, $2, 'node', '', 'x')`,
		`INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, set_by) VALUES ($1, $2, 'none', '')`,
	} {
		if _, err := pool.Exec(ctx, q, ws, dept); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by) VALUES ($1, $2, 'node', 'a', 'x')`, ws, dept); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM fos_departments WHERE id = $1`, dept); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM fos_brain_dept_map WHERE workspace_id = $1`, ws).Scan(&n)
	if n != 0 {
		t.Fatal("the mapping outlived its department")
	}
}
