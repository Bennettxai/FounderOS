package firewall

// The demo policy column (W12 §3.4, W01-SEC-10d). Upstream code can't honour
// the demo flag, so every allow-listed upstream route says what happens when
// a request names a demo workspace (in its path or X-Workspace-ID):
//
//	allow   local effects only: it runs as usual
//	shim    it would send, connect or cross workspaces: the demo answers with
//	        a realistic success and no upstream handler runs
//	refuse  anything else: the same 404 as an unknown path
//
// W12 supplies the values; W01 owns the allow-list. A route on the list with
// no policy here fails TestUpstreamDemoPolicy, and a route missing here is
// refused (fail closed).

import (
	"sync/atomic"

	"github.com/gin-gonic/gin"
)

// DemoPolicy is one route's rule for a demo workspace.
type DemoPolicy string

const (
	DemoAllow  DemoPolicy = "allow"
	DemoShim   DemoPolicy = "shim"
	DemoRefuse DemoPolicy = "refuse"
)

// DemoPolicies keys are Key(method, pattern), as the allow-list's.
var DemoPolicies = map[string]DemoPolicy{
	// Session and sign-in: about the caller, never a workspace's rows.
	"GET /api/v1/auth/csrf":                  DemoAllow,
	"GET /api/v1/auth/session":               DemoAllow,
	"POST /api/v1/auth/sign-in/email":        DemoAllow,
	"POST /api/v1/auth/sign-out":             DemoAllow,
	"POST /api/v1/auth/sign-up/email":        DemoAllow,
	"POST /api/v1/auth/forget-password":      DemoAllow,
	"POST /api/v1/auth/reset-password":       DemoAllow,
	"GET /api/v1/auth/google":                DemoAllow,
	"GET /api/v1/auth/google/callback/login": DemoAllow,
	"GET /api/v1/auth/oauth/google/callback": DemoAllow,
	"GET /api/v1/auth/config":                DemoAllow,
	"POST /api/v1/auth/local":                DemoAllow,

	// Workspaces: listing and switching are local.
	"GET /api/v1/workspaces":            DemoAllow,
	"POST /api/v1/workspaces":           DemoAllow, // makes a new real workspace; names no demo one
	"GET /api/v1/workspaces/{}/members": DemoAllow,
	"GET /api/v1/workspaces/{}/invites": DemoAllow,

	// Would invite, change or remove people: shimmed.
	"POST /api/v1/workspaces/{}/invites":       DemoShim,
	"DELETE /api/v1/workspaces/{}/invites/{}":  DemoShim,
	"PUT /api/v1/workspaces/{}/members/{}":     DemoShim,
	"DELETE /api/v1/workspaces/{}/members/{}":  DemoShim,
	"POST /api/v1/workspaces/invites/accept":   DemoShim,
	"POST /api/v1/workspaces/invites/validate": DemoShim,

	// Notifications: read and mark read are local.
	"GET /api/v1/notifications":                       DemoAllow,
	"GET /api/v1/notifications/stream":                DemoAllow,
	"GET /api/v1/notifications/unread-count":          DemoAllow,
	"GET /api/v1/notifications/preferences":           DemoAllow,
	"PUT /api/v1/notifications/preferences":           DemoAllow,
	"GET /api/v1/notifications/push/vapid-public-key": DemoAllow,
	// W14: marking read is local; a push subscription names an outside push
	// service, so a demo scope never stores one (W14-28, SEC-10).
	"POST /api/v1/notifications/{}/read":          DemoAllow,
	"POST /api/v1/notifications/read-all":         DemoAllow,
	"POST /api/v1/notifications/push/subscribe":   DemoShim,
	"POST /api/v1/notifications/push/unsubscribe": DemoShim,

	// Onboarding: reading is local; a new session would scan the inbox.
	"GET /api/v1/onboarding/status":      DemoAllow,
	"GET /api/v1/onboarding/sessions/{}": DemoAllow,
	"POST /api/v1/onboarding/sessions":   DemoShim,

	// Integrations: reading is local; connecting is shimmed by Connections.
	"GET /api/v1/integrations/providers": DemoAllow,
	"GET /api/v1/integrations/status":    DemoAllow,
	"GET /api/v1/integrations/connected": DemoAllow,

	// Refused for a demo workspace (each listed so the choice is explicit):
	// the M10 OAuth callbacks would store a real provider's token (the demo
	// workspace connects without leaving FounderOS), OSA is upstream's agent
	// runtime, and Canopy runs coding agents as the host user (hidden in a
	// demo workspace, W12 Q5).
	"GET /api/v1/integrations/google/callback":    DemoRefuse,
	"GET /api/v1/integrations/microsoft/callback": DemoRefuse,
	"GET /api/v1/integrations/notion/callback":    DemoRefuse,
	"GET /api/v1/integrations/slack/callback":     DemoRefuse,
	"GET /api/v1/integrations/linear/callback":    DemoRefuse,
	"GET /api/v1/integrations/hubspot/callback":   DemoRefuse,
	"GET /api/v1/integrations/clickup/callback":   DemoRefuse,
	"GET /api/v1/integrations/airtable/callback":  DemoRefuse,
	"GET /api/v1/auth/slack/callback":             DemoRefuse,
	"GET /api/v1/auth/notion/callback":            DemoRefuse,
	"GET /api/v1/auth/microsoft/callback":         DemoRefuse,
	"GET /api/v1/auth/linear/callback":            DemoRefuse,
	"GET /api/v1/osa/health":                      DemoRefuse,
	"GET /api/v1/osa/modes":                       DemoRefuse,
	"GET /canopy":                                 DemoRefuse,
	"GET /canopy/{*}":                             DemoRefuse,
	"POST /canopy/{*}":                            DemoRefuse,
	"PUT /canopy/{*}":                             DemoRefuse,
	"PATCH /canopy/{*}":                           DemoRefuse,
	"DELETE /canopy/{*}":                          DemoRefuse,

	// Liveness: no workspace.
	"GET /health":  DemoAllow,
	"GET /ready":   DemoAllow,
	"GET /healthz": DemoAllow,
	"GET /readyz":  DemoAllow,
}

// PolicyFor is key's demo policy; a route with none is refused.
func PolicyFor(key string) DemoPolicy {
	if p, ok := DemoPolicies[key]; ok {
		return p
	}
	return DemoRefuse
}

// DemoGate applies the policy. It reports whether it answered the request
// (a shim or a refusal); false lets the route run.
type DemoGate interface {
	Gate(c *gin.Context, key string, p DemoPolicy) (answered bool)
}

var demoGate atomic.Pointer[gateBox]

type gateBox struct{ g DemoGate }

// SetDemoGate installs the gate (founderos.Install); nil removes it.
func SetDemoGate(g DemoGate) {
	if g == nil {
		demoGate.Store(nil)
		return
	}
	demoGate.Store(&gateBox{g: g})
}

// NotFound writes the firewall's 404, the same as an unknown path.
func NotFound(c *gin.Context) {
	c.Header("Content-Type", "text/plain")
	c.AbortWithStatus(404)
	_, _ = c.Writer.Write(notFoundBody)
}

func gateDemo(c *gin.Context, key string) bool {
	b := demoGate.Load()
	if b == nil || b.g == nil {
		return false
	}
	return b.g.Gate(c, key, PolicyFor(key))
}
