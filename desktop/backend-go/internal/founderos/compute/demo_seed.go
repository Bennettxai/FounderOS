package compute

// The demo workspace's Compute (W12 §3.7, W12-08): the world's two cloud
// computers, one sandbox and one "own Mac", as registry rows. The cloud
// machines exist on the MIOSA fake under fixed ids tagged with the demo
// workspace (a demo scope's MIOSA client is always the fake), so the poll
// and every action find them; the Mac has no provider and no worker token,
// and a machine token for a demo workspace never authenticates anyway
// (platform.RequireWorker). Nothing here starts a machine.

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoRefuse(ctx context.Context, d *platform.Deps) error {
	if _, ok := platform.ScopeFrom(ctx); !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "This is written only into the demo workspace.")
	}
	return nil
}

func demoFake(d *platform.Deps) *miosa.Fake {
	if sc := miosa.ScopedFrom(d); sc != nil {
		return sc.TheFake()
	}
	return nil
}

// demoRaw is the provider status a world status shows on the fake, and the
// registry status it maps to.
func demoRaw(c world.Computer) (kind Kind, raw string, st Status) {
	switch c.Kind {
	case "sandbox":
		kind = KindSandbox
		raw = map[string]string{"running": "running", "paused": "paused", "stopped": "stopped"}[c.Status]
	case "own_machine":
		return KindMac, "", Status(c.Status)
	default:
		kind = KindComputer
		raw = map[string]string{"running": "active", "paused": "paused", "stopped": "stopped"}[c.Status]
	}
	if raw == "" {
		raw = "stopped"
	}
	return kind, raw, MapProvider(kind, raw)
}

func demoFakeKind(k Kind) string {
	if k == KindSandbox {
		return "sandbox"
	}
	return "computer"
}

// DemoSeedFakes puts the demo workspace's cloud machines on the MIOSA fake,
// with each one's current registry status (the world's before the seed):
// in memory, safe at every boot.
func DemoSeedFakes(ctx context.Context, d *platform.Deps, w *world.World) error {
	if err := demoRefuse(ctx, d); err != nil {
		return err
	}
	f := demoFake(d)
	if f == nil {
		return errors.New("compute: no MIOSA fake")
	}
	sc, _ := platform.ScopeFrom(ctx)
	current := map[string]string{} // provider id -> registry status
	if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT provider_id, status FROM fos_computers WHERE provider_id IS NOT NULL AND deleted_at IS NULL`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, st string
			if err := rows.Scan(&id, &st); err != nil {
				return err
			}
			current[id] = st
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	for _, c := range w.Computers {
		kind, raw, _ := demoRaw(c)
		if kind == KindMac {
			continue
		}
		id := miosa.DemoID(demoFakeKind(kind), sc.WorkspaceID, c.Key)
		if st, ok := current[id]; ok {
			raw = demoRawFor(kind, Status(st))
		}
		f.DemoPut(demoFakeKind(kind), sc.WorkspaceID, c.Key, c.Name, c.Size, raw, w.AsOf.AddDate(-1, -2, 0))
	}
	for _, s := range w.Sessions {
		var comp world.Computer
		for _, c := range w.Computers {
			if c.Key == s.Computer {
				comp = c
			}
		}
		kind, _, _ := demoRaw(comp)
		if kind == KindMac {
			continue
		}
		start, end := s.Started.UTC().Format(time.RFC3339), s.Started.Add(s.Duration).UTC().Format(time.RFC3339)
		cr := s.Credits
		f.AddSession(miosa.UsageSession{ID: fmt.Sprintf("ses_%s_%d", miosa.DemoID(demoFakeKind(kind), sc.WorkspaceID, comp.Key), s.Started.Unix()),
			ComputerID: miosa.DemoID(demoFakeKind(kind), sc.WorkspaceID, comp.Key), StartedAt: &start, EndedAt: &end, CreditsUsed: &cr})
	}
	return nil
}

// rawFor is the provider status a registry status came from.
func demoRawFor(kind Kind, st Status) string {
	switch st {
	case StatusRunning:
		if kind == KindSandbox {
			return "running"
		}
		return "active"
	case StatusAsleep:
		return "paused"
	case StatusMaking:
		return "provisioning"
	case StatusStarting:
		return "starting"
	case StatusStopping:
		return "stopping"
	}
	return "stopped"
}

// DemoSeed writes the world's machines into the registry, each with a few
// months of status history, after putting the cloud ones on the fake.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if err := demoRefuse(ctx, d); err != nil {
		return err
	}
	if err := DemoSeedFakes(ctx, d, w); err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for i, c := range w.Computers {
			kind, raw, st := demoRaw(c)
			created := w.AsOf.AddDate(0, -14+i, -3*i)
			role := RoleGeneral
			if c.Role == "studio_worker" {
				role = RoleStudioWorker
			}
			var providerID, providerStatus, size, platformName, hostname *string
			var cost *float64
			caps := []string{}
			lastSeen := (*time.Time)(nil)
			if kind == KindMac {
				p, h := "macos", "Studio-Mac.local"
				platformName, hostname = &p, &h
				t := d.Now().UTC()
				lastSeen = &t
			} else {
				id := miosa.DemoID(demoFakeKind(kind), sc.WorkspaceID, c.Key)
				providerID, providerStatus = &id, &raw
				sz := c.Size
				size = &sz
				v := float64(c.CentsPerHour)
				cost = &v
			}
			if role == RoleStudioWorker {
				caps = []string{"edit", "render", "post"}
			}
			assignedKind, assignedID := AssignNone, (*string)(nil)
			if c.Agent != "" {
				var id string
				err := tx.QueryRow(ctx, `SELECT id::text FROM fos_agents WHERE slug = $1`, c.Agent).Scan(&id)
				switch {
				case err == nil:
					assignedKind, assignedID = AssignAgent, &id
				case !errors.Is(err, pgx.ErrNoRows):
					return err
				}
			} else if role == RoleStudioWorker {
				assignedKind = AssignStudio
			}
			var compID string
			if err := tx.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, role, name, provider_id, provider_name, size, status,
					provider_status, status_at, assigned_kind, assigned_id, cost_cents_per_hour, rate_source, rate_at, last_seen_at,
					caps, platform, hostname, created_by_kind, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, $12, $13, CASE WHEN $13::numeric IS NULL THEN NULL ELSE 'pricing' END,
					CASE WHEN $13::numeric IS NULL THEN NULL ELSE $10::timestamptz END, $14, $15, $16, $17, 'system', 'demo.generate', $18, $10::timestamptz)
				RETURNING id::text`,
				sc.WorkspaceID, string(kind), string(role), c.Name, providerID, providerID, size, string(st), providerStatus,
				w.AsOf.Add(-time.Duration(2+i*5)*time.Hour), string(assignedKind), assignedID, cost, lastSeen, caps,
				platformName, hostname, created).Scan(&compID); err != nil {
				return fmt.Errorf("computer %s: %w", c.Key, err)
			}
			// History: a run of starts and stops over the last 80 days, ending
			// on today's status.
			prev := (*string)(nil)
			for k := 0; k < 8; k++ {
				at := w.AsOf.AddDate(0, 0, -80+k*10).Add(time.Duration(9+i) * time.Hour)
				to := string(StatusRunning)
				if k%2 == 1 {
					to = string(StatusStopped)
					if kind == KindSandbox {
						to = string(StatusAsleep)
					}
				}
				if k == 7 {
					to = string(st)
				}
				src := "poll"
				if kind == KindMac {
					src = "heartbeat"
				}
				if _, err := tx.Exec(ctx, `INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, from_status, to_status, source)
					VALUES ($1, $2, $3, $4, $5, $6)`, sc.WorkspaceID, compID, at, prev, to, src); err != nil {
					return err
				}
				t := to
				prev = &t
			}
		}
		return nil
	})
}

// DemoAdvance keeps the demo workspace's own Mac seen today.
func DemoAdvance(ctx context.Context, d *platform.Deps, w *world.World, day time.Time) error {
	if err := demoRefuse(ctx, d); err != nil {
		return err
	}
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_computers SET last_seen_at = greatest(coalesce(last_seen_at, $1), $1) WHERE kind = 'own_machine' AND deleted_at IS NULL`, d.Now().UTC())
		return err
	})
}
