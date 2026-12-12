package platform

// What a demo workspace's fakes have changed (W12 §3.6, migration 267):
// computers started, deals moved, posts published, services connected.
// Rows live in fos_demo_fake_state under the demo workspace's RLS; the
// table's trigger refuses any row for a workspace that isn't demo, so a real
// workspace can never hold one. Install-wide test fakes (FOS_FAKES) keep
// their in-memory store and never come here.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ErrNotDemo is a fake-state call from a scope that isn't a demo workspace.
var ErrNotDemo = errors.New("founderos: fake state is kept only for a demo workspace")

// DemoStatePut stores v (JSON) under fake and key for ctx's demo workspace.
func (d *Deps) DemoStatePut(ctx context.Context, fake, key string, v any) error {
	if !d.InDemo(ctx) {
		return ErrNotDemo
	}
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("fake state %s/%s: %w", fake, key, err)
	}
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		s, _ := ScopeFrom(ctx)
		_, err := tx.Exec(ctx, `INSERT INTO fos_demo_fake_state (workspace_id, fake, key, value) VALUES ($1, $2, $3, $4)
			ON CONFLICT (workspace_id, fake, key) DO UPDATE SET value = EXCLUDED.value`, s.WorkspaceID, fake, key, b)
		return err
	})
}

// DemoStateGet reads fake and key into v; false when there is no row.
func (d *Deps) DemoStateGet(ctx context.Context, fake, key string, v any) (bool, error) {
	if !d.InDemo(ctx) {
		return false, ErrNotDemo
	}
	var b []byte
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT value FROM fos_demo_fake_state WHERE fake = $1 AND key = $2`, fake, key).Scan(&b)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, json.Unmarshal(b, v)
}

// DemoStateList returns every key of fake, with its raw value.
func (d *Deps) DemoStateList(ctx context.Context, fake string) (map[string]json.RawMessage, error) {
	if !d.InDemo(ctx) {
		return nil, ErrNotDemo
	}
	out := map[string]json.RawMessage{}
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT key, value FROM fos_demo_fake_state WHERE fake = $1 ORDER BY key`, fake)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var v []byte
			if err := rows.Scan(&k, &v); err != nil {
				return err
			}
			out[k] = v
		}
		return rows.Err()
	})
	return out, err
}

// DemoStateDrop removes every fake-state row of ctx's demo workspace
// (teardown step 2).
func (d *Deps) DemoStateDrop(ctx context.Context) (int64, error) {
	if !d.InDemo(ctx) {
		return 0, ErrNotDemo
	}
	var n int64
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		t, err := tx.Exec(ctx, `DELETE FROM fos_demo_fake_state`)
		n = t.RowsAffected()
		return err
	})
	return n, err
}
