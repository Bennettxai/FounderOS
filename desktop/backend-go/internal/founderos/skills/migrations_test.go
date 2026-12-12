package skills_test

import (
	"context"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// M08-B01: migrations 198 and 199 apply the §6.2 contract (workspace_id
// not null, forced RLS, the workspace policy, a workspace_id-led index,
// explicit fos_app grants: versions are append-only), and the checks hold.
func TestM08Migrations(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	grantsWant := map[string]int{"fos_skills": 4, "fos_skill_versions": 2, "fos_agent_skills": 4, "fos_skill_deps": 4, "fos_skill_runs": 4, "fos_skill_imports": 4}
	for tbl, want := range grantsWant {
		var rls, forced bool
		if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !forced {
			t.Fatalf("%s: rls %v forced %v", tbl, rls, forced)
		}
		var pol int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, tbl).Scan(&pol); err != nil || pol != 1 {
			t.Fatalf("%s: workspace policy %d %v", tbl, pol, err)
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
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.role_table_grants WHERE table_name = $1 AND grantee = 'fos_app' AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')`, tbl).Scan(&grants); err != nil || grants != want {
			t.Fatalf("%s fos_app grants %d, want %d (%v)", tbl, grants, want, err)
		}
	}
	owner := fostest.NewUser(t, pool, "m08mig-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "m08 migrations")
	sha := strings.Repeat("a", 64)
	ins := func(slug, extra string) string {
		return `INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source` + extra + `) VALUES ($1, '` + slug + `', 'n', 'd', 'D', 'G', '` + sha + `', 'api'`
	}
	bad := []string{
		ins("Bad Slug", "") + `)`,
		ins("a--b", "") + `)`,
		ins(strings.Repeat("a", 61), "") + `)`,
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1, 'x1', 'n', 'd', 'D/E', 'G', '` + sha + `', 'api')`,
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1, 'x2', 'n', ' ', 'D', 'G', '` + sha + `', 'api')`,
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1, 'x3', 'n', 'd', 'D', 'G', 'short', 'api')`,
		ins("x4", ", status") + `, 'learning')`,
		ins("x5", ", oe_state") + `, 'failed')`,
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1, 'x6', 'n', 'd', 'D', 'G', '` + sha + `', 'disk')`,
	}
	for _, q := range bad {
		if _, err := pool.Exec(ctx, q, ws); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	if _, err := pool.Exec(ctx, ins("ok-skill", "")+`)`, ws); err != nil {
		t.Fatalf("refused a good row: %v", err)
	}
	if _, err := pool.Exec(ctx, ins("ok-skill", "")+`)`, ws); err == nil {
		t.Fatal("a duplicate slug was accepted")
	}
	if _, err := pool.Exec(ctx, `UPDATE fos_skills SET slug = 'renamed' WHERE workspace_id = $1 AND slug = 'ok-skill'`, ws); err == nil {
		t.Fatal("the slug changed")
	}
	var id string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM fos_skills WHERE workspace_id = $1 AND slug = 'ok-skill'`, ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO fos_skill_deps (workspace_id, skill_id, builds_on_id, source) VALUES ($1, $2, $2, 'manual')`, ws, id); err == nil {
		t.Fatal("a skill built on itself")
	}
	if _, err := pool.Exec(ctx, `INSERT INTO fos_skill_versions (workspace_id, skill_id, sha, body) VALUES ($1, $2, $3, repeat('x', 204801))`, ws, id, sha); err == nil {
		t.Fatal("a body over 200 KB was accepted")
	}
	if _, err := pool.Exec(ctx, `INSERT INTO fos_skill_imports (workspace_id, storage_prefix, status, expires_at) VALUES ($1, 'p', 'committed', now())`, ws); err == nil {
		t.Fatal("a committed import without a result was accepted")
	}
}
