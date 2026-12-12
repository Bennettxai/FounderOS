package platform

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// structuralTables may hold rows on a fresh install: the migration ledger and
// product catalogs. Everything else must be empty (SPEC D12, X03).
var structuralTables = map[string]bool{
	"schema_migrations":     true,
	"app_catalog":           true, // catalog of launchable web apps
	"integration_providers": true, // OAuth provider registry
}

// businessTables are named by X03 and must be empty whatever else changes.
var businessTables = []string{
	"clients", "client_contacts", "deals", "pipelines", "projects", "tasks",
	"conversations", "messages", "rhythm_entries", "workspace_agents", "delivery_templates",
	"workspaces", "workspace_members", `"user"`, "organizations",
}

func TestFreshInstallBlank(t *testing.T) {
	pool := fostest.FreshInstall(t, "blank")
	ctx := context.Background()

	rows, err := pool.Query(ctx, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	rows.Close()
	if len(tables) < 200 {
		t.Fatalf("expected the full upstream schema, found %d tables", len(tables))
	}
	count := func(table string) int {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}
	for _, tbl := range businessTables {
		if n := count(tbl); n != 0 {
			t.Errorf("business table %s has %d rows on a fresh install", tbl, n)
		}
	}
	for _, tbl := range tables {
		if structuralTables[tbl] {
			continue
		}
		if n := count(`"` + tbl + `"`); n != 0 {
			t.Errorf("table %s has %d rows on a fresh install (a demo seed?)", tbl, n)
		}
	}
	if n := count("schema_migrations WHERE version = '165_fos_blank_install.sql'"); n != 1 {
		t.Errorf("165_fos_blank_install.sql not applied")
	}
}

// TestBlankInstallRemovesDemoSeeds replays the upstream demo seed on a
// database that has the Northstar demo workspace, then 165 twice: the demo
// rows go, and the second run deletes nothing (idempotent).
func TestBlankInstallRemovesDemoSeeds(t *testing.T) {
	pool := fostest.FreshInstall(t, "demo")
	ctx := context.Background()
	owner := fostest.NewUser(t, pool, "northstar")
	if _, err := pool.Exec(ctx, `INSERT INTO workspaces (name, slug, owner_id) VALUES ('Northstar Growth', 'northstar-growth', $1)`, owner.ID); err != nil {
		t.Fatal(err)
	}
	mine := fostest.NewWorkspace(t, pool, owner, "mine")
	if _, err := pool.Exec(ctx, `INSERT INTO rhythm_entries (workspace_id, period, kind, content, owner, position, created_by)
		VALUES ($1, 'daily', 'focus', 'My own focus', 'Me', 1, $2)`, mine, owner.ID); err != nil {
		t.Fatal(err)
	}
	seed := readMigration(t, "163_complete_northstar_demo.sql")
	if _, err := pool.Exec(ctx, seed); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO delivery_templates (workspace_id, key, name, description, is_builtin, phases, deliverables)
		VALUES (NULL, 'growth_systems_audit', 'Growth Systems Audit', 'x', TRUE, '[]', '[]')`); err != nil {
		t.Fatal(err)
	}
	var before int
	_ = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM rhythm_entries) + (SELECT count(*) FROM workspace_agents)`).Scan(&before)
	if before < 8 {
		t.Fatalf("demo seed did not insert (got %d rows)", before)
	}
	blank := readMigration(t, "165_fos_blank_install.sql")
	for i := 0; i < 2; i++ {
		if _, err := pool.Exec(ctx, blank); err != nil {
			t.Fatalf("run %d: %v", i+1, err)
		}
	}
	var demo, kept, tpl int
	_ = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM rhythm_entries r JOIN workspaces w ON w.id = r.workspace_id WHERE w.slug = 'northstar-growth')
		+ (SELECT count(*) FROM workspace_agents a JOIN workspaces w ON w.id = a.workspace_id WHERE w.slug = 'northstar-growth')`).Scan(&demo)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM rhythm_entries WHERE workspace_id = $1`, mine).Scan(&kept)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM delivery_templates`).Scan(&tpl)
	if demo != 0 || tpl != 0 {
		t.Fatalf("demo rows left: %d, templates left: %d", demo, tpl)
	}
	if kept != 1 {
		t.Fatalf("165 removed a user's own row")
	}
}

func readMigration(t *testing.T, name string) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	b, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "database", "migrations", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
