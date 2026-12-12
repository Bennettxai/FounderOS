package terminals_test

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var termTables = []string{
	"fos_term_projects", "fos_term_workspaces", "fos_term_sessions", "fos_term_layouts",
	"fos_term_presets", "fos_term_config_approvals", "fos_term_imports",
}

// T-49: migrations 320 to 326 make seven tables, each with RLS enabled and
// forced and the workspace policy, and the checks the spec names.
func TestMigrations320To326(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	for _, tbl := range termTables {
		var enabled, forced bool
		if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`, tbl).Scan(&enabled, &forced); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !enabled || !forced {
			t.Errorf("%s: rls enabled %v forced %v", tbl, enabled, forced)
		}
		var policies int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, tbl).Scan(&policies)
		if policies != 1 {
			t.Errorf("%s: %d workspace policies", tbl, policies)
		}
		// No column may hold output, input, env values or tokens.
		rows, err := pool.Query(ctx, `SELECT column_name FROM information_schema.columns WHERE table_name = $1`, tbl)
		if err != nil {
			t.Fatal(err)
		}
		cols, _ := pgx.CollectRows(rows, pgx.RowTo[string])
		for _, c := range cols {
			for _, bad := range []string{"env", "token", "output", "input", "secret", "cookie", "email"} {
				if strings.Contains(c, bad) {
					t.Errorf("%s.%s looks like it stores %s", tbl, c, bad)
				}
			}
		}
	}
	for _, v := range []string{"320", "321", "322", "323", "324", "325", "326"} {
		var n int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM schema_migrations WHERE version LIKE $1`, v+"_fos_term_%").Scan(&n)
		if n != 1 {
			t.Errorf("migration %s recorded %d times", v, n)
		}
	}
	// 327 (the fos_share policy) lands in P4 after M's 315 (CR64).
	var n327 int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM schema_migrations WHERE version LIKE '327_%'`).Scan(&n327)
	if n327 != 0 {
		t.Errorf("327 is P4's")
	}

	owner := fostest.NewUser(t, pool, "mig-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "term migrations")
	var mac uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Mac', 'running') RETURNING id`, ws).Scan(&mac); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) error {
		_, err := pool.Exec(ctx, sql, args...)
		return err
	}
	mustFail := func(name, sql string, args ...any) {
		t.Helper()
		if err := exec(sql, args...); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	var proj, tw uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, source, source_id, created_by)
		VALUES ($1, $2, 'App', '/Users/x/app', 'paradev-v2', 'p1', 'u') RETURNING id`, ws, mac).Scan(&proj); err != nil {
		t.Fatal(err)
	}
	mustFail("duplicate source id", `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, source, source_id, created_by) VALUES ($1, $2, 'App', '/Users/x/app', 'paradev-v2', 'p1', 'u')`, ws, mac)
	mustFail("relative path", `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, created_by) VALUES ($1, $2, 'App', 'app', 'u')`, ws, mac)
	mustFail("ssh remote", `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, remote_url, created_by) VALUES ($1, $2, 'App', '/a', 'ssh://git@x/y', 'u')`, ws, mac)
	mustFail("credentials in remote", `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, remote_url, created_by) VALUES ($1, $2, 'App', '/a', 'https://u:p@x.com/y', 'u')`, ws, mac)
	mustFail("manual with a source id", `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, source_id, created_by) VALUES ($1, $2, 'App', '/a', 'x', 'u')`, ws, mac)
	if err := pool.QueryRow(ctx, `INSERT INTO fos_term_workspaces (workspace_id, project_id, machine_id, kind, path, name, created_by)
		VALUES ($1, $2, $3, 'worktree', '/Users/x/wt', 'wt', 'u') RETURNING id`, ws, proj, mac).Scan(&tw); err != nil {
		t.Fatal(err)
	}
	mustFail("unknown kind", `INSERT INTO fos_term_workspaces (workspace_id, project_id, machine_id, kind, path, name, created_by) VALUES ($1, $2, $3, 'cloud', '/a', 'x', 'u')`, ws, proj, mac)

	// Sessions: a local one is never shared, and transport names its machine.
	mustFail("shared local session", `INSERT INTO fos_term_sessions (workspace_id, transport, machine_id, visibility, created_by) VALUES ($1, 'local', $2, 'workspace', 'u')`, ws, mac)
	mustFail("local session on a computer", `INSERT INTO fos_term_sessions (workspace_id, transport, computer_id, created_by) VALUES ($1, 'local', $2, 'u')`, ws, mac)
	mustFail("exited without ended_at", `INSERT INTO fos_term_sessions (workspace_id, transport, machine_id, status, created_by) VALUES ($1, 'local', $2, 'exited', 'u')`, ws, mac)
	if err := exec(`INSERT INTO fos_term_sessions (workspace_id, transport, computer_id, visibility, created_by) VALUES ($1, 'cloud', $2, 'workspace', 'u')`, ws, mac); err != nil {
		t.Errorf("shared cloud session: %v", err)
	}

	// Layouts: WorkspaceState v1, at most 64 KB.
	if err := exec(`INSERT INTO fos_term_layouts (workspace_id, term_workspace_id, state, created_by) VALUES ($1, $2, '{"version":1,"tabs":[]}', 'u')`, ws, tw); err != nil {
		t.Errorf("layout: %v", err)
	}
	big := `{"version":1,"tabs":[],"pad":"` + strings.Repeat("x", 70000) + `"}`
	mustFail("layout over 64 KB", `UPDATE fos_term_layouts SET state = $2::jsonb WHERE term_workspace_id = $1`, tw, big)
	mustFail("layout version 2", `UPDATE fos_term_layouts SET state = '{"version":2,"tabs":[]}' WHERE term_workspace_id = $1`, tw)

	// Presets: no env column, args are short strings, seeds are builtin.
	var envCols int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'fos_term_presets' AND column_name LIKE '%env%'`).Scan(&envCols)
	if envCols != 0 {
		t.Error("fos_term_presets has an env column")
	}
	mustFail("args not strings", `INSERT INTO fos_term_presets (workspace_id, source, label, command, args, created_by) VALUES ($1, 'manual', 'x', 'x', '[1]', 'u')`, ws)
	mustFail("33 args", `INSERT INTO fos_term_presets (workspace_id, source, label, command, args, created_by) VALUES ($1, 'manual', 'x', 'x', (SELECT jsonb_agg('a') FROM generate_series(1, 33)), 'u')`, ws)
	mustFail("seed not builtin", `INSERT INTO fos_term_presets (workspace_id, source, source_id, label, command, created_by) VALUES ($1, 'seed', 'claude', 'x', 'x', 'u')`, ws)
	mustFail("import without machine", `INSERT INTO fos_term_presets (workspace_id, source, source_id, label, command, created_by) VALUES ($1, 'paradev-v2', 'claude', 'x', 'x', 'u')`, ws)

	// Approvals: a hex digest and file names only.
	mustFail("path in sources", `INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, sources, approved_by) VALUES ($1, $2, repeat('a', 64), '{/Users/x/app/orca.yaml}', 'u')`, ws, proj)
	mustFail("dot dot in sources", `INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, sources, approved_by) VALUES ($1, $2, repeat('a', 64), '{../orca.yaml}', 'u')`, ws, proj)
	mustFail("bad digest", `INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, approved_by) VALUES ($1, $2, 'abc', 'u')`, ws, proj)
	if err := exec(`INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, sources, approved_by) VALUES ($1, $2, repeat('b', 64), '{.paradev/config.toml,orca.yaml}', 'u')`, ws, proj); err != nil {
		t.Errorf("approval: %v", err)
	}

	// Import runs: numbers only.
	mustFail("a path in counts", `INSERT INTO fos_term_imports (workspace_id, machine_id, counts, created_by) VALUES ($1, $2, '{"orca": {"skipped": {"/Users/x": 1}, "path": "/Users/x"}}', 'u')`, ws, mac)
	mustFail("a name in counts", `INSERT INTO fos_term_imports (workspace_id, machine_id, counts, created_by) VALUES ($1, $2, '{"orca": {"names": ["App"]}}', 'u')`, ws, mac)
	if err := exec(`INSERT INTO fos_term_imports (workspace_id, machine_id, counts, created_by) VALUES ($1, $2, '{"orca": {"projects": 1, "workspaces": 2, "presets": 0, "skipped": {"archived": 3}}}', 'u')`, ws, mac); err != nil {
		t.Errorf("counts: %v", err)
	}
}

// T-49: as fos_app, each T table shows a workspace only its own rows, and
// nothing without app.workspace_id.
func TestTermTablesTenancy(t *testing.T) {
	pool := fostest.DB(t)
	app := fostest.AppFor(t, pool)
	ctx := context.Background()
	seed := func(name string) uuid.UUID {
		u := fostest.NewUser(t, pool, name)
		ws := fostest.NewWorkspace(t, pool, u, name)
		var mac, proj, tw uuid.UUID
		must := func(err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
		}
		must(pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Mac', 'running') RETURNING id`, ws).Scan(&mac))
		must(pool.QueryRow(ctx, `INSERT INTO fos_term_projects (workspace_id, machine_id, name, repo_path, created_by) VALUES ($1, $2, 'P', '/Users/p', 'u') RETURNING id`, ws, mac).Scan(&proj))
		must(pool.QueryRow(ctx, `INSERT INTO fos_term_workspaces (workspace_id, project_id, machine_id, kind, path, name, created_by) VALUES ($1, $2, $3, 'local', '/Users/p', 'W', 'u') RETURNING id`, ws, proj, mac).Scan(&tw))
		for _, q := range []string{
			`INSERT INTO fos_term_sessions (workspace_id, transport, machine_id, created_by) VALUES ($1, 'local', $2, 'u')`,
			`INSERT INTO fos_term_imports (workspace_id, machine_id, created_by) VALUES ($1, $2, 'u')`,
		} {
			_, err := pool.Exec(ctx, q, ws, mac)
			must(err)
		}
		_, err := pool.Exec(ctx, `INSERT INTO fos_term_layouts (workspace_id, term_workspace_id, state, created_by) VALUES ($1, $2, '{"version":1,"tabs":[]}', 'u')`, ws, tw)
		must(err)
		_, err = pool.Exec(ctx, `INSERT INTO fos_term_presets (workspace_id, source, label, command, created_by) VALUES ($1, 'manual', 'P', 'p', 'u')`, ws)
		must(err)
		_, err = pool.Exec(ctx, `INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, approved_by) VALUES ($1, $2, repeat('c', 64), 'u')`, ws, proj)
		must(err)
		return ws
	}
	a, b := seed("tenancy-a"), seed("tenancy-b")
	for _, tbl := range termTables {
		// No workspace set: nothing.
		var n int
		if err := app.QueryRow(ctx, `SELECT count(*) FROM `+tbl).Scan(&n); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if n != 0 {
			t.Errorf("%s: %d rows with no workspace set", tbl, n)
		}
		sctx := platform.WithScope(ctx, platform.Scope{WorkspaceID: a, Actor: platform.ActorSystem, ActorID: "test"})
		var mine, theirs int
		err := platform.WithWorkspaceTx(sctx, app, func(ctx context.Context, tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, a).Scan(&mine); err != nil {
				return err
			}
			return tx.QueryRow(ctx, `SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, b).Scan(&theirs)
		})
		if err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if mine == 0 || theirs != 0 {
			t.Errorf("%s: own rows %d, other workspace's %d", tbl, mine, theirs)
		}
		// Writing B's row from A's scope is refused by the policy.
		err = platform.WithWorkspaceTx(sctx, app, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE `+tbl+` SET workspace_id = workspace_id WHERE workspace_id = $1`, b)
			return err
		})
		if err != nil {
			t.Errorf("%s: update of invisible rows: %v", tbl, err)
		}
	}
}
