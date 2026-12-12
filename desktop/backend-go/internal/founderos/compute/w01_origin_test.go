package compute

// FounderOS 2.1 W01-SEC-07b: the exec stream's Origin rule. In production it
// accepts the request's own host and ALLOWED_ORIGINS only: no localhost web
// port and no hardcoded app://localhost (with production cookies
// SameSite=None, a page on the user's own localhost:5300 could otherwise open
// a shell on their cloud computer).

import (
	"net/http/httptest"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestExecStreamOriginProduction(t *testing.T) {
	t.Setenv("ALLOWED_ORIGINS", "https://app.example.test")
	t.Setenv("FOS_DESKTOP_PORT", "")
	prod := platform.Config{Environment: "production", WebPort: 5300}
	dev := platform.Config{Environment: "development", WebPort: 5300}
	for _, c := range []struct {
		origin    string
		prod, dev bool
	}{
		{"", true, true}, // not a browser: the session and manager role gate it
		{"https://app.example.test", true, true},
		{"https://api.example.test", true, true}, // same host as the request below
		{"http://localhost:5300", false, true},
		{"http://127.0.0.1:5300", false, true},
		{"http://localhost:5273", false, true},
		{"app://localhost", false, true},
		{"http://localhost", false, false}, // no port: was allowed in every environment
		{"http://127.0.0.1:5301", false, false},
		{"https://evil.example", false, false},
	} {
		r := httptest.NewRequest("GET", "/api/v1/fos/compute/computers/x/exec/stream", nil)
		r.Host = "api.example.test"
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if got := allowedOrigin(r, prod); got != c.prod {
			t.Errorf("production %q: allowed=%v, want %v", c.origin, got, c.prod)
		}
		if got := allowedOrigin(r, dev); got != c.dev {
			t.Errorf("development %q: allowed=%v, want %v", c.origin, got, c.dev)
		}
	}
	t.Setenv("ALLOWED_ORIGINS", "https://app.example.test,app://localhost")
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Origin", "app://localhost")
	if !allowedOrigin(r, prod) {
		t.Error("app://localhost in ALLOWED_ORIGINS (old packaged builds) must still work in production")
	}
}
