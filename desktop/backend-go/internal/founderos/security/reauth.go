package security

// Fresh sign-in for sensitive actions (W01-SEC-06e). A route flagged
// FreshAuth runs only if the caller's session was signed in, or re-authed at
// POST /api/v1/fos/account/reauth, in the last ten minutes; with a verified
// MFA factor the re-auth must have taken a code. Otherwise the route answers
// 401 reauth_required and the web app asks for the password (and code) again.
//
// A sign-in always counts as fresh with MFA: the session only exists after
// the challenge was completed. The re-auth row is kept per session (by the
// stored token hash, migration 226), so re-authing one device doesn't make
// another fresh.

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"time"
)

// FreshAuthWindow is how recent a sign-in must be.
const FreshAuthWindow = 10 * time.Minute

// Fresh reports whether one of tokenHashes (the request's sessions, as stored)
// for uid is fresh. No database: an error, which fails closed.
func (m *MFA) Fresh(ctx context.Context, uid string, tokenHashes []string) (bool, error) {
	if m == nil || m.DB == nil {
		return false, errors.New("fresh sign-in: FounderOS isn't booted")
	}
	if uid == "" || len(tokenHashes) == 0 {
		return false, nil
	}
	needMFA := m.Enrolled(ctx, uid)
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_auth_fresh($1, $2, $3, $4)`, uid, tokenHashes, int(FreshAuthWindow/time.Second), needMFA).Scan(&ok); err != nil {
		return false, fmt.Errorf("fresh sign-in: %w", err)
	}
	return ok, nil
}

// RecordReauth marks the session with stored token hash tokenHash as freshly
// re-authed by uid. False when the session isn't uid's live session.
func (m *MFA) RecordReauth(ctx context.Context, uid, tokenHash string, withMFA bool) (bool, error) {
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_auth_reauth_record($1, $2, $3)`, uid, tokenHash, withMFA).Scan(&ok); err != nil {
		return false, fmt.Errorf("re-auth: %w", err)
	}
	return ok, nil
}

// Required reports whether uid must have a factor (owner or admin anywhere).
func (m *MFA) Required(ctx context.Context, uid string) (bool, error) {
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_required($1)`, uid).Scan(&ok); err != nil {
		return false, fmt.Errorf("mfa required: %w", err)
	}
	return ok, nil
}

// PasswordChecker checks uid's password. hasPassword is false for an account
// with no password (Google only). Upstream's auth handlers install it, since
// they own the account table.
type PasswordChecker func(ctx context.Context, uid, password string) (hasPassword, ok bool, err error)

var passwordChecker atomic.Pointer[PasswordChecker]

// InstallPasswordChecker sets the checker re-auth uses.
func InstallPasswordChecker(f PasswordChecker) { passwordChecker.Store(&f) }

// CurrentPasswordChecker is the installed checker, or nil.
func CurrentPasswordChecker() PasswordChecker {
	if f := passwordChecker.Load(); f != nil {
		return *f
	}
	return nil
}
