package platform

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
)

// TestRLSAppliesAsFosApp proves RLS binds even though the test connects as a
// superuser: as fos_app with no workspace setting a raw query sees zero
// rows, and with a setting it sees only that workspace.
func TestRLSAppliesAsFosApp(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("rls-a"), e.tenant("rls-b")
	ctx := context.Background()
	for _, tn := range []tenant{a, b} {
		if _, err := e.d.Activity.Record(JobScope(ctx, tn.ws, "test"), e.pool, Entry{Topic: TopicSettings, Type: "test.seed"}); err != nil {
			t.Fatal(err)
		}
	}

	var super bool
	if err := e.pool.QueryRow(ctx, `SELECT rolsuper FROM pg_roles WHERE rolname = current_user`).Scan(&super); err != nil {
		t.Fatal(err)
	}
	var total int
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM fos_activity WHERE workspace_id IN ($1, $2)`, a.ws, b.ws).Scan(&total)
	if total < 2 {
		t.Fatalf("connecting user (superuser=%v) should see both rows, saw %d", super, total)
	}

	// Raw query as fos_app with no setting: zero rows.
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL ROLE fos_app`); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_activity`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("fos_app without app.workspace_id saw %d rows", n)
	}
	// And it can't write into another workspace.
	if _, err := tx.Exec(ctx, `INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'settings', 'x')`, a.ws); err == nil {
		t.Fatal("fos_app inserted a row with no workspace setting")
	}
	_ = tx.Rollback(ctx)

	// Through WithWorkspaceTx: the role is fos_app and only A's rows show.
	err = WithWorkspaceTx(JobScope(ctx, a.ws, "test"), e.pool, func(ctx context.Context, tx pgx.Tx) error {
		var role string
		var seen, foreign int
		if err := tx.QueryRow(ctx, `SELECT current_user`).Scan(&role); err != nil {
			return err
		}
		if role != AppRole {
			t.Errorf("current_user = %s, want %s", role, AppRole)
		}
		if err := tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE workspace_id <> $1) FROM fos_activity`, a.ws).Scan(&seen, &foreign); err != nil {
			return err
		}
		if seen == 0 || foreign != 0 {
			t.Errorf("scoped read saw %d rows, %d foreign", seen, foreign)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = WithWorkspaceTx(JobScope(ctx, a.ws, "test"), e.pool, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'settings', 'x')`, b.ws)
		return err
	})
	if err == nil {
		t.Error("insert into workspace B from A's transaction succeeded")
	}

	// fos_app has no BYPASSRLS and isn't a superuser.
	var bypass, su bool
	if err := e.pool.QueryRow(ctx, `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'fos_app'`).Scan(&bypass, &su); err != nil {
		t.Fatal(err)
	}
	if bypass || su {
		t.Fatal("fos_app can bypass RLS")
	}
}

func TestWithWorkspaceTxNeedsScope(t *testing.T) {
	e := newEnv(t)
	err := WithWorkspaceTx(context.Background(), e.pool, func(context.Context, pgx.Tx) error { return nil })
	if !errors.Is(err, ErrNoScope) {
		t.Fatalf("got %v, want ErrNoScope", err)
	}
}

// TestPlatformTablesHaveRLS checks every fos_* table: RLS enabled and
// forced, the workspace policy, a workspace_id column, and an index that
// starts with workspace_id.
func TestPlatformTablesHaveRLS(t *testing.T) {
	e := newEnv(t)
	rows, err := e.pool.Query(context.Background(), `
		SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
		       EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'fos_workspace_isolation'
		               AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app.workspace_id%'
		               AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.workspace_id%'),
		       EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND a.attnotnull),
		       EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
		               WHERE i.indrelid = c.oid AND a.attname = 'workspace_id')
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'fos\_%'
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := map[string]bool{"fos_service_links": true, "fos_workspace_secrets": true, "fos_idempotency": true,
		"fos_activity": true, "fos_approvals": true, "fos_usage_events": true, "fos_budgets": true,
		"fos_spend_reservations": true, "fos_departments": true, "fos_modules": true}
	for rows.Next() {
		var name string
		var rls, force, policy, col, idx bool
		if err := rows.Scan(&name, &rls, &force, &policy, &col, &idx); err != nil {
			t.Fatal(err)
		}
		delete(want, name)
		switch name {
		case "fos_security_events":
			// W01-SEC-16a: install rows (sign-in, MFA) have no workspace, so
			// workspace_id is nullable; the workspace policy never matches
			// NULL, so no app role reads them (TestSecurityEventsAppendOnly).
			if !rls || !force || !policy || !idx {
				t.Errorf("%s: rls=%v forced=%v policy=%v index=%v", name, rls, force, policy, idx)
			}
			continue
		}
		if name == "fos_install_operator" || name == "fos_auth_challenges" || name == "fos_auth_factors" ||
			name == "fos_auth_recovery_codes" || name == "fos_auth_reauth" {
			// Install-level, no workspace (W01-SEC-02b); TestEveryFosTableHasForcedRLSAndPolicy
			// and TestTenancy prove no app role can touch it.
			if !rls || !force {
				t.Errorf("%s: rls=%v forced=%v", name, rls, force)
			}
			continue
		}
		if !rls || !force || !policy || !col || !idx {
			t.Errorf("%s: rls=%v forced=%v policy=%v workspace_id=%v index=%v", name, rls, force, policy, col, idx)
		}
	}
	for name := range want {
		t.Errorf("platform table %s missing", name)
	}
}
