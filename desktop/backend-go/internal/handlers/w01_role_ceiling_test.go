package handlers

// FounderOS 2.1 W01-SEC-04b (research 06 F-14): on upstream's workspace
// routes nobody hands out a role at or above their own, nobody changes a
// member at or above them, and owner is never granted (it comes only from
// workspaces.owner_id). PUT /api/v1/workspaces/:id/members/:userId and POST
// /api/v1/workspaces/:id/invites are on the route firewall's allow-list.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/middleware"
	"github.com/rhl/businessos-backend/internal/services"
)

func TestAdminCannotGrantOwnerOrAbove(t *testing.T) {
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	up := fostest.UpstreamFor(t, owner)
	ctx := context.Background()
	t.Setenv("ENVIRONMENT", "development")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	// As bootstrap wires them.
	h.SetWorkspaceService(services.NewWorkspaceService(up))
	h.SetRoleContextService(services.NewRoleContextService(up))
	h.SetInviteService(services.NewWorkspaceInviteService(up))
	h.SetAuditService(services.NewWorkspaceAuditService(up))
	r := gin.New()
	h.registerWorkspaceRoutes(r.Group("/api/v1"), middleware.AuthMiddleware(up))

	boss := fostest.NewUser(t, owner, "f14-boss") // workspaces.owner_id
	ws := fostest.NewWorkspace(t, owner, boss, "f14 handlers")
	if _, err := owner.Exec(ctx, `SELECT seed_default_workspace_roles($1)`, ws); err != nil {
		t.Fatal(err)
	}
	// A custom role ranked above admin (upstream lets roles carry any level).
	if _, err := owner.Exec(ctx, `INSERT INTO workspace_roles (workspace_id, name, display_name, hierarchy_level, permissions)
		VALUES ($1, 'superadmin', 'Super admin', 1, '{}'::jsonb)`, ws); err != nil {
		t.Fatal(err)
	}
	people := map[string]fostest.User{}
	for _, n := range []string{"admin", "admin2", "manager", "member", "member2", "legacy"} {
		people[n] = fostest.NewUser(t, owner, "f14-"+n)
	}
	reset := func() {
		for n, role := range map[string]string{"admin": "admin", "admin2": "admin", "manager": "manager", "member": "member", "member2": "member"} {
			fostest.AddMember(t, owner, ws, people[n], role)
		}
		// legacy: a member row that already says owner (written before this
		// fix) without being owner_id. It counts as an admin, no more.
		fostest.AddMember(t, owner, ws, people["legacy"], "owner")
	}
	reset()
	roleOf := func(u fostest.User) string {
		var role string
		if err := owner.QueryRow(ctx, `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, ws, u.ID).Scan(&role); err != nil {
			t.Fatal(err)
		}
		return role
	}
	call := func(u fostest.User, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(u.Cookie())
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	base := "/api/v1/workspaces/" + ws.String()
	setRole := func(by, target fostest.User, role string) *httptest.ResponseRecorder {
		return call(by, http.MethodPut, base+"/members/"+target.ID, `{"role":"`+role+`"}`)
	}

	// Refused role changes, each leaving the target's row as it was.
	refused := []struct {
		name         string
		by, target   string
		role         string
		targetBefore string
	}{
		{"an admin makes themselves owner", "admin", "admin", "owner", "admin"},
		{"an admin makes a member owner", "admin", "member", "owner", "member"},
		{"an admin grants admin (their own role)", "admin", "member", "admin", "member"},
		{"an admin grants a custom role ranked above admin", "admin", "member", "superadmin", "member"},
		{"an admin demotes another admin", "admin", "admin2", "member", "admin"},
		{"an admin changes the owner", "admin", "boss", "member", "owner"},
		{"a legacy role=owner row grants admin", "legacy", "member", "admin", "member"},
		{"a legacy role=owner row makes someone owner", "legacy", "member2", "owner", "member"},
		{"the owner grants owner", "boss", "member", "owner", "member"},
	}
	for _, tc := range refused {
		reset()
		by, target := people[tc.by], people[tc.target]
		if tc.by == "boss" {
			by = boss
		}
		if tc.target == "boss" {
			target = boss
		}
		w := setRole(by, target, tc.role)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: %d %s, want 403", tc.name, w.Code, w.Body.String())
		}
		if got := roleOf(target); got != tc.targetBefore {
			t.Errorf("%s: the target's role is now %q, want %q", tc.name, got, tc.targetBefore)
		}
	}

	// Allowed: an admin moves a member to manager; the owner makes an admin.
	reset()
	if w := setRole(people["admin"], people["member"], "manager"); w.Code != http.StatusOK || roleOf(people["member"]) != "manager" {
		t.Errorf("an admin grants manager: %d %s", w.Code, w.Body.String())
	}
	if w := setRole(boss, people["member2"], "admin"); w.Code != http.StatusOK || roleOf(people["member2"]) != "admin" {
		t.Errorf("the owner grants admin: %d %s", w.Code, w.Body.String())
	}
	if w := setRole(boss, people["admin2"], "member"); w.Code != http.StatusOK || roleOf(people["admin2"]) != "member" {
		t.Errorf("the owner demotes an admin: %d %s", w.Code, w.Body.String())
	}

	// Invites carry a role below the inviter's.
	reset()
	invite := func(by fostest.User, role string) *httptest.ResponseRecorder {
		return call(by, http.MethodPost, base+"/invites", `{"email":"f14-`+uuid.NewString()[:8]+`@test.invalid","role":"`+role+`"}`)
	}
	countInvites := func() int {
		var n int
		if err := owner.QueryRow(ctx, `SELECT count(*) FROM workspace_invites WHERE workspace_id = $1`, ws).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := countInvites()
	for _, tc := range []struct {
		by   fostest.User
		role string
		name string
	}{
		{people["manager"], "admin", "a manager invites an admin"},
		{people["manager"], "manager", "a manager invites a manager"},
		{people["manager"], "owner", "a manager invites an owner"},
		{people["admin"], "owner", "an admin invites an owner"},
		{people["admin"], "admin", "an admin invites an admin"},
		{boss, "owner", "the owner invites an owner"},
	} {
		if w := invite(tc.by, tc.role); w.Code != http.StatusForbidden {
			t.Errorf("%s: %d %s, want 403", tc.name, w.Code, w.Body.String())
		}
	}
	if n := countInvites(); n != before {
		t.Errorf("refused invites were stored: %d new", n-before)
	}
	if w := invite(people["manager"], "member"); w.Code != http.StatusCreated {
		t.Errorf("a manager invites a member: %d %s", w.Code, w.Body.String())
	}
	if w := invite(people["admin"], "manager"); w.Code != http.StatusCreated {
		t.Errorf("an admin invites a manager: %d %s", w.Code, w.Body.String())
	}
	if w := invite(boss, "admin"); w.Code != http.StatusCreated {
		t.Errorf("the owner invites an admin: %d %s", w.Code, w.Body.String())
	}

	// Adding a member directly follows the same rule.
	outsider := fostest.NewUser(t, owner, "f14-outsider")
	if w := call(people["admin"], http.MethodPost, base+"/members/invite", `{"user_id":"`+outsider.ID+`","role":"admin"}`); w.Code != http.StatusForbidden {
		t.Errorf("an admin adds someone as admin: %d %s", w.Code, w.Body.String())
	}
	var n int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, ws, outsider.ID).Scan(&n); err != nil || n != 0 {
		t.Errorf("the refused add wrote a member row (%d, %v)", n, err)
	}
}
