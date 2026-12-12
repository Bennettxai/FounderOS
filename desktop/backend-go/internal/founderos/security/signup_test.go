package security_test

// FounderOS 2.1 W01-SEC-02b: invite-only sign-up after the first owner.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// invite inserts an fos_invites row (as the owner) and returns its link token.
func invite(t *testing.T, owner *pgxpool.Pool, ws uuid.UUID, email *string, mutate string) string {
	t.Helper()
	var secret [32]byte
	_, _ = rand.Read(secret[:])
	sum := sha256.Sum256(secret[:])
	created, expires := time.Now().Add(-time.Hour), time.Now().Add(24*time.Hour)
	var usedAt, revokedAt *time.Time
	var usedBy, revokedBy *string
	now := time.Now().Add(-time.Minute)
	who := "u_someone"
	switch mutate {
	case "expired":
		created, expires = time.Now().Add(-48*time.Hour), time.Now().Add(-time.Hour)
	case "used":
		usedAt, usedBy = &now, &who
	case "revoked":
		revokedAt, revokedBy = &now, &who
	}
	if _, err := owner.Exec(context.Background(), `INSERT INTO fos_invites
		(workspace_id, token_sha256, role, email, created_by, created_at, expires_at, used_at, used_by, revoked_at, revoked_by)
		VALUES ($1, $2, 'member', $3, 'u_inviter', $4, $5, $6, $7, $8, $9)`,
		ws, sum[:], email, created, expires, usedAt, usedBy, revokedAt, revokedBy); err != nil {
		t.Fatal(err)
	}
	return ws.String() + "." + base64.RawURLEncoding.EncodeToString(secret[:])
}

func TestSignUpGate(t *testing.T) {
	owner := fostest.FreshInstall(t, "signup")
	app := fostest.AppFor(t, owner)
	ctx := context.Background()
	gate := security.Gate{DB: app, Mode: security.SignupInvite}

	// The first account on an empty install signs up freely, and a retry of
	// that same sign-up still passes until the account exists.
	if got, err := gate.Allowed(ctx, "", "First@Owner.test"); err != nil || got != security.SignupFirst {
		t.Fatalf("first sign-up: %q, %v", got, err)
	}
	if got, err := gate.Allowed(ctx, "", "first@owner.test"); err != nil || got != security.SignupFirst {
		t.Fatalf("retry of the first sign-up: %q, %v", got, err)
	}
	// Someone racing the first sign-up with another address doesn't get in.
	if _, err := gate.Allowed(ctx, "", "racer@test.invalid"); !errors.Is(err, security.ErrCannotSignUp) {
		t.Fatalf("a second first-sign-up: %v, want ErrCannotSignUp", err)
	}

	// The account is created (as upstream's SignUp does) and becomes the
	// install operator.
	first := "u_first_owner"
	if _, err := owner.Exec(ctx, `INSERT INTO "user" (id, name, email) VALUES ($1, 'First', 'First@Owner.test')`, first); err != nil {
		t.Fatal(err)
	}
	var isOp bool
	if err := app.QueryRow(ctx, `SELECT fos_is_operator($1)`, first).Scan(&isOp); err != nil || !isOp {
		t.Fatalf("the first account isn't recorded as the install operator: %v %v", isOp, err)
	}
	if _, err := gate.Allowed(ctx, "", "first@owner.test"); !errors.Is(err, security.ErrCannotSignUp) {
		t.Fatalf("the first sign-up's claim must close once its account exists: %v", err)
	}

	// A second account needs an invite.
	if _, err := gate.Allowed(ctx, "", "second@test.invalid"); !errors.Is(err, security.ErrCannotSignUp) {
		t.Fatalf("second sign-up without an invite: %v", err)
	}
	var ws uuid.UUID
	if err := owner.QueryRow(ctx, `INSERT INTO workspaces (name, slug, owner_id) VALUES ('Signup', 'signup-ws', $1) RETURNING id`, first).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	open := invite(t, owner, ws, nil, "")
	if got, err := gate.Allowed(ctx, open, "second@test.invalid"); err != nil || got != security.SignupWithInvite {
		t.Fatalf("valid invite: %q, %v", got, err)
	}
	bound := "bound@test.invalid"
	forBound := invite(t, owner, ws, &bound, "")
	if got, err := gate.Allowed(ctx, forBound, "Bound@Test.invalid"); err != nil || got != security.SignupWithInvite {
		t.Fatalf("invite for this email: %q, %v", got, err)
	}
	for name, tok := range map[string][2]string{
		"other email":         {forBound, "someone-else@test.invalid"},
		"expired":             {invite(t, owner, ws, nil, "expired"), "x1@test.invalid"},
		"used":                {invite(t, owner, ws, nil, "used"), "x2@test.invalid"},
		"revoked":             {invite(t, owner, ws, nil, "revoked"), "x3@test.invalid"},
		"another workspace":   {uuid.NewString() + open[36:], "x4@test.invalid"},
		"tampered secret":     {open[:len(open)-2] + "AA", "x5@test.invalid"},
		"no secret":           {ws.String() + ".", "x6@test.invalid"},
		"not base64":          {ws.String() + ".!!!", "x7@test.invalid"},
		"garbage":             {"nonsense", "x8@test.invalid"},
		"empty email":         {open, ""},
		"uppercase workspace": {uuidUpper(ws) + open[36:], "x9@test.invalid"},
	} {
		if got, err := gate.Allowed(ctx, tok[0], tok[1]); !errors.Is(err, security.ErrCannotSignUp) {
			t.Errorf("%s: %q, %v (want ErrCannotSignUp)", name, got, err)
		}
	}

	// closed: nobody, not even with a valid invite.
	closed := security.Gate{DB: app, Mode: security.SignupClosed}
	if _, err := closed.Allowed(ctx, open, "second@test.invalid"); !errors.Is(err, security.ErrCannotSignUp) {
		t.Errorf("closed with a valid invite: %v", err)
	}
	// open: anyone (development and tests only).
	if got, err := (security.Gate{Mode: security.SignupOpen}).Allowed(ctx, "", "anyone@test.invalid"); err != nil || got != security.SignupAnyone {
		t.Errorf("open: %q, %v", got, err)
	}
	// open refuses to boot in production; a typo never opens sign-up.
	if err := security.CheckSignupMode(security.SignupOpen, true); err == nil {
		t.Error("FOS_SIGNUP=open booted in production")
	}
	if err := security.CheckSignupMode(security.SignupOpen, false); err != nil {
		t.Errorf("open in development: %v", err)
	}
	for v, want := range map[string]security.SignupMode{"": security.SignupInvite, "invite": security.SignupInvite, " Closed ": security.SignupClosed, "open": security.SignupOpen} {
		if got, err := security.ParseSignupMode(v); err != nil || got != want {
			t.Errorf("ParseSignupMode(%q) = %q, %v", v, got, err)
		}
	}
	if _, err := security.ParseSignupMode("opne"); err == nil {
		t.Error("FOS_SIGNUP=opne parsed")
	}
	// With no gate installed (FounderOS didn't boot), sign-up fails closed.
	if security.CurrentGate() == nil {
		if _, err := security.SignupAllowed(ctx, open, "second@test.invalid"); !errors.Is(err, security.ErrCannotSignUp) {
			t.Errorf("no gate installed: %v", err)
		}
	}
}

func uuidUpper(u uuid.UUID) string {
	b := []byte(u.String())
	for i, c := range b {
		if c >= 'a' && c <= 'f' {
			b[i] = c - 32
		}
	}
	return string(b)
}

// TestFirstAccountWithoutClaimIsOperator: an account made outside email
// sign-up (Google sign-in) on an empty install is the operator; a later one
// never is, even after the operator's account is gone.
func TestFirstAccountWithoutClaimIsOperator(t *testing.T) {
	owner := fostest.FreshInstall(t, "operator")
	app := fostest.AppFor(t, owner)
	ctx := context.Background()
	for _, u := range []string{"u_g1", "u_g2"} {
		if _, err := owner.Exec(ctx, `INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)`, u, u, u+"@test.invalid"); err != nil {
			t.Fatal(err)
		}
	}
	check := func(uid string, want bool) {
		t.Helper()
		var got bool
		if err := app.QueryRow(ctx, `SELECT fos_is_operator($1)`, uid).Scan(&got); err != nil || got != want {
			t.Fatalf("fos_is_operator(%s) = %v (%v), want %v", uid, got, err, want)
		}
	}
	check("u_g1", true)
	check("u_g2", false)
	if _, err := owner.Exec(ctx, `DELETE FROM "user" WHERE id = 'u_g1'`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `INSERT INTO "user" (id, name, email) VALUES ('u_g3', 'g3', 'u_g1@test.invalid')`); err != nil {
		t.Fatal(err)
	}
	check("u_g2", false)
	check("u_g3", false)
	var got string
	if err := app.QueryRow(ctx, `SELECT fos_signup_allowed('', 'u_g1@test.invalid')`).Scan(&got); err != nil || got != "" {
		t.Fatalf("the deleted operator's email re-claimed the install: %q %v", got, err)
	}
}
