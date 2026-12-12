package brain_test

import (
	"context"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// M07-B01: migrations 195 to 197 apply the §6.2 contract (workspace_id,
// forced RLS, the workspace policy, a workspace_id-led index), asks get the
// restrictive owner policy, and the checks hold.
func TestM07Migrations(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	for _, tbl := range []string{"fos_oe_snapshots", "fos_brain_ingests", "fos_brain_asks"} {
		var rls, forced bool
		if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !forced {
			t.Fatalf("%s: rls %v forced %v", tbl, rls, forced)
		}
		var policies []string
		rows, err := pool.Query(ctx, `SELECT polname || ':' || CASE WHEN polpermissive THEN 'permissive' ELSE 'restrictive' END FROM pg_policy WHERE polrelid = $1::regclass ORDER BY 1`, tbl)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var p string
			_ = rows.Scan(&p)
			policies = append(policies, p)
		}
		rows.Close()
		got := strings.Join(policies, ",")
		if !strings.Contains(got, "fos_workspace_isolation:permissive") {
			t.Fatalf("%s policies %s", tbl, got)
		}
		if tbl == "fos_brain_asks" && !strings.Contains(got, "fos_brain_asks_private:restrictive") {
			t.Fatalf("asks aren't private: %s", got)
		}
		var led int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE tablename = $1 AND indexdef LIKE '%(workspace_id%'`, tbl).Scan(&led); err != nil || led == 0 {
			t.Fatalf("%s: no workspace_id-led index (%v)", tbl, err)
		}
		var nullable string
		if err := pool.QueryRow(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = 'workspace_id'`, tbl).Scan(&nullable); err != nil || nullable != "NO" {
			t.Fatalf("%s workspace_id nullable %q %v", tbl, nullable, err)
		}
		var grants int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.role_table_grants WHERE table_name = $1 AND grantee = 'fos_app' AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')`, tbl).Scan(&grants); err != nil || grants != 4 {
			t.Fatalf("%s fos_app grants %d %v", tbl, grants, err)
		}
	}
	owner := fostest.NewUser(t, pool, "mig-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "mig")
	bad := []string{
		`INSERT INTO fos_oe_snapshots (workspace_id, oe_status) VALUES ($1, 'down')`,
		`INSERT INTO fos_brain_ingests (workspace_id, kind, title) VALUES ($1, 'video', 'x')`,
		`INSERT INTO fos_brain_ingests (workspace_id, kind, title, status) VALUES ($1, 'text', 'x', 'done')`,
		`INSERT INTO fos_brain_ingests (workspace_id, kind, title, status) VALUES ($1, 'text', 'x', 'failed')`,
		`INSERT INTO fos_brain_ingests (workspace_id, kind, title) VALUES ($1, 'text', repeat('x', 301))`,
		`INSERT INTO fos_brain_asks (workspace_id, user_id, question, status) VALUES ($1, 'u', 'q', 'thinking')`,
		`INSERT INTO fos_brain_asks (workspace_id, user_id, question) VALUES ($1, 'u', repeat('q', 2001))`,
		`INSERT INTO fos_brain_asks (workspace_id, user_id, question, rag_source) VALUES ($1, 'u', 'q', 'web')`,
	}
	for _, q := range bad {
		if _, err := pool.Exec(ctx, q, ws); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	good := []string{
		`INSERT INTO fos_oe_snapshots (workspace_id, oe_status, signals) VALUES ($1, 'degraded', 3)`,
		`INSERT INTO fos_brain_ingests (workspace_id, kind, title, status, error_code, error_message) VALUES ($1, 'url', 'x', 'failed', 'oe_failed', 'real error')`,
		`INSERT INTO fos_brain_asks (workspace_id, user_id, question, status, rag_source) VALUES ($1, 'u', 'q', 'empty', 'empty')`,
	}
	for _, q := range good {
		if _, err := pool.Exec(ctx, q, ws); err != nil {
			t.Errorf("refused %s: %v", q, err)
		}
	}
}
