package security

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgxpool"
)

// SignupMode is FOS_SIGNUP (W01-SEC-02b, master §8).
type SignupMode string

const (
	// SignupInvite (the default): the first account on an empty install signs
	// up freely and becomes the install operator; every later account needs
	// a live invite whose email, when the invite names one, matches.
	SignupInvite SignupMode = "invite"
	// SignupClosed: no sign-up at all.
	SignupClosed SignupMode = "closed"
	// SignupOpen: anyone may sign up. Development and tests only; a
	// production server refuses to boot with it.
	SignupOpen SignupMode = "open"
)

// What the gate allowed.
const (
	SignupFirst      = "first"  // the first account on an empty install
	SignupWithInvite = "invite" // a live invite for this email
	SignupAnyone     = "open"   // FOS_SIGNUP=open
)

// ErrCannotSignUp is the one refusal for every case: no invite, an invite
// that isn't valid, sign-up closed. The API answers 403 cannot_sign_up with
// one body, so the response doesn't say which (contract upstream.yaml).
var ErrCannotSignUp = errors.New("cannot_sign_up")

// CannotSignUpMessage is the body's message for ErrCannotSignUp.
const CannotSignUpMessage = "This FounderOS install takes new accounts by invite only. Ask its owner for an invite link."

// ParseSignupMode reads FOS_SIGNUP. Empty is invite; anything unknown is an
// error, so a typo never opens sign-up.
func ParseSignupMode(v string) (SignupMode, error) {
	switch m := SignupMode(strings.ToLower(strings.TrimSpace(v))); m {
	case "":
		return SignupInvite, nil
	case SignupInvite, SignupClosed, SignupOpen:
		return m, nil
	default:
		return "", fmt.Errorf("FOS_SIGNUP=%q: use invite, closed or open", v)
	}
}

// CheckSignupMode is the boot check: open is refused in production.
func CheckSignupMode(m SignupMode, production bool) error {
	if m == SignupOpen && production {
		return errors.New("FOS_SIGNUP=open is for development and tests only; a production server refuses to boot with it")
	}
	return nil
}

// Gate is the installed sign-up gate.
type Gate struct {
	DB   *pgxpool.Pool // the FounderOS pool (fos_app may execute fos_signup_allowed)
	Mode SignupMode
}

var gate atomic.Pointer[Gate]

// InstallGate makes g the gate upstream's sign-up handlers call.
func InstallGate(g Gate) { gate.Store(&g) }

// CurrentGate is the installed gate, or nil before FounderOS boots.
func CurrentGate() *Gate { return gate.Load() }

// SignupAllowed is the check upstream's SignUp (and Google sign-in, for a new
// account) makes before creating a user. It returns what allowed the sign-up,
// or ErrCannotSignUp. With no gate installed (FounderOS didn't boot) it
// refuses: sign-up fails closed.
func SignupAllowed(ctx context.Context, invite, email string) (string, error) {
	g := CurrentGate()
	if g == nil {
		slog.Warn("founderos: sign-up refused: the sign-up gate isn't installed (FounderOS didn't boot)")
		return "", ErrCannotSignUp
	}
	return g.Allowed(ctx, invite, email)
}

// Allowed applies the gate's mode.
func (g Gate) Allowed(ctx context.Context, invite, email string) (string, error) {
	switch g.Mode {
	case SignupOpen:
		return SignupAnyone, nil
	case SignupClosed:
		return "", ErrCannotSignUp
	case SignupInvite, "":
	default:
		return "", ErrCannotSignUp
	}
	if g.DB == nil {
		return "", ErrCannotSignUp
	}
	var got string
	if err := g.DB.QueryRow(ctx, `SELECT fos_signup_allowed($1, $2)`, strings.TrimSpace(invite), strings.TrimSpace(email)).Scan(&got); err != nil {
		return "", fmt.Errorf("sign-up gate: %w", err)
	}
	switch got {
	case SignupFirst, SignupWithInvite:
		return got, nil
	}
	return "", ErrCannotSignUp
}
