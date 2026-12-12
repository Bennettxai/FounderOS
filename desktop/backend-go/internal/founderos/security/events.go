package security

// The minimal security event log (W01-SEC-16a, 16b; migration 221).
//
// An event about an account (sign-in, a failed sign-in, MFA, re-auth, a
// password reset) is an install row: RecordInstall writes it through the
// SECURITY DEFINER fos_record_install_event, and no app role can read it
// back. An event about a workspace (a role change, a key, an approval
// decision, an export, a refused demo egress) is a workspace row, written by
// platform.RecordSecurityEvent inside the workspace's transaction, under its
// RLS. Both are append-only: nothing can update or delete a row.
//
// Detail is redacted here, before it reaches the database: keys whose name
// says secret, token, password, code, key or cookie are dropped, strings are
// clipped, and the whole object is capped.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Action is a security event's kind (the CHECK list in migration 221).
type Action string

const (
	ActSignIn             Action = "sign_in"
	ActSignInFailed       Action = "sign_in_failed"
	ActMFAChallengeFailed Action = "mfa_challenge_failed"
	ActMFAEnrolled        Action = "mfa_enrolled"
	ActMFARemoved         Action = "mfa_removed"
	ActMFACodesCreated    Action = "mfa_recovery_codes_created"
	ActMFACodeUsed        Action = "mfa_recovery_code_used"
	ActReauth             Action = "reauth"
	ActReauthFailed       Action = "reauth_failed"
	ActPasswordReset      Action = "password_reset"
	ActRoleChanged        Action = "role_changed"
	ActKeyCreated         Action = "key_created"
	ActKeyReplaced        Action = "key_replaced"
	ActKeyDeleted         Action = "key_deleted"
	ActApprovalApproved   Action = "approval_approved"
	ActApprovalRejected   Action = "approval_rejected"
	ActExport             Action = "export"
	ActDemoEgressRefused  Action = "demo_egress_refused"
)

// Actions is every action, in the migration's order. The event test checks
// the database's CHECK list against it.
var Actions = []Action{
	ActSignIn, ActSignInFailed, ActMFAChallengeFailed, ActMFAEnrolled, ActMFARemoved, ActMFACodesCreated,
	ActMFACodeUsed, ActReauth, ActReauthFailed, ActPasswordReset, ActRoleChanged, ActKeyCreated,
	ActKeyReplaced, ActKeyDeleted, ActApprovalApproved, ActApprovalRejected, ActExport, ActDemoEgressRefused,
}

// Outcomes.
const (
	OutcomeOK     = "ok"
	OutcomeDenied = "denied"
	OutcomeError  = "error"
)

// Actor kinds.
const (
	ActorUser    = "user"
	ActorMachine = "machine"
	ActorSystem  = "system"
)

// Event is one security event.
type Event struct {
	Action     Action
	Outcome    string // ok (default), denied, error
	ActorUser  string // the account it is about or that acted ("" for none)
	ActorKind  string // user (default when ActorUser is set), machine, system
	IP         string // gin's ClientIP (W01-SEC-02d), never a raw header
	UserAgent  string // clipped to 300 characters
	TargetKind string
	TargetID   string
	Detail     map[string]any // redacted before it is stored
}

// Normalised fills the defaults and redacts the detail.
func (e Event) Normalised() Event {
	if e.Outcome == "" {
		e.Outcome = OutcomeOK
	}
	if e.ActorKind == "" {
		e.ActorKind = ActorSystem
		if e.ActorUser != "" {
			e.ActorKind = ActorUser
		}
	}
	e.UserAgent = clipRunes(e.UserAgent, 300)
	e.IP = clipRunes(e.IP, 64)
	e.TargetKind = clipRunes(e.TargetKind, 64)
	e.TargetID = clipRunes(e.TargetID, 255)
	e.Detail = RedactDetail(e.Detail)
	return e
}

// DetailJSON is the redacted detail as stored.
func (e Event) DetailJSON() []byte {
	b, err := json.Marshal(RedactDetail(e.Detail))
	if err != nil || len(b) > 4096 {
		return []byte(`{"truncated":true}`)
	}
	return b
}

// ErrNoEventLog means there is no FounderOS pool to write to.
var ErrNoEventLog = errors.New("security event log: FounderOS isn't booted")

// RecordInstall writes an install row (an event about an account) on db, the
// FounderOS pool. A nil db uses the installed gate's pool.
func RecordInstall(ctx context.Context, db *pgxpool.Pool, e Event) error {
	if db == nil {
		if g := CurrentGate(); g != nil {
			db = g.DB
		}
	}
	if db == nil {
		return ErrNoEventLog
	}
	e = e.Normalised()
	_, err := db.Exec(context.WithoutCancel(ctx), `SELECT fos_record_install_event($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		e.ActorUser, e.ActorKind, e.IP, e.UserAgent, string(e.Action), e.TargetKind, e.TargetID, e.Outcome, e.DetailJSON())
	if err != nil {
		return fmt.Errorf("security event %s: %w", e.Action, err)
	}
	return nil
}

// Log is RecordInstall that never fails the caller: a write error is a
// warning line (with the action, never the detail).
func Log(ctx context.Context, e Event) {
	if err := RecordInstall(ctx, nil, e); err != nil {
		slog.Warn("founderos: security event not recorded", "action", string(e.Action), "err", err)
	}
}

// sensitiveKey reports whether a detail key could carry a credential.
func sensitiveKey(k string) bool {
	k = strings.ToLower(k)
	for _, s := range []string{"secret", "token", "password", "passwd", "code", "key", "cookie", "otp", "totp", "authorization", "session", "verifier", "challenge"} {
		if strings.Contains(k, s) {
			return true
		}
	}
	return false
}

// RedactDetail drops credential-looking keys, clips strings to 200
// characters and nests at most two levels.
func RedactDetail(in map[string]any) map[string]any {
	return redactMap(in, 0)
}

func redactMap(in map[string]any, depth int) map[string]any {
	out := map[string]any{}
	for k, v := range in {
		if sensitiveKey(k) {
			continue
		}
		switch x := v.(type) {
		case string:
			out[k] = clipRunes(x, 200)
		case map[string]any:
			if depth < 1 {
				out[k] = redactMap(x, depth+1)
			}
		case bool, int, int32, int64, float32, float64, nil:
			out[k] = x
		case []string:
			l := make([]string, 0, len(x))
			for i, s := range x {
				if i >= 20 {
					break
				}
				l = append(l, clipRunes(s, 100))
			}
			out[k] = l
		default:
			out[k] = clipRunes(fmt.Sprint(x), 200)
		}
	}
	return out
}

func clipRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}
