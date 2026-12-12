// Package canvas is the server side of C, Canvas and Work
// (spec/v3/workstreams/C-canvas.md): the store for spaces, layouts,
// viewports, notes and boards; the REST routes under /api/v1/fos/canvas;
// the K2 kinds registry copy; free-slot placement (PlaceNew); the embed
// check; the widget catalog and the table sources; and the live-window
// budgets (FOS_CANVAS_BUDGETS).
//
// One rule above the rest (SPEC CR40): this package never writes a row of
// fos_canvas_windows or fos_canvas_groups, nor a space's name or settings.
// Every such change is an op batch handed to M's canvassync.Commit through
// the Committer below, which validates it, takes the next seq and writes the
// rows and the journal in one transaction. M-06's static scan holds the rule.
package canvas

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Module is the route module name (not switchable: Work is the landing).
const Module = "canvas"

// MaxWindows is K1 limits.max_windows (CR52): closed windows count, deleted
// ones don't.
const MaxWindows = 250

// Caps the service enforces (C §3.9, §3.11, §6).
const (
	MaxLayouts       = 50
	MaxNoteBlocks    = 2000
	MaxBoardItems    = 2000
	MaxStrokePoints  = 2000
	TrashDays        = 30
	JournalPageLimit = 1000
)

// Actor is a K1 ActorRef: who sends an op batch.
type Actor struct {
	Kind string `json:"kind"` // member, guest, agent, system
	ID   string `json:"id"`
}

// Batch is a K3 op frame without t: {op_id, base_seq, ops[<=100]}.
type Batch struct {
	OpID    uuid.UUID         `json:"op_id"`
	BaseSeq int64             `json:"base_seq"`
	Ops     []json.RawMessage `json:"ops"`
}

// Committer is M's canvassync.Commit (SPEC CR40, M §3.1): validate, take the
// next seq, write the rows and the journal in one transaction, idempotent on
// op_id. It returns the committed seq, or an error that CommitErrorOf maps
// to K3's reject shape.
type Committer func(ctx context.Context, space uuid.UUID, actor Actor, b Batch) (int64, error)

// CommitError is a K3 reject: code is one of forbidden, invalid, not_found,
// conflict (CONTRACTS Errors), with an optional machine-readable reason.
type CommitError struct {
	Code    string
	Reason  string
	Message string
}

func (e *CommitError) Error() string {
	if e.Reason != "" {
		return e.Code + " (" + e.Reason + "): " + e.Message
	}
	return e.Code + ": " + e.Message
}

// Service is C's server state on one Deps.
type Service struct {
	d *platform.Deps

	mu     sync.RWMutex
	commit Committer

	// Config is read once at Attach (FOS_CANVAS_BUDGETS).
	Config Config

	// Now is the clock (tests move it).
	Now func() time.Time

	embed *embedChecker

	widgetsMu sync.RWMutex
	widgets   WidgetSource

	offCommitted func()
}

type svcKey struct{}

var regMu sync.Mutex

// From returns the canvas service on d, creating it on first use.
func From(d *platform.Deps) *Service {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, Now: time.Now, Config: LoadConfig(nil, d.Log), embed: newEmbedChecker()}
	s.commit = mCommitter(d)
	s.offCommitted = publishOnCommit(d)
	d.Provide(svcKey{}, s)
	return s
}

// SetCommitter installs the one commit path (M's canvassync.Commit). Tests
// install it too; nothing else should.
func (s *Service) SetCommitter(c Committer) {
	s.mu.Lock()
	s.commit = c
	s.mu.Unlock()
}

func (s *Service) committer() Committer {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.commit
}

// ResetCommitter puts back the one commit path, canvassync.Commit (tests
// that installed their own call it).
func (s *Service) ResetCommitter() { s.SetCommitter(mCommitter(s.d)) }
