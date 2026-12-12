package firewall

// Extras are the routes outside the contract that stay mounted, each with its
// reason (W01-SEC-01a). Keys are Key(method, gin pattern).
var Extras = map[string]string{
	"GET /health":  "liveness for the dev scripts, compose healthchecks and the packaged app (cmd/server/health.go); no data",
	"GET /ready":   "readiness: database and Redis reachable (cmd/server/health.go); no data",
	"GET /healthz": "Kubernetes-style liveness (handlers/health.go); no data",
	"GET /readyz":  "Kubernetes-style readiness (handlers/health.go); no data",

	"GET /api/v1/auth/google":                "Google sign-in start (routes_auth.go); upstream's only sign-in besides email, used by the packaged app's browser sign-in",
	"GET /api/v1/auth/google/callback/login": "Google sign-in callback (routes_auth.go); new accounts pass the sign-up gate (W01-SEC-02b)",
	"GET /api/v1/auth/oauth/google/callback": "Google sign-in callback alias matching GOOGLE_REDIRECT_URI (routes_auth.go); same handler",
}

// m10Callbacks are the OAuth callbacks of the nine providers M10 Connections
// connects (spec/modules/M10-connections.md §1: google, microsoft, notion,
// slack, linear, hubspot, fathom, clickup, airtable; fathom has none).
// FounderOS starts each flow itself (POST /fos/connections/:slug/oauth/start);
// the provider then redirects to the URL in that provider's *_REDIRECT_URI,
// which must use the /api/v1 form. The handlers are upstream's and weren't
// re-reviewed here; the upstream tenancy harness (SEC-04a, P7) covers every
// allow-listed upstream route.
var m10Callbacks = []string{
	"/api/v1/integrations/google/callback",
	"/api/v1/integrations/microsoft/callback",
	"/api/v1/integrations/notion/callback",
	"/api/v1/integrations/slack/callback",
	"/api/v1/integrations/linear/callback",
	"/api/v1/integrations/hubspot/callback",
	"/api/v1/integrations/clickup/callback",
	"/api/v1/integrations/airtable/callback",
	// The same four providers' older callbacks under /auth, where upstream's
	// default *_REDIRECT_URI values point (routes_auth.go).
	"/api/v1/auth/slack/callback",
	"/api/v1/auth/notion/callback",
	"/api/v1/auth/microsoft/callback",
	"/api/v1/auth/linear/callback",
}

// canopyRoutes are W13's Canopy passthrough (spec/v2/workstreams/W13 §4.4,
// §6): the patched SPA and a proxy for Canopy's API and socket. Every method
// runs canopy.Service.handle first: a FounderOS session, local operator mode
// (X-FOS-Operator from Electron main, never the source address), the current
// workspace owning the instance, Origin plus Sec-Fetch-Site on every write and
// the socket upgrade, and Canopy's route-group allow-list; then FounderOS's
// cookies and headers are stripped and the shared secret added. A hosted or
// non-loopback server answers 404 on all of them (W13-34).
var canopyRoutes = map[string]string{
	"GET /canopy":        "W13 Canopy: redirects to /canopy/ (no data)",
	"GET /canopy/{*}":    "W13 Canopy: the SPA, its API reads and SSE, and the socket upgrade at /canopy/socket/websocket, behind the operator gate",
	"POST /canopy/{*}":   "W13 Canopy: API writes (sessions, worktree commit, runtimes), operator gate and same-origin check",
	"PUT /canopy/{*}":    "W13 Canopy: API writes, operator gate and same-origin check; key writes answer 403 (Connections owns keys)",
	"PATCH /canopy/{*}":  "W13 Canopy: API writes, operator gate and same-origin check",
	"DELETE /canopy/{*}": "W13 Canopy: API deletes (sessions, worktree cleanup), operator gate and same-origin check",
}

// desktopBootSet is the upstream routes the BusinessOS desktop's /window
// calls while it boots (W13-41's audit: auth session and csrf, already
// allowed, and these two), remounted so the desktop boots with no failed
// call. Neither takes an id, a workspace or a body, and neither reads any
// workspace's data; cmd/server's TestDesktopBootSetTenancy is their upstream
// tenancy case (W01-SEC-04a). Every module window the desktop would open
// stays unmounted and hidden (D24, CR5).
var desktopBootSet = map[string]string{
	"GET /api/v1/osa/health": "W13-41 desktop boot set: OSA's on or off state (routes.go, no auth upstream; no id, workspace or user data; 'disabled' with no OSA configured)",
	"GET /api/v1/osa/modes":  "W13-41 desktop boot set: the five fixed OSA mode labels (routes.go; a constant list, no data)",
}

func init() {
	for k, why := range desktopBootSet {
		Extras[k] = why
	}
	for k, why := range canopyRoutes {
		Extras[k] = why
	}
	for _, p := range m10Callbacks {
		Extras["GET "+p] = "M10 Connections OAuth callback: where the provider's *_REDIRECT_URI sends the browser back"
	}
}
