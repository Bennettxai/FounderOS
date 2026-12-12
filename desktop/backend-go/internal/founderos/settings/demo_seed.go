package settings

// The demo workspace's share of the world (W12-12, §3.8 first steps): the
// workspace profile, the six departments in sidebar order, onboarding
// marked done, and the setup steps the business has done by hand (its
// backups, its stored encryption key and its OAuth apps, master §12 CR28), so the workspace opens like a business already
// in use. It writes only Settings' own tables, in the demo workspace's job
// scope.

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// DemoSeed writes the profile, departments, finished onboarding and the
// world's manual setup marks (backups, the stored encryption key, the OAuth
// apps).
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Demo rows are written only into the demo workspace.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	b := w.Business
	var depts []string
	for _, dep := range w.Departments {
		depts = append(depts, dep.Name)
	}
	bp, err := json.Marshal(BusinessProfile{Summary: b.Description, Industry: b.Industry, Offers: b.Offers, Audience: b.Audience,
		ToolsDetected: []string{"Gmail", "Google Drive", "Slack"}, SuggestedDepartments: depts, Confidence: "high"})
	if err != nil {
		return err
	}
	founded := b.Founded
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, _, owner, err := workspaceInfo(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		manual := "manual"
		if err := putProfileRow(ctx, tx, sc.WorkspaceID, profileRow{Tagline: &b.Tagline, Description: &b.Description, Website: &b.Website,
			Timezone: b.Timezone, BusinessProfile: bp, ProfileSource: &manual, ProfileConfirmedAt: &founded}, owner); err != nil {
			return err
		}
		for _, dep := range w.Departments {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_departments (workspace_id, name, slug, position, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT (workspace_id, slug) DO UPDATE SET name = EXCLUDED.name, position = EXCLUDED.position`,
				sc.WorkspaceID, dep.Name, dep.Slug, dep.Position, founded); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_onboarding (workspace_id, step, started_by, started_at, completed_at, checklist_completed_at)
			VALUES ($1, 'done', $2, $3, $3, $3)
			ON CONFLICT (workspace_id) DO UPDATE SET step = 'done', completed_at = EXCLUDED.completed_at, checklist_completed_at = EXCLUDED.checklist_completed_at`,
			sc.WorkspaceID, owner, founded); err != nil {
			return err
		}
		// The world's manual setup: the owner marked each step when they did
		// it (backups running, the encryption key stored, the OAuth apps made).
		marks := []struct {
			step string
			done bool
			at   time.Time
		}{
			{"manual.backup", w.Backups.Running, w.Backups.Since},
			{"manual.recovery", w.Recovery.KeyStored, w.Recovery.Since},
			{"manual.oauth_apps", len(w.OAuthApps.Providers) > 0, w.OAuthApps.Since},
		}
		for _, m := range marks {
			if !m.done {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_setup_checks (workspace_id, step_id, marked_by, marked_at) VALUES ($1, $2, $3, $4)
				ON CONFLICT (workspace_id, step_id) DO UPDATE SET marked_by = EXCLUDED.marked_by, marked_at = EXCLUDED.marked_at`,
				sc.WorkspaceID, m.step, owner, m.at); err != nil {
				return err
			}
		}
		return nil
	})
}
