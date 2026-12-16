// Package mfaroutes is the MFA and re-auth API (W01-SEC-06b, 06e; contract
// platform.yaml):
//
//	POST   /api/v1/fos/auth/mfa/verify             public: {challenge, code} -> the session
//	GET    /api/v1/fos/account/mfa                 the caller's MFA state
//	POST   /api/v1/fos/account/mfa/totp            start enrolment: the otpauth URI, once
//	POST   /api/v1/fos/account/mfa/totp/confirm    {code} -> verified, ten recovery codes, once
//	DELETE /api/v1/fos/account/mfa/totp            FreshAuth: remove the factor
//	POST   /api/v1/fos/account/mfa/recovery-codes  FreshAuth: ten new recovery codes, once
//	POST   /api/v1/fos/account/reauth              {password?, code?} -> a fresh sign-in
//
// The account routes need a session but no workspace, so an admin or owner
// that RequireWorkspace turned away with mfa_required can still enrol.
package mfaroutes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// Paths, relative to /api/v1/fos.
const (
	VerifyPath   = "/auth/mfa/verify"
	StatusPath   = "/account/mfa"
	TOTPPath     = "/account/mfa/totp"
	ConfirmPath  = "/account/mfa/totp/confirm"
	CodesPath    = "/account/mfa/recovery-codes"
	ReauthPath   = "/account/reauth"
	moduleName   = "auth"
	maxBodyBytes = 4 << 10
)

// Limiter is the auth limiter the code checks share with sign-in (set by
// upstream's routes; per process until then).
var Limiter func() *middleware.AuthLimiter

func limiter() *middleware.AuthLimiter {
	if Limiter != nil {
		if l := Limiter(); l != nil {
			return l
		}
	}
	return fallback
}

var fallback = middleware.NewAuthLimiter(nil, middleware.DefaultAuthLimitPolicy)

// Register mounts the routes.
func Register(d *platform.Deps) {
	h := &handlers{d: d}
	read, write, destroy := platform.ClassRead, platform.ClassWrite, platform.ClassDestroy
	d.Routes.HandlePublic(http.MethodPost, VerifyPath, false,
		platform.RouteOpt{Perm: "auth.mfa.verify", Module: moduleName, Class: write}, h.verify)
	d.Routes.HandlePublic(http.MethodGet, StatusPath, true,
		platform.RouteOpt{Perm: "auth.mfa.read", Module: moduleName, Class: read}, h.status)
	d.Routes.HandlePublic(http.MethodPost, TOTPPath, true,
		platform.RouteOpt{Perm: "auth.mfa_totp.create", Module: moduleName, Class: write}, h.begin)
	d.Routes.HandlePublic(http.MethodPost, ConfirmPath, true,
		platform.RouteOpt{Perm: "auth.mfa_totp.confirm", Module: moduleName, Class: write}, h.confirm)
	d.Routes.HandlePublic(http.MethodDelete, TOTPPath, true,
		platform.RouteOpt{Perm: "auth.mfa_totp.delete", Module: moduleName, Class: destroy, FreshAuth: true}, h.remove)
	d.Routes.HandlePublic(http.MethodPost, CodesPath, true,
		platform.RouteOpt{Perm: "auth.mfa_recovery_codes.create", Module: moduleName, Class: write, FreshAuth: true}, h.codes)
	d.Routes.HandlePublic(http.MethodPost, ReauthPath, true,
		platform.RouteOpt{Perm: "auth.reauth.create", Module: moduleName, Class: write}, h.reauth)
}

type handlers struct{ d *platform.Deps }

func (h *handlers) mfa() *security.MFA { return platform.MFAOf(h.d) }

func (h *handlers) event(c *gin.Context, uid string, a security.Action, outcome string, detail map[string]any) {
	security.Log(c.Request.Context(), security.Event{Action: a, Outcome: outcome, ActorUser: uid, IP: c.ClientIP(),
		UserAgent: c.Request.UserAgent(), TargetKind: "account", TargetID: uid, Detail: detail})
}

// readJSON reads a small JSON body into v. Only application/json, so a
// cross-site form can't post here.
func readJSON(c *gin.Context, v any) bool {
	if !strings.HasPrefix(strings.ToLower(c.GetHeader("Content-Type")), "application/json") {
		platform.Fail(c, platform.BadRequest("invalid_body", "Send a JSON body."))
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBodyBytes))
	if err != nil || json.Unmarshal(raw, v) != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "Send a JSON body."))
		return false
	}
	return true
}

func user(c *gin.Context) (*middleware.BetterAuthUser, bool) {
	u := middleware.GetCurrentUser(c)
	if u == nil || u.ID == "" {
		platform.Fail(c, platform.Unauthorized("unauthenticated", "Sign in to continue."))
		return nil, false
	}
	return u, true
}

func badCode() *platform.Error {
	return platform.BadRequest("invalid_code", "That code didn't work. Check your authenticator app and try again.")
}

func challengeExpired() *platform.Error {
	return &platform.Error{Status: http.StatusNotFound, Code: "challenge_expired", Message: "This sign-in has expired. Sign in again."}
}

func notConfigured() *platform.Error {
	return platform.NotConfigured("Two-step sign-in (TOKEN_ENCRYPTION_KEY)", "")
}

// ---- sign-in ----

type verifyBody struct {
	Challenge string `json:"challenge"`
	Code      string `json:"code"`
}

// verify completes a sign-in challenge: 204 with the session cookie; 400
// invalid_code for a wrong code on a live challenge (try again); 404
// challenge_expired once the challenge is unknown, used, expired or burned by
// five wrong codes (sign in again); 429 with Retry-After past the limits.
func (h *handlers) verify(c *gin.Context) {
	var b verifyBody
	if !readJSON(c, &b) {
		return
	}
	ctx := c.Request.Context()
	m := h.mfa()
	if h.d.DB == nil {
		platform.Fail(c, platform.NotConfigured("Sign-in", ""))
		return
	}
	uid, err := m.ChallengeUser(ctx, strings.TrimSpace(b.Challenge))
	if err != nil {
		if !errors.Is(err, security.ErrChallengeRefused) {
			platform.Fail(c, platform.Internal(err))
			return
		}
		platform.Fail(c, challengeExpired())
		return
	}
	// Checked before the code is tried, so an install without upstream's auth
	// mounted doesn't spend a code.
	issue := security.CurrentSessionIssuer()
	if issue == nil {
		platform.Fail(c, platform.NotConfigured("Sign-in", ""))
		return
	}
	lim, ip := limiter(), c.ClientIP()
	if wait := lim.Check(ctx, ip, "mfa:"+uid); wait > 0 {
		middleware.AbortTooManyAttempts(c, wait)
		return
	}
	_, method, err := m.CompleteChallenge(ctx, strings.TrimSpace(b.Challenge), b.Code)
	if err != nil {
		if errors.Is(err, security.ErrBadCode) {
			lim.Fail(ctx, ip, "mfa:"+uid)
			h.event(c, uid, security.ActMFAChallengeFailed, security.OutcomeDenied, nil)
			platform.Fail(c, badCode())
			return
		}
		if errors.Is(err, security.ErrChallengeRefused) {
			platform.Fail(c, challengeExpired())
			return
		}
		platform.Fail(c, platform.Internal(err))
		return
	}
	lim.Succeed(ctx, ip, "mfa:"+uid)
	if method == security.MethodRecovery {
		h.event(c, uid, security.ActMFACodeUsed, security.OutcomeOK, nil)
	}
	if err := issue(c, uid); err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	h.event(c, uid, security.ActSignIn, security.OutcomeOK, map[string]any{"method": "mfa_" + string(method)})
	c.Header("Cache-Control", "no-store")
	c.Status(http.StatusNoContent)
}

// ---- account ----

func (h *handlers) status(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	m := h.mfa()
	s, err := m.Status(c.Request.Context(), u.ID)
	if err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	req, err := m.Required(c.Request.Context(), u.ID)
	if err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"enrolled": s.Enrolled, "pending": s.Pending, "verified_at": s.VerifiedAt,
		"recovery_codes_left": s.CodesLeft, "required": req && !security.LocalNoSignIn(c.Request), "available": m.Enc != nil})
}

func (h *handlers) begin(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	uri, secret, err := h.mfa().Begin(c.Request.Context(), u.ID, u.Email)
	switch {
	case errors.Is(err, security.ErrMFANotConfigured):
		platform.Fail(c, notConfigured())
		return
	case errors.Is(err, security.ErrMFAAlreadyEnabled):
		platform.Fail(c, platform.Conflict("mfa_enabled", "Two-step sign-in is already on. Turn it off first to set up a new app."))
		return
	case err != nil:
		platform.Fail(c, platform.Internal(err))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"otpauth_uri": uri, "secret": secret, "issuer": security.Issuer, "account": u.Email,
		"digits": security.TOTPDigits, "period": security.TOTPPeriod})
}

type codeBody struct {
	Code string `json:"code"`
}

func (h *handlers) confirm(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	var b codeBody
	if !readJSON(c, &b) {
		return
	}
	ctx := c.Request.Context()
	lim, ip := limiter(), c.ClientIP()
	if wait := lim.Check(ctx, ip, "mfa:"+u.ID); wait > 0 {
		middleware.AbortTooManyAttempts(c, wait)
		return
	}
	codes, err := h.mfa().Confirm(ctx, u.ID, b.Code)
	switch {
	case errors.Is(err, security.ErrBadCode):
		lim.Fail(ctx, ip, "mfa:"+u.ID)
		platform.Fail(c, badCode())
		return
	case errors.Is(err, security.ErrMFANotEnrolled):
		platform.Fail(c, platform.Conflict("mfa_not_started", "Start setting up two-step sign-in first."))
		return
	case errors.Is(err, security.ErrMFAAlreadyEnabled):
		platform.Fail(c, platform.Conflict("mfa_enabled", "Two-step sign-in is already on."))
		return
	case errors.Is(err, security.ErrMFANotConfigured):
		platform.Fail(c, notConfigured())
		return
	case err != nil:
		platform.Fail(c, platform.Internal(err))
		return
	}
	lim.Succeed(ctx, ip, "mfa:"+u.ID)
	h.event(c, u.ID, security.ActMFAEnrolled, security.OutcomeOK, map[string]any{"kind": "totp"})
	h.event(c, u.ID, security.ActMFACodesCreated, security.OutcomeOK, map[string]any{"count": len(codes)})
	// Proving the code makes this session fresh with MFA.
	h.markFresh(ctx, c, u.ID, true)
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"recovery_codes": codes})
}

func (h *handlers) remove(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	had, err := h.mfa().Remove(c.Request.Context(), u.ID)
	if err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	if !had {
		platform.Fail(c, platform.NotFound())
		return
	}
	h.event(c, u.ID, security.ActMFARemoved, security.OutcomeOK, map[string]any{"kind": "totp"})
	c.Status(http.StatusNoContent)
}

func (h *handlers) codes(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	codes, err := h.mfa().NewRecoveryCodes(c.Request.Context(), u.ID)
	if errors.Is(err, security.ErrMFANotEnrolled) {
		platform.Fail(c, platform.Conflict("mfa_not_enrolled", "Turn on two-step sign-in first."))
		return
	}
	if err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	h.event(c, u.ID, security.ActMFACodesCreated, security.OutcomeOK, map[string]any{"count": len(codes)})
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"recovery_codes": codes})
}

type reauthBody struct {
	Password string `json:"password"`
	Code     string `json:"code"`
}

// reauth checks the password (when the account has one) and a code (when it
// has a factor), then marks this session fresh for FreshAuth routes. One 400
// reauth_failed for any wrong part.
func (h *handlers) reauth(c *gin.Context) {
	u, ok := user(c)
	if !ok {
		return
	}
	var b reauthBody
	if !readJSON(c, &b) {
		return
	}
	ctx := c.Request.Context()
	lim, ip := limiter(), c.ClientIP()
	if wait := lim.Check(ctx, ip, "reauth:"+u.ID); wait > 0 {
		middleware.AbortTooManyAttempts(c, wait)
		return
	}
	check := security.CurrentPasswordChecker()
	if check == nil {
		platform.Fail(c, platform.NotConfigured("Sign-in", ""))
		return
	}
	hasPassword, pwOK, err := check(ctx, u.ID, b.Password)
	if err != nil {
		platform.Fail(c, platform.Internal(err))
		return
	}
	m := h.mfa()
	enrolled := m.Enrolled(ctx, u.ID)
	if !hasPassword && !enrolled {
		platform.Fail(c, platform.Conflict("reauth_sign_in", "This account signs in with Google. Sign out and sign in again to do this."))
		return
	}
	good := !hasPassword || pwOK
	method := security.Method("")
	if good && enrolled {
		method, err = m.Verify(ctx, u.ID, b.Code)
		if err != nil && !errors.Is(err, security.ErrBadCode) {
			platform.Fail(c, platform.Internal(err))
			return
		}
		good = err == nil
	}
	if !good {
		lim.Fail(ctx, ip, "reauth:"+u.ID)
		h.event(c, u.ID, security.ActReauthFailed, security.OutcomeDenied, nil)
		msg := "That password didn't work."
		if enrolled {
			msg = "That password or code didn't work."
		}
		platform.Fail(c, platform.BadRequest("reauth_failed", msg))
		return
	}
	lim.Succeed(ctx, ip, "reauth:"+u.ID)
	if method == security.MethodRecovery {
		h.event(c, u.ID, security.ActMFACodeUsed, security.OutcomeOK, nil)
	}
	if !h.markFresh(ctx, c, u.ID, enrolled) {
		platform.Fail(c, platform.Unauthorized("unauthenticated", "Sign in to continue."))
		return
	}
	h.event(c, u.ID, security.ActReauth, security.OutcomeOK, map[string]any{"with_mfa": enrolled})
	c.Status(http.StatusNoContent)
}

// markFresh records a re-auth for the request's own session.
func (h *handlers) markFresh(ctx context.Context, c *gin.Context, uid string, withMFA bool) bool {
	for _, t := range middleware.SessionTokenCandidates(c.Request) {
		if ok, err := h.mfa().RecordReauth(ctx, uid, middleware.HashToken(t), withMFA); err == nil && ok {
			return true
		}
	}
	return false
}
