package handlers

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
	"github.com/rhl/businessos-backend/internal/services"
	"github.com/rhl/businessos-backend/internal/services/templates"
	"github.com/rhl/businessos-backend/internal/utils"
	"golang.org/x/crypto/bcrypt"
)

// FounderOS W01-SEC-06a: sign-in failures go to the auth limiter
// (middleware/auth_limiter.go): per IP, per account and global, in Redis when
// REDIS_URL is set. Upstream's 5-failure email lockout is gone, because it let
// anyone lock anyone else out; a wait that grows and always ends replaced it.
var authLimiter atomic.Pointer[middleware.AuthLimiter]

// SetAuthLimiter installs the limiter the credential checks use.
func SetAuthLimiter(l *middleware.AuthLimiter) { authLimiter.Store(l) }

// currentAuthLimiter is the installed limiter (a per-process one until
// routes install the server's).
func currentAuthLimiter() *middleware.AuthLimiter {
	if l := authLimiter.Load(); l != nil {
		return l
	}
	l := middleware.NewAuthLimiter(nil, middleware.DefaultAuthLimitPolicy)
	authLimiter.CompareAndSwap(nil, l)
	return authLimiter.Load()
}

// normaliseEmail lowercases and trims the email for consistent limiter keys.
func normaliseEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// dummyPasswordHash is checked when no account matches, so an unknown email
// costs the same bcrypt work as a wrong password (no timing tell).
var dummyPasswordHash = func() []byte {
	h, _ := bcrypt.GenerateFromPassword([]byte("founderos-no-such-account"), bcrypt.DefaultCost)
	return h
}()

// validatePassword checks password strength per OWASP A07.
// Requires: 8-128 chars, at least one uppercase, one lowercase, one digit, one special.
func validatePassword(password string) string {
	runeLen := utf8.RuneCountInString(password)
	if runeLen < 8 {
		return "Password must be at least 8 characters"
	}
	if runeLen > 128 {
		return "Password must not exceed 128 characters"
	}
	var hasUpper, hasLower, hasDigit, hasSpecial bool
	for _, r := range password {
		switch {
		case unicode.IsUpper(r):
			hasUpper = true
		case unicode.IsLower(r):
			hasLower = true
		case unicode.IsDigit(r):
			hasDigit = true
		case unicode.IsPunct(r) || unicode.IsSymbol(r):
			hasSpecial = true
		}
	}
	if !hasUpper {
		return "Password must contain at least one uppercase letter"
	}
	if !hasLower {
		return "Password must contain at least one lowercase letter"
	}
	if !hasDigit {
		return "Password must contain at least one digit"
	}
	if !hasSpecial {
		return "Password must contain at least one special character"
	}
	return ""
}

// EmailAuthHandler handles email/password authentication
type EmailAuthHandler struct {
	pool                 *pgxpool.Pool
	cfg                  *config.Config
	notificationTriggers *services.NotificationTriggers
	workspaceInit        *services.OSAWorkspaceInitService
	logger               *slog.Logger
}

// SignUpRequest represents the signup request body
type SignUpRequest struct {
	Email    string `json:"email" binding:"required,email"`
	Password string `json:"password" binding:"required,min=8"`
	Name     string `json:"name" binding:"required"`
	// Invite is a FounderOS invite link token (<workspace_id>.<secret>).
	// After the install's first account, sign-up needs one (W01-SEC-02b).
	Invite string `json:"invite"`
}

// SignInRequest represents the signin request body
type SignInRequest struct {
	Email    string `json:"email" binding:"required,email"`
	Password string `json:"password" binding:"required"`
}

// NewEmailAuthHandler creates a new Email Auth handler
func NewEmailAuthHandler(pool *pgxpool.Pool, cfg *config.Config, notifTriggers *services.NotificationTriggers, workspaceInit *services.OSAWorkspaceInitService, logger *slog.Logger) *EmailAuthHandler {
	return &EmailAuthHandler{
		pool:                 pool,
		cfg:                  cfg,
		notificationTriggers: notifTriggers,
		workspaceInit:        workspaceInit,
		logger:               logger,
	}
}

// SignUp handles user registration with email/password
func (h *EmailAuthHandler) SignUp(c *gin.Context) {
	var req SignUpRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		utils.RespondInvalidRequest(c, slog.Default(), err)
		return
	}

	// Enforce password strength (OWASP A07: Authentication Failures).
	if msg := validatePassword(req.Password); msg != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msg})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()

	// FounderOS W01-SEC-06f (F-29): the password is hashed first, every time,
	// so a refused sign-up costs the same bcrypt work as one that goes ahead.
	hashedPassword, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	signUpHashes.Add(1)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "process password", err)
		return
	}
	cannotSignUp := func() {
		c.JSON(http.StatusForbidden, gin.H{"error": security.CannotSignUpMessage, "code": "cannot_sign_up"})
	}

	// FounderOS W01-SEC-02b: invite-only sign-up after the install's first
	// account (FOS_SIGNUP). This validates the invite; /fos/invites/redeem
	// still consumes it once the account exists.
	if _, err := security.SignupAllowed(ctx, req.Invite, req.Email); err != nil {
		if !errors.Is(err, security.ErrCannotSignUp) {
			slog.Error("sign-up gate failed", "error", err)
		}
		cannotSignUp()
		return
	}

	// An existing account gets the same 403 and body as a refused invite
	// (W01-SEC-06f): sign-up never says whether an email has an account. The
	// owner of that email signs in, or resets the password, instead.
	var existingID string
	if err := h.pool.QueryRow(ctx, `SELECT id FROM "user" WHERE lower(email) = lower($1)`, req.Email).Scan(&existingID); err == nil {
		cannotSignUp()
		return
	}

	userID, err := h.createUser(ctx, req.Name, req.Email, false, "credential", "", string(hashedPassword))
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "create user", err)
		return
	}

	// Provision synchronously so the first authenticated request always has a
	// valid workspace, canonical roles, and a linked owner membership.
	wsSvc := services.NewWorkspaceService(h.pool)
	if _, wsErr := wsSvc.EnsureDefaultWorkspace(ctx, userID); wsErr != nil {
		utils.RespondInternalError(c, slog.Default(), "provision default workspace", wsErr)
		return
	}

	// Create session
	sessionToken, err := h.createSession(ctx, userID)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "create session", err)
		return
	}

	if _, err := setSessionCookie(c, sessionToken); err != nil {
		utils.RespondInternalError(c, slog.Default(), "sign session cookie", err)
		return
	}

	h.welcome(userID, req.Name, req.Email)

	c.JSON(http.StatusCreated, gin.H{
		"user": gin.H{
			"id":    userID,
			"email": req.Email,
			"name":  req.Name,
		},
		"message": "Account created successfully",
	})
}

// SignIn handles user login with email/password.
//
// FounderOS W01-SEC-06a and 06b: the auth limiter decides whether this try
// may run (429 with Retry-After otherwise); a wrong email and a wrong
// password cost the same bcrypt work and get the same 401; with a verified
// MFA factor the answer is a challenge, not a session (security.BeforeSession);
// sign-ins and failures go to the security event log (SEC-16a).
func (h *EmailAuthHandler) SignIn(c *gin.Context) {
	var req SignInRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		utils.RespondInvalidRequest(c, slog.Default(), err)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()

	lim := currentAuthLimiter()
	ip, email := c.ClientIP(), normaliseEmail(req.Email)
	if wait := lim.Check(ctx, ip, email); wait > 0 {
		middleware.AbortTooManyAttempts(c, wait)
		return
	}
	event := func(action security.Action, outcome, uid string, detail map[string]any) {
		security.Log(ctx, security.Event{Action: action, Outcome: outcome, ActorUser: uid, IP: ip,
			UserAgent: c.Request.UserAgent(), TargetKind: "account", TargetID: uid, Detail: detail})
	}

	// Get user and password
	var userID, userName, storedPassword string
	err := h.pool.QueryRow(ctx, `
		SELECT u.id, u.name, a.password
		FROM "user" u
		JOIN account a ON a."userId" = u.id
		WHERE u.email = $1 AND a."providerId" = 'credential'
	`, req.Email).Scan(&userID, &userName, &storedPassword)
	if err != nil {
		// Same bcrypt work as a real check, same answer: no way to tell
		// whether the email has an account.
		_ = bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(req.Password))
		lim.Fail(ctx, ip, email)
		event(security.ActSignInFailed, security.OutcomeDenied, "", map[string]any{"reason": "credentials"})
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Invalid email or password"})
		return
	}

	// Verify password
	if err := bcrypt.CompareHashAndPassword([]byte(storedPassword), []byte(req.Password)); err != nil {
		lim.Fail(ctx, ip, email)
		event(security.ActSignInFailed, security.OutcomeDenied, userID, map[string]any{"reason": "credentials"})
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Invalid email or password"})
		return
	}
	lim.Succeed(ctx, ip, email)

	// Repair legacy accounts before issuing a session. This is idempotent and
	// preserves existing non-owner memberships.
	if _, wsErr := services.NewWorkspaceService(h.pool).EnsureDefaultWorkspace(ctx, userID); wsErr != nil {
		utils.RespondInternalError(c, slog.Default(), "ensure default workspace", wsErr)
		return
	}

	// FounderOS W01-SEC-06b: a verified factor means a challenge first.
	challenge, err := security.BeforeSession(ctx, userID)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "check mfa", err)
		return
	}
	if challenge != "" {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{
			"mfa_required": true,
			"challenge":    challenge,
			"methods":      []string{string(security.MethodTOTP), string(security.MethodRecovery)},
			"expires_in":   int(security.ChallengeTTL / time.Second),
		})
		return
	}

	// Create session
	sessionToken, err := h.createSession(ctx, userID)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "create session", err)
		return
	}

	if _, err := setSessionCookie(c, sessionToken); err != nil {
		utils.RespondInternalError(c, slog.Default(), "sign session cookie", err)
		return
	}
	event(security.ActSignIn, security.OutcomeOK, userID, map[string]any{"method": "password"})

	c.JSON(http.StatusOK, gin.H{
		"user": gin.H{
			"id":    userID,
			"email": req.Email,
			"name":  userName,
		},
		"message": "Signed in successfully",
	})
}

// createUser makes the user and its account row in one transaction: a
// password (providerId credential) for email sign-up, or none for the local
// owner of an install without sign-in (providerId local). An empty accountID
// is the user's own id.
func (h *EmailAuthHandler) createUser(ctx context.Context, name, email string, verified bool, providerID, accountID, password string) (string, error) {
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx) // Rollback if not committed

	userID := generateUserID()
	if accountID == "" {
		accountID = userID
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
		VALUES ($1, $2, $3, $4, NOW(), NOW())
	`, userID, name, email, verified); err != nil {
		return "", fmt.Errorf("create user: %w", err)
	}
	// Better Auth compatible account row; NULL password when there is none.
	if _, err := tx.Exec(ctx, `
		INSERT INTO account (id, "userId", "accountId", "providerId", password, "createdAt", "updatedAt")
		VALUES ($1, $2, $3, $4, NULLIF($5, ''), NOW(), NOW())
	`, generateUserID(), userID, accountID, providerID, password); err != nil {
		return "", fmt.Errorf("create account: %w", err)
	}
	return userID, tx.Commit(ctx)
}

// welcome is what a new account gets once it exists: the welcome
// notification, the default OSA workspace and the welcome email (each
// best-effort, in the background).
func (h *EmailAuthHandler) welcome(userID, name, email string) {
	// Send welcome notification
	if h.notificationTriggers != nil {
		go h.notificationTriggers.OnWelcome(context.Background(), userID, name)
	}

	// Create default OSA workspace for new user (non-blocking, errors logged)
	if h.workspaceInit != nil {
		userUUID, parseErr := uuid.Parse(userID)
		if parseErr == nil {
			go func() {
				wsCtx, wsCancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer wsCancel()

				_, wsErr := h.workspaceInit.CreateDefaultWorkspace(wsCtx, userUUID)
				if wsErr != nil {
					h.logger.Error("Failed to create default workspace for new user",
						slog.String("user_id", userID),
						slog.Any("error", wsErr),
					)
				} else {
					h.logger.Info("Default workspace created for new user",
						slog.String("user_id", userID),
					)
				}
			}()
		}
	}

	// Welcome email (best-effort; no-op if Resend isn't configured).
	go func(to, name string) {
		emailSvc := templates.NewEmailTemplateService()
		if emailSvc.IsEnabled() {
			if mailErr := emailSvc.SendWelcome(context.Background(), to, templates.WelcomeData{
				UserName:      name,
				WorkspaceName: "My Workspace",
			}); mailErr != nil {
				slog.Warn("[Auth] failed to send welcome email", "error", mailErr, "to", to)
			}
		}
	}(email, name)
}

// createSession creates a new session for the user
func (h *EmailAuthHandler) createSession(ctx context.Context, userID string) (string, error) {
	sessionToken := generateSessionToken()
	sessionID := generateSessionID()
	expiresAt := time.Now().Add(7 * 24 * time.Hour) // 7 days

	commandTag, err := h.pool.Exec(ctx, `
		INSERT INTO session (id, "userId", token, "expiresAt", "createdAt", "updatedAt")
		VALUES ($1, $2, $3, $4, NOW(), NOW())
	`, sessionID, userID, middleware.HashToken(sessionToken), expiresAt)

	if err != nil {
		h.logger.Error("Failed to create session",
			slog.String("user_id", userID),
			slog.Any("error", err),
		)
		return "", err
	}

	// Verify the session was actually inserted
	if commandTag.RowsAffected() != 1 {
		h.logger.Error("Session insert did not affect expected rows",
			slog.String("user_id", userID),
			slog.Int64("rows_affected", commandTag.RowsAffected()),
		)
		return "", fmt.Errorf("session insert affected %d rows, expected 1", commandTag.RowsAffected())
	}

	return sessionToken, nil
}
