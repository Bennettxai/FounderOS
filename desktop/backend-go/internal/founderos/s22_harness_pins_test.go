package founderos_test

// S-H-07's Go half (S §3 H5, Q-S-1, migration 351): a harness binary is
// pinned by place, per workspace, machine and preset. A pin on Mac A isn't
// visible or usable for Mac B (the launch there asks again), a new
// confirmation replaces the old one, a pin can only name this workspace's
// own_machine row and preset, and another workspace sees none of it.
//
//	go test ./internal/founderos -run TestHarnessPinScopedToMachine

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestHarnessPinScopedToMachine(t *testing.T) {
	owner := fostest.DB(t)
	app := fostest.AppFor(t, owner)
	ctx := context.Background()

	type world struct {
		ws            uuid.UUID
		user          fostest.User
		macA, macB    uuid.UUID
		cloud, preset uuid.UUID
		sc            context.Context
	}
	mk := func(name string) world {
		var w world
		w.user = fostest.NewUser(t, owner, "s22-pins-"+name)
		w.ws = fostest.NewWorkspace(t, owner, w.user, "s22 pins "+name)
		for _, x := range []struct {
			id         *uuid.UUID
			kind, name string
		}{{&w.macA, "own_machine", "Mac A"}, {&w.macB, "own_machine", "Mac B"}, {&w.cloud, "miosa_computer", "Cloud"}} {
			var prov any
			if x.kind != "own_machine" {
				prov = "fake-" + uuid.NewString()
			}
			if err := owner.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, status, provider_id) VALUES ($1, $2, $3, 'running', $4) RETURNING id`,
				w.ws, x.kind, x.name, prov).Scan(x.id); err != nil {
				t.Fatal(err)
			}
		}
		if err := owner.QueryRow(ctx, `INSERT INTO fos_term_presets (id, workspace_id, source, label, command, created_by)
			VALUES (gen_random_uuid(), $1, 'manual', 'Claude Code', 'claude', 'seed') RETURNING id`, w.ws).Scan(&w.preset); err != nil {
			t.Fatal(err)
		}
		w.sc = platform.WithScope(ctx, platform.Scope{WorkspaceID: w.ws, Actor: platform.ActorUser, UserID: w.user.ID, Role: platform.RoleOwner})
		return w
	}
	a, b := mk("a"), mk("b")
	in := func(w world, fn func(ctx context.Context, tx pgx.Tx) error) error {
		return platform.WithWorkspaceTx(w.sc, app, fn)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	decide := func(w world, mac, preset uuid.UUID, real string) security.PinDecision {
		t.Helper()
		var d security.PinDecision
		must(in(w, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			d, err = security.DecidePin(ctx, tx, mac, preset, real)
			return err
		}))
		return d
	}
	confirm := func(w world, mac, preset uuid.UUID, real, sha string) error {
		return in(w, func(ctx context.Context, tx pgx.Tx) error {
			return security.ConfirmHarnessPin(ctx, tx, mac, preset, real, sha, w.user.ID)
		})
	}
	sha := strings.Repeat("0f", 32)
	brew := "/opt/homebrew/bin/claude"

	// Nothing pinned yet: every machine asks.
	if d := decide(a, a.macA, a.preset, brew); d != security.PinNeedsConfirm {
		t.Fatalf("unpinned: %s", d)
	}
	must(confirm(a, a.macA, a.preset, brew, sha))
	if d := decide(a, a.macA, a.preset, brew); d != security.PinMatches {
		t.Fatalf("pinned on Mac A: %s", d)
	}
	// Mac B in the same workspace knows nothing of Mac A's pin.
	if d := decide(a, a.macB, a.preset, brew); d != security.PinNeedsConfirm {
		t.Fatalf("Mac A's pin used on Mac B: %s", d)
	}
	must(in(a, func(ctx context.Context, tx pgx.Tx) error {
		if _, ok, err := security.LookupHarnessPin(ctx, tx, a.macB, a.preset); ok || err != nil {
			t.Fatalf("Mac B sees a pin (%v, %v)", ok, err)
		}
		return nil
	}))
	// A changed realpath on Mac A asks again; confirming replaces the pin.
	moved := "/usr/local/bin/claude"
	if d := decide(a, a.macA, a.preset, moved); d != security.PinNeedsConfirm {
		t.Fatalf("changed realpath: %s", d)
	}
	must(confirm(a, a.macA, a.preset, moved, ""))
	if d := decide(a, a.macA, a.preset, moved); d != security.PinMatches {
		t.Fatalf("re-confirmed: %s", d)
	}
	if d := decide(a, a.macA, a.preset, brew); d != security.PinNeedsConfirm {
		t.Fatalf("the old realpath still matches: %s", d)
	}
	must(confirm(a, a.macB, a.preset, brew, sha))
	var rows, onA int
	must(owner.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE machine_id = $2) FROM fos_harness_pins WHERE workspace_id = $1`, a.ws, a.macA).Scan(&rows, &onA))
	if rows != 2 || onA != 1 {
		t.Fatalf("workspace A has %d pins, %d on Mac A: want one per (machine, preset)", rows, onA)
	}
	// The unique key holds below Go too.
	if _, err := owner.Exec(ctx, `INSERT INTO fos_harness_pins (workspace_id, machine_id, preset_id, realpath, confirmed_by) VALUES ($1, $2, $3, '/x/claude', 'raw')`,
		a.ws, a.macA, a.preset); err == nil {
		t.Fatal("a second pin for the same place was accepted")
	}

	// A pin names only this workspace's own_machine row and preset.
	for name, err := range map[string]error{
		"a cloud computer":         confirm(a, a.cloud, a.preset, brew, ""),
		"B's Mac from A":           confirm(a, b.macA, a.preset, brew, ""),
		"B's preset from A":        confirm(a, a.macA, b.preset, brew, ""),
		"a relative realpath":      confirm(a, a.macA, a.preset, "claude", ""),
		"a realpath with newlines": confirm(a, a.macA, a.preset, "/bin/claude\n-p x", ""),
		"a short sha256":           confirm(a, a.macA, a.preset, brew, "abc"),
	} {
		if err == nil {
			t.Errorf("%s: pinned", name)
		}
	}

	// Workspace B sees none of A's pins, by id or by count, even naming A's ids.
	must(in(b, func(ctx context.Context, tx pgx.Tx) error {
		if _, ok, err := security.LookupHarnessPin(ctx, tx, a.macA, a.preset); ok || err != nil {
			t.Fatalf("B sees A's pin (%v, %v)", ok, err)
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_harness_pins`).Scan(&n); err != nil || n != 0 {
			t.Fatalf("B sees %d pins (%v)", n, err)
		}
		return nil
	}))
	if d := decide(b, b.macA, b.preset, brew); d != security.PinNeedsConfirm {
		t.Fatalf("B's own Mac without a pin: %s", d)
	}
	// fos_app with no workspace set sees nothing.
	var none int
	if err := app.QueryRow(ctx, `SELECT count(*) FROM fos_harness_pins`).Scan(&none); err != nil || none != 0 {
		t.Fatalf("fos_app with no workspace sees %d pins (%v)", none, err)
	}
	// No guest role reads pins (S §9: no grant to fos_share).
	var shareRole bool
	must(owner.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_share')`).Scan(&shareRole))
	if shareRole {
		var can bool
		must(owner.QueryRow(ctx, `SELECT has_table_privilege('fos_share', 'fos_harness_pins', 'SELECT')`).Scan(&can))
		if can {
			t.Fatal("fos_share can read fos_harness_pins")
		}
	}
	// Deleting the machine takes its pins with it.
	if _, err := owner.Exec(ctx, `DELETE FROM fos_computers WHERE id = $1`, a.macB); err != nil {
		t.Fatal(err)
	}
	must(owner.QueryRow(ctx, `SELECT count(*) FROM fos_harness_pins WHERE workspace_id = $1`, a.ws).Scan(&rows))
	if rows != 1 {
		t.Fatalf("after Mac B went, workspace A has %d pins", rows)
	}
}
