package platform

// FounderOS 2.1 W01-SEC-04b (research 06 F-14): owner comes only from
// workspaces.owner_id. A member row saying role or role_name = owner (which
// upstream's member PUT let an admin write) resolves to admin at most.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func TestRoleNameOwnerIsNotOwner(t *testing.T) {
	pool := fostest.DB(t)
	d := NewDeps(ConfigFrom(func(string) string { return "" }), fostest.AppFor(t, pool), nil, nil)
	e := gin.New()
	g := e.Group("/api/v1/fos", middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), RequireWorkspace(d))
	g.GET("/whoami", func(c *gin.Context) {
		s, _ := ScopeFrom(c.Request.Context())
		c.String(http.StatusOK, s.Role.String())
	})
	g.GET("/owner-only", RequireRole(RoleOwner), func(c *gin.Context) { c.String(http.StatusOK, "ran") })

	owner := fostest.NewUser(t, pool, "f14-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "f14")
	climber := fostest.NewUser(t, pool, "f14-climber")
	call := func(u fostest.User, path string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(u.Cookie())
		req.Header.Set(WorkspaceHeader, ws.String())
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}

	cases := []struct{ role, roleName, want string }{
		{"admin", "owner", "admin"},  // role_name says owner
		{"owner", "admin", "admin"},  // role says owner
		{"owner", "owner", "admin"},  // both say owner
		{"member", "owner", "admin"}, // a member whose role_name was set to owner
		{"manager", "manager", "manager"},
		{"admin", "admin", "admin"},
	}
	for _, tc := range cases {
		if _, err := pool.Exec(t.Context(), `
			INSERT INTO workspace_members (workspace_id, user_id, role, role_name, status) VALUES ($1, $2, $3, $4, 'active')
			ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role, role_name = EXCLUDED.role_name`,
			ws, climber.ID, tc.role, tc.roleName); err != nil {
			t.Fatal(err)
		}
		if code, got := call(climber, "/api/v1/fos/whoami"); code != http.StatusOK || got != tc.want {
			t.Errorf("role %q, role_name %q: resolved %d %q, want %q", tc.role, tc.roleName, code, got, tc.want)
		}
		if code, got := call(climber, "/api/v1/fos/owner-only"); code != http.StatusForbidden || got == "ran" {
			t.Errorf("role %q, role_name %q: an owner-only route answered %d %q, want 403", tc.role, tc.roleName, code, got)
		}
	}
	// The real owner (workspaces.owner_id) is still the owner.
	if code, got := call(owner, "/api/v1/fos/whoami"); code != http.StatusOK || got != "owner" {
		t.Errorf("owner_id holder resolved %d %q", code, got)
	}
	if code, got := call(owner, "/api/v1/fos/owner-only"); code != http.StatusOK || got != "ran" {
		t.Errorf("owner_id holder on an owner-only route: %d %q", code, got)
	}
	// And moving owner_id is what makes someone the owner.
	if _, err := pool.Exec(t.Context(), `UPDATE workspaces SET owner_id = $2 WHERE id = $1`, ws, climber.ID); err != nil {
		t.Fatal(err)
	}
	if code, got := call(climber, "/api/v1/fos/whoami"); code != http.StatusOK || got != "owner" {
		t.Errorf("after owner_id moved: %d %q, want owner", code, got)
	}
	for in, want := range map[[2]string]Role{{"owner", ""}: RoleAdmin, {"", "owner"}: RoleAdmin, {"member", "manager"}: RoleManager, {"viewer", ""}: RoleNone} {
		if got := MemberRole(in[0], in[1]); got != want {
			t.Errorf("MemberRole(%q, %q) = %v, want %v", in[0], in[1], got, want)
		}
	}
}
