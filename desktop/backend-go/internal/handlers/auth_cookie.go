package handlers

import (
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// sessionCookieSameSite: FounderOS W01-SEC-15a (2026-11-25). Lax in every
// environment. Upstream used None in production so the packaged app:// Electron
// renderer could send the cookie cross-site; under D9 the packaged app loads
// its page from the server it talks to, and every client that sends this
// cookie is same-site with the API (docs/security/THREAT-MODEL.md, "Session
// cookie"). OAuth callbacks are top-level GET navigations, which carry Lax
// cookies. CSRF protection is still enforced separately by the double-submit
// cookie and explicit header middleware.
func sessionCookieSameSite(isProduction bool) http.SameSite {
	_ = isProduction
	return http.SameSiteLaxMode
}

func setSessionCookie(c *gin.Context, token string) (string, error) {
	value, err := middleware.SignSessionCookieValue(token)
	if err != nil {
		return "", err
	}
	writeSessionCookie(c, value, os.Getenv("COOKIE_DOMAIN"), 7*24*60*60)
	return value, nil
}

func writeSessionCookie(c *gin.Context, value, domain string, maxAge int) {
	isProduction := os.Getenv("ENVIRONMENT") == "production"
	if !isProduction {
		domain = ""
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     middleware.SessionCookieName,
		Value:    value,
		Path:     "/",
		Domain:   domain,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   isProduction,
		SameSite: sessionCookieSameSite(isProduction),
	})
}

func clearSessionCookies(c *gin.Context) {
	// Clear both scopes. A browser may have retained an older host-only cookie
	// alongside the current parent-domain cookie.
	writeSessionCookie(c, "", os.Getenv("COOKIE_DOMAIN"), -1)
	if os.Getenv("COOKIE_DOMAIN") != "" {
		writeSessionCookie(c, "", "", -1)
	}
}

func clearHostOnlySessionCookie(c *gin.Context) {
	writeSessionCookie(c, "", "", -1)
}
