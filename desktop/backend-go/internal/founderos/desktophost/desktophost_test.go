//go:build !fos_hosted

package desktophost

// W13-03, W13-04, W13-06, W13-11: the desktop listener, its headers, the
// app list from the route table, and local operator mode's answer.

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

// build writes a tiny desktop build.
func build(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>desktop</title><div id=svelte></div>"), 0o644))
	must(os.MkdirAll(filepath.Join(dir, "_app", "immutable"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "_app", "immutable", "start.js"), []byte("console.log(1)"), 0o644))
	must(os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644))
	return dir
}

// api is a router standing in for the API's: upstream's security headers,
// one API route and the health probe, counting what reaches it.
func api(t *testing.T) (*gin.Engine, *int) {
	t.Helper()
	n := 0
	r := gin.New()
	r.Use(middleware.SecurityHeaders(&config.Config{Environment: "development"}))
	r.Use(func(c *gin.Context) { n++; c.Next() })
	r.GET("/api/v1/ping", func(c *gin.Context) { c.String(200, "pong") })
	r.GET("/health", func(c *gin.Context) { c.String(200, "ok") })
	r.NoRoute(func(c *gin.Context) { c.String(404, "router 404") })
	return r, &n
}

func get(h http.Handler, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	return w
}

func TestListenerLoopbackDefault(t *testing.T) {
	o := FromEnv(func(k string) string {
		if k == "FOS_DESKTOP_DIR" {
			return "/x"
		}
		return ""
	})
	if o.Addr() != "127.0.0.1:5273" || o.URL() != "http://127.0.0.1:5273/window" {
		t.Fatalf("default bind %s url %s", o.Addr(), o.URL())
	}
	if err := o.CheckBind(); err != nil {
		t.Fatalf("loopback refused: %v", err)
	}
	// A real start, on a free port: bound to loopback only.
	r, _ := api(t)
	o = Options{Dir: build(t), Port: "0"}
	d, err := New(o, r)
	if err != nil || d == nil {
		t.Fatalf("new %v %v", d, err)
	}
	if err := d.Start(); err != nil {
		t.Fatal(err)
	}
	defer d.Shutdown(context.Background())
	host, _, _ := net.SplitHostPort(d.Addr())
	if host != "127.0.0.1" {
		t.Fatalf("bound to %s", d.Addr())
	}
	res, err := http.Get("http://" + d.Addr() + "/window")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(body), "<title>desktop</title>") {
		t.Fatalf("GET /window %d %s", res.StatusCode, body)
	}
	if _, ok, _ := Running(); !ok {
		t.Fatal("not reported as running")
	}
}

func TestSPAFallback(t *testing.T) {
	r, _ := api(t)
	dir := build(t)
	outside := filepath.Join(t.TempDir(), "secret.txt")
	_ = os.WriteFile(outside, []byte("outside"), 0o644)
	if err := os.Symlink(outside, filepath.Join(dir, "leak.txt")); err != nil {
		t.Fatal(err)
	}
	d, err := New(Options{Dir: dir, Port: "0"}, r)
	if err != nil {
		t.Fatal(err)
	}
	h := d.Handler()
	for _, p := range []string{"/", "/window", "/window/deep/route", "/index.html"} {
		if w := get(h, p); w.Code != 200 || !strings.Contains(w.Body.String(), "<title>desktop</title>") {
			t.Errorf("%s: %d %q, want the page", p, w.Code, w.Body.String())
		}
	}
	if w := get(h, "/_app/immutable/start.js"); w.Code != 200 || w.Body.String() != "console.log(1)" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Errorf("asset %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	for _, p := range []string{"/missing.js", "/.env", "/_app/../.env", "/leak.txt", "/%2e%2e/etc/passwd"} {
		if w := get(h, p); w.Code != 404 || strings.Contains(w.Body.String(), "desktop") || strings.Contains(w.Body.String(), "SECRET") || strings.Contains(w.Body.String(), "outside") {
			t.Errorf("%s: %d %q, want a plain 404", p, w.Code, w.Body.String())
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/window", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 404 {
		t.Errorf("POST to the static build %d", w.Code)
	}
}

func TestSharesRouter(t *testing.T) {
	r, n := api(t)
	d, err := New(Options{Dir: build(t), Port: "0"}, r)
	if err != nil {
		t.Fatal(err)
	}
	h := d.Handler()
	if w := get(h, "/api/v1/ping"); w.Code != 200 || w.Body.String() != "pong" {
		t.Fatalf("API through the desktop %d %q", w.Code, w.Body.String())
	}
	if w := get(h, "/health"); w.Code != 200 || w.Body.String() != "ok" {
		t.Fatalf("health %d", w.Code)
	}
	if w := get(h, "/api/v1/unknown"); w.Code != 404 || w.Body.String() != "router 404" {
		t.Fatalf("unknown API path didn't reach the router: %d %q", w.Code, w.Body.String())
	}
	if *n != 3 {
		t.Fatalf("router saw %d requests, want 3", *n)
	}
	// Canopy isn't reached on the desktop's origin, and the page never is
	// the router's.
	before := *n
	if w := get(h, "/canopy/"); !strings.Contains(w.Body.String(), "<title>desktop</title>") || *n != before {
		t.Fatalf("/canopy/ on the desktop listener reached the router")
	}
	if !IsAPIPath("/api") || !IsAPIPath("/api/v1/x") || IsAPIPath("/apix") || IsAPIPath("/window") || IsAPIPath("/canopy/api/v1/health") {
		t.Fatal("IsAPIPath")
	}
}

func TestOffWithoutBuild(t *testing.T) {
	r, _ := api(t)
	for _, dir := range []string{"", t.TempDir(), "/definitely/not/here"} {
		d, err := New(Options{Dir: dir, Port: "0"}, r)
		if d != nil || err != nil {
			t.Fatalf("dir %q: %v %v, want no listener", dir, d, err)
		}
	}
	got := StartFromEnv(func(k string) string {
		if k == "FOS_DESKTOP_DIR" {
			return t.TempDir()
		}
		if k == "FOS_DESKTOP_PORT" {
			return "0"
		}
		return ""
	}, r)
	if got != nil {
		t.Fatal("started without a build")
	}
	if _, ok, why := Running(); ok || !strings.Contains(why, "make fos-desktop") {
		t.Fatalf("running %v, reason %q", ok, why)
	}
	a := AppsAnswer()
	if a.Available || a.URL != nil || a.Reason == nil {
		t.Fatalf("apps answer without a build: %+v", a)
	}
}

func TestNonLoopbackFollowsSEC02(t *testing.T) {
	r, _ := api(t)
	dir := build(t)
	for _, host := range []string{"0.0.0.0", "192.168.1.5", "::"} {
		o := Options{Host: host, Port: "0", Dir: dir}
		if _, err := New(o, r); err == nil {
			t.Errorf("%s: a non-loopback bind wasn't refused", host)
		}
		// Production alone isn't enough: TLS termination is.
		o.Production = true
		if _, err := New(o, r); err == nil {
			t.Errorf("%s: production without https and proxies", host)
		}
		o.BaseURL, o.TrustedProxies = "https://fos.example", "10.0.0.1"
		if err := o.CheckBind(); err != nil {
			t.Errorf("%s: hosted rule refused: %v", host, err)
		}
		if err := (Options{Host: host, BindAnyOK: true}).CheckBind(); err != nil {
			t.Errorf("%s: FOS_BIND_ANY_OK refused", host)
		}
	}
	for _, host := range []string{"", "127.0.0.1", "localhost", "::1", "[::1]"} {
		if err := (Options{Host: host}).CheckBind(); err != nil {
			t.Errorf("%q refused: %v", host, err)
		}
	}
}

func TestStaticFramesSelf(t *testing.T) {
	r, _ := api(t)
	d, _ := New(Options{Dir: build(t), Port: "0"}, r)
	for _, p := range []string{"/window", "/_app/immutable/start.js"} {
		w := get(d.Handler(), p)
		if w.Header().Get("X-Frame-Options") != "SAMEORIGIN" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") {
			t.Errorf("%s headers %v", p, w.Header())
		}
	}
}

// TestStaticCSP (W13-04, the ZAP pass): the desktop's pages and assets carry
// a full policy, not only frame-ancestors: everything from its own origin,
// no inline script but the build's own boot script (by hash), no eval, the
// MIOSA viewer origins in frame-src only, and framed by itself only.
func TestStaticCSP(t *testing.T) {
	r, _ := api(t)
	dir := build(t)
	boot := "\n\t{ __sveltekit_x = { base: \"\" }; }\n"
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>desktop</title><div><script>"+boot+"</script></div>"), 0o644); err != nil {
		t.Fatal(err)
	}
	o := FromEnv(func(k string) string {
		return map[string]string{"FOS_DESKTOP_DIR": dir, "FOS_DESKTOP_PORT": "0", "FOS_CSP_FRAME_SRC": "https://viewer.miosa.example, javascript:alert(1)"}[k]
	})
	d, err := New(o, r)
	if err != nil || d == nil {
		t.Fatalf("New: %v", err)
	}
	sum := sha256.Sum256([]byte(boot))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	for _, p := range []string{"/", "/window", "/_app/immutable/start.js"} {
		csp := get(d.Handler(), p).Header().Get("Content-Security-Policy")
		dirs := map[string]string{}
		for _, part := range strings.Split(csp, ";") {
			f := strings.Fields(part)
			if len(f) > 0 {
				dirs[f[0]] = strings.Join(f[1:], " ")
			}
		}
		want := map[string]string{
			"default-src":     "'self'",
			"script-src":      "'self' " + hash,
			"connect-src":     "'self'",
			"object-src":      "'none'",
			"base-uri":        "'self'",
			"form-action":     "'self'",
			"frame-ancestors": "'self'",
			"frame-src":       "'self' https://viewer.miosa.example",
		}
		for k, v := range want {
			if dirs[k] != v {
				t.Errorf("%s: %s is %q, want %q (%s)", p, k, dirs[k], v, csp)
			}
		}
		if strings.Contains(csp, "unsafe-eval") || strings.Contains(csp, "*") || strings.Contains(dirs["script-src"], "unsafe-inline") {
			t.Errorf("%s: a loose source in %q", p, csp)
		}
	}
}

func TestAPIKeepsDeny(t *testing.T) {
	r, _ := api(t)
	d, _ := New(Options{Dir: build(t), Port: "0"}, r)
	w := get(d.Handler(), "/api/v1/ping")
	if w.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("API response framing %q", w.Header().Get("X-Frame-Options"))
	}
	if strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") {
		t.Fatal("the API got the static build's frame rule")
	}
}

func TestDesktopAppsFollowMountedRoutes(t *testing.T) {
	r := gin.New()
	ok := func(c *gin.Context) {}
	r.GET("/api/v1/workspaces/:id/spaces", ok) // mounted and allowed below
	r.GET("/api/v1/crm/companies", ok)         // registered, under a removed prefix
	r.GET("/api/v1/notes", ok)                 // registered, not on the allow-list
	allow := firewall.List{firewall.Key("GET", "/api/v1/workspaces/:id/spaces"): "test"}
	SetRouteTable(r.Routes(), allow)
	t.Cleanup(func() { SetRouteTable(nil, firewall.List{}) })
	got := Curate([]App{
		{ID: "terminal"},
		{ID: "spaces", Needs: []Route{{"GET", "/api/v1/workspaces/:id/spaces"}}},
		{ID: "crm", Needs: []Route{{"GET", "/api/v1/crm/companies"}}},
		{ID: "notes", Needs: []Route{{"GET", "/api/v1/notes"}}},
		{ID: "mixed", Needs: []Route{{"GET", "/api/v1/workspaces/:id/spaces"}, {"POST", "/api/v1/workspaces/:id/spaces"}}},
		{ID: "by-prefix", Prefixes: []string{"workspaces"}},
		{ID: "half-prefix", Prefixes: []string{"crm"}},
		{ID: "no-routes", Prefixes: []string{"nothing-here"}},
		{ID: "unaudited", Unaudited: true},
	})
	want := map[string]bool{"terminal": true, "spaces": true, "crm": false, "notes": false, "mixed": false,
		"by-prefix": true, "half-prefix": false, "no-routes": false, "unaudited": false}
	for _, a := range got {
		if a.Shown != want[a.ID] {
			t.Errorf("%s shown %v, want %v", a.ID, a.Shown, want[a.ID])
		}
		if !a.Shown && (a.Reason == nil || *a.Reason == "") {
			t.Errorf("%s hidden without a reason", a.ID)
		}
	}
	// The real registry: every entry has an id, and the terminal is always there.
	seen := map[string]bool{}
	for _, a := range Registry {
		if a.ID == "" || seen[a.ID] {
			t.Fatalf("registry id %q", a.ID)
		}
		seen[a.ID] = true
	}
	if !seen["terminal"] {
		t.Fatal("no terminal in the registry")
	}
	// The real route table's answer is cmd/server's TestDesktopAppsOnRealRouter.
}

// ---- local operator mode (W13-11) ----

const secret = "0123456789abcdef0123456789abcdef-launch"

func fakeOperator(t *testing.T, ids ...string) {
	t.Helper()
	old := isOperator
	isOperator = func(_ context.Context, _ security.Operator, uid string) bool {
		for _, id := range ids {
			if id == uid {
				return true
			}
		}
		return false
	}
	t.Cleanup(func() { isOperator = old })
}

func TestOperatorNeedsSecret(t *testing.T) {
	fakeOperator(t, "u-op")
	op := security.Operator{Secret: secret, LoopbackBind: true}
	ctx := context.Background()
	for _, h := range []string{"", "wrong", secret[:len(secret)-1], secret + "x", strings.ToUpper(secret)} {
		if a := CheckOperator(ctx, op, "u-op", h); a.Operator || a.Reason != ReasonNotElectron {
			t.Errorf("header %q: %+v", h, a)
		}
	}
	if a := CheckOperator(ctx, op, "u-op", secret); !a.Operator || a.Reason != ReasonOK {
		t.Fatalf("with the secret: %+v", a)
	}
	// A short or missing server secret means no operator mode at all.
	for _, s := range []string{"", "short"} {
		if a := CheckOperator(ctx, security.Operator{Secret: s, LoopbackBind: true}, "u-op", s); a.Operator {
			t.Errorf("server secret %q granted operator mode", s)
		}
	}
}

func TestOperatorNotGrantedByLoopbackAlone(t *testing.T) {
	fakeOperator(t, "u-op")
	security.InstallOperator(security.Operator{Secret: secret, LoopbackBind: true})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.UserContextKey, &middleware.BetterAuthUser{ID: "u-op"})
		c.Next()
	})
	r.GET("/op", func(c *gin.Context) { c.JSON(200, OperatorFor(c)) })
	// From 127.0.0.1, as Tailscale Serve forwards the phone's requests, with
	// every forwarding header a proxy might add, and no secret.
	req := httptest.NewRequest(http.MethodGet, "/op", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	req.Header.Set("X-Forwarded-For", "127.0.0.1")
	req.Header.Set("X-Real-IP", "127.0.0.1")
	req.Header.Set("Origin", "http://127.0.0.1:8801")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if !strings.Contains(w.Body.String(), `"operator":false`) || !strings.Contains(w.Body.String(), ReasonNotElectron) {
		t.Fatalf("loopback alone: %s", w.Body.String())
	}
	req = httptest.NewRequest(http.MethodGet, "/op", nil)
	req.RemoteAddr = "100.64.0.9:443" // a tailnet peer, with the secret
	req.Header.Set(security.OperatorHeader, secret)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if !strings.Contains(w.Body.String(), `"operator":true`) {
		t.Fatalf("the source address decided: %s", w.Body.String())
	}
	if strings.Contains(w.Body.String(), secret) {
		t.Fatal("the answer echoes the secret")
	}
}

func TestOperatorOnlyInstallOperator(t *testing.T) {
	owner := fostest.DB(t)
	app := fostest.AppFor(t, owner)
	a := fostest.NewUser(t, owner, "op-a")
	b := fostest.NewUser(t, owner, "op-b")
	ctx := context.Background()
	if _, err := owner.Exec(ctx, `INSERT INTO fos_install_operator (user_id) VALUES ($1)
		ON CONFLICT (singleton) DO UPDATE SET user_id = EXCLUDED.user_id`, a.ID); err != nil {
		t.Fatal(err)
	}
	op := security.Operator{Secret: secret, LoopbackBind: true, DB: app}
	if got := CheckOperator(ctx, op, a.ID, secret); !got.Operator {
		t.Fatalf("the install operator: %+v", got)
	}
	// Another account on the same Mac, even with the secret (and even if it
	// owns a workspace), isn't the operator.
	fostest.NewWorkspace(t, owner, b, "b's own")
	if got := CheckOperator(ctx, op, b.ID, secret); got.Operator || got.Reason != ReasonNotOperator {
		t.Fatalf("another account: %+v", got)
	}
	if got := CheckOperator(ctx, op, "", secret); got.Operator {
		t.Fatal("no user")
	}
}

func TestOperatorOffWhenHosted(t *testing.T) {
	fakeOperator(t, "u-op")
	ctx := context.Background()
	if a := CheckOperator(ctx, security.Operator{Secret: secret, LoopbackBind: true, Production: true}, "u-op", secret); a.Operator || a.Reason != ReasonHosted {
		t.Fatalf("production: %+v", a)
	}
	if a := CheckOperator(ctx, security.Operator{Secret: secret, LoopbackBind: false}, "u-op", secret); a.Operator || a.Reason != ReasonNotLoopback {
		t.Fatalf("non-loopback bind: %+v", a)
	}
}
