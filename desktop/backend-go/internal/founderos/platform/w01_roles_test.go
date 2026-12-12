package platform_test

// FounderOS 2.1 W01-SEC-03a to 03d: the three logins (migration 220), proven
// on real logins to the package database, not with SET ROLE.
//   TestRoleCatalog                       03a
//   TestResetRoleCannotEscape             03b (F-06)
//   TestMissingSettingReturnsNoRows       03c
//   TestWorkspaceTxAssertsSetting         03c
//   TestFosAppSeesOnlyItsWorkspaceMembers 03d
//   TestDefinerFunctionsW01Behave         03d, with TestSecurityDefinerFunctionsAreScoped

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestRoleCatalog(t *testing.T) {
	owner := fostest.DB(t)
	app, up := fostest.App(t), fostest.Upstream(t)
	ctx := context.Background()

	var ownerName string
	if err := owner.QueryRow(ctx, `SELECT current_user::text`).Scan(&ownerName); err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{security.RoleApp, security.RoleUpstream} {
		var super, bypass, createRole, createDB, repl, inherit, login bool
		if err := owner.QueryRow(ctx, `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolcanlogin
			FROM pg_roles WHERE rolname = $1`, role).Scan(&super, &bypass, &createRole, &createDB, &repl, &inherit, &login); err != nil {
			t.Fatalf("%s: %v", role, err)
		}
		if super || bypass || createRole || createDB || repl || inherit || !login {
			t.Errorf("%s: superuser=%v bypassrls=%v createrole=%v createdb=%v replication=%v inherit=%v login=%v",
				role, super, bypass, createRole, createDB, repl, inherit, login)
		}
		// No path in pg_auth_members from the app role to any role, the
		// owner included (recursive, so a chain through a third role fails too).
		var reach []string
		if err := owner.QueryRow(ctx, `
			WITH RECURSIVE up(oid) AS (
				SELECT m.roleid FROM pg_auth_members m WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = $1)
				UNION SELECT m.roleid FROM pg_auth_members m JOIN up ON m.member = up.oid)
			SELECT coalesce(array_agg(r.rolname::text), '{}') FROM up JOIN pg_roles r ON r.oid = up.oid`, role).Scan(&reach); err != nil {
			t.Fatal(err)
		}
		if len(reach) > 0 {
			t.Errorf("%s can reach roles %v through membership", role, reach)
		}
		var owns int
		if err := owner.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = $1)`, role).Scan(&owns); err != nil {
			t.Fatal(err)
		}
		if owns != 0 {
			t.Errorf("%s owns %d relations", role, owns)
		}
	}
	// The migrator no longer reaches fos_app either (migration 166 granted it).
	var migratorMember bool
	if err := owner.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = 'fos_app'::regrole
		AND m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user))`).Scan(&migratorMember); err != nil {
		t.Fatal(err)
	}
	if migratorMember {
		t.Errorf("the migrator %s is still a member of fos_app", ownerName)
	}

	// bos_app: every upstream table, no fos_ table.
	rows, err := owner.Query(ctx, `
		SELECT c.relname,
		       has_table_privilege('bos_app', c.oid, 'SELECT'), has_table_privilege('bos_app', c.oid, 'INSERT'),
		       has_table_privilege('bos_app', c.oid, 'UPDATE'), has_table_privilege('bos_app', c.oid, 'DELETE'),
		       has_table_privilege('bos_app', c.oid, 'TRUNCATE') OR has_table_privilege('bos_app', c.oid, 'REFERENCES') OR has_table_privilege('bos_app', c.oid, 'TRIGGER')
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
		ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	upstreamTables, fosTables := 0, 0
	for rows.Next() {
		var name string
		var sel, ins, upd, del, other bool
		if err := rows.Scan(&name, &sel, &ins, &upd, &del, &other); err != nil {
			t.Fatal(err)
		}
		switch {
		case strings.HasPrefix(name, "fos_"):
			fosTables++
			if sel || ins || upd || del || other {
				t.Errorf("bos_app holds a privilege on FounderOS table %s", name)
			}
		case name == "schema_migrations":
			if !sel || ins || upd || del {
				t.Errorf("bos_app on schema_migrations: select=%v insert=%v update=%v delete=%v (want read only)", sel, ins, upd, del)
			}
		default:
			upstreamTables++
			if !sel || !ins || !upd || !del {
				t.Errorf("bos_app lacks a grant on upstream table %s: select=%v insert=%v update=%v delete=%v", name, sel, ins, upd, del)
			}
			if other {
				t.Errorf("bos_app holds TRUNCATE, REFERENCES or TRIGGER on %s", name)
			}
		}
	}
	rows.Close()
	if upstreamTables < 200 || fosTables < 90 {
		t.Fatalf("only %d upstream and %d fos tables seen; is the database migrated?", upstreamTables, fosTables)
	}
	// A table the migrator creates later reaches bos_app by default.
	var defaults bool
	if err := owner.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_default_acl d, aclexplode(d.defaclacl) a
		WHERE d.defaclobjtype = 'r' AND a.grantee = 'bos_app'::regrole AND a.privilege_type = 'SELECT')`).Scan(&defaults); err != nil {
		t.Fatal(err)
	}
	if !defaults {
		t.Error("no default privileges for bos_app: an upstream table added later would answer permission denied")
	}

	// The boot check refuses anything but a safe login of the right name.
	if err := security.CheckAppLogin(ctx, app, security.RoleApp); err != nil {
		t.Errorf("fos_app login refused: %v", err)
	}
	if err := security.CheckAppLogin(ctx, up, security.RoleUpstream); err != nil {
		t.Errorf("bos_app login refused: %v", err)
	}
	for _, c := range []struct {
		name string
		err  error
	}{
		{"the owner as FOS_DATABASE_URL", security.CheckAppLogin(ctx, owner, security.RoleApp)},
		{"bos_app as FOS_DATABASE_URL", security.CheckAppLogin(ctx, up, security.RoleApp)},
		{"fos_app as DATABASE_URL", security.CheckAppLogin(ctx, app, security.RoleUpstream)},
	} {
		if !errors.Is(c.err, security.ErrUnsafeLogin) {
			t.Errorf("%s: want ErrUnsafeLogin, got %v", c.name, c.err)
		}
	}
}

// seedThreads gives two fresh workspaces one team thread each (as the owner).
func seedThreads(t *testing.T) (a, b uuid.UUID) {
	t.Helper()
	owner := fostest.DB(t)
	ua := fostest.NewUser(t, owner, "esc-a")
	ub := fostest.NewUser(t, owner, "esc-b")
	a = fostest.NewWorkspace(t, owner, ua, "escape A")
	b = fostest.NewWorkspace(t, owner, ub, "escape B")
	for _, ws := range []uuid.UUID{a, b} {
		if _, err := owner.Exec(context.Background(), `INSERT INTO fos_threads (workspace_id, kind) VALUES ($1, 'team')`, ws); err != nil {
			t.Fatal(err)
		}
	}
	return a, b
}

func TestResetRoleCannotEscape(t *testing.T) {
	a, b := seedThreads(t)
	owner, app, up := fostest.DB(t), fostest.App(t), fostest.Upstream(t)
	ctx := context.Background()
	var ownerName string
	if err := owner.QueryRow(ctx, `SELECT current_user::text`).Scan(&ownerName); err != nil {
		t.Fatal(err)
	}
	var total int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM fos_threads WHERE workspace_id IN ($1, $2)`, a, b).Scan(&total); err != nil || total != 2 {
		t.Fatalf("seed: %d threads (%v)", total, err)
	}

	tx, err := app.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `RESET ROLE`); err != nil {
		t.Fatal(err)
	}
	var who string
	var n int
	if err := tx.QueryRow(ctx, `SELECT current_user::text, (SELECT count(*) FROM fos_threads)::int`).Scan(&who, &n); err != nil {
		t.Fatal(err)
	}
	if who != "fos_app" || n != 0 {
		t.Fatalf("after RESET ROLE on the fos_app login: current_user=%s, %d threads visible (want fos_app, 0)", who, n)
	}
	// Scoped to A, RESET ROLE still leaves fos_app under RLS: A only.
	if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true)`, a.String()); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `RESET ROLE`); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_threads WHERE workspace_id IN ($1, $2)`, a, b).Scan(&n); err != nil || n != 1 {
		t.Fatalf("scoped to A after RESET ROLE: %d threads (want 1): %v", n, err)
	}
	tx.Rollback(ctx)

	for _, target := range []string{ownerName, "bos_app", "postgres"} {
		_, err := app.Exec(ctx, `SET ROLE `+pgx.Identifier{target}.Sanitize())
		if err == nil {
			_, _ = app.Exec(ctx, `RESET ROLE`)
			t.Errorf("SET ROLE %s succeeded on the fos_app login", target)
		} else if !strings.Contains(err.Error(), "permission denied") && !strings.Contains(err.Error(), "does not exist") {
			t.Errorf("SET ROLE %s: unexpected error %v", target, err)
		}
	}

	// bos_app can't read any FounderOS table at all.
	tables, err := owner.Query(ctx, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'fos\_%' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for tables.Next() {
		var s string
		_ = tables.Scan(&s)
		names = append(names, s)
	}
	tables.Close()
	for _, tbl := range names {
		var x int
		err := up.QueryRow(ctx, `SELECT count(*) FROM `+pgx.Identifier{tbl}.Sanitize()).Scan(&x)
		if err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("bos_app SELECT on %s: %v (want permission denied)", tbl, err)
		}
	}
	if len(names) < 90 {
		t.Fatalf("only %d fos tables", len(names))
	}
}

func TestMissingSettingReturnsNoRows(t *testing.T) {
	a, b := seedThreads(t)
	app := fostest.App(t)
	ctx := context.Background()
	var ws, user, machine string
	if err := app.QueryRow(ctx, `SELECT current_setting('app.workspace_id'), current_setting('app.user_id'), current_setting('app.machine_id')`).
		Scan(&ws, &user, &machine); err != nil {
		t.Fatalf("the fos_app role defaults aren't set (migration 220): %v", err)
	}
	if ws != "" || user != "" || machine != "" {
		t.Fatalf("role defaults: workspace=%q user=%q machine=%q, want empty", ws, user, machine)
	}
	for _, q := range []string{
		`SELECT count(*) FROM fos_threads WHERE workspace_id IN ($1, $2)`,
		`SELECT count(*) FROM fos_threads WHERE workspace_id IN ($1, $2) OR true`,
	} {
		var n int
		if err := app.QueryRow(ctx, q, a, b).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Fatalf("%s: %d rows with no workspace setting (want 0)", q, n)
		}
	}
	// An explicit empty setting is the same.
	tx, err := app.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_threads, (SELECT set_config('app.workspace_id', '', true)) s`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("empty setting: %d rows (%v)", n, err)
	}
}

// tamperedBeginner opens real transactions whose scope read-back is altered,
// as if something between the app and Postgres dropped SET LOCAL.
type tamperedBeginner struct{ db platform.Beginner }

func (b tamperedBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := b.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return tamperedTx{tx}, nil
}

type tamperedTx struct{ pgx.Tx }

func (t tamperedTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	return tamperedRow{t.Tx.QueryRow(ctx, sql, args...)}
}

type tamperedRow struct{ pgx.Row }

func (r tamperedRow) Scan(dest ...any) error {
	if err := r.Row.Scan(dest...); err != nil {
		return err
	}
	if len(dest) >= 2 {
		if p, ok := dest[1].(*string); ok {
			*p = "" // the workspace setting "didn't stick"
		}
	}
	return nil
}

func TestWorkspaceTxAssertsSetting(t *testing.T) {
	a, _ := seedThreads(t)
	app := fostest.App(t)
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: a, Actor: platform.ActorUser, UserID: "u_check"})

	var who, ws, user string
	if err := platform.WithWorkspaceTx(ctx, app, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT current_user::text, current_setting('app.workspace_id'), current_setting('app.user_id')`).Scan(&who, &ws, &user)
	}); err != nil {
		t.Fatal(err)
	}
	if who != "fos_app" || ws != a.String() || user != "u_check" {
		t.Fatalf("inside WithWorkspaceTx: user=%s workspace=%s app.user_id=%s", who, ws, user)
	}

	ran := false
	err := platform.WithWorkspaceTx(ctx, tamperedBeginner{app}, func(context.Context, pgx.Tx) error {
		ran = true
		return nil
	})
	if !errors.Is(err, platform.ErrScopeNotApplied) {
		t.Fatalf("a scope that didn't stick: err=%v, want ErrScopeNotApplied", err)
	}
	if ran {
		t.Fatal("the transaction body ran on a scope that didn't stick")
	}
}

func TestFosAppSeesOnlyItsWorkspaceMembers(t *testing.T) {
	owner, app, up := fostest.DB(t), fostest.App(t), fostest.Upstream(t)
	ctx := context.Background()
	oa, ma := fostest.NewUser(t, owner, "mem-oa"), fostest.NewUser(t, owner, "mem-ma")
	ob, mb := fostest.NewUser(t, owner, "mem-ob"), fostest.NewUser(t, owner, "mem-mb")
	a := fostest.NewWorkspace(t, owner, oa, "members A")
	b := fostest.NewWorkspace(t, owner, ob, "members B")
	fostest.AddMember(t, owner, a, ma, "member")
	fostest.AddMember(t, owner, b, mb, "member")

	ids := func(rows pgx.Rows, err error) []string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		out, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		slices.Sort(out)
		return out
	}
	both := []string{oa.ID, ma.ID, ob.ID, mb.ID}

	sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: a, Actor: platform.ActorUser, UserID: ma.ID, Role: platform.RoleMember})
	var members, users []string
	if err := platform.WithWorkspaceTx(sc, app, func(ctx context.Context, tx pgx.Tx) error {
		members = ids(tx.Query(ctx, `SELECT user_id FROM workspace_members WHERE user_id = ANY($1)`, both))
		users = ids(tx.Query(ctx, `SELECT id FROM "user" WHERE id = ANY($1)`, both))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	wantA := []string{oa.ID, ma.ID}
	slices.Sort(wantA)
	if !slices.Equal(members, wantA) {
		t.Errorf("fos_app in workspace A sees members %v, want %v", members, wantA)
	}
	if !slices.Equal(users, wantA) {
		t.Errorf("fos_app in workspace A sees users %v, want %v", users, wantA)
	}

	// No scope: nothing.
	if got := ids(app.Query(ctx, `SELECT user_id FROM workspace_members WHERE user_id = ANY($1)`, both)); len(got) != 0 {
		t.Errorf("fos_app with no scope sees members %v", got)
	}
	if got := ids(app.Query(ctx, `SELECT id FROM "user" WHERE id = ANY($1)`, both)); len(got) != 0 {
		t.Errorf("fos_app with no scope sees users %v", got)
	}
	// Upstream (bos_app) and the owner still see every row.
	slices.Sort(both)
	if got := ids(up.Query(ctx, `SELECT id FROM "user" WHERE id = ANY($1)`, both)); !slices.Equal(got, both) {
		t.Errorf("bos_app sees users %v, want all four", got)
	}
	if got := ids(up.Query(ctx, `SELECT user_id FROM workspace_members WHERE user_id = ANY($1)`, both)); !slices.Equal(got, both) {
		t.Errorf("bos_app sees members %v, want all four", got)
	}
	if got := ids(owner.Query(ctx, `SELECT id FROM "user" WHERE id = ANY($1)`, both)); !slices.Equal(got, both) {
		t.Errorf("the owner sees users %v, want all four", got)
	}
	// fos_app can't write either table.
	if _, err := app.Exec(ctx, `UPDATE workspace_members SET role = 'admin' WHERE user_id = $1`, ma.ID); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("fos_app UPDATE workspace_members: %v (want permission denied)", err)
	}
}

func TestDefinerFunctionsW01Behave(t *testing.T) {
	owner, app := fostest.DB(t), fostest.App(t)
	ctx := context.Background()
	o, m, x := fostest.NewUser(t, owner, "def-o"), fostest.NewUser(t, owner, "def-m"), fostest.NewUser(t, owner, "def-x")
	ws := fostest.NewWorkspace(t, owner, o, "definer")
	fostest.AddMember(t, owner, ws, m, "manager")

	type row struct {
		exists, isOwner, isMember bool
		role, roleName, status    *string
	}
	get := func(w uuid.UUID, uid string) (row, bool) {
		t.Helper()
		var r row
		err := app.QueryRow(ctx, `SELECT workspace_exists, is_owner, is_member, role, role_name, status FROM fos_member_role($1, $2)`, w, uid).
			Scan(&r.exists, &r.isOwner, &r.isMember, &r.role, &r.roleName, &r.status)
		if errors.Is(err, pgx.ErrNoRows) {
			return r, false
		}
		if err != nil {
			t.Fatal(err)
		}
		return r, true
	}
	if r, ok := get(ws, m.ID); !ok || !r.exists || r.isOwner || !r.isMember || r.role == nil || *r.role != "manager" {
		t.Errorf("member: %+v ok=%v", r, ok)
	}
	if r, ok := get(ws, o.ID); !ok || !r.isOwner {
		t.Errorf("owner: %+v ok=%v", r, ok)
	}
	if r, ok := get(ws, x.ID); !ok || r.isMember || r.isOwner || r.role != nil {
		t.Errorf("outsider must see only that they aren't a member: %+v", r)
	}
	if _, ok := get(uuid.New(), m.ID); ok {
		t.Error("a workspace that doesn't exist returned a row")
	}
	var n int
	if err := app.QueryRow(ctx, `SELECT count(*) FROM fos_member_role($1, $2)`, ws, m.ID).Scan(&n); err != nil || n != 1 {
		t.Errorf("fos_member_role returned %d rows for one pair (%v)", n, err)
	}

	var isOp bool
	if err := app.QueryRow(ctx, `SELECT fos_is_operator($1)`, x.ID).Scan(&isOp); err != nil || isOp {
		t.Errorf("fos_is_operator(a later account) = %v (%v), want false", isOp, err)
	}
	if err := app.QueryRow(ctx, `SELECT fos_is_operator('')`).Scan(&isOp); err != nil || isOp {
		t.Errorf("fos_is_operator('') = %v (%v)", isOp, err)
	}
	var got string
	if err := app.QueryRow(ctx, `SELECT fos_signup_allowed($1, $2)`, "not-a-token", "someone@test.invalid").Scan(&got); err != nil || got != "" {
		t.Errorf("fos_signup_allowed(garbage) = %q (%v), want ''", got, err)
	}
	// fos_app can't read the operator table directly.
	if err := app.QueryRow(ctx, `SELECT count(*) FROM fos_install_operator`).Scan(&n); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Errorf("fos_app read fos_install_operator: %v", err)
	}
}
