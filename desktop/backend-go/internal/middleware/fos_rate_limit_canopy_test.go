package middleware

// FounderOS W13-29: Canopy's SPA chunks under /canopy/_app/ are not counted
// against the per-IP limit; Canopy's API through the proxy still is.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestCanopySPAChunksNotRateLimited(t *testing.T) {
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
		req.RemoteAddr = "127.0.0.1:5556"
		r.ServeHTTP(w, req)
		return w.Code
	}
	for i := 0; i < 80; i++ {
		if code := get("/canopy/_app/immutable/chunks/a.js"); code != http.StatusOK {
			t.Fatalf("chunk %d: %d", i, code)
		}
	}
	limited := false
	for i := 0; i < 5; i++ {
		if get("/canopy/api/v1/sessions") == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Fatal("Canopy's API is no longer limited")
	}
	for _, p := range []string{"/canopy/", "/canopy/_appx/a.js", "/canopy/api/v1/_app/x"} {
		if rl.isExcludedPath(p) {
			t.Fatalf("%s must stay limited", p)
		}
	}
}
