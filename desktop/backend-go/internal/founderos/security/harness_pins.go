package security

// Harness binaries pinned by place (S §3 H5, Q-S-1, migration 351; item
// S-H-07's Go half). Electron's binary-resolve.ts resolves the realpath on
// the Mac; Go keeps what the owner confirmed, per workspace, machine and
// preset. A pin on one Mac says nothing about another: a lookup for another
// machine finds nothing and the launch asks (needs_confirm). The sha256 is
// stored for forensics and never compared.
//
// Each function runs inside the caller's workspace transaction
// (platform.WithWorkspaceTx), so RLS scopes it to that workspace.

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// PinDecision is what a launch does with a resolved realpath.
type PinDecision string

const (
	PinMatches      PinDecision = "ok"            // the confirmed realpath
	PinNeedsConfirm PinDecision = "needs_confirm" // no pin on this machine, or a changed realpath
)

// HarnessPin is one confirmed binary.
type HarnessPin struct {
	Realpath string
	SHA256   string // "" when none was recorded
}

// LookupHarnessPin returns the pin for (machine, preset) in the transaction's
// workspace, if any.
func LookupHarnessPin(ctx context.Context, tx pgx.Tx, machine, preset uuid.UUID) (HarnessPin, bool, error) {
	var p HarnessPin
	var sha *string
	err := tx.QueryRow(ctx, `SELECT realpath, sha256 FROM fos_harness_pins
		WHERE workspace_id = current_setting('app.workspace_id')::uuid AND machine_id = $1 AND preset_id = $2`, machine, preset).Scan(&p.Realpath, &sha)
	if errors.Is(err, pgx.ErrNoRows) {
		return HarnessPin{}, false, nil
	}
	if err != nil {
		return HarnessPin{}, false, err
	}
	if sha != nil {
		p.SHA256 = *sha
	}
	return p, true, nil
}

// DecidePin compares a resolved realpath with this machine's pin.
func DecidePin(ctx context.Context, tx pgx.Tx, machine, preset uuid.UUID, realpath string) (PinDecision, error) {
	p, ok, err := LookupHarnessPin(ctx, tx, machine, preset)
	if err != nil {
		return "", err
	}
	if !ok || p.Realpath != realpath {
		return PinNeedsConfirm, nil
	}
	return PinMatches, nil
}

// ConfirmHarnessPin records the owner's confirmation: one row per
// (workspace, machine, preset), replaced on a new confirmation. The machine
// must be this workspace's own_machine row and the preset this workspace's
// (migration 351's trigger refuses anything else). The caller writes the
// harness.pin_confirmed event.
func ConfirmHarnessPin(ctx context.Context, tx pgx.Tx, machine, preset uuid.UUID, realpath, sha256, by string) error {
	var sha any
	if sha256 != "" {
		sha = sha256
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_harness_pins (workspace_id, machine_id, preset_id, realpath, sha256, confirmed_by)
		VALUES (current_setting('app.workspace_id')::uuid, $1, $2, $3, $4, $5)
		ON CONFLICT (workspace_id, machine_id, preset_id) DO UPDATE SET
			realpath = EXCLUDED.realpath, sha256 = EXCLUDED.sha256,
			confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now()`,
		machine, preset, realpath, sha, by)
	return err
}
