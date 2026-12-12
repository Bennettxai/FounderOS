package importglados_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// TestImportSchema (W09-33): migration 245's tables, keyed for idempotent
// re-runs, with forced RLS and the workspace policy.
func TestImportSchema(t *testing.T) {
	pool := fostest.DB(t)
	q := func(sql string, args ...any) string {
		var v *string
		if err := pool.QueryRow(context.Background(), sql, args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		if v == nil {
			return ""
		}
		return *v
	}
	cols := map[string][]string{
		"fos_import_runs":  {"id", "workspace_id", "source", "source_sha256", "mode", "options", "counts", "report", "actor", "started_at", "finished_at"},
		"fos_import_items": {"workspace_id", "source", "entity", "source_id", "target_table", "target_id", "source_sha", "target_sha", "run_id", "imported_at", "meta"},
	}
	for table, cs := range cols {
		for _, c := range cs {
			if q(`SELECT count(*)::text FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, table, c) != "1" {
				t.Errorf("%s.%s missing", table, c)
			}
		}
		if q(`SELECT relforcerowsecurity::text FROM pg_class WHERE relname = $1`, table) != "true" {
			t.Errorf("%s: RLS isn't forced", table)
		}
		if q(`SELECT count(*)::text FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, table) != "1" {
			t.Errorf("%s: no workspace policy", table)
		}
	}
	if pk := q(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'fos_import_items'::regclass AND contype = 'p'`); pk != "PRIMARY KEY (workspace_id, source, entity, source_id)" {
		t.Errorf("items key %s", pk)
	}
	for _, bad := range []string{
		`INSERT INTO fos_import_runs (workspace_id, source, source_sha256, mode, actor) VALUES (gen_random_uuid(), 'notion', repeat('0', 64), 'dry', 'x')`,
		`INSERT INTO fos_import_runs (workspace_id, source, source_sha256, mode, actor) VALUES (gen_random_uuid(), 'glados', 'short', 'dry', 'x')`,
		`INSERT INTO fos_import_runs (workspace_id, source, source_sha256, mode, actor) VALUES (gen_random_uuid(), 'glados', repeat('0', 64), 'maybe', 'x')`,
	} {
		if _, err := pool.Exec(context.Background(), bad); err == nil {
			t.Errorf("accepted: %s", bad)
		}
	}
}
