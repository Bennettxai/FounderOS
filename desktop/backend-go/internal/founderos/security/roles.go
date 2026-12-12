// Package security holds FounderOS's install-level security controls that
// upstream code calls into (W01): the database login checks (SEC-03a), the
// invite-only sign-up gate (SEC-02b) and local operator mode (SEC-07a).
//
// It depends on no other FounderOS package, so upstream handlers and
// platform can both use it.
package security

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// The app logins (migration 220).
const (
	RoleApp      = "fos_app" // FounderOS (FOS_DATABASE_URL)
	RoleUpstream = "bos_app" // upstream BusinessOS (DATABASE_URL)
)

// ErrUnsafeLogin means a pool logs in as a role that could read past RLS or
// climb to another role. The server refuses to boot on it.
var ErrUnsafeLogin = errors.New("unsafe database login")

// CheckAppLogin verifies that pool logs in as want and that the role is safe
// for an app: not a superuser, no BYPASSRLS, CREATEROLE, CREATEDB or
// REPLICATION, NOINHERIT, a member of no role, and the owner of nothing.
func CheckAppLogin(ctx context.Context, pool *pgxpool.Pool, want string) error {
	if pool == nil {
		return fmt.Errorf("%w: no pool for %s", ErrUnsafeLogin, want)
	}
	var who string
	var super, bypass, createRole, createDB, repl, inherit bool
	var memberOf []string
	var owns int
	err := pool.QueryRow(ctx, `
		SELECT r.rolname::text, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolinherit,
		       coalesce((SELECT array_agg(g.rolname::text ORDER BY g.rolname) FROM pg_auth_members m
		                 JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid), '{}'),
		       (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid)::int
		FROM pg_roles r WHERE r.rolname = session_user`).Scan(&who, &super, &bypass, &createRole, &createDB, &repl, &inherit, &memberOf, &owns)
	if err != nil {
		return fmt.Errorf("check database login: %w", err)
	}
	var bad []string
	if who != want {
		bad = append(bad, fmt.Sprintf("logs in as %q, not %q", who, want))
	}
	for _, f := range []struct {
		on   bool
		what string
	}{{super, "SUPERUSER"}, {bypass, "BYPASSRLS"}, {createRole, "CREATEROLE"}, {createDB, "CREATEDB"}, {repl, "REPLICATION"}, {inherit, "INHERIT"}} {
		if f.on {
			bad = append(bad, f.what)
		}
	}
	if len(memberOf) > 0 {
		bad = append(bad, "member of "+strings.Join(memberOf, ", "))
	}
	if owns > 0 {
		bad = append(bad, fmt.Sprintf("owns %d relations", owns))
	}
	if len(bad) > 0 {
		return fmt.Errorf("%w: %s", ErrUnsafeLogin, strings.Join(bad, "; "))
	}
	return nil
}
