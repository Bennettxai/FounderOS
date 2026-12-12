package middleware

// FounderOS W15-04 (D9): the web build's hashed files under /assets/ are not
// counted against the per-IP limit; the page itself and every API path still
// are.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestWebBuildAssetsNotRateLimited(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cfg := DefaultRateLimiterConfig()
	cfg.RequestsPerSecond = 1
	cfg.BurstSize = 2
	rl := NewHTTPRateLimiter(cfg)
	r := gin.New()
	r.Use(RateLimitMiddleware(rl))
	r.NoRoute(func(c *gin.Context) { c.String(http.StatusOK, "ok") })
	get := func(p string) int {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.RemoteAddr = "127.0.0.1:5555"
		r.ServeHTTP(w, req)
		return w.Code
	}
	for i := 0; i < 50; i++ {
		if code := get("/assets/index-abc.js"); code != http.StatusOK {
			t.Fatalf("asset request %d: %d", i, code)
		}
	}
	limited := false
	for i := 0; i < 5; i++ {
		if get("/api/v1/fos/system") == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Fatal("API paths are no longer limited")
	}
	for _, p := range []string{"/assets", "/assetsx/a.js", "/api/v1/assets/x"} {
		if rl.isExcludedPath(p) {
			t.Fatalf("%s must stay limited", p)
		}
	}
}
