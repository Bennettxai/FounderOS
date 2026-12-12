package watcher

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestLoadConfigRefusesOpenFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "worker.json")
	_ = os.WriteFile(p, []byte(`{"api_url":"http://127.0.0.1:8001/","token":"fosw_x"}`), 0o644)
	if _, err := LoadConfig(p); err == nil {
		t.Fatal("a world-readable worker.json was accepted")
	}
	_ = os.Chmod(p, 0o600)
	c, err := LoadConfig(p)
	if err != nil || c.APIURL != "http://127.0.0.1:8001" {
		t.Fatalf("%+v %v", c, err)
	}
	_ = os.WriteFile(p, []byte(`{"api_url":"x","token":"nope"}`), 0o600)
	if _, err := LoadConfig(p); err == nil {
		t.Fatal("a non-fosw token was accepted")
	}
}

func TestHeartbeatLoopBacksOffThenExitsOn401(t *testing.T) {
	var mu sync.Mutex
	var bodies []Beat
	var auth []string
	codes := []int{200, 503, 502, 200, 401}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		var b Beat
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		auth = append(auth, r.Header.Get("Authorization"))
		code := codes[len(bodies)-1]
		w.WriteHeader(code)
		if code == 200 {
			_, _ = w.Write([]byte(`{"computer_id":"c","status":"running","next_beat_ms":15000}`))
		}
	}))
	defer srv.Close()
	w := New(Config{APIURL: srv.URL, Token: "fosw_test", Caps: []string{"edit"}, BundleVersion: "b1"})
	w.Checks = []Check{func() string { return "" }, func() string { return "missing_ffmpeg" }}
	var waits []time.Duration
	w.sleep = func(_ context.Context, d time.Duration) error { waits = append(waits, d); return nil }
	err := w.Run(context.Background())
	if err != ErrRevoked {
		t.Fatalf("run ended with %v, want ErrRevoked", err)
	}
	want := []time.Duration{15 * time.Second, 15 * time.Second, 30 * time.Second, 15 * time.Second}
	if len(waits) != len(want) {
		t.Fatalf("waits %v", waits)
	}
	for i := range want {
		if waits[i] != want[i] {
			t.Fatalf("waits %v, want %v", waits, want)
		}
	}
	b := bodies[0]
	if auth[0] != "Bearer fosw_test" || b.WatcherVersion != Version || b.BundleVersion != "b1" || b.SelfCheck.OK || len(b.SelfCheck.Failing) != 1 || b.Caps[0] != "edit" {
		t.Fatalf("beat %+v auth %q", b, auth[0])
	}
}

func TestBackoffCaps(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer srv.Close()
	w := New(Config{APIURL: srv.URL, Token: "fosw_t"})
	w.Checks = nil
	w.MaxBackoff = time.Minute
	var waits []time.Duration
	ctx, cancel := context.WithCancel(context.Background())
	w.sleep = func(_ context.Context, d time.Duration) error {
		waits = append(waits, d)
		if len(waits) == 6 {
			cancel()
			return context.Canceled
		}
		return nil
	}
	_ = w.Run(ctx)
	if waits[len(waits)-1] != time.Minute || waits[0] != 15*time.Second {
		t.Fatalf("waits %v", waits)
	}
}
