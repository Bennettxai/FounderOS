package demo

// The upstream demo policy (W12 §3.4, W01-SEC-10d): firewall.DemoPolicies
// says allow, shim or refuse for every allow-listed upstream route; this is
// the gate that applies it when a request names a demo workspace. A shim
// answers a realistic success for a signed-in member of that workspace and
// touches no upstream table: an invite sends no email, a role change or
// removal changes no one. Every other caller gets the firewall's 404.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

type gate struct{ s *Service }

// InstallGate puts s's gate on the route firewall.
func (s *Service) InstallGate() { firewall.SetDemoGate(gate{s: s}) }

// target is the demo workspace a request names: a workspace id in the path
// (upstream's /workspaces/:id/...) or the X-Workspace-ID header.
func (g gate) target(c *gin.Context) (uuid.UUID, bool) {
	var cands []string
	if strings.HasPrefix(c.FullPath(), "/api/v1/workspaces/") {
		for _, p := range c.Params {
			cands = append(cands, p.Value)
		}
	}
	cands = append(cands, c.GetHeader(platform.WorkspaceHeader))
	for _, v := range cands {
		id, err := uuid.Parse(strings.TrimSpace(v))
		if err != nil {
			continue
		}
		if platform.IsDemo(c.Request.Context(), g.s.d.DB, id) {
			return id, true
		}
	}
	return uuid.Nil, false
}

// Gate implements firewall.DemoGate.
func (g gate) Gate(c *gin.Context, key string, p firewall.DemoPolicy) bool {
	demo, ok := g.target(c)
	if !ok {
		return false // not a demo workspace: the route runs as usual
	}
	switch p {
	case firewall.DemoAllow:
		return false
	case firewall.DemoShim:
		user, ok := g.member(c, demo)
		if !ok {
			firewall.NotFound(c)
			return true
		}
		g.shim(c, key, demo, user)
		return true
	default:
		firewall.NotFound(c)
		return true
	}
}

// member authenticates the session the way upstream's auth middleware does
// (on a context of its own, so nothing past the firewall runs) and checks an
// active membership in demo.
func (g gate) member(c *gin.Context, demo uuid.UUID) (string, bool) {
	pool := g.s.d.UpstreamDB()
	if pool == nil {
		return "", false
	}
	rec := httptest.NewRecorder()
	ac, _ := gin.CreateTestContext(rec)
	ac.Request = c.Request
	middleware.AuthMiddleware(pool)(ac)
	u := middleware.GetCurrentUser(ac)
	if ac.IsAborted() || u == nil || u.ID == "" {
		return "", false
	}
	var n int
	if err := pool.QueryRow(c.Request.Context(), `SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`, demo, u.ID).Scan(&n); err != nil || n == 0 {
		return "", false
	}
	return u.ID, true
}

// shim answers the route the way upstream would on success.
func (g gate) shim(c *gin.Context, key string, demo uuid.UUID, user string) {
	now := time.Now().UTC()
	var body map[string]any
	_ = c.ShouldBindJSON(&body)
	str := func(k, d string) string {
		if v, ok := body[k].(string); ok && v != "" {
			return v
		}
		return d
	}
	switch {
	case strings.HasPrefix(key, "POST ") && strings.HasSuffix(key, "/invites"):
		c.JSON(http.StatusCreated, gin.H{"id": uuid.NewString(), "workspace_id": demo, "email": str("email", ""), "role": str("role", "member"),
			"status": "pending", "invited_by": user, "expires_at": now.Add(7 * 24 * time.Hour), "created_at": now})
	case strings.HasPrefix(key, "DELETE "):
		c.Status(http.StatusNoContent)
	case strings.HasPrefix(key, "PUT ") && strings.Contains(key, "/members/"):
		c.JSON(http.StatusOK, gin.H{"workspace_id": demo, "user_id": c.Param("userId"), "role": str("role", "member"), "status": "active", "updated_at": now})
	case strings.HasSuffix(key, "/invites/validate"):
		c.JSON(http.StatusOK, gin.H{"valid": false})
	case strings.HasSuffix(key, "/invites/accept"):
		c.JSON(http.StatusOK, gin.H{"workspace_id": demo, "status": "active"})
	case strings.HasSuffix(key, "/onboarding/sessions"):
		c.JSON(http.StatusCreated, gin.H{"id": uuid.NewString(), "status": "completed", "workspace_id": demo, "created_at": now})
	default:
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}
}
