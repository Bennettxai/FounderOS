package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/burn"
)

var now = time.Date(2026, 11, 21, 8, 30, 0, 0, time.UTC) // before the fixture windows reset

// home with transcripts under paths full of canaries.
func fakeHome(t *testing.T) (string, Config) {
	t.Helper()
	home := t.TempDir()
	claude := filepath.Join(home, ".claude", "projects", "-Users-op-CANARY_PROJECT")
	codex := filepath.Join(home, ".codex", "sessions", "2026", "11", "20")
	_ = os.MkdirAll(claude, 0o700)
	_ = os.MkdirAll(codex, 0o700)
	copyFile := func(src, dst string) {
		b, err := os.ReadFile(src)
		if err != nil {
			t.Fatal(err)
		}
		_ = os.WriteFile(dst, b, 0o600)
	}
	fx := filepath.Join("..", "..", "internal", "founderos", "burn", "parse", "testdata")
	copyFile(filepath.Join(fx, "claude", "session-a.jsonl"), filepath.Join(claude, "CANARY_FILE.jsonl"))
	copyFile(filepath.Join(fx, "codex", "2026", "11", "20", "rollout-2026-11-20T09-00-00-0193a.jsonl"), filepath.Join(codex, "rollout-CANARY.jsonl"))
	return home, Config{Token: "fosw_test_token", Machine: "mac-mini"}
}

type server struct {
	*httptest.Server
	body  []byte
	auths []string
}

func newServer(t *testing.T) *server {
	s := &server{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.auths = append(s.auths, r.Header.Get("Authorization"))
		switch r.URL.Path {
		case "/api/v1/fos-worker/usage/config":
			_ = json.NewEncoder(w).Encode(burn.PushConfig{Timezone: "UTC", KeepDays: 35, MinIntervalS: 60})
		case "/api/v1/fos-worker/usage/readings":
			s.body, _ = io.ReadAll(r.Body)
			var b burn.PushBody
			_ = json.Unmarshal(s.body, &b)
			_ = json.NewEncoder(w).Encode(burn.PushResult{Stored: len(b.Readings)})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

// W04-10: --once reads the folders and sends the folded readings, with the
// token, the official windows and the sources found.
func TestPushOnceSendsReadings(t *testing.T) {
	home, c := fakeHome(t)
	srv := newServer(t)
	c.API = srv.URL
	res, err := PushOnce(c, home, now, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	var b burn.PushBody
	if err := json.Unmarshal(srv.body, &b); err != nil {
		t.Fatal(err)
	}
	if res.Stored == 0 || b.Machine != "mac-mini" || !b.Sources.Claude || !b.Sources.Codex || len(b.Limits) == 0 {
		t.Fatalf("pushed %+v (result %+v)", b, res)
	}
	var claude, codex int64
	for _, r := range b.Readings {
		if r.Plan == "claude" {
			claude += r.Input + r.Output + r.CacheWrite
		} else {
			codex += r.Input + r.Output + r.CacheWrite
		}
	}
	if claude != 1165 || codex != 3500 {
		t.Fatalf("claude %d codex %d, want 1165 and 3500", claude, codex)
	}
	for _, a := range srv.auths {
		if a != "Bearer fosw_test_token" {
			t.Fatalf("auth %q", a)
		}
	}
	// Days older than keep_days stay home.
	old := Readings(c, home, time.UTC, 1, now)
	for _, r := range old.Readings {
		if r.Day != "2026-11-21" {
			t.Fatalf("a day outside the window was sent: %s", r.Day)
		}
	}
}

// W04-10: http only to loopback.
func TestRefusesHTTPNonLoopback(t *testing.T) {
	for raw, ok := range map[string]bool{
		"https://fos.example.com": true,
		"http://127.0.0.1:8801":   true,
		"http://localhost:8801/":  true,
		"http://[::1]:8801":       true,
		"http://fos.example.com":  false,
		"http://100.64.1.2:8801":  false,
		"ftp://fos.example.com":   false,
		"fos.example.com":         false,
		"":                        false,
	} {
		_, err := CheckAPI(raw)
		if (err == nil) != ok {
			t.Errorf("%q: err %v, want ok %v", raw, err, ok)
		}
	}
	home := t.TempDir()
	if err := SaveConfig(home, Config{API: "http://fos.example.com", Token: "x", Machine: "m"}); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(home); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("a saved http config loaded: %v", err)
	}
}

// W04-10: the config is 0600 in a 0700 folder, and a config others can read
// is refused. The LaunchAgent runs --once every 15 minutes.
func TestConfigMode0600(t *testing.T) {
	home := t.TempDir()
	if err := SaveConfig(home, Config{API: "https://fos.example.com", Token: "fosw_secret", Machine: "m"}); err != nil {
		t.Fatal(err)
	}
	st, _ := os.Stat(configPath(home))
	dir, _ := os.Stat(filepath.Dir(configPath(home)))
	if st.Mode().Perm() != 0o600 || dir.Mode().Perm() != 0o700 {
		t.Fatalf("modes %o and %o", st.Mode().Perm(), dir.Mode().Perm())
	}
	if _, err := LoadConfig(home); err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(configPath(home), 0o644)
	if _, err := LoadConfig(home); err == nil {
		t.Fatal("a world-readable config loaded")
	}
	_ = os.Chmod(configPath(home), 0o600)
	p, err := Install(home, "/usr/local/bin/fos-usage-push", false)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if !strings.Contains(string(b), "<string>--once</string>") || !strings.Contains(string(b), "<integer>900</integer>") || strings.Contains(string(b), "fosw_secret") {
		t.Fatalf("plist %s", b)
	}
}

// W04-04 and W04-10: nothing but numbers, a model, a day and a lane leaves
// the machine: no transcript text, no path, no folder name.
func TestPusherSendsNoPaths(t *testing.T) {
	home, c := fakeHome(t)
	srv := newServer(t)
	c.API = srv.URL
	if _, err := PushOnce(c, home, now, srv.Client()); err != nil {
		t.Fatal(err)
	}
	body := string(srv.body)
	for _, bad := range []string{"CANARY", home, ".claude", ".codex", "/Users", ".paradev", ".paperclip", "rollout"} {
		if strings.Contains(body, bad) {
			t.Fatalf("%q left the machine: %s", bad, body)
		}
	}
}
