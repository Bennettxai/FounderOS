package main

// FounderOS W15-04 on the real route table: with FOS_WEB_DIR set, every web
// route reaches the web build through NoRoute (no upstream route, allowed or
// blocked, captures one), and the API, health and removed paths are
// unchanged. Without it, "/" stays the firewall's 404.

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// webRoutes turns web/src/app/routes into URL paths (TanStack's file
// routes: index and route are the folder's own path, "a.b" is "a/b", "$x" a
// parameter).
func webRoutes(t *testing.T) []string {
	t.Helper()
	root := filepath.Join("..", "..", "..", "..", "web", "src", "app", "routes")
	seen := map[string]bool{}
	var out []string
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".tsx") {
			return err
		}
		rel, _ := filepath.Rel(root, strings.TrimSuffix(p, ".tsx"))
		var segs []string
		for _, s := range strings.Split(filepath.ToSlash(rel), "/") {
			for _, part := range strings.Split(s, ".") {
				switch {
				case part == "__root", part == "index", part == "route":
				case strings.HasPrefix(part, "$"):
					segs = append(segs, "p-"+strings.TrimPrefix(part, "$"))
				default:
					segs = append(segs, part)
				}
			}
		}
		u := "/" + strings.Join(segs, "/")
		if !seen[u] {
			seen[u] = true
			out = append(out, u)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func webBuild(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	html := "<!doctype html><html><head><script id=\"fos-appearance-init\">1</script></head><body><div id=\"root\"></div></body></html>"
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(html), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "index-x1.js"), []byte("1"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestWebBuildServedOnTheRealRouter(t *testing.T) {
	t.Setenv("FOS_WEB_DIR", webBuild(t))
	r, s, u, ws := realRouter(t, false)
	routes := webRoutes(t)
	if len(routes) < 40 {
		t.Fatalf("found only %d web routes in web/src/app/routes", len(routes))
	}
	html := func(method, p string) bool {
		w := send(r, method, p, u, ws, nil)
		return w.Code == http.StatusOK && strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") && strings.Contains(w.Body.String(), `<div id="root">`)
	}
	for _, p := range append(routes, "/connect", "/settings/people?x=1") {
		if !html(http.MethodGet, p) {
			w := send(r, http.MethodGet, p, u, ws, nil)
			t.Errorf("GET %s: want the web build's index.html, got %d %q", p, w.Code, w.Header().Get("Content-Type"))
		}
		if s.reached(http.MethodGet, strings.Split(p, "?")[0]) {
			t.Errorf("GET %s matched an API route", p)
		}
	}
	if !html(http.MethodHead, "/") && send(r, http.MethodHead, "/", u, ws, nil).Code != http.StatusOK {
		t.Error("HEAD / is not served")
	}
	if w := send(r, http.MethodGet, "/assets/index-x1.js", u, ws, nil); w.Code != http.StatusOK || w.Body.String() != "1" {
		t.Errorf("asset: %d %q", w.Code, w.Body.String())
	}
	// The API and health are untouched; removed and unknown API paths stay 404.
	if w := send(r, http.MethodGet, "/health", u, ws, nil); w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "json") {
		t.Errorf("/health: %d %q", w.Code, w.Header().Get("Content-Type"))
	}
	if w := send(r, http.MethodGet, "/api/v1/auth/csrf", u, ws, nil); strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") {
		t.Error("/api/v1/auth/csrf answered HTML")
	}
	for _, p := range []string{"/api/v1/no-such-route", "/api/v1/terminal/x", "/uploads/a.png", "/api/settings"} {
		if w := send(r, http.MethodGet, p, u, ws, nil); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "root") {
			t.Errorf("GET %s: want 404, got %d", p, w.Code)
		}
	}
	t.Logf("%d web routes served from the build", len(routes))
}

func TestNoWebBuildWithoutFOSWebDir(t *testing.T) {
	t.Setenv("FOS_WEB_DIR", "")
	r, _, u, ws := realRouter(t, false)
	for _, p := range []string{"/", "/settings", "/assets/index-x1.js"} {
		if w := send(r, http.MethodGet, p, u, ws, nil); w.Code != http.StatusNotFound {
			t.Errorf("GET %s without FOS_WEB_DIR: %d, want the firewall's 404", p, w.Code)
		}
	}
}
