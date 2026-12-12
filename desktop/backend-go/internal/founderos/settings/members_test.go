package settings_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

func memberPath(u fostest.User) string { return base + "/members/" + u.ID }

func TestRoleChangeRules(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("roles")
	// Nobody grants above their own role.
	wantErr(t, e.do("PATCH", memberPath(a.member), &a.admin, a.ws, map[string]string{"role": "owner"}), 409, "owner_by_transfer")
	wantErr(t, e.do("PATCH", memberPath(a.member), &a.manager, a.ws, map[string]string{"role": "manager"}), 403, "role_required")
	// Admins can't change owners.
	wantErr(t, e.do("PATCH", memberPath(a.owner), &a.admin, a.ws, map[string]string{"role": "member"}), 403, "owner_protected")
	// Admins can raise someone below them up to their own role.
	extra := fostest.NewUser(t, e.pool, "roles-extra")
	fostest.AddMember(t, e.pool, a.ws, extra, "member")
	r := e.do("PATCH", memberPath(extra), &a.admin, a.ws, map[string]string{"role": "admin"})
	want(t, r, 200)
	var m map[string]any
	r.json(t, &m)
	if m["role"] != "admin" || m["email"] == nil {
		t.Fatalf("changed member: %s", r.body)
	}
	wantErr(t, e.do("PATCH", memberPath(extra), &a.admin, a.ws, map[string]string{"role": "viewer"}), 400, "invalid_role")
	// Unknown member, or one of another workspace: 404.
	b := e.tenant("roles-b")
	want(t, e.do("PATCH", memberPath(b.member), &a.owner, a.ws, map[string]string{"role": "member"}), 404)
	// Members list: emails for managers and up, last active for admins and up.
	var list struct {
		Items []map[string]any `json:"items"`
	}
	e.do("GET", base+"/members", &a.member, a.ws, nil).json(t, &list)
	for _, it := range list.Items {
		if _, ok := it["email"]; ok {
			t.Fatalf("member sees email: %v", it)
		}
		if _, ok := it["last_active_at"]; ok {
			t.Fatalf("member sees last active: %v", it)
		}
	}
	e.do("GET", base+"/members", &a.manager, a.ws, nil).json(t, &list)
	if _, ok := list.Items[0]["email"]; !ok {
		t.Fatalf("manager doesn't see email: %v", list.Items[0])
	}
	e.do("GET", base+"/members", &a.admin, a.ws, nil).json(t, &list)
	if len(list.Items) != 5 {
		t.Fatalf("members: %v", list.Items)
	}
	seen := false
	for _, it := range list.Items {
		if _, ok := it["last_active_at"]; ok {
			seen = true
		}
	}
	if !seen {
		t.Fatal("admin sees no last active")
	}
	// Activity of the changed member's actor: the role change was by the admin.
	r = e.do("GET", memberPath(a.admin)+"/activity", &a.admin, a.ws, nil)
	want(t, r, 200)
	var act struct {
		Items []map[string]any `json:"items"`
	}
	r.json(t, &act)
	if len(act.Items) == 0 || act.Items[0]["type"] != "settings.role_changed" {
		t.Fatalf("activity: %s", r.body)
	}
	if _, ok := act.Items[0]["data"]; ok {
		t.Fatal("activity rows carry data")
	}
	wantErr(t, e.do("GET", memberPath(a.admin)+"/activity", &a.manager, a.ws, nil), 403, "role_required")
}

func TestLastOwnerProtected(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("lastowner")
	wantErr(t, e.do("PATCH", memberPath(a.owner), &a.owner, a.ws, map[string]string{"role": "admin"}), 409, "last_owner")
	wantErr(t, e.do("DELETE", memberPath(a.owner), &a.owner, a.ws, map[string]bool{"confirm": true}), 409, "last_owner")
	wantErr(t, e.do("POST", base+"/danger/leave", &a.owner, a.ws, map[string]bool{"confirm": true}), 409, "last_owner")
	// With a second owner (by transfer), the first can step down.
	want(t, e.do("PATCH", memberPath(a.admin), &a.owner, a.ws, map[string]string{"role": "admin"}), 200)
	r := e.do("POST", base+"/danger/transfer-ownership", &a.owner, a.ws, map[string]any{"user_id": a.admin.ID})
	wantErr(t, r, 412, "confirm_required")
	want(t, e.do("POST", base+"/danger/transfer-ownership", &a.owner, a.ws, map[string]any{"user_id": a.admin.ID, "confirm_name": "lastowner-admin", "confirm": true}), 204)
	var owner string
	if err := e.pool.QueryRow(context.Background(), `SELECT owner_id FROM workspaces WHERE id = $1`, a.ws).Scan(&owner); err != nil || owner != a.admin.ID {
		t.Fatalf("owner_id %q, %v", owner, err)
	}
	// The old owner is an admin now and can't act as owner.
	wantErr(t, e.do("POST", base+"/danger/delete-workspace", &a.owner, a.ws, map[string]any{}), 403, "role_required")
	// Removing someone: 412 first, then it runs.
	r = e.do("DELETE", memberPath(a.member), &a.admin, a.ws, nil)
	wantErr(t, r, 412, "confirm_required")
	if e.count(`SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, a.ws, a.member.ID) != 1 {
		t.Fatal("412 removed the member")
	}
	want(t, e.do("DELETE", memberPath(a.member), &a.admin, a.ws, map[string]bool{"confirm": true}), 204)
	want(t, e.do("GET", base+"/profile", &a.member, a.ws, nil), 404)
}

// TestRoleColumnsAgree: role, role_name and role_id move together, and
// role_id is the workspace's seeded role of that name.
func TestRoleColumnsAgree(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("cols")
	e.exec(`SELECT seed_default_workspace_roles($1)`, a.ws)
	want(t, e.do("PATCH", memberPath(a.member), &a.owner, a.ws, map[string]string{"role": "manager"}), 200)
	n := e.count(`SELECT count(*) FROM workspace_members wm JOIN workspace_roles wr ON wr.id = wm.role_id
		WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND wm.role = 'manager' AND wm.role_name = 'manager' AND wr.name = 'manager'`, a.ws, a.member.ID)
	if n != 1 {
		t.Fatal("role, role_name and role_id disagree")
	}
}
