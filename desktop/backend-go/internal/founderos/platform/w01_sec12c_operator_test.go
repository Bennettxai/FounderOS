package platform

import (
	"context"
	"net/http"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// TestSystemSaysWhoIsTheInstallOperator is W01-SEC-12c's signal on the web:
// GET /fos/system's install_operator is true only for an owner of the
// workspace who is the install operator (fos_is_operator), the same check
// compute's import makes, so /compute shows Import to that person alone.
func TestSystemSaysWhoIsTheInstallOperator(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	// fos_install_operator is one row per database: keep what was there.
	var prevUser, prevEmail *string
	_ = e.pool.QueryRow(ctx, `SELECT user_id, claim_email FROM fos_install_operator`).Scan(&prevUser, &prevEmail)
	t.Cleanup(func() {
		_, _ = e.pool.Exec(ctx, `DELETE FROM fos_install_operator`)
		if prevUser != nil || prevEmail != nil {
			_, _ = e.pool.Exec(ctx, `INSERT INTO fos_install_operator (user_id, claim_email) VALUES ($1, $2)`, prevUser, prevEmail)
		}
	})
	setOperator := func(u fostest.User) {
		t.Helper()
		if _, err := e.pool.Exec(ctx, `DELETE FROM fos_install_operator`); err != nil {
			t.Fatal(err)
		}
		if _, err := e.pool.Exec(ctx, `INSERT INTO fos_install_operator (user_id, claim_email) VALUES ($1, lower($2))`, u.ID, u.Email); err != nil {
			t.Fatal(err)
		}
	}
	read := func(u *fostest.User, tn tenant) bool {
		t.Helper()
		r := e.do(http.MethodGet, "/api/v1/fos/system", u, tn.ws, nil, nil)
		if r.code != http.StatusOK {
			t.Fatalf("system %d %s", r.code, r.body)
		}
		if cc := r.hdr.Get("Cache-Control"); cc != "no-store" {
			t.Errorf("Cache-Control %q, want no-store (the answer is about the caller)", cc)
		}
		var st struct {
			InstallOperator *bool `json:"install_operator"`
		}
		r.json(t, &st)
		if st.InstallOperator == nil {
			t.Fatalf("no install_operator field: %s", r.body)
		}
		return *st.InstallOperator
	}

	here := e.tenant("sec12c")
	other := e.tenant("sec12c-op")

	// Another workspace's owner is the operator: this owner isn't, and no role here is.
	setOperator(other.owner)
	for name, u := range map[string]*fostest.User{"owner": &here.owner, "admin": &here.admin, "manager": &here.manager, "member": &here.member} {
		if read(u, here) {
			t.Errorf("%s of a workspace whose owner isn't the operator: install_operator true", name)
		}
	}
	if !read(&other.owner, other) {
		t.Error("the operator, as their own workspace's owner: install_operator false")
	}

	// The operator as an admin of this workspace: the owner floor still holds, as for the import.
	fostest.AddMember(t, e.pool, here.ws, other.owner, "admin")
	if read(&other.owner, here) {
		t.Error("the operator as an admin here: install_operator true, but the import needs the owner role")
	}

	// This workspace's owner becomes the operator.
	setOperator(here.owner)
	if !read(&here.owner, here) {
		t.Error("the operator, as this workspace's owner: install_operator false")
	}
	if read(&here.admin, here) || read(&other.owner, other) {
		t.Error("someone other than the operator reads install_operator true")
	}
}
