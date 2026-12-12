package modules

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// MaxPins is how many modules a member pins to the rail (Q-P-6).
const MaxPins = 6

// Pin is one pinned module and its place under Apps in the rail.
type Pin struct {
	Module   string `json:"module"`
	Position int    `json:"position"`
}

// State is GET /apps/state: the landing and the caller's visible pins.
type State struct {
	Landing string `json:"landing"`
	Pins    []Pin  `json:"pins"`
}

// storedPins reads the caller's pins (fos_app_pins, migration 345) in
// position order. Rows are scoped by RLS to the workspace and filtered by
// the session user here, so a member never reads another member's pins.
func storedPins(ctx context.Context, d *platform.Deps) ([]string, error) {
	s, ok := platform.ScopeFrom(ctx)
	if !ok || s.UserID == "" {
		return nil, platform.ErrNoScope
	}
	var out []string
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT module FROM fos_app_pins WHERE workspace_id = $1 AND user_id = $2 ORDER BY position`, s.WorkspaceID, s.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m string
			if err := rows.Scan(&m); err != nil {
				return err
			}
			out = append(out, m)
		}
		return rows.Err()
	})
	return out, err
}

// Pins returns the caller's pins the drawer and rail show: pins to modules
// switched off (or no longer in the registry) are hidden, not deleted (§12),
// and positions are renumbered from 0 in order.
func Pins(ctx context.Context, d *platform.Deps, r *Registry) ([]Pin, error) {
	stored, err := storedPins(ctx, d)
	if err != nil {
		return nil, err
	}
	vis, err := visibleIDs(ctx, d, r)
	if err != nil {
		return nil, err
	}
	out := []Pin{}
	for _, m := range stored {
		if vis[m] {
			out = append(out, Pin{Module: m, Position: len(out)})
		}
	}
	return out, nil
}

// SetPins replaces the caller's visible pins with modules, in order (PUT
// /apps/pins). At most 6, no repeats, each a module the workspace shows;
// anything else is invalid. Pins hidden because their module is switched
// off are kept after the new list while slots remain, so switching a module
// back on brings its pin back.
func SetPins(ctx context.Context, d *platform.Deps, r *Registry, modules []string) ([]Pin, error) {
	if len(modules) > MaxPins {
		return nil, platform.BadRequest("invalid", fmt.Sprintf("At most %d apps can be pinned.", MaxPins))
	}
	vis, err := visibleIDs(ctx, d, r)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, m := range modules {
		if _, known := r.Get(m); !known || !vis[m] {
			return nil, platform.BadRequest("invalid", fmt.Sprintf("No app called %q to pin.", m))
		}
		if seen[m] {
			return nil, platform.BadRequest("invalid", fmt.Sprintf("%q is listed twice.", m))
		}
		seen[m] = true
	}
	stored, err := storedPins(ctx, d)
	if err != nil {
		return nil, err
	}
	next := append([]string(nil), modules...)
	for _, m := range stored {
		if !vis[m] && !seen[m] && len(next) < MaxPins {
			if _, known := r.Get(m); known {
				next = append(next, m)
				seen[m] = true
			}
		}
	}
	s, _ := platform.ScopeFrom(ctx)
	err = d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM fos_app_pins WHERE workspace_id = $1 AND user_id = $2`, s.WorkspaceID, s.UserID); err != nil {
			return err
		}
		for i, m := range next {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_app_pins (workspace_id, user_id, module, position) VALUES ($1, $2, $3, $4)`, s.WorkspaceID, s.UserID, m, i); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return Pins(ctx, d, r)
}
