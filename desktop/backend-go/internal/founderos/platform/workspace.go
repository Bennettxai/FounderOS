package platform

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// WorkspaceHeader carries the active workspace on every /api/v1/fos request.
const WorkspaceHeader = "X-Workspace-ID"

// WorkspaceQuery is the fallback for GET streams: EventSource can't set headers.
const WorkspaceQuery = "workspace_id"

const scopeGinKey = "fos_scope"

// RequireWorkspace is the middleware on every session route under
// /api/v1/fos (§6.2). It reads X-Workspace-ID (or ?workspace_id= on GET),
// checks an active workspace_members row for the session user (the
// workspace owner always counts), loads the role, and puts the scope in the
// context. A workspace the user isn't an active member of is a 404, never a
// 403, so existence doesn't leak. It must run after upstream's auth middleware.
func RequireWorkspace(d *Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		user := middleware.GetCurrentUser(c)
		if user == nil || user.ID == "" {
			Fail(c, Unauthorized("unauthenticated", "Sign in to continue."))
			return
		}
		raw := strings.TrimSpace(c.GetHeader(WorkspaceHeader))
		if raw == "" && (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) {
			raw = strings.TrimSpace(c.Query(WorkspaceQuery))
		}
		if raw == "" {
			Fail(c, BadRequest("workspace_required", "Pick a workspace first (X-Workspace-ID header)."))
			return
		}
		ws, err := uuid.Parse(raw)
		if err != nil {
			Fail(c, NotFound())
			return
		}
		if d == nil || d.DB == nil {
			Fail(c, NotConfigured("The database", ""))
			return
		}
		m, err := lookupMembership(c.Request.Context(), d.DB, ws, user.ID)
		if err != nil {
			Fail(c, Internal(fmt.Errorf("membership: %w", err)))
			return
		}
		var role Role
		switch {
		case m.exists && m.isOwner:
			role = RoleOwner
		case m.exists && m.active:
			role = MemberRole(m.role, m.roleName)
		default:
			Fail(c, NotFound())
			return
		}
		// W01-SEC-06b (D26): an admin or owner needs a verified MFA factor.
		if !mfaGate(c, d, role, user.ID) {
			return
		}
		ctx := WithRoute(c.Request.Context(), c.Request.Method+" "+c.FullPath())
		c.Request = c.Request.WithContext(WithRequestInfo(ctx, c.ClientIP(), c.Request.UserAgent()))
		setScope(c, Scope{WorkspaceID: ws, Actor: ActorUser, UserID: user.ID, Role: role, Demo: d.IsDemo(c.Request.Context(), ws)})
		d.workspaceSeen(c.Request.Context(), ws)
		c.Next()
	}
}

// MemberRole is the role a member row grants someone who isn't the
// workspace's owner (W01-SEC-04b, research 06 F-14): the higher of role and
// role_name, capped at admin. Owner comes only from workspaces.owner_id, so a
// row that says role_name = owner (upstream lets an admin write one) is an
// admin at most.
func MemberRole(role, roleName string) Role {
	return min(max(ParseRole(role), ParseRole(roleName)), RoleAdmin)
}

// RequireRole refuses members below min with 403 (§6.2). Order:
// owner > admin > manager > member.
func RequireRole(min Role) gin.HandlerFunc {
	return func(c *gin.Context) {
		s, ok := ScopeFrom(c.Request.Context())
		if !ok || s.Actor != ActorUser {
			Fail(c, Unauthorized("unauthenticated", "Sign in to continue."))
			return
		}
		if !s.Role.AtLeast(min) {
			Fail(c, Forbidden("role_required", fmt.Sprintf("This needs the %s role or higher.", min)))
			return
		}
		c.Next()
	}
}

func setScope(c *gin.Context, s Scope) {
	c.Set(scopeGinKey, s)
	c.Request = c.Request.WithContext(WithScope(c.Request.Context(), s))
}

// MustScope returns the request scope. Only call it behind RequireWorkspace
// or RequireWorker.
func MustScope(c *gin.Context) Scope {
	s, _ := ScopeFrom(c.Request.Context())
	return s
}
