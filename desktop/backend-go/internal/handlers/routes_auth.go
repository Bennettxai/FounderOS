package handlers

import (
	"context"
	"errors"
	"log/slog"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/mfaroutes"
	"github.com/rhl/businessos-backend/internal/middleware"
	redisClient "github.com/rhl/businessos-backend/internal/redis"
	"golang.org/x/crypto/bcrypt"
)

// registerAuthRoutes wires up all authentication routes under /api/auth:
// email sign-up/sign-in, Google OAuth, third-party OAuth integrations
// (Slack, Notion, Microsoft, Linear), session management, and CSRF.
func (h *Handlers) registerAuthRoutes(api *gin.RouterGroup, auth gin.HandlerFunc) {
	// Apply strict rate limiting to prevent brute force attacks
	strictRateLimit := middleware.StrictRateLimitMiddleware()

	googleAuthHandler := NewGoogleAuthHandler(h.pool, h.cfg, h.sessionCache)
	// FounderOS W01-SEC-06a: one auth limiter for sign-in, MFA codes and
	// re-auth, in Redis when REDIS_URL is set. W01-SEC-06e: re-auth checks
	// the password through upstream's account table.
	SetAuthLimiter(middleware.AuthLimiterFromEnv(redisClient.Client()))
	mfaroutes.Limiter = currentAuthLimiter
	InstallFounderOSAuthHooks(googleAuthHandler, h.pool)
	logger := slog.Default()
	emailAuthHandler := NewEmailAuthHandler(h.pool, h.cfg, h.notificationTriggers, h.osaWorkspaceInit, logger)
	authRoutes := api.Group("/auth")
	{
		// Email/Password auth (public) - strict rate limiting
		authRoutes.POST("/sign-up/email", strictRateLimit, emailAuthHandler.SignUp)
		authRoutes.POST("/sign-in/email", strictRateLimit, emailAuthHandler.SignIn)

		// FounderOS: no sign-in on a local install (auth_local.go). The
		// config says whether this request must sign in; the local session
		// answers only this machine, unless FOS_SIGN_IN=1.
		authRoutes.GET("/config", authConfig)
		authRoutes.POST("/local", strictRateLimit, emailAuthHandler.LocalSession)

		// Password reset (public) - strict rate limiting
		passwordResetHandler := NewPasswordResetHandler(h.pool)
		authRoutes.POST("/forget-password", strictRateLimit, passwordResetHandler.ForgetPassword)
		authRoutes.POST("/reset-password", strictRateLimit, passwordResetHandler.ResetPassword)

		// Google OAuth (public) - rate limited to prevent abuse
		authRoutes.GET("/google", strictRateLimit, googleAuthHandler.InitiateGoogleLogin)
		authRoutes.GET("/google/callback/login", strictRateLimit, googleAuthHandler.HandleGoogleLoginCallback)
		// Alias matching GOOGLE_REDIRECT_URI (.../auth/oauth/google/callback), which is
		// the URI authorized in Google Console. Same handler; the callback reads
		// ?code/?state from the query, so the path doesn't matter to it.
		authRoutes.GET("/oauth/google/callback", strictRateLimit, googleAuthHandler.HandleGoogleLoginCallback)

		// Third-party OAuth integrations (Slack, Notion, Outlook, Linear)
		// Apply strict rate limiting to prevent OAuth abuse/brute-force
		oauthHandler := NewOAuthIntegrationHandler(h.pool, h.cfg)
		authRoutes.GET("/slack", strictRateLimit, oauthHandler.InitiateSlackOAuth)
		authRoutes.GET("/slack/callback", strictRateLimit, oauthHandler.HandleSlackCallback)
		authRoutes.GET("/notion", strictRateLimit, oauthHandler.InitiateNotionOAuth)
		authRoutes.GET("/notion/callback", strictRateLimit, oauthHandler.HandleNotionCallback)
		authRoutes.GET("/microsoft", strictRateLimit, oauthHandler.InitiateMicrosoftOAuth)
		authRoutes.GET("/microsoft/callback", strictRateLimit, oauthHandler.HandleMicrosoftCallback)
		authRoutes.GET("/linear", strictRateLimit, oauthHandler.InitiateLinearOAuth)
		authRoutes.GET("/linear/callback", strictRateLimit, oauthHandler.HandleLinearCallback)

		// Session management (public)
		authRoutes.GET("/session", googleAuthHandler.GetCurrentSession)
		authRoutes.GET("/get-session", googleAuthHandler.GetCurrentSession) // Alias for better-auth compatibility
		authRoutes.POST("/logout", googleAuthHandler.Logout)
		authRoutes.POST("/sign-out", googleAuthHandler.Logout) // Alias for better-auth compatibility

		// CSRF token endpoint (public) - clients retrieve CSRF token before state-changing requests
		authRoutes.GET("/csrf", middleware.CSRFTokenEndpoint())

		// Protected: Force logout all sessions (requires authentication)
		protectedAuth := authRoutes.Group("")
		protectedAuth.Use(auth, middleware.RequireAuth())
		{
			// Serve profile images through the authenticated BusinessOS origin so
			// desktop renderers do not rely on direct third-party avatar requests.
			protectedAuth.GET("/avatar", googleAuthHandler.ServeCurrentUserAvatar)
			protectedAuth.POST("/logout-all", googleAuthHandler.LogoutAllSessions)
		}
	}
}

// installDesktopSessionIssuer: FounderOS W01-SEC-05g. The desktop code
// exchange (POST /api/v1/fos/auth/desktop/exchange) makes the same session a
// sign-in does, with the same cookie.
func installDesktopSessionIssuer(g *GoogleAuthHandler) {
	security.InstallSessionIssuer(func(c *gin.Context, userID string) error {
		token, err := g.createSession(c.Request.Context(), userID)
		if err != nil {
			return err
		}
		_, err = setSessionCookie(c, token)
		return err
	})
}

// installPasswordChecker: FounderOS W01-SEC-06e. Re-auth checks the caller's
// password against upstream's credential account (none: a Google-only
// account, which re-auths by signing in again).
func installPasswordChecker(pool *pgxpool.Pool) {
	security.InstallPasswordChecker(func(ctx context.Context, uid, password string) (bool, bool, error) {
		var hash string
		err := pool.QueryRow(ctx, `SELECT password FROM account WHERE "userId" = $1 AND "providerId" = 'credential' AND password IS NOT NULL LIMIT 1`, uid).Scan(&hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, false, nil
		}
		if err != nil {
			return false, false, err
		}
		return true, bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil, nil
	})
}
