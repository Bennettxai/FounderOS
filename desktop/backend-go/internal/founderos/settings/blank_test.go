package settings_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

var settingsTables = []string{"fos_workspace_profile", "fos_model_settings", "fos_invites", "fos_setup_checks", "fos_onboarding"}

// TestFreshInstallSettingsBlank: a fresh install has the five Settings tables,
// RLS forced on each, and no profile, department, invite, mark or onboarding
// row.
func TestFreshInstallSettingsBlank(t *testing.T) {
	pool := fostest.FreshInstall(t, "settings_blank")
	ctx := context.Background()
	for _, tbl := range append(settingsTables, "fos_departments") {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+tbl).Scan(&n); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if n != 0 {
			t.Errorf("%s has %d rows on a fresh install", tbl, n)
		}
	}
	for _, tbl := range settingsTables {
		var rls, forced bool
		if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil || !rls || !forced {
			t.Errorf("%s: rls=%v forced=%v err=%v", tbl, rls, forced, err)
		}
	}
	// The SECURITY DEFINER helpers are for fos_app only, never PUBLIC.
	var public int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM pg_proc p
		WHERE p.proname LIKE 'fos\_%' AND p.prosecdef AND has_function_privilege('public', p.oid, 'EXECUTE')`).Scan(&public); err != nil {
		t.Fatal(err)
	}
	if public != 0 {
		t.Fatalf("%d SECURITY DEFINER functions are executable by PUBLIC", public)
	}
	// As fos_app with no workspace, every scoped helper refuses.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL ROLE fos_app`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `SELECT fos_ws_delete()`); err == nil {
		t.Fatal("fos_ws_delete ran without a workspace scope")
	}
}
