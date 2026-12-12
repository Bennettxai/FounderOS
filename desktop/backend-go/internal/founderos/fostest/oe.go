package fostest

import (
	"bufio"
	"context"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// LiveOE returns the local OptimalEngine's URL and bootstrap key for live
// client tests. The key comes from OPTIMAL_BOOTSTRAP_KEY or the repo's
// .env.fos (written by make fos-dev). The engine must refuse anonymous calls
// (auth on, SPEC §6.8). When it isn't reachable with auth on, the test is
// skipped, or fails when FOS_TEST_REQUIRE_OE=1 (scripts/fos/dev-verify).
func LiveOE(t testing.TB) (url, key string) {
	t.Helper()
	url = strings.TrimRight(os.Getenv("OPTIMAL_ENGINE_URL"), "/")
	if url == "" {
		url = "http://127.0.0.1:4200"
	}
	key = os.Getenv("OPTIMAL_BOOTSTRAP_KEY")
	if key == "" {
		key = envFileValue(filepath.Join(repoRoot(), ".env.fos"), "OPTIMAL_BOOTSTRAP_KEY")
	}
	miss := func(why string) {
		if os.Getenv("FOS_TEST_REQUIRE_OE") == "1" {
			t.Fatalf("live OptimalEngine required: %s", why)
		}
		t.Skipf("live OptimalEngine not available: %s (run make fos-dev)", why)
	}
	if key == "" {
		miss("no OPTIMAL_BOOTSTRAP_KEY and no .env.fos")
	}
	if code := status(url+"/api/health", ""); code != http.StatusUnauthorized {
		miss("an anonymous /api/health answered " + http.StatusText(code) + "; OE must run with auth on")
	}
	if code := status(url+"/api/health", key); code != http.StatusOK {
		miss("/api/health with the bootstrap key answered " + http.StatusText(code))
	}
	return url, key
}

// ArchiveOEWorkspace archives a live OE workspace a test created.
func ArchiveOEWorkspace(url, key, id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, url+"/api/workspaces/"+id+"/archive", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
	}
}

func status(u, key string) int {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0
	}
	resp.Body.Close()
	return resp.StatusCode
}

func envFileValue(path, name string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if v, ok := strings.CutPrefix(line, name+"="); ok {
			return strings.Trim(v, `"'`)
		}
	}
	return ""
}

func repoRoot() string {
	_, file, _, _ := runtime.Caller(0)
	// .../desktop/backend-go/internal/founderos/fostest/oe.go
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..")
}
