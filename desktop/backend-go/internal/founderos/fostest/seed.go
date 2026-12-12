package fostest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// User is a seeded user with a live session.
type User struct {
	ID    string
	Email string
	Token string // raw session token
}

// Cookie is the upstream session cookie for u.
func (u User) Cookie() *http.Cookie {
	v, err := middleware.SignSessionCookieValue(u.Token)
	if err != nil {
		v = u.Token
	}
	return &http.Cookie{Name: middleware.SessionCookieName, Value: url.QueryEscape(v)}
}

// NewUser inserts a user and a session (upstream tables).
func NewUser(t testing.TB, pool *pgxpool.Pool, name string) User {
	t.Helper()
	ctx := context.Background()
	u := User{ID: "u_" + randHex(8), Email: name + "-" + randHex(4) + "@test.invalid", Token: randHex(24)}
	if _, err := pool.Exec(ctx, `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)`,
		u.ID, name, u.Email); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO session (id, "userId", token, "expiresAt") VALUES ($1, $2, $3, $4)`,
		"s_"+randHex(8), u.ID, middleware.HashToken(u.Token), time.Now().Add(72*time.Hour)); err != nil {
		t.Fatalf("seed session: %v", err)
	}
	// W01-SEC-06b: a workspace's owner and admins need a verified MFA factor
	// (D26), so every seeded user has one, as a real owner would. The sealed
	// secret is a placeholder no code can match; tests of MFA itself call
	// WithoutMFA first and enrol through the API.
	if _, err := pool.Exec(ctx, `INSERT INTO fos_auth_factors (user_id, secret_sealed, verified_at) VALUES ($1, $2, now())`,
		u.ID, make([]byte, 16)); err != nil {
		t.Fatalf("seed mfa factor: %v", err)
	}
	return u
}

// WithoutMFA removes u's MFA factor and recovery codes (as the owner), for
// tests of enrolment and of the mfa_required gate.
func WithoutMFA(t testing.TB, pool *pgxpool.Pool, u User) {
	t.Helper()
	ctx := context.Background()
	for _, q := range []string{`DELETE FROM fos_auth_recovery_codes WHERE user_id = $1`, `DELETE FROM fos_auth_factors WHERE user_id = $1`} {
		if _, err := pool.Exec(ctx, q, u.ID); err != nil {
			t.Fatalf("remove mfa factor: %v", err)
		}
	}
}

// NewWorkspace inserts a workspace owned by owner, with the owner as an
// active member (as upstream's workspace service does).
func NewWorkspace(t testing.TB, pool *pgxpool.Pool, owner User, name string) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var id uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO workspaces (name, slug, owner_id) VALUES ($1, $2, $3) RETURNING id`,
		name, "ws-"+randHex(6), owner.ID).Scan(&id); err != nil {
		t.Fatalf("seed workspace: %v", err)
	}
	AddMember(t, pool, id, owner, "owner")
	return id
}

// AddMember adds u to ws with role (owner, admin, manager, member, viewer...).
func AddMember(t testing.TB, pool *pgxpool.Pool, ws uuid.UUID, u User, role string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO workspace_members (workspace_id, user_id, role, role_name, status)
		VALUES ($1, $2, $3, $3, 'active')
		ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role, role_name = EXCLUDED.role_name, status = 'active'`,
		ws, u.ID, role); err != nil {
		t.Fatalf("seed member: %v", err)
	}
}
