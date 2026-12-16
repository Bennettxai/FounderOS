package platform

// W01 account security in the platform's gates:
//
//   - SEC-06b: RequireWorkspace answers 403 mfa_required when the caller's
//     role here is admin or owner and they have no verified MFA factor
//     (master D26). The setup link is the web app's two-step page.
//   - SEC-06e: a route declared with RouteOpt.FreshAuth needs a sign-in, or a
//     re-auth at POST /fos/account/reauth, in the last ten minutes (with a
//     code when the caller has a factor), else 401 reauth_required.
//   - SEC-16a: RecordSecurityEvent writes a workspace row of the security
//     event log inside the workspace's transaction, with the request's
//     client IP and user agent.

import (
	"context"
	"encoding/json"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// MFASetupHref is where a 403 mfa_required sends the person (the web app's
// frameless two-step page; it calls only account routes, which the MFA gate
// doesn't cover).
const MFASetupHref = "/mfa"

// MFARequired is the 403 an admin or owner without a factor gets.
func MFARequired() *Error {
	return &Error{Status: 403, Code: "mfa_required", Setup: MFASetupHref,
		Message: "Your role in this workspace needs two-step sign-in. Set it up to continue."}
}

// ReauthRequired is the 401 a FreshAuth route answers on a stale sign-in.
func ReauthRequired() *Error {
	return &Error{Status: 401, Code: "reauth_required",
		Message: "Confirm it's you to do this: enter your password again (and a code, if you use two-step sign-in)."}
}

type mfaKey struct{}

// MFAOf is d's MFA service (one per Deps, on d.DB with TOKEN_ENCRYPTION_KEY).
// founderos.Boot installs it as security.CurrentMFA, so upstream's sign-in
// hook and these gates share one cache.
func MFAOf(d *Deps) *security.MFA {
	if v, ok := d.Lookup(mfaKey{}); ok {
		return v.(*security.MFA)
	}
	v, _ := d.ext.LoadOrStore(mfaKey{}, security.NewMFA(d.DB, d.Config.TokenEncryptionKey))
	return v.(*security.MFA)
}

// mfaGate is RequireWorkspace's D26 check for role. Members and managers
// pass; an admin or owner passes only with a verified factor.
func mfaGate(c *gin.Context, d *Deps, role Role, uid string) bool {
	// No sign-in on a local install: this machine's requests have no second step.
	if !role.AtLeast(RoleAdmin) || security.LocalNoSignIn(c.Request) {
		return true
	}
	if MFAOf(d).Enrolled(c.Request.Context(), uid) {
		return true
	}
	Fail(c, MFARequired())
	return false
}

// RequireFreshAuth is the FreshAuth gate (W01-SEC-06e). It runs after
// RequireWorkspace or upstream's session middleware.
func RequireFreshAuth(d *Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		user := middleware.GetCurrentUser(c)
		if user == nil || user.ID == "" {
			Fail(c, Unauthorized("unauthenticated", "Sign in to continue."))
			return
		}
		// No sign-in on a local install: nothing to re-auth with.
		if security.LocalNoSignIn(c.Request) {
			c.Next()
			return
		}
		ok, err := MFAOf(d).Fresh(c.Request.Context(), user.ID, middleware.HashTokens(middleware.SessionTokenCandidates(c.Request)))
		if err != nil {
			Fail(c, Internal(err))
			return
		}
		if !ok {
			Fail(c, ReauthRequired())
			return
		}
		c.Next()
	}
}

// ---- the request's client, for security events ----

type requestInfoKey struct{}

type requestInfo struct{ ip, ua string }

// WithRequestInfo keeps the client IP (gin's ClientIP, W01-SEC-02d) and user
// agent on ctx for security events written further down.
func WithRequestInfo(ctx context.Context, ip, userAgent string) context.Context {
	return context.WithValue(ctx, requestInfoKey{}, requestInfo{ip: ip, ua: userAgent})
}

func requestInfoFrom(ctx context.Context) requestInfo {
	v, _ := ctx.Value(requestInfoKey{}).(requestInfo)
	return v
}

// RecordSecurityEvent writes one workspace row of the security event log in
// ctx's workspace, inside its transaction (joined when one is open). The
// actor comes from the scope; IP and user agent from WithRequestInfo.
func RecordSecurityEvent(ctx context.Context, db Beginner, e security.Event) error {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return ErrNoScope
	}
	if e.ActorUser == "" {
		switch s.Actor {
		case ActorUser:
			e.ActorUser, e.ActorKind = s.UserID, security.ActorUser
		case ActorMachine:
			e.ActorUser, e.ActorKind = s.MachineID.String(), security.ActorMachine
		default:
			e.ActorKind = security.ActorSystem
			if s.UserID != "" {
				e.ActorUser = s.UserID
			}
		}
	}
	ri := requestInfoFrom(ctx)
	if e.IP == "" {
		e.IP = ri.ip
	}
	if e.UserAgent == "" {
		e.UserAgent = ri.ua
	}
	e = e.Normalised()
	detail, _ := json.Marshal(e.Detail)
	return WithWorkspaceTx(ctx, db, func(ctx context.Context, tx pgx.Tx) error {
		// A savepoint, so a refused insert never aborts the caller's
		// transaction.
		sp, err := tx.Begin(ctx)
		if err != nil {
			return err
		}
		defer func() { _ = sp.Rollback(context.WithoutCancel(ctx)) }()
		_, err = sp.Exec(ctx, `
			INSERT INTO fos_security_events (workspace_id, actor_user_id, actor_kind, ip, user_agent, action, target_kind, target_id, outcome, detail)
			VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, nullif($1, ''), $2, nullif($3, ''), nullif($4, ''), $5, nullif($6, ''), nullif($7, ''), $8, $9)`,
			e.ActorUser, e.ActorKind, e.IP, e.UserAgent, string(e.Action), e.TargetKind, e.TargetID, e.Outcome, detail)
		if err != nil {
			return err
		}
		return sp.Commit(ctx)
	})
}

// SecurityEvent is RecordSecurityEvent on d.DB; a failure is a warning line
// (the action only), never the caller's error.
func (d *Deps) SecurityEvent(ctx context.Context, e security.Event) {
	if d == nil || d.DB == nil {
		return
	}
	if err := RecordSecurityEvent(ctx, d.DB, e); err != nil {
		d.Log.Warn("founderos: security event not recorded", "action", string(e.Action), "err", err)
	}
}

// recordExport writes an export event after the handler served a 2xx.
func recordExport(d *Deps, perm string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Next()
		if st := c.Writer.Status(); st < 200 || st > 299 {
			return
		}
		q := map[string]any{}
		for _, k := range []string{"sheet", "format", "period", "at", "kind"} {
			if v := c.Query(k); v != "" {
				q[k] = v
			}
		}
		d.SecurityEvent(c.Request.Context(), security.Event{Action: security.ActExport, TargetKind: "export", TargetID: perm, Detail: q})
	}
}
