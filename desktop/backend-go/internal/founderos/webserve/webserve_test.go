package webserve

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/middleware"
)

const initScript = `
      (function () { document.documentElement.setAttribute('data-ground', 'grey'); })();
    `

func buildDir(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	dir := filepath.Join(base, "dist")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(dir, "assets"), 0o755))
	must(os.MkdirAll(filepath.Join(dir, "brand"), 0o755))
	html := `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>FounderOS</title>
    <script id="fos-appearance-init">` + initScript + `</script>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-def456.css">
  </head>
  <body><div id="root"></div></body>
</html>
`
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte(html), 0o644))
	must(os.WriteFile(filepath.Join(dir, "assets", "index-abc123.js"), []byte("console.log(1)"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "assets", "index-def456.css"), []byte("body{}"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "assets", ".hidden.js"), []byte("hidden"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "favicon.ico"), []byte{0, 0, 1, 0}, 0o644))
	must(os.WriteFile(filepath.Join(dir, "brand", "founderos-mark.png"), []byte("\x89PNG"), 0o644))
	must(os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644))
	must(os.MkdirAll(filepath.Join(dir, ".git"), 0o755))
	must(os.WriteFile(filepath.Join(dir, ".git", "config"), []byte("[core]"), 0o644))
	// Outside the build: must never be readable through it.
	must(os.WriteFile(filepath.Join(base, "secret.txt"), []byte("outside"), 0o644))
	must(os.Symlink(filepath.Join(base, "secret.txt"), filepath.Join(dir, "link.txt")))
	return dir
}

// engine is the server as routes.go mounts it: behind upstream's
// SecurityHeaders (which sets COEP and no-store on everything), with one API
// route to show API responses keep their headers.
func engine(t *testing.T, dir string) (*gin.Engine, *Server) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	s, err := New(dir, Options{FrameSrc: ParseFrameSrc("https://viewer.miosa.example")})
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.Use(middleware.SecurityHeaders(&config.Config{Environment: "development"}))
	r.GET("/api/v1/ping", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })
	s.Mount(r)
	return r, s
}

func do(r http.Handler, method, target string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(method, target, nil))
	return w
}

func isIndex(t *testing.T, w *httptest.ResponseRecorder, what string) {
	t.Helper()
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") || !strings.Contains(w.Body.String(), `<div id="root">`) {
		t.Fatalf("%s: want index.html, got %d %q %.80q", what, w.Code, w.Header().Get("Content-Type"), w.Body.String())
	}
}

func is404(t *testing.T, w *httptest.ResponseRecorder, what string) {
	t.Helper()
	if w.Code != 404 || w.Body.String() != "404 page not found" {
		t.Fatalf("%s: want gin's 404, got %d %.80q", what, w.Code, w.Body.String())
	}
}

func TestIndexHasCSPWithInlineHash(t *testing.T) {
	r, s := engine(t, buildDir(t))
	sum := sha256.Sum256([]byte(initScript))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	for _, target := range []string{"/", "/index.html", "/settings"} {
		w := do(r, "GET", target)
		isIndex(t, w, target)
		csp := w.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "script-src 'self' "+hash+";") {
			t.Fatalf("%s: CSP lacks exactly the inline script's hash %s: %s", target, hash, csp)
		}
		for _, want := range []string{"default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "frame-src 'self' https://viewer.miosa.example"} {
			if !strings.Contains(csp, want) {
				t.Fatalf("%s: CSP lacks %q: %s", target, want, csp)
			}
		}
		if got := w.Header().Get("Cache-Control"); got != CacheIndex {
			t.Fatalf("%s: Cache-Control %q, want %q", target, got, CacheIndex)
		}
		if !strings.Contains(w.Body.String(), SameOriginMeta) {
			t.Fatalf("%s: index.html lacks the same-origin meta", target)
		}
		// The hash still matches the served file: the meta sits outside the script.
		if got := InlineScriptHashes(w.Body.String()); len(got) != 1 || got[0] != hash {
			t.Fatalf("%s: served inline scripts hash to %v, want [%s]", target, got, hash)
		}
	}
	if s.CSP() == "" {
		t.Fatal("empty policy")
	}
	// The real build, when there is one: its policy names its own hash.
	if html, err := os.ReadFile("../../../../../web/dist/index.html"); err == nil {
		real, err := New("../../../../../web/dist", Options{})
		if err != nil {
			t.Fatal(err)
		}
		for _, h := range InlineScriptHashes(string(html)) {
			if !strings.Contains(real.CSP(), h) {
				t.Fatalf("web/dist policy lacks %s", h)
			}
		}
	}
}

func TestAssetsCachedImmutable(t *testing.T) {
	r, _ := engine(t, buildDir(t))
	w := do(r, "GET", "/assets/index-abc123.js")
	if w.Code != 200 || w.Body.String() != "console.log(1)" {
		t.Fatalf("asset: %d %q", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Cache-Control"); got != CacheAssets {
		t.Fatalf("asset Cache-Control %q", got)
	}
	if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Fatalf("asset Content-Type %q", ct)
	}
	if ct := do(r, "GET", "/assets/index-def456.css").Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/css") {
		t.Fatalf("css Content-Type %q", ct)
	}
	// Files outside assets/ aren't hashed, so they revalidate.
	fav := do(r, "GET", "/favicon.ico")
	if fav.Code != 200 || fav.Header().Get("Cache-Control") != CacheOther || fav.Header().Get("Content-Type") != "image/x-icon" {
		t.Fatalf("favicon: %d %q %q", fav.Code, fav.Header().Get("Cache-Control"), fav.Header().Get("Content-Type"))
	}
	if w := do(r, "GET", "/brand/founderos-mark.png"); w.Code != 200 || w.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("mark: %d %q", w.Code, w.Header().Get("Content-Type"))
	}
}

func TestAppRouteFallsBackToIndex(t *testing.T) {
	r, _ := engine(t, buildDir(t))
	for _, target := range []string{"/settings", "/settings/people", "/brain/files", "/join/abc-123", "/connect?reason=unreachable", "/studio/some/deep/route", "/assets"} {
		isIndex(t, do(r, "GET", target), target)
	}
	head := do(r, "HEAD", "/")
	if head.Code != 200 || head.Body.Len() != 0 || !strings.HasPrefix(head.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("HEAD /: %d %q len %d", head.Code, head.Header().Get("Content-Type"), head.Body.Len())
	}
	// A missing file is a 404, never the page (a stale chunk must fail loudly).
	is404(t, do(r, "GET", "/assets/index-gone.js"), "missing asset")
	is404(t, do(r, "GET", "/missing.png"), "missing file")
	is404(t, do(r, "GET", "/assets/index-abc123.js/x.js"), "a file name under a file")
}

func TestAPIPathNeverFallsBack(t *testing.T) {
	r, _ := engine(t, buildDir(t))
	for _, target := range []string{"/api", "/api/", "/api/v1/nope", "/api/v1/fos/x", "/api/settings"} {
		is404(t, do(r, "GET", target), target)
	}
	for _, m := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		is404(t, do(r, m, "/settings"), m+" /settings")
		is404(t, do(r, m, "/"), m+" /")
	}
	if w := do(r, "GET", "/api/v1/ping"); w.Code != 200 || !strings.Contains(w.Body.String(), "ok") {
		t.Fatalf("the API route itself: %d", w.Code)
	}
}

func TestNoTraversalOrDotfiles(t *testing.T) {
	r, _ := engine(t, buildDir(t))
	for _, target := range []string{
		"/.env", "/.git/config", "/assets/.hidden.js", "/%2e%2e/secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt",
		"/assets/..%2f..%2fsecret.txt", "/link.txt", "/assets/%5c..%5csecret.txt", "/a/../.env",
	} {
		w := do(r, "GET", target)
		is404(t, w, target)
		if strings.Contains(w.Body.String(), "outside") || strings.Contains(w.Body.String(), "SECRET") {
			t.Fatalf("%s leaked a file", target)
		}
	}
}

func TestHeaderOverrides(t *testing.T) {
	r, _ := engine(t, buildDir(t))
	for _, target := range []string{"/", "/settings", "/assets/index-abc123.js", "/favicon.ico"} {
		h := do(r, "GET", target).Header()
		if h.Get("Cross-Origin-Embedder-Policy") != "" {
			t.Fatalf("%s keeps COEP %q (it would block the MIOSA viewer)", target, h.Get("Cross-Origin-Embedder-Policy"))
		}
		if strings.Contains(h.Get("Cache-Control"), "no-store") || h.Get("Pragma") != "" {
			t.Fatalf("%s keeps no-store caching: %q %q", target, h.Get("Cache-Control"), h.Get("Pragma"))
		}
		// The rest of upstream's headers stay.
		if h.Get("X-Frame-Options") != "DENY" || h.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("%s lost upstream's frame or sniffing headers", target)
		}
		if !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatalf("%s lacks the page policy", target)
		}
	}
	// API responses keep upstream's.
	api := do(r, "GET", "/api/v1/ping").Header()
	if api.Get("Cross-Origin-Embedder-Policy") != "require-corp" || !strings.Contains(api.Get("Cache-Control"), "no-store") {
		t.Fatalf("API headers changed: COEP %q, Cache-Control %q", api.Get("Cross-Origin-Embedder-Policy"), api.Get("Cache-Control"))
	}
	// A refused path keeps them too (it is not a web response).
	if do(r, "GET", "/api/v1/nope").Header().Get("Cross-Origin-Embedder-Policy") != "require-corp" {
		t.Fatal("a refused API path lost COEP")
	}
}

func TestFromEnv(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	s, err := FromEnv(env(nil))
	if s != nil || err != nil {
		t.Fatalf("unset: want nil, nil; got %v, %v", s, err)
	}
	if _, err := FromEnv(env(map[string]string{EnvDir: t.TempDir()})); err == nil || !strings.Contains(err.Error(), "index.html") {
		t.Fatalf("a dir without index.html: %v", err)
	}
	if _, err := FromEnv(env(map[string]string{EnvDir: filepath.Join(t.TempDir(), "nope")})); err == nil {
		t.Fatal("a missing dir must fail")
	}
	s, err = FromEnv(env(map[string]string{EnvDir: buildDir(t), "FOS_CSP_FRAME_SRC": "https://a.example, file:///x"}))
	if err != nil || !strings.Contains(s.CSP(), "frame-src 'self' https://a.example;") {
		t.Fatalf("frame-src from env: %v %q", err, s.CSP())
	}
}

func TestCSPMatchesWebPolicy(t *testing.T) {
	raw, err := os.ReadFile("testdata/csp-golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var golden struct {
		Cases []struct {
			API          string   `json:"api"`
			ScriptHashes []string `json:"scriptHashes"`
			FrameSrc     string   `json:"frameSrc"`
			Policy       string   `json:"policy"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatal(err)
	}
	if len(golden.Cases) == 0 {
		t.Fatal("no cases")
	}
	for i, c := range golden.Cases {
		got := ContentSecurityPolicy(CSPInput{API: c.API, ScriptHashes: c.ScriptHashes, FrameSrc: ParseFrameSrc(c.FrameSrc)})
		if got != c.Policy {
			t.Fatalf("case %d:\n got %s\nwant %s", i, got, c.Policy)
		}
	}
}

func TestIndexReloadsWhenRebuilt(t *testing.T) {
	dir := buildDir(t)
	r, s := engine(t, dir)
	before := s.CSP()
	if !strings.Contains(do(r, "GET", "/").Body.String(), "index-abc123.js") {
		t.Fatal("first page")
	}
	// A rebuild: new asset names and a new inline script.
	html := "<!doctype html><html><head><script id=\"fos-appearance-init\">rebuilt()</script><script type=\"module\" src=\"/assets/index-new999.js\"></script></head><body><div id=\"root\"></div></body></html>"
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(html), 0o644); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	if err := os.Chtimes(filepath.Join(dir, "index.html"), future, future); err != nil {
		t.Fatal(err)
	}
	w := do(r, "GET", "/settings")
	if !strings.Contains(w.Body.String(), "index-new999.js") || !strings.Contains(w.Body.String(), SameOriginMeta) {
		t.Fatalf("the rebuilt page isn't served: %.200q", w.Body.String())
	}
	sum := sha256.Sum256([]byte("rebuilt()"))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	if got := w.Header().Get("Content-Security-Policy"); got == before || !strings.Contains(got, hash) {
		t.Fatalf("the policy didn't follow the rebuild: %s", got)
	}
	// Mid-rebuild (index.html briefly gone): the last good page stays.
	if err := os.Remove(filepath.Join(dir, "index.html")); err != nil {
		t.Fatal(err)
	}
	isIndex(t, do(r, "GET", "/"), "mid-rebuild")
}
