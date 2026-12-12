// Package terminals is the server side of T, Terminals
// (spec/v3/workstreams/T-terminals.md): terminal projects tied to this Mac's
// own_machine row, worktree, session and local workspaces, sessions (local
// in the PTY daemon, cloud on M06's exec stream), pane layouts, agent
// presets as data, config-script approvals, the K10 import commit, the
// terminal.status event, the cloud view mirror and, in the local build, the
// HarnessBridge transport to Electron main (CR68).
//
// Rules this package holds:
//   - machine-local data (repo paths, worktree paths) goes only to an
//     operator request from the same machine (X-FOS-Machine-ID matching the
//     row); everyone else gets null (SPEC §6);
//   - no row stores terminal output, input, env values or tokens;
//   - terminal.status goes to members only and is never projected to a guest;
//   - terminal_local is never shareable (K2).
package terminals

import (
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Module is the route module name.
const Module = "terminals"

// MachineHeader names this Mac's own_machine row on a request from Electron
// main, beside the operator header (§3.7, Q-T-8). Paths are served only to
// an operator request whose machine matches the row.
const MachineHeader = "X-FOS-Machine-ID"

// Service is T's server state on one Deps.
type Service struct {
	d *platform.Deps

	// Now is the clock (tests move it).
	Now func() time.Time

	mirror *mirrorHub
	bridge *Bridge
}

type svcKey struct{}

var regMu sync.Mutex

// From returns the terminals service on d, creating it on first use.
func From(d *platform.Deps) *Service {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, Now: time.Now, mirror: newMirrorHub()}
	s.bridge = newBridge(s)
	d.Provide(svcKey{}, s)
	return s
}

// Attach wires the service on d (founderos.Build): the exec stream's tee
// for the cloud view mirror (T-40).
func Attach(d *platform.Deps) *Service {
	s := From(d)
	installExecTee(s)
	return s
}
