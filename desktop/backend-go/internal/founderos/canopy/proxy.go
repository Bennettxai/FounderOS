//go:build !fos_hosted

package canopy

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/spa"
	"github.com/rhl/businessos-backend/internal/founderos/webserve"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// The route-group allow-list (W13 §4.4 step 5): the persistence core the SPA
// uses. Canopy's parked modules (issues, goals, governance, knowledge bases,
// channels, schedules, agents, MCP, MIOSA and the rest, R03 §4.1) answer 404.
var AllowedGroups = map[string]string{
	"health":     "liveness",
	"workspaces": "Canopy's own workspaces: the folders its sessions work in",
	"sessions":   "sessions, their SSE events, scrollback, ports, lifecycle, worktree status, diff and commit",
	"runtimes":   "runtime detection, models, tests and device-code sign-in (key writes are FounderOS's, see credentialWrite)",
	"scrollback": "terminal scrollback",
	"live-runs":  "live runs of agent sessions",
}

// ReadOnlyGroups are groups the SPA's shell reads on every screen (W13-30's
// audit: the unread badge and the hired-agents list in the sidebar), reached
// with GET only; any write to them answers 404 like a parked group.
var ReadOnlyGroups = map[string]string{
	"notifications": "the sidebar's unread badge (GET /notifications/unread_count)",
	"agents":        "the sidebar's hired-agents list (GET /agents?hired=true); hiring and spawning stay closed",
}

// deniedInGroup are paths inside allowed groups that stay closed, each with
// its reason. Segments: "*" matches one segment.
var deniedInGroup = []struct {
	pattern []string
	why     string
}{
	{[]string{"workspaces", "*", "engine"}, "the workspace-local OptimalEngine bridge runs mix tasks from a git checkout; FounderOS reads OptimalEngine over HTTP instead (R03 §4.7)"},
	{[]string{"workspaces", "*", "agents"}, "Canopy's agent roster is a parked module"},
	{[]string{"sessions", "*", "worktree", "push"}, "pushing to a remote is outward-facing; commits stay local"},
}

// credentialWrite reports a browser write to Canopy's key store: FounderOS
// Connections owns the runtime keys and pushes them server-side (§11 Q2).
// Device-code sign-in (auth/start, auth/poll) passes.
func credentialWrite(method string, segs []string) bool {
	if method == http.MethodGet || method == http.MethodHead {
		return false
	}
	n := len(segs)
	if n >= 3 && segs[0] == "runtimes" && segs[n-1] == "credentials" {
		return n == 3 || (n == 4 && segs[2] == "auth")
	}
	return false
}

// apiAllowed checks a Canopy API path (after /canopy/api/v1/).
func apiAllowed(method string, segs []string) bool {
	if len(segs) == 0 || segs[0] == "" {
		return false
	}
	if _, ok := ReadOnlyGroups[segs[0]]; ok {
		return method == http.MethodGet || method == http.MethodHead
	}
	if _, ok := AllowedGroups[segs[0]]; !ok {
		return false
	}
	for _, d := range deniedInGroup {
		if len(segs) < len(d.pattern) {
			continue
		}
		match := true
		for i, p := range d.pattern {
			if p != "*" && p != segs[i] {
				match = false
				break
			}
		}
		if match {
			return false
		}
	}
	return true
}

// WorkspaceCookie remembers which workspace a Canopy window belongs to. It
// is set only after the session, operator and instance checks pass, scoped
// to /canopy, HttpOnly and SameSite=Strict.
const WorkspaceCookie = "fos_canopy_ws"

const notHere = "Canopy runs on this Mac's own shell, so it opens in the FounderOS app on this Mac."

// RegisterRoot mounts /canopy and /canopy/*path on the root router, outside
// /api/v1 (W13 §3.2): explicit routes, so W15's NoRoute never serves
// FounderOS's index.html under /canopy/. auth is upstream's session
// middleware. Every method runs the same gate; the firewall's extras list
// each (W01-SEC-01a).
func RegisterRoot(r *gin.Engine, auth gin.HandlerFunc, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	r.GET("/canopy", func(c *gin.Context) {
		if s.cfg.Hosted() {
			spa.NotFound(c.Writer)
			return
		}
		c.Redirect(http.StatusMovedPermanently, URLPath)
	})
	for _, m := range Methods {
		r.Handle(m, "/canopy/*path", func(c *gin.Context) { s.handle(c, auth) })
	}
}

// silentWriter swallows what upstream's session middleware writes when it
// refuses, so a signed-out page load can redirect to sign-in instead of
// showing a JSON 401.
type silentWriter struct {
	gin.ResponseWriter
	status int
}

func (w *silentWriter) WriteHeader(code int)              { w.status = code }
func (w *silentWriter) WriteHeaderNow()                   {}
func (w *silentWriter) Write(b []byte) (int, error)       { return len(b), nil }
func (w *silentWriter) WriteString(s string) (int, error) { return len(s), nil }
func (w *silentWriter) Status() int                       { return w.status }
func (w *silentWriter) Written() bool                     { return w.status != 0 }

// session runs upstream's session middleware and reports the signed-in
// user, or nil. A refusal writes nothing: the caller answers.
func session(c *gin.Context, auth gin.HandlerFunc) *middleware.BetterAuthUser {
	orig := c.Writer
	sw := &silentWriter{ResponseWriter: orig}
	c.Writer = sw
	auth(c) // its trailing c.Next() runs nothing: handle is the last handler
	c.Writer = orig
	if c.IsAborted() || sw.status >= 400 {
		for k := range orig.Header() {
			orig.Header().Del(k)
		}
		return nil
	}
	return middleware.GetCurrentUser(c)
}

// Methods are the methods /canopy/*path takes.
var Methods = []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete}

func fail(c *gin.Context, status int, code, msg string) {
	c.Header("Cache-Control", "no-store")
	c.AbortWithStatusJSON(status, gin.H{"error": gin.H{"code": code, "message": msg, "ref": platform.RequestRef(c)}})
}

// handle runs §4.4's steps in order: session, local operator, the
// workspace's instance, CSRF by origin, the allow-list, then the SPA or the
// proxy (which strips FounderOS's credentials and adds the secret).
func (s *Service) handle(c *gin.Context, auth gin.HandlerFunc) {
	rel := c.Param("path") // "/..." after /canopy
	isAPI := rel == "/api" || strings.HasPrefix(rel, "/api/")
	isSocket := rel == "/socket" || strings.HasPrefix(rel, "/socket/")
	// Canopy's LiveView socket and dashboard are never reached.
	isLive := rel == "/live" || strings.HasPrefix(rel, "/live/") || strings.HasPrefix(rel, "/dev/")
	static := !isAPI && !isSocket && !isLive

	// A hosted or non-loopback server never reaches Canopy (W13-34).
	if s.cfg.Hosted() {
		spa.NotFound(c.Writer)
		c.Abort()
		return
	}
	if ok, _ := s.cfg.Installed(); !ok {
		if static {
			spa.NotFound(c.Writer)
			c.Abort()
			return
		}
		fail(c, http.StatusNotFound, "not_found", "Not found.")
		return
	}
	if isLive {
		fail(c, http.StatusNotFound, "not_found", "Not found.")
		return
	}
	// 1. FounderOS session.
	u := session(c, auth)
	if u == nil || u.ID == "" {
		if static && c.Request.Method == http.MethodGet {
			c.Header("Cache-Control", "no-store")
			c.Redirect(http.StatusFound, "/login?next="+url.QueryEscape(URLPath))
			c.Abort()
			return
		}
		fail(c, http.StatusUnauthorized, "unauthenticated", "Sign in to continue.")
		return
	}
	// 2. Local operator mode (§4.2): never from the source address.
	if !security.CurrentOperator().Allows(c.Request.Context(), u.ID, c.GetHeader(security.OperatorHeader)) {
		fail(c, http.StatusForbidden, "not_operator", notHere)
		return
	}
	// 3. The current workspace owns the instance.
	wsRaw := strings.TrimSpace(c.GetHeader(platform.WorkspaceHeader))
	fromQuery := false
	if wsRaw == "" && static {
		if q := strings.TrimSpace(c.Query("ws")); q != "" {
			wsRaw, fromQuery = q, true
		}
	}
	if wsRaw == "" {
		if ck, err := c.Cookie(WorkspaceCookie); err == nil {
			wsRaw = strings.TrimSpace(ck)
		}
	}
	if _, err := uuid.Parse(wsRaw); err != nil {
		if static {
			c.Header("Cache-Control", "no-store")
			c.Data(http.StatusNotFound, "text/plain; charset=utf-8", []byte("Open Canopy from FounderOS."))
			c.Abort()
			return
		}
		fail(c, http.StatusNotFound, "not_found", "Not found.")
		return
	}
	c.Request.Header.Set(platform.WorkspaceHeader, wsRaw)
	platform.RequireWorkspace(s.d)(c) // membership; 404 for another workspace
	if c.IsAborted() {
		return
	}
	in, err := s.Instance(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if in == nil {
		fail(c, http.StatusNotFound, "not_found", "Not found.")
		return
	}
	// 4. CSRF by origin: Canopy's SPA doesn't send FounderOS's double-submit
	// token, so every non-GET request and the socket upgrade must come from
	// this origin (CSRFSkipper exempts /canopy/ because this replaces it).
	upgrade := strings.EqualFold(c.GetHeader("Upgrade"), "websocket")
	if (c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead) || upgrade {
		if !sameOrigin(c.Request) {
			fail(c, http.StatusForbidden, "cross_site", "Canopy takes changes only from its own window.")
			return
		}
	}
	switch {
	case static:
		if fromQuery {
			c.SetSameSite(http.SameSiteStrictMode)
			c.SetCookie(WorkspaceCookie, wsRaw, int((12 * time.Hour).Seconds()), "/canopy", "", false, true)
			c.Redirect(http.StatusFound, URLPath+strings.TrimPrefix(rel, "/"))
			c.Abort()
			return
		}
		s.serveSPA(c, rel)
	case isSocket:
		if rel != "/socket/websocket" || !upgrade || c.Request.Method != http.MethodGet {
			fail(c, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		s.forward(c, in, "/socket/websocket")
	default:
		segs := strings.Split(strings.Trim(strings.TrimPrefix(rel, "/api/v1"), "/"), "/")
		if !strings.HasPrefix(rel, "/api/v1/") || !apiAllowed(c.Request.Method, segs) {
			fail(c, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		if credentialWrite(c.Request.Method, segs) {
			fail(c, http.StatusForbidden, "keys_in_connections", "Keys are set in FounderOS Connections.")
			return
		}
		s.forward(c, in, "/api/v1/"+strings.Join(segs, "/"))
	}
}

// sameOrigin: Origin equals the request's own origin and the browser says
// the request is same-origin.
func sameOrigin(r *http.Request) bool {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	o := r.Header.Get("Origin")
	return o != "" && o == scheme+"://"+r.Host && r.Header.Get("Sec-Fetch-Site") == "same-origin"
}

// SPACSP is the SPA's own policy (§4.4), plus the hashes of the build's
// inline boot scripts and what its terminal (xterm.js) and styles need.
func SPACSP(index []byte) string {
	script := "script-src 'self'"
	for _, h := range webserve.InlineScriptHashes(string(index)) {
		script += " " + h // already quoted: 'sha256-...'
	}
	return strings.Join([]string{
		"default-src 'self'",
		"connect-src 'self'",
		script,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self' data:",
		"worker-src 'self' blob:",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'", // no fallback to default-src (W13-04's ZAP pass)
		"frame-ancestors 'none'",
	}, "; ")
}

func (s *Service) serveSPA(c *gin.Context, rel string) {
	srv, err := spa.New(s.cfg.SPADir, nil)
	if err != nil {
		spa.NotFound(c.Writer)
		c.Abort()
		return
	}
	index, _ := srv.Index()
	csp := SPACSP(index)
	h := c.Writer.Header()
	h.Set("Content-Security-Policy", csp)
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "same-origin")
	h.Del("Cross-Origin-Embedder-Policy")
	srv.Serve(c.Writer, c.Request, rel)
	c.Abort()
}

// strippedHeaders never reach Canopy: FounderOS's session and every
// FounderOS header (§4.4 step 6).
var strippedHeaders = []string{"Cookie", "Authorization", "X-Csrf-Token", "X-Workspace-Id", "Proxy-Authorization"}

// forward proxies to Canopy at path (its API or its socket). A down
// sidecar is a 502 with the reason.
func (s *Service) forward(c *gin.Context, in *Instance, path string) {
	target, err := url.Parse(in.BaseURL)
	if err != nil || !LoopbackURL(in.BaseURL) {
		fail(c, http.StatusBadGateway, "canopy_down", "Canopy's address isn't a loopback URL.")
		return
	}
	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme, pr.Out.URL.Host = target.Scheme, target.Host
			pr.Out.URL.Path, pr.Out.URL.RawPath = path, ""
			pr.Out.Host = target.Host
			for _, h := range strippedHeaders {
				pr.Out.Header.Del(h)
			}
			for k := range pr.Out.Header {
				if strings.HasPrefix(strings.ToLower(k), "x-fos-") {
					pr.Out.Header.Del(k)
				}
			}
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Set(SecretHeader, s.cfg.Secret)
		},
		// Server-sent events (/sessions/:id/events) flush at once.
		FlushInterval: -1,
		Transport:     http.DefaultTransport,
		ModifyResponse: func(res *http.Response) error {
			// Canopy's own cookies (Plug.Session) never land on FounderOS's host.
			res.Header.Del("Set-Cookie")
			res.Header.Del(SecretHeader)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"code":"canopy_down","message":"Canopy isn't answering on ` + hostOf(in.BaseURL) + `. Start it with make fos-canopy-dev.","ref":""}}`))
		},
	}
	rp.ServeHTTP(proxyWriter{c.Writer}, c.Request)
	c.Abort()
}

// proxyWriter hands ReverseProxy gin's writer without gin's CloseNotify
// (deprecated, and it panics on writers without one); the request context
// already ends when the client goes. Flush and Hijack (SSE, the socket
// upgrade) reach gin's writer through Unwrap.
type proxyWriter struct{ w gin.ResponseWriter }

func (p proxyWriter) Header() http.Header         { return p.w.Header() }
func (p proxyWriter) Write(b []byte) (int, error) { return p.w.Write(b) }
func (p proxyWriter) WriteHeader(code int)        { p.w.WriteHeader(code) }
func (p proxyWriter) Flush()                      { p.w.Flush() }
func (p proxyWriter) Unwrap() http.ResponseWriter { return p.w }
