package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
)

// X32: a configured app://localhost origin gets credentialed CORS answers (the
// packaged renderer sends the session cookie cross-site); other app:// origins
// get none.
func TestCORSAllowsThePackagedAppWithCredentials(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, env := range []string{"development", "production"} {
		cfg := &config.Config{Environment: env, AllowedOrigins: []string{"https://app.example.test", "app://localhost"}}
		r := gin.New()
		r.Use(CORSMiddleware(cfg))
		r.GET("/health", func(c *gin.Context) { c.Status(http.StatusOK) })

		pre := httptest.NewRequest(http.MethodOptions, "/health", nil)
		pre.Header.Set("Origin", "app://localhost")
		pre.Header.Set("Access-Control-Request-Method", "POST")
		pre.Header.Set("Access-Control-Request-Headers", "content-type,x-csrf-token,x-workspace-id")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, pre)
		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "app://localhost" {
			t.Fatalf("%s preflight: Allow-Origin %q, want app://localhost", env, got)
		}
		if got := w.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
			t.Fatalf("%s preflight: Allow-Credentials %q, want true", env, got)
		}

		get := httptest.NewRequest(http.MethodGet, "/health", nil)
		get.Header.Set("Origin", "app://localhost")
		w = httptest.NewRecorder()
		r.ServeHTTP(w, get)
		if w.Code != http.StatusOK || w.Header().Get("Access-Control-Allow-Origin") != "app://localhost" {
			t.Fatalf("%s GET: status %d, Allow-Origin %q", env, w.Code, w.Header().Get("Access-Control-Allow-Origin"))
		}

		other := httptest.NewRequest(http.MethodGet, "/health", nil)
		other.Header.Set("Origin", "app://evil")
		w = httptest.NewRecorder()
		r.ServeHTTP(w, other)
		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("%s: app://evil got Allow-Origin %q", env, got)
		}
	}
}
