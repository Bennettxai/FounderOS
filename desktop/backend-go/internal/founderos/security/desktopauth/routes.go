// Package desktopauth is the desktop sign-in exchange route (W01-SEC-05g,
// server half): POST /api/v1/fos/auth/desktop/exchange trades a one-time
// code plus its PKCE verifier for a session. See security/desktop.go for the
// whole flow.
package desktopauth

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/origins"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// Path is the route, as the desktop app posts it (desktop-sign-in.ts).
const Path = platform.PrefixSession + "/auth/desktop/exchange"

// RateLimit is the exchange's own limiter: 12 a minute per IP with a burst
// of 5. Codes are 256 bits and burn on first use, so this only blunts noise.
// Tests swap it.
var RateLimit = func() gin.HandlerFunc {
	return middleware.RateLimitMiddleware(middleware.NewHTTPRateLimiter(&middleware.RateLimiterConfig{
		RequestsPerSecond:     0.2,
		BurstSize:             5,
		UserRequestsPerSecond: 0.2,
		UserBurstSize:         5,
		CleanupInterval:       10 * time.Minute,
	}))
}

// Register mounts the exchange as a public route (no session, no workspace).
func Register(d *platform.Deps) {
	d.Routes.HandlePublic(http.MethodPost, "/auth/desktop/exchange", false,
		platform.RouteOpt{Perm: "auth.desktop.exchange", Module: "auth", Class: platform.ClassWrite},
		RateLimit(), exchange(d))
}

type body struct {
	Code     string `json:"code"`
	Verifier string `json:"code_verifier"`
}

// exchange answers 204 with the session cookie, or the same 404 for every
// refusal: a missing or non-JSON body, a browser origin that isn't the app's,
// and any code that is unknown, used, expired or paired with a wrong verifier.
// A JSON body can't come from a plain cross-site form, and the PKCE verifier
// can't be guessed, so nobody can push their own session into someone else's
// app or browser (login CSRF, F-10).
func exchange(d *platform.Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		if mt, _, err := mime.ParseMediaType(c.GetHeader("Content-Type")); err != nil || mt != "application/json" {
			platform.Fail(c, platform.NotFound())
			return
		}
		if o := strings.TrimSpace(c.GetHeader("Origin")); o != "" && !origins.FromEnv(os.Getenv).Allow(o, c.Request.Host) {
			platform.Fail(c, platform.NotFound())
			return
		}
		var b body
		raw, err := io.ReadAll(io.LimitReader(c.Request.Body, 4<<10))
		if err != nil || json.Unmarshal(raw, &b) != nil {
			platform.Fail(c, platform.NotFound())
			return
		}
		if !security.WellFormedExchange(b.Code, b.Verifier) {
			platform.Fail(c, platform.NotFound())
			return
		}
		// Checked before the code is touched, so an install without upstream's
		// auth mounted doesn't burn a good code.
		issue := security.CurrentSessionIssuer()
		if issue == nil || d.DB == nil {
			platform.Fail(c, platform.NotConfigured("Desktop sign-in", ""))
			return
		}
		uid, err := security.ExchangeDesktopCode(c.Request.Context(), d.DB, b.Code, b.Verifier)
		if err != nil {
			if err != security.ErrDesktopCodeRefused {
				d.Log.Warn("desktop sign-in exchange failed", "err", err)
			}
			platform.Fail(c, platform.NotFound())
			return
		}
		// W01-SEC-06b: with a verified MFA factor the code is the first factor
		// only. The app opens the web sign-in page with the challenge, where a
		// code completes it at POST /fos/auth/mfa/verify (same cookie jar).
		challenge, err := security.BeforeSession(c.Request.Context(), uid)
		if err != nil {
			platform.Fail(c, platform.Internal(err))
			return
		}
		if challenge != "" {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, gin.H{"mfa_required": true, "challenge": challenge,
				"methods": []string{string(security.MethodTOTP), string(security.MethodRecovery)}})
			return
		}
		if err := issue(c, uid); err != nil {
			platform.Fail(c, platform.Internal(err))
			return
		}
		security.Log(c.Request.Context(), security.Event{Action: security.ActSignIn, ActorUser: uid, IP: c.ClientIP(),
			UserAgent: c.Request.UserAgent(), TargetKind: "account", TargetID: uid, Detail: map[string]any{"method": "desktop"}})
		c.Header("Cache-Control", "no-store")
		c.Status(http.StatusNoContent)
	}
}
