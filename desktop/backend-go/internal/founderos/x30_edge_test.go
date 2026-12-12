package founderos_test

// X30 (SPEC §6.2, §6.8): upstream's CSRF check and rate limiter cover the
// FounderOS routes. The engine here is built the way cmd/server/bootstrap.go
// builds it: CSRF with founderos.CSRFSkipper around upstream's skipper, then
// the global rate limiter, both router-wide and ahead of every route. The
// last test pins that wiring in bootstrap.go itself.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func edgeEngine(t *testing.T, limiter *middleware.HTTPRateLimiter) (*gin.Engine, *platform.Deps) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "x30-edge-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	csrf := middleware.DefaultCSRFConfig()
	csrf.CookieSecure = false
	csrf.Skipper = founderos.CSRFSkipper(nil)
	e.Use(middleware.CSRF(csrf))
	if limiter != nil {
		e.Use(middleware.RateLimitMiddleware(limiter))
	}
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	return e, d
}

type edgeResp struct {
	code int
	csrf string // the CSRF middleware's error code, if it answered
}

func edgeSend(e *gin.Engine, method, path string, user *fostest.User, ws uuid.UUID, cookieTok, headerTok, ip string) edgeResp {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req := httptest.NewRequest(method, path, strings.NewReader(`{}`)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	if ip != "" {
		req.RemoteAddr = ip + ":40000"
	}
	if user != nil {
		req.AddCookie(user.Cookie())
	}
	if ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, ws.String())
	}
	if cookieTok != "" {
		req.AddCookie(&http.Cookie{Name: middleware.CSRFCookieName, Value: cookieTok})
	}
	if headerTok != "" {
		req.Header.Set(middleware.CSRFHeaderName, headerTok)
	}
	w := httptest.NewRecorder()
	e.ServeHTTP(w, req)
	var body struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	r := edgeResp{code: w.Code}
	if strings.HasPrefix(body.Code, "csrf_") {
		r.csrf = body.Code
	}
	return r
}

// csrfExemptPublic are public routes CSRF skips (founderos.CSRFSkipper),
// each with the reason double-submit doesn't apply.
var csrfExemptPublic = map[string]string{
	"POST /api/v1/fos/auth/desktop/exchange": "the desktop app's code exchange, before any session exists: JSON only (no cross-site form can send it), a foreign browser Origin refused, and the PKCE verifier is the proof (TestDesktopAuthExchange)",
}

func TestCSRFOnFounderOSUnsafeMethods(t *testing.T) {
	e, d := edgeEngine(t, nil)
	pool := fostest.DB(t)
	owner := fostest.NewUser(t, pool, "x30-csrf-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "x30 csrf")
	fill := func(p string) string {
		return paramRe.ReplaceAllStringFunc(p, func(string) string { return uuid.NewString() })
	}
	unsafe, exempt := 0, 0
	for _, ri := range d.Routes.All() {
		if ri.Method == http.MethodGet || ri.Method == http.MethodHead || ri.Method == http.MethodOptions {
			continue
		}
		path := fill(ri.Path)
		if why := csrfExemptPublic[ri.Method+" "+ri.Path]; why != "" {
			// A pre-session public route with its own proof (W01-SEC-05g).
			if r := edgeSend(e, ri.Method, path, nil, uuid.Nil, "", "", ""); r.csrf != "" {
				t.Errorf("%s %s: exempt route refused by CSRF (%s)", ri.Method, ri.Path, r.csrf)
			}
			t.Logf("%s %s: CSRF exempt: %s", ri.Method, ri.Path, why)
			exempt++
			continue
		}
		switch ri.Kind {
		case platform.KindWorker, platform.KindHook:
			// Machines and providers have no browser session: exempt (§6.2).
			if r := edgeSend(e, ri.Method, path, nil, uuid.Nil, "", "", ""); r.csrf != "" {
				t.Errorf("%s %s: token-auth route refused by CSRF (%s)", ri.Method, ri.Path, r.csrf)
			}
			exempt++
		default:
			unsafe++
			for _, c := range []struct {
				name, cookie, header, want string
			}{
				{"no CSRF token", "", "", "csrf_token_missing"},
				{"cookie without the header", "x30-csrf-token-a", "", "csrf_header_missing"},
				{"header that doesn't match", "x30-csrf-token-a", "x30-csrf-token-b", "csrf_token_invalid"},
			} {
				r := edgeSend(e, ri.Method, path, &owner, ws, c.cookie, c.header, "")
				if r.code != http.StatusForbidden || r.csrf != c.want {
					t.Errorf("%s %s with %s: got %d %q, want 403 %s", ri.Method, ri.Path, c.name, r.code, r.csrf, c.want)
				}
			}
		}
	}
	if unsafe < 100 || exempt == 0 {
		t.Fatalf("only %d session and %d token-auth unsafe routes checked", unsafe, exempt)
	}
	// With a matching token the request reaches the route: here a cancel on
	// an approval that doesn't exist, so the route's own 404.
	r := edgeSend(e, http.MethodPost, "/api/v1/fos/approvals/"+uuid.NewString()+"/cancel", &owner, ws, "x30-csrf-ok", "x30-csrf-ok", "")
	if r.csrf != "" || r.code != http.StatusNotFound {
		t.Fatalf("a POST with a matching CSRF token: %d %q, want the route's 404", r.code, r.csrf)
	}
	t.Logf("CSRF refused %d FounderOS session and public unsafe routes three ways; %d worker and hook routes exempt", unsafe, exempt)
}

func TestRateLimitCoversFounderOS(t *testing.T) {
	for _, p := range middleware.DefaultRateLimiterConfig().ExcludePaths {
		if platform.IsFounderOSPath(p) || strings.HasPrefix(p, "/api/v1/fos") {
			t.Fatalf("the global rate limiter excludes %s", p)
		}
	}
	// Upstream's default limiter: 20 requests a second per IP, burst 40.
	e, _ := edgeEngine(t, middleware.NewHTTPRateLimiter(middleware.DefaultRateLimiterConfig()))
	for i, path := range []string{
		"/api/v1/fos/system",                 // session
		platform.PrefixWorker + "/heartbeat", // machine token
		platform.PrefixHooks + "/stripe",     // webhook
		"/api/v1/fos/media/v1.bm9wZQ.1.sig",  // signed media link
		"/api/v1/fos/invites/peek",           // public
	} {
		method := http.MethodGet
		if !strings.HasPrefix(path, "/api/v1/fos/") || strings.HasSuffix(path, "/peek") {
			method = http.MethodPost
		}
		ip := "10.30.0." + string(rune('1'+i))
		limited := 0
		for n := 0; n < 80; n++ {
			if edgeSend(e, method, path, nil, uuid.Nil, "x30", "x30", ip).code == http.StatusTooManyRequests {
				limited++
			}
		}
		if limited == 0 {
			t.Errorf("%s %s: 80 requests from one IP inside a second, none limited", method, path)
		}
	}
}

// TestBootstrapWiresCSRFAndRateLimit reads cmd/server/bootstrap.go: the
// FounderOS skipper wraps upstream's before CSRF is installed router-wide,
// and the global rate limiter follows, both before any route exists.
func TestBootstrapWiresCSRFAndRateLimit(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(platform.RepoRoot(), "desktop", "backend-go", "cmd", "server", "bootstrap.go"))
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	order := []string{
		"csrfConfig := buildCSRFConfig(cfg)",
		"csrfConfig.Skipper = founderos.CSRFSkipper(csrfConfig.Skipper)",
		"router.Use(middleware.CSRF(csrfConfig))",
		"globalRateLimiter := middleware.GetGlobalHTTPRateLimiter()",
		"router.Use(middleware.RateLimitMiddleware(globalRateLimiter))",
	}
	at := -1
	for _, s := range order {
		i := strings.Index(src, s)
		if i < 0 {
			t.Fatalf("bootstrap.go no longer has %q", s)
		}
		if i < at {
			t.Fatalf("bootstrap.go: %q comes before the step it depends on", s)
		}
		at = i
	}
	if strings.Count(src, "csrfConfig.Skipper =") != 1 {
		t.Fatal("bootstrap.go sets the CSRF skipper more than once")
	}
}
