package main

// FounderOS 2.1 W01-SEC-01a and 01b: the route firewall, against the real
// route table built by registerRoutes (the same function bootstrap calls),
// on the package test database.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/services"
)

// spy records every request that got past the firewall (it sits right after
// it, ahead of CORS, auth and every handler).
type spy struct {
	mu   sync.Mutex
	seen map[string]int
}

func (s *spy) middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Only a matched route counts: an unmatched request falls through
		// the firewall to gin's NoRoute 404 and runs no handler.
		if c.FullPath() != "" {
			s.mu.Lock()
			s.seen[c.Request.Method+" "+c.Request.URL.Path]++
			s.mu.Unlock()
		}
		c.Next()
	}
}

func (s *spy) reached(method, path string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen[method+" "+path] > 0
}

// realRouter is registerRoutes on a real database, with the firewall and
// the spy first, the way bootstrap orders the chain. operator installs local
// operator mode first, so the host-shell routes are registered too.
func realRouter(t *testing.T, operator bool) (*gin.Engine, *spy, fostest.User, uuid.UUID) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	fcfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	fcfg.StorageDir = t.TempDir()
	fcfg.SecretKey = "w01-firewall-secret"
	founderos.Install(founderos.Build(fcfg, app, nil))
	t.Cleanup(func() { founderos.Install(nil) })
	if operator {
		security.InstallOperator(security.Operator{Secret: strings.Repeat("s", 40), LoopbackBind: true, DB: app})
		t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	}

	// config.Load as bootstrap does (it also sets config.AppConfig, which
	// upstream's integration providers read while registering routes).
	t.Setenv("ENVIRONMENT", "development")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.Use(firewall.Middleware(firewall.Default()))
	s := &spy{seen: map[string]int{}}
	r.Use(s.middleware())
	appSvc := &AppServices{cfg: cfg, router: r, pool: up, fosPool: app, dbConnected: true, instanceID: "w01test", startTime: time.Now()}
	// The notification service, as bootstrap passes it: without it upstream
	// skips the notification routes the web app uses.
	notifications := services.NewNotificationService(up, services.NewSSEBroadcaster())
	appSvc.handlers = handlers.NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, notifications, nil, nil)
	appSvc.jobsHandler = handlers.NewBackgroundJobsHandler(up)
	registerRoutes(appSvc, nil, nil)

	u := fostest.NewUser(t, owner, "firewall-owner")
	ws := fostest.NewWorkspace(t, owner, u, "firewall")
	return r, s, u, ws
}

// fill turns a gin pattern into a concrete path.
func fill(pattern string) string {
	segs := strings.Split(pattern, "/")
	for i, seg := range segs {
		switch {
		case strings.HasPrefix(seg, ":"):
			segs[i] = uuid.NewString()
		case strings.HasPrefix(seg, "*"):
			segs[i] = "x"
		}
	}
	return strings.Join(segs, "/")
}

func send(r *gin.Engine, method, path string, u fostest.User, ws uuid.UUID, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	req.AddCookie(u.Cookie())
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// conditionalRoutes are allow-list entries upstream registers only when a
// service is configured, with the condition.
var conditionalRoutes = map[string]string{
	"GET /api/v1/notifications/push/vapid-public-key": "registered only with VAPID keys (bootstrap's webPushService, routes_notifications.go)",
	"POST /api/v1/notifications/push/subscribe":       "registered only with VAPID keys (W14's phone opt-in)",
	"POST /api/v1/notifications/push/unsubscribe":     "registered only with VAPID keys (W14's phone opt-in)",
}

func TestMountedRoutesMatchAllowList(t *testing.T) {
	r, s, u, ws := realRouter(t, false)
	allow := firewall.Default()
	registered := map[string]bool{}
	blocked, allowedUpstream, fos := 0, 0, map[string]int{}
	unknownBody := func() string {
		w := send(r, http.MethodGet, "/no/such/path/"+uuid.NewString(), u, ws, nil)
		return w.Body.String()
	}()
	for _, rt := range r.Routes() {
		registered[firewall.Key(rt.Method, rt.Path)] = true
		if firewall.IsFounderOS(rt.Path) {
			for _, p := range firewall.Prefixes {
				if strings.HasPrefix(rt.Path, p) {
					fos[p]++
				}
			}
			if !allow.Allows(rt.Method, rt.Path) {
				t.Errorf("%s %s: a FounderOS route the firewall blocks", rt.Method, rt.Path)
			}
			continue
		}
		if allow.Allows(rt.Method, rt.Path) {
			allowedUpstream++
			// W13: /canopy and /canopy/*path sit outside /api/v1 by design
			// (spec/v2/workstreams/W13 §3.2); canopy.Service.handle gates them.
			canopyRoute := rt.Path == "/canopy" || rt.Path == "/canopy/*path"
			if !strings.HasPrefix(rt.Path, "/api/v1/") && !canopyRoute && !strings.HasPrefix(firewall.Key(rt.Method, rt.Path), "GET /health") && !strings.HasPrefix(firewall.Key(rt.Method, rt.Path), "GET /ready") {
				t.Errorf("%s %s: allowed outside /api/v1", rt.Method, rt.Path)
			}
			continue
		}
		blocked++
		path := fill(rt.Path)
		w := send(r, rt.Method, path, u, ws, nil)
		if w.Code != http.StatusNotFound || w.Body.String() != unknownBody {
			t.Errorf("%s %s: blocked route answered %d %q (want the unknown-path 404 %q)", rt.Method, rt.Path, w.Code, w.Body.String(), unknownBody)
		}
		if s.reached(rt.Method, path) {
			t.Errorf("%s %s: a blocked route got past the firewall", rt.Method, rt.Path)
		}
	}
	// Every allow-list entry is a real route (a typo, or a route upstream
	// dropped, fails here).
	for _, k := range allow.Keys() {
		// The hosted build compiles no Canopy (W13-34).
		if hosting.HostedBuild && strings.Contains(k, "/canopy") {
			continue
		}
		if !registered[k] && conditionalRoutes[k] == "" {
			t.Errorf("allow-list entry %q is not registered", k)
		}
	}
	for _, p := range []string{"/api/v1/fos/", "/api/v1/fos-worker/", "/api/v1/fos-hooks/", "/api/v1/fos-fake/"} {
		if fos[p] == 0 {
			t.Errorf("no route under %s", p)
		}
	}
	// Both prefixes: every legacy /api/... duplicate is blocked.
	legacy := 0
	for _, rt := range r.Routes() {
		if strings.HasPrefix(rt.Path, "/api/") && !strings.HasPrefix(rt.Path, "/api/v1/") {
			legacy++
			if allow.Allows(rt.Method, rt.Path) {
				t.Errorf("%s %s: a legacy /api route is allowed", rt.Method, rt.Path)
			}
		}
	}
	// W13: the Canopy passthrough (every method) and the desktop's boot set
	// are on the list and registered.
	for _, k := range []string{"GET /canopy", "GET /canopy/{*}", "POST /canopy/{*}", "PUT /canopy/{*}", "PATCH /canopy/{*}", "DELETE /canopy/{*}",
		"GET /api/v1/osa/health", "GET /api/v1/osa/modes"} {
		if hosting.HostedBuild && strings.Contains(k, "/canopy") {
			if registered[k] {
				t.Errorf("%s is registered in the hosted build", k)
			}
			continue
		}
		if !registered[k] || allow[k] == "" {
			t.Errorf("W13 route %q: registered %v, allowed %q", k, registered[k], allow[k])
		}
	}
	// Allowed routes do get through.
	for _, p := range []string{"/health", "/api/v1/auth/csrf", "/api/v1/osa/modes"} {
		if w := send(r, http.MethodGet, p, u, ws, nil); w.Code == http.StatusNotFound || !s.reached(http.MethodGet, p) {
			t.Errorf("GET %s: allowed but answered %d (reached=%v)", p, w.Code, s.reached(http.MethodGet, p))
		}
	}
	t.Logf("%d routes registered: %d upstream allowed, %d blocked (%d legacy /api), FounderOS %v", len(r.Routes()), allowedUpstream, blocked, legacy, fos)
	if blocked < 1000 {
		t.Fatalf("only %d routes blocked; is the real router built?", blocked)
	}
}

func TestRemovedUpstreamPathsAre404(t *testing.T) {
	// Operator mode installed, so the host-shell routes are registered: the
	// firewall must still refuse them.
	r, s, u, ws := realRouter(t, true)
	id := uuid.NewString()
	var paths []string
	for _, p := range []string{"pull", "push", "status"} {
		paths = append(paths, "/api/v1/sync/"+p)
	}
	for _, pre := range []string{"/api/", "/api/v1/"} {
		for _, p := range []string{"list", "read", "download", "upload", "delete"} {
			paths = append(paths, pre+"filesystem/"+p)
		}
		paths = append(paths,
			pre+"terminal/ws", pre+"terminal/sessions",
			pre+"mobile/v1/chat/history/"+id,
			pre+"crm/companies/"+id+"/contacts",
			pre+"optimal/x", pre+"optimal-engine/x",
			pre+"osa/deployment/"+id+"/deploy",
			pre+"computer")
	}
	paths = append(paths, "/uploads/x", "/health/detailed")
	operator := map[string]string{security.OperatorHeader: strings.Repeat("s", 40)}
	registeredHost := 0
	for _, rt := range r.Routes() {
		if strings.HasPrefix(rt.Path, "/api/v1/terminal/") || strings.HasPrefix(rt.Path, "/api/v1/filesystem/") {
			registeredHost++
		}
	}
	if registeredHost == 0 {
		t.Fatal("operator mode installed, yet no terminal or filesystem route is registered; the probe proves nothing")
	}
	for _, p := range paths {
		for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
			w := send(r, m, p, u, ws, operator)
			if w.Code != http.StatusNotFound {
				t.Errorf("%s %s: %d, want 404", m, p, w.Code)
			}
			if s.reached(m, p) {
				t.Errorf("%s %s got past the firewall", m, p)
			}
		}
	}
	// The removed list wins over the allow-list.
	l := firewall.Default()
	for pre := range firewall.Removed {
		l[firewall.Key(http.MethodGet, strings.TrimSuffix(pre, "/")+"/x")] = "a mistaken entry"
		if l.Allows(http.MethodGet, strings.TrimSuffix(pre, "/")+"/x") {
			t.Errorf("an allow-list entry under removed %s took effect", pre)
		}
	}
}
