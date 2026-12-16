package handlers

// No sign-in on a local install (security.LocalNoSignIn, FOS_SIGN_IN unset):
// this machine's browser and desktop app are the install's owner, with no
// sign-in, register or join screen.

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/services"
	"github.com/rhl/businessos-backend/internal/utils"
)

// localOwnerEmail is the owner an install without sign-in makes for itself.
const localOwnerEmail = "owner@localhost"

// authConfig is GET /api/v1/auth/config: whether this request must sign in.
func authConfig(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"sign_in": !security.LocalNoSignIn(c.Request)})
}

// LocalSession is POST /api/v1/auth/local: a request from this machine is
// signed in as the install's owner, made on first use. Anything else is 403
// sign_in_required and signs in as before.
func (h *EmailAuthHandler) LocalSession(c *gin.Context) {
	if !security.LocalNoSignIn(c.Request) {
		c.JSON(http.StatusForbidden, gin.H{"code": "sign_in_required", "error": "Sign in to continue."})
		return
	}
	ctx := c.Request.Context()
	userID, name, email, err := h.localOwner(ctx)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "find or make the local owner", err)
		return
	}
	// SignIn's path from here, without the two-step challenge (it doesn't
	// apply to this machine's requests).
	if _, err := services.NewWorkspaceService(h.pool).EnsureDefaultWorkspace(ctx, userID); err != nil {
		utils.RespondInternalError(c, slog.Default(), "ensure default workspace", err)
		return
	}
	sessionToken, err := h.createSession(ctx, userID)
	if err != nil {
		utils.RespondInternalError(c, slog.Default(), "create session", err)
		return
	}
	if _, err := setSessionCookie(c, sessionToken); err != nil {
		utils.RespondInternalError(c, slog.Default(), "sign session cookie", err)
		return
	}
	security.Log(ctx, security.Event{Action: security.ActSignIn, Outcome: security.OutcomeOK, ActorUser: userID, IP: c.ClientIP(),
		UserAgent: c.Request.UserAgent(), TargetKind: "account", TargetID: userID, Detail: map[string]any{"method": "local"}})
	c.JSON(http.StatusOK, gin.H{"user": gin.H{"id": userID, "email": email, "name": name}, "message": "Signed in"})
}

// localOwner is the install's owner: its earliest account (the install
// operator, migration 220's rule), or, on an empty install, a new "Owner"
// made through sign-up's own path (the gate makes the first account the
// operator) with no password to sign in with.
func (h *EmailAuthHandler) localOwner(ctx context.Context) (id, name, email string, err error) {
	earliest := func() error {
		return h.pool.QueryRow(ctx, `SELECT id, COALESCE(name, ''), email FROM "user" ORDER BY "createdAt" NULLS LAST, id LIMIT 1`).Scan(&id, &name, &email)
	}
	if err = earliest(); !errors.Is(err, pgx.ErrNoRows) {
		return id, name, email, err
	}
	if _, err = security.SignupAllowed(ctx, "", localOwnerEmail); err != nil {
		return "", "", "", err
	}
	if id, err = h.createUser(ctx, "Owner", localOwnerEmail, false, "local", "", ""); err != nil {
		// A concurrent first visit made it a moment ago.
		if earliest() == nil {
			return id, name, email, nil
		}
		return "", "", "", err
	}
	h.welcome(id, "Owner", localOwnerEmail)
	return id, "Owner", localOwnerEmail, nil
}
