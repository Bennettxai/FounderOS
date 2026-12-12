package middleware

// FounderOS W01 (BLOCKERS "Finding (low, W01): upstream's CSRF token
// cookie"): GET /api/v1/auth/csrf sets csrf_token Secure exactly when
// ENVIRONMENT=production, the session cookie's signal, whatever gin's mode.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func csrfCookieFrom(t *testing.T, env, mode string) *http.Cookie {
	t.Helper()
	t.Setenv("ENVIRONMENT", env)
	prev := gin.Mode()
	gin.SetMode(mode)
	t.Cleanup(func() { gin.SetMode(prev) })

	handler := CSRFTokenEndpoint()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/auth/csrf", nil)
	handler(c)
	if w.Code != http.StatusOK {
		t.Fatalf("csrf endpoint: %d", w.Code)
	}
	for _, ck := range w.Result().Cookies() {
		if ck.Name == CSRFCookieName {
			return ck
		}
	}
	t.Fatalf("no %s cookie set", CSRFCookieName)
	return nil
}

func TestCSRFTokenCookieSecureFollowsEnvironment(t *testing.T) {
	cases := []struct {
		name, env, mode string
		secure          bool
	}{
		// The finding: production without GIN_MODE=release.
		{"production in debug mode", "production", gin.DebugMode, true},
		{"production in test mode", "production", gin.TestMode, true},
		{"production in release mode", "production", gin.ReleaseMode, true},
		// Development over http, even in release mode.
		{"development in release mode", "development", gin.ReleaseMode, false},
		{"development in debug mode", "development", gin.DebugMode, false},
		{"unset in release mode", "", gin.ReleaseMode, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ck := csrfCookieFrom(t, tc.env, tc.mode)
			if ck.Secure != tc.secure {
				t.Fatalf("ENVIRONMENT=%q GIN_MODE=%s: Secure=%v, want %v", tc.env, tc.mode, ck.Secure, tc.secure)
			}
			// Unchanged: readable by the page (double submit), SameSite=Strict.
			if ck.HttpOnly || ck.SameSite != http.SameSiteStrictMode {
				t.Fatalf("csrf_token attributes changed: HttpOnly=%v SameSite=%v", ck.HttpOnly, ck.SameSite)
			}
		})
	}
}
