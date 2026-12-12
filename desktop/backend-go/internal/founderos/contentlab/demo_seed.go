package contentlab

// The demo workspace's Content Lab (W12-16). In a demo scope the cintel
// client is the Go fake, made a cintel.DemoFake here and loaded with the
// world: the fork's own views projected onto Pinecrest, and the owned and
// tracked accounts as sources. The Go module's own rows are a year of sync
// history and the health it last read, all with the world's dates. Nothing
// here reaches the fork, Apify or a model.

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// DemoSeed writes the world's Content Lab into the demo workspace in ctx.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "The Content Lab world is written only into the demo workspace.")
	}
	if err := DemoSeedFakes(ctx, d, w); err != nil {
		return err
	}
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		health, _ := json.Marshal(map[string]any{"state": "live", "version": "2.1.0", "capabilities": map[string]string{"apify": "live", "gemini": "live", "stt": "live"}})
		last := w.AsOf.Add(7*time.Hour + 52*time.Minute)
		if _, err := tx.Exec(ctx, `INSERT INTO fos_lab_sync (workspace_id, usage_cursor, last_pull_at, last_health, health_at)
			VALUES ($1, $2, $3, $4, $3) ON CONFLICT (workspace_id) DO UPDATE SET usage_cursor = EXCLUDED.usage_cursor,
			last_pull_at = EXCLUDED.last_pull_at, last_health = EXCLUDED.last_health, health_at = EXCLUDED.health_at`,
			sc.WorkspaceID, len(w.Posts)*3, last, health); err != nil {
			return err
		}
		// A year of finished runs: the daily sync and the weekly creator scan,
		// at their scheduled hours, with what they cost.
		for day := 364; day >= 0; day-- {
			at := w.AsOf.AddDate(0, 0, -day).Add(6 * time.Hour)
			if err := insertDemoRun(ctx, tx, sc, "apify.sync", "sync", at, 4+day%5, map[string]any{"posts": 12 + day%9}); err != nil {
				return err
			}
			if day%7 == 3 {
				if err := insertDemoRun(ctx, tx, sc, "apify.sync", "radar", at.Add(30*time.Minute), 11+day%6, map[string]any{"creators": len(w.Creators)}); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func insertDemoRun(ctx context.Context, tx pgx.Tx, sc platform.Scope, line, kind string, at time.Time, cents int, progress map[string]any) error {
	p, _ := json.Marshal(progress)
	_, err := tx.Exec(ctx, `INSERT INTO fos_lab_runs (workspace_id, line, kind, scheduled, estimate_cents, settled_cents, state,
		requested_by_kind, requested_by_id, progress, started_at, finished_at)
		VALUES ($1, $2, $3, true, $4, $5, 'done', 'system', 'fos-lab-scheduler', $6, $7, $8)`,
		sc.WorkspaceID, line, kind, cents+2, cents, p, at, at.Add(time.Duration(90+cents*7)*time.Second))
	return err
}

// DemoSeedFakes loads the world into the Content Lab fake for the demo
// workspace in ctx. It is in memory, so the boot runs it again.
func DemoSeedFakes(ctx context.Context, d *platform.Deps, w *world.World) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "The Content Lab world is loaded only for the demo workspace.")
	}
	df, err := cintel.InstallDemoFake(d)
	if err != nil {
		return err
	}
	if err := df.LoadWorld(sc.WorkspaceID, w); err != nil {
		return fmt.Errorf("content lab world: %w", err)
	}
	return nil
}

// DemoAdvance records the day's sync for the demo workspace.
func DemoAdvance(ctx context.Context, d *platform.Deps, w *world.World, day time.Time) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Only the demo workspace advances.")
	}
	at := day.Truncate(24 * time.Hour).Add(6 * time.Hour)
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_lab_runs WHERE kind = 'sync' AND started_at = $1`, at).Scan(&n); err != nil || n > 0 {
			return err
		}
		if err := insertDemoRun(ctx, tx, sc, "apify.sync", "sync", at, 4+day.YearDay()%5, map[string]any{"posts": 12 + day.YearDay()%9}); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE fos_lab_sync SET last_pull_at = $1, health_at = $1`, at.Add(2*time.Minute))
		return err
	})
}

// DemoTeardown forgets the demo workspace's fake state (teardown step).
func DemoTeardown(_ context.Context, d *platform.Deps, demo uuid.UUID) error {
	if df, ok := d.Clients.FakeOf("cintel").(*cintel.DemoFake); ok {
		df.Drop(demo)
	}
	return nil
}
