package platform_test

// X30 (SPEC §9 P10, §6.2): RLS and the fos_app role, read from the catalog
// of a database migrated with every FounderOS migration. A new fos_* table,
// view, policy, grant or SECURITY DEFINER function that weakens tenancy
// fails here.

import (
	"context"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// rlsExceptions are fos_* tables allowed to skip the workspace policy. Each
// is still RLS enabled and forced, with no privilege for any app role
// (checked below).
var rlsExceptions = map[string]string{
	"fos_install_operator": "install-level, one row (W01-SEC-02b, migration 220): no app role holds any privilege on it; only the SECURITY DEFINER functions fos_is_operator, fos_signup_allowed and the user trigger read or write it, and its one policy is for the owner those functions run as",
	"fos_auth_challenges":  "one-time sign-in codes, before any session or workspace (W01-SEC-05g, migration 225): no app role holds any privilege on it; only fos_auth_desktop_issue and fos_auth_desktop_exchange touch it, and its one policy is for their owner",

	// W01-SEC-06b, 06e (migration 226): account security, before or outside
	// any workspace. Only the SECURITY DEFINER fos_mfa_* and fos_auth_*
	// functions touch them, each for the one user id it is given.
	"fos_auth_factors":        "MFA factors, one per user (W01-SEC-06b): no app role holds any privilege on it; its one policy is for the owner the fos_mfa_* functions run as",
	"fos_auth_recovery_codes": "MFA recovery code hashes (W01-SEC-06b): no app role holds any privilege on it; its one policy is for the owner the fos_mfa_* functions run as",
	"fos_auth_reauth":         "fresh sign-ins per session (W01-SEC-06e): no app role holds any privilege on it; its one policy is for the owner fos_auth_reauth_record and fos_auth_fresh run as",
}

// upstreamReads are the upstream tables fos_app may read inside
// WithWorkspaceTx, with the reason. They have no RLS (upstream is
// application-scoped); FounderOS queries filter them by the workspace in
// app.workspace_id. Read only: any other privilege fails.
var upstreamReads = map[string]string{
	"workspaces":        "names, owner and slug; every column except settings (which holds upstream's OE api_key), migration 211",
	"workspace_members": "membership and roles for the member list, approvals and notifications",
	"workspace_roles":   "role names for Settings (M12)",
	"user":              "names and emails of the workspace's members (no password: upstream keeps credentials in account)",
}

// definerUnscoped are SECURITY DEFINER functions fos_app may call that read
// no workspace or user scope, with the reason.
var definerUnscoped = map[string]string{
	"fos_job_health":            "install-level health of upstream's job queue for the given job types (Blueprint components); returns no workspace rows",
	"fos_member_role":           "RequireWorkspace's membership check, before any scope exists (W01-SEC-03d): one row for the one (workspace, user) pair asked, nothing about anyone else (TestDefinerFunctionsW01Behave)",
	"fos_signup_allowed":        "the sign-up gate, before the account exists (W01-SEC-02b): returns only 'first', 'invite' or '' for the token and email given; reads no row out (TestSignUpGate)",
	"fos_is_operator":           "local operator mode and the MIOSA import (W01-SEC-07a, 12c): true only for the install operator's own id (TestDefinerFunctionsW01Behave)",
	"fos_auth_desktop_issue":    "the Google callback's one-time desktop code for the user Google just signed in, before any session exists (W01-SEC-05g); stores only hashes",
	"fos_auth_desktop_exchange": "the desktop exchange, before any session exists (W01-SEC-05g): burns one code and returns its user only for the matching PKCE challenge (TestDesktopAuthExchange)",

	// W01-SEC-06b, 06e, 16a (migrations 221, 226): account security. Each
	// acts on the one user id FounderOS took from the signed-in session or
	// from a challenge it issued; none returns another user's rows.
	"fos_record_install_event": "writes one install row of the security event log (sign-in, MFA) and returns nothing (TestEachSecurityEventWritesOneRow)",
	"fos_mfa_status":           "the given user's MFA state, never the secret (W01-SEC-06b)",
	"fos_mfa_required":         "whether the given user is an owner or admin anywhere (D26)",
	"fos_mfa_begin":            "stores a new sealed TOTP secret for the signed-in user (W01-SEC-06b)",
	"fos_mfa_secret":           "the sealed secret of the user signing in, opened only in the server (TestSignInChallenge)",
	"fos_mfa_use_step":         "spends one TOTP step for the user signing in, so a code works once (TestSignInChallenge)",
	"fos_mfa_remove":           "removes the signed-in user's factor (FreshAuth, W01-SEC-06e)",
	"fos_mfa_codes_replace":    "the signed-in user's ten recovery code hashes (W01-SEC-06b)",
	"fos_mfa_code_use":         "spends one recovery code of the user signing in (TestSignInChallenge)",
	"fos_auth_mfa_issue":       "a sign-in challenge for the user whose first factor just passed, stored as sha256 (W01-SEC-06b)",
	"fos_auth_mfa_peek":        "the user a live challenge is for, before any session exists (W01-SEC-06b)",
	"fos_auth_mfa_finish":      "burns a challenge or counts a wrong code (W01-SEC-06b)",
	"fos_auth_reauth_record":   "marks the request's own session freshly re-authed (W01-SEC-06e)",
	"fos_auth_fresh":           "whether the request's own session is a fresh sign-in (TestSensitiveRoutesNeedFreshAuth)",

	// W12 (migrations 223 and 266): install-level demo bookkeeping. Each
	// returns ids only, never a row of any workspace's data.
	"fos_demo_workspace_ids":      "the demo workspaces' ids, for skip jobs and the process cache of the immutable flag (W12 §3.1, §3.5)",
	"fos_demo_links_tearing_down": "teardowns cut short, for the next boot to finish in each real workspace's scope as its owner (W12 §3.15)",
	"fos_demo_owners":             "each demo workspace with its real workspace and owner, for the daily advance job (W12 §3.12)",
}

func TestEveryFosTableHasForcedRLSAndPolicy(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	rows, err := pool.Query(ctx, `
		SELECT n.nspname, c.relname, c.relkind::text, c.relrowsecurity, c.relforcerowsecurity,
		       (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid),
		       EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive
		               AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app.workspace_id%'
		               AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.workspace_id%'),
		       coalesce(array_to_string(c.reloptions, ','), ''),
		       pg_get_userbyid(c.relowner)
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relname LIKE 'fos\_%' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
		  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
		ORDER BY 2`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	tables := 0
	for rows.Next() {
		var schema, name, kind, opts, owner string
		var rls, force, workspacePolicy bool
		var policies int
		if err := rows.Scan(&schema, &name, &kind, &rls, &force, &policies, &workspacePolicy, &opts, &owner); err != nil {
			t.Fatal(err)
		}
		if owner == "fos_app" {
			t.Errorf("%s is owned by fos_app (an owner can drop or alter its policies)", name)
		}
		switch kind {
		case "r", "p":
			if schema != "public" {
				t.Errorf("%s.%s: fos table outside public (the tenancy suite only scans public)", schema, name)
			}
			tables++
			if why, ok := rlsExceptions[name]; ok {
				t.Logf("%s: RLS exception: %s", name, why)
				if !rls || !force {
					t.Errorf("%s: an exception must still have RLS enabled and forced (rls=%v forced=%v)", name, rls, force)
				}
				var granted bool
				if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.role_table_grants
					WHERE table_name = $1 AND grantee IN ('fos_app', 'bos_app', 'PUBLIC'))`, name).Scan(&granted); err != nil {
					t.Fatal(err)
				}
				if granted {
					t.Errorf("%s: an app role or PUBLIC holds a privilege on an RLS exception", name)
				}
				continue
			}
			if !rls || !force || policies == 0 || !workspacePolicy {
				t.Errorf("%s: rls=%v forced=%v policies=%d workspace policy=%v", name, rls, force, policies, workspacePolicy)
			}
		case "v":
			// A view runs as its owner (a superuser here) unless it is a
			// security_invoker view, which would read past RLS.
			if !strings.Contains(opts, "security_invoker=true") && !strings.Contains(opts, "security_invoker=on") {
				t.Errorf("view %s is not security_invoker (it would read every workspace as its owner)", name)
			}
		default:
			t.Errorf("%s: relkind %s can't carry RLS; FounderOS data must live in tables", name, kind)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if tables < 90 {
		t.Fatalf("only %d fos tables found; is the database migrated?", tables)
	}
	t.Logf("%d fos tables: every one RLS enabled, forced, with the workspace policy; exceptions: %d", tables, len(rlsExceptions))

	// Extra policies must narrow, never widen: a second permissive policy is
	// OR-ed with the workspace one, so it has to carry the workspace check too.
	prow, err := pool.Query(ctx, `
		SELECT c.relname, p.polname, p.polpermissive, pg_get_expr(p.polqual, p.polrelid), coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
		       coalesce((SELECT string_agg(CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r) END, ',') FROM unnest(p.polroles) r), '')
		FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
		WHERE c.relname LIKE 'fos\_%' ORDER BY 1, 2`)
	if err != nil {
		t.Fatal(err)
	}
	defer prow.Close()
	for prow.Next() {
		var tbl, pol, qual, check, roles string
		var permissive bool
		if err := prow.Scan(&tbl, &pol, &permissive, &qual, &check, &roles); err != nil {
			t.Fatal(err)
		}
		if rlsExceptions[tbl] != "" {
			// An exception's policies are for the owner only (the role its
			// definer functions run as), never an app role or PUBLIC.
			if roles == "public" || strings.Contains(roles, "fos_app") || strings.Contains(roles, "bos_app") {
				t.Errorf("%s.%s applies to %s; an RLS exception's policy may name only the owner", tbl, pol, roles)
			}
			continue
		}
		if roles != "public" && roles != "fos_app" {
			t.Errorf("%s.%s applies to %s, not to fos_app", tbl, pol, roles)
		}
		if permissive && (!strings.Contains(qual, "app.workspace_id") || (check != "" && !strings.Contains(check, "app.workspace_id"))) {
			t.Errorf("%s.%s is a permissive policy without the workspace check; it widens access: %s", tbl, pol, qual)
		}
	}
}

func TestFosAppCannotBypassRLS(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	var super, bypass, createRole, createDB, login, inherit bool
	if err := pool.QueryRow(ctx, `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin, rolinherit FROM pg_roles WHERE rolname = 'fos_app'`).
		Scan(&super, &bypass, &createRole, &createDB, &login, &inherit); err != nil {
		t.Fatal(err)
	}
	// Since migration 220 fos_app is FounderOS's own login
	// (FOS_DATABASE_URL), NOINHERIT; never a superuser or an RLS bypass.
	if super || bypass || createRole || createDB || !login || inherit {
		t.Fatalf("fos_app: superuser=%v bypassrls=%v createrole=%v createdb=%v login=%v inherit=%v", super, bypass, createRole, createDB, login, inherit)
	}
	// It is a member of no role, so SET ROLE can't climb out of it.
	var memberOf []string
	if err := pool.QueryRow(ctx, `SELECT coalesce(array_agg(r.rolname::text), '{}') FROM pg_auth_members m
		JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'fos_app'`).Scan(&memberOf); err != nil {
		t.Fatal(err)
	}
	if len(memberOf) > 0 {
		t.Fatalf("fos_app is a member of %v", memberOf)
	}
	var owns int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'fos_app')`).Scan(&owns); err != nil {
		t.Fatal(err)
	}
	if owns != 0 {
		t.Fatalf("fos_app owns %d relations", owns)
	}
	var create bool
	if err := pool.QueryRow(ctx, `SELECT has_schema_privilege('fos_app', 'public', 'CREATE')`).Scan(&create); err != nil {
		t.Fatal(err)
	}
	if create {
		t.Fatal("fos_app can create objects in public (it could define its own views and functions)")
	}

	// Its upstream grants: read only, on the listed tables.
	g, err := pool.Query(ctx, `
		SELECT table_name, privilege_type FROM information_schema.role_table_grants
		WHERE grantee = 'fos_app' AND table_name NOT LIKE 'fos\_%'
		UNION
		SELECT table_name, privilege_type FROM information_schema.role_column_grants
		WHERE grantee = 'fos_app' AND table_name NOT LIKE 'fos\_%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	seen := map[string]bool{}
	for g.Next() {
		var tbl, priv string
		if err := g.Scan(&tbl, &priv); err != nil {
			t.Fatal(err)
		}
		seen[tbl] = true
		if upstreamReads[tbl] == "" {
			t.Errorf("fos_app holds %s on upstream table %s, which isn't on the read list", priv, tbl)
		} else if priv != "SELECT" {
			t.Errorf("fos_app holds %s on upstream table %s (read only)", priv, tbl)
		}
	}
	g.Close()
	var names []string
	for n := range seen {
		names = append(names, n)
	}
	sort.Strings(names)
	t.Logf("fos_app reads upstream: %s", strings.Join(names, ", "))
	var settings bool
	if err := pool.QueryRow(ctx, `SELECT has_column_privilege('fos_app', 'workspaces', 'settings', 'SELECT')`).Scan(&settings); err != nil {
		t.Fatal(err)
	}
	if settings {
		t.Error("fos_app can read workspaces.settings (upstream keeps the workspace's OE api_key there)")
	}
	// Proven as the role: the column is refused, the rest reads.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL ROLE fos_app`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `SELECT id, name, owner_id FROM workspaces LIMIT 1`); err != nil {
		t.Fatalf("fos_app can't read workspace names: %v", err)
	}
	if _, err := tx.Exec(ctx, `SAVEPOINT s`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `SELECT settings FROM workspaces LIMIT 1`); err == nil {
		t.Error("SELECT settings FROM workspaces succeeded as fos_app")
	}
	// On the old single login, SQL inside this transaction could RESET ROLE
	// back to the connecting owner. FounderOS now logs in as fos_app itself,
	// so RESET ROLE lands on fos_app (TestResetRoleCannotEscape, W01-SEC-03b).
}

// TestSecurityDefinerFunctionsAreScoped: SECURITY DEFINER functions run as
// their owner and so read past RLS. Each one fos_app may call must pin its
// search_path, be closed to PUBLIC, and scope itself by app.workspace_id or
// app.user_id, unless it is listed with a reason.
func TestSecurityDefinerFunctionsAreScoped(t *testing.T) {
	pool := fostest.DB(t)
	rows, err := pool.Query(context.Background(), `
		SELECT p.proname, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc,
		       has_function_privilege('fos_app', p.oid, 'EXECUTE'), has_function_privilege('public', p.oid, 'EXECUTE')
		FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
		WHERE n.nspname = 'public' AND p.prosecdef AND p.proname LIKE 'fos\_%'
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var name, cfg, src string
		var app, public bool
		if err := rows.Scan(&name, &cfg, &src, &app, &public); err != nil {
			t.Fatal(err)
		}
		n++
		if !strings.Contains(cfg, "search_path=") {
			t.Errorf("%s: SECURITY DEFINER without a pinned search_path", name)
		}
		if public {
			t.Errorf("%s: SECURITY DEFINER and executable by PUBLIC", name)
		}
		scoped := strings.Contains(src, "app.workspace_id") || strings.Contains(src, "app.user_id") ||
			strings.Contains(src, "fos_scope_workspace") || strings.Contains(src, "fos_scope_user")
		if app && !scoped {
			if why := definerUnscoped[name]; why != "" {
				t.Logf("%s: unscoped by design: %s", name, why)
			} else {
				t.Errorf("%s: SECURITY DEFINER, callable by fos_app, and reads no workspace or user scope", name)
			}
		}
	}
	if n == 0 {
		t.Fatal("no SECURITY DEFINER functions found; is the database migrated?")
	}
}
