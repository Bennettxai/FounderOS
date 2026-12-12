//go:build !fos_hosted

package handlers

// FounderOS 2.1 W01-SEC-07f: operator-mode files resolve symlinks before the
// base-directory check, and the container path check compares with a
// trailing separator (research 06 F-30). CR3 keeps /api/filesystem unmounted
// in 2.1; this is so a remount can't reopen either hole.

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestFilesystemRefusesSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "home")
	outside := filepath.Join(root, "outside")
	for _, d := range []string{home, outside, filepath.Join(home, "docs")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	const secret = "outside-secret-marker-91c2"
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte(secret), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "docs", "note.txt"), []byte("inside"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Escapes: a directory link and a file link out of home, and a link to /.
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Symlink(outside, filepath.Join(home, "out")))
	must(os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(home, "secret-link.txt")))
	must(os.Symlink("/", filepath.Join(home, "root")))
	// A link that stays inside home is fine.
	must(os.Symlink(filepath.Join(home, "docs"), filepath.Join(home, "docs-link")))
	// A sibling directory sharing the base's name as a prefix.
	must(os.MkdirAll(home+"-other", 0o700))
	must(os.WriteFile(filepath.Join(home+"-other", "x.txt"), []byte(secret), 0o600))

	refused := []string{
		filepath.Join(home, "out", "secret.txt"),
		filepath.Join(home, "secret-link.txt"),
		filepath.Join(home, "root", "etc", "hosts"),
		filepath.Join(home, "out", "new-file.txt"),              // upload into a linked-out directory (doesn't exist yet)
		filepath.Join(home, "out", "new-dir", "deeper", "f"),    // mkdir under it
		filepath.Join(home+"-other", "x.txt"),                   // F-30's shape on the host side
		filepath.Join(home, "docs", "..", "..", "outside", "x"), // traversal
	}
	for _, p := range refused {
		if got, err := validatePathSafety(p, home); err == nil {
			t.Errorf("validatePathSafety(%q) = %q, want refused", p, got)
		}
	}
	allowed := []string{
		home,
		filepath.Join(home, "docs", "note.txt"),
		filepath.Join(home, "docs-link", "note.txt"),
		filepath.Join(home, "docs", "not-yet.txt"),
	}
	for _, p := range allowed {
		if _, err := validatePathSafety(p, home); err != nil {
			t.Errorf("validatePathSafety(%q): %v, want allowed", p, err)
		}
	}

	// Through the handler, as operator mode would serve it: HOME is the base.
	t.Setenv("HOME", home)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	fs := NewFilesystemHandler(nil)
	r.GET("/read", fs.ReadFile)
	r.GET("/download", fs.DownloadFile)
	r.GET("/list", fs.ListDirectory)
	get := func(path, p string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+"?path="+url.QueryEscape(p), nil))
		return w
	}
	for _, route := range []string{"/read", "/download"} {
		for _, p := range []string{filepath.Join(home, "secret-link.txt"), "~/out/secret.txt", filepath.Join(home+"-other", "x.txt")} {
			w := get(route, p)
			if w.Code == http.StatusOK || strings.Contains(w.Body.String(), secret) {
				t.Errorf("%s %s: %d, the outside file was served", route, p, w.Code)
			}
		}
	}
	if w := get("/list", "~/out"); w.Code == http.StatusOK || strings.Contains(w.Body.String(), "secret.txt") {
		t.Errorf("/list ~/out listed the outside directory: %d %s", w.Code, w.Body.String())
	}
	if w := get("/read", "~/docs-link/note.txt"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "inside") {
		t.Errorf("an inside link: %d %s", w.Code, w.Body.String())
	}
}

func TestContainerPathNeedsSeparator(t *testing.T) {
	// Every result is /workspace or under /workspace/, never a sibling that
	// merely starts with the same letters.
	for _, in := range []string{
		"/workspace-other", "/workspace-other/secret", "/workspaceX/etc/passwd", "/workspace_evil",
		"/workspace", "/workspace/", "/workspace/a/b", "", "~", "/", "~/notes", "etc/passwd", "/etc/passwd",
	} {
		got, err := validateContainerPath(in)
		if err != nil {
			continue // refused is fine too
		}
		if got != containerWorkspaceRoot && !strings.HasPrefix(got, containerWorkspaceRoot+"/") {
			t.Errorf("validateContainerPath(%q) = %q: outside /workspace/", in, got)
		}
	}
	// The exact F-30 shape: the sibling is re-rooted under the workspace, never served as itself.
	if got, err := validateContainerPath("/workspace-other/secret"); err == nil && got == "/workspace-other/secret" {
		t.Errorf("/workspace-other/secret passed as itself")
	}
	if got, err := validateContainerPath("/workspace/a/../../etc"); err == nil {
		t.Errorf("traversal passed: %q", got)
	}
	if !underDir("/workspace/a", "/workspace") || underDir("/workspace-a", "/workspace") || !underDir("/workspace", "/workspace") {
		t.Error("underDir doesn't compare with a separator")
	}
}
