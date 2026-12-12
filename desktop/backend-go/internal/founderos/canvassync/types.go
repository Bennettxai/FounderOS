// Package canvassync is the one commit path for the canvas (SPEC CR40,
// M-multiplayer.md §3.1, CONTRACTS K3). Commit is the only writer of
// fos_canvas_windows, fos_canvas_groups and fos_canvas_spaces.name/settings:
// C's single-user REST save, A's dispatch win.create (as the system actor)
// and M's room hub all call it, so there is never a second write path to
// drift from this one.
//
// One Commit is one transaction: validate every op, lock the space row and
// take the next seq, apply the ops through the pure Apply function, write each
// touched row with version = seq, insert one fos_canvas_ops journal row, and
// commit. The batch is atomic. A repeated op_id returns the original ack.
package canvassync

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
)

// Actor kinds (K1 ActorRef).
const (
	ActorMember = "member"
	ActorGuest  = "guest"
	ActorAgent  = "agent"
	ActorSystem = "system"
)

// Guest roles (K5). A guest with view or comment may send no ops.
const (
	GuestView    = "view"
	GuestComment = "comment"
	GuestEdit    = "edit"
)

// ActorRef is K1's ActorRef: who made a change.
type ActorRef struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

// Origin is K1's window origin, set by the server when the Conductor opens a
// window (CP-A6). Clients never set it.
type Origin struct {
	DispatchID uuid.UUID `json:"dispatch_id"`
	AgentID    uuid.UUID `json:"agent_id"`
}

// GuestScope is what a guest's share link allows (K5). WindowID is uuid.Nil
// for a space-scoped link.
type GuestScope struct {
	Role     string
	WindowID uuid.UUID
}

// Actor is the caller of Commit.
//   - member: a workspace member through a member session (all ops).
//   - system: the server itself, e.g. A's dispatch with ID = dispatch id
//     (all ops). Origin, when set, is stamped on every window it creates.
//   - agent: win.set only (M §3.2 lists create, delete, restore, groups and
//     space.set as members and system only).
//   - guest: Guest must be set; edit guests on a space link may move,
//     restack and dock shareable windows, nothing else (K3, CP-M-7).
type Actor struct {
	Kind   string
	ID     string
	Guest  *GuestScope
	Origin *Origin
}

// Ref returns the actor as a K1 ActorRef.
func (a Actor) Ref() ActorRef { return ActorRef{Kind: a.Kind, ID: a.ID} }

// Member is a member actor for a user id.
func Member(userID string) Actor { return Actor{Kind: ActorMember, ID: userID} }

// System is the system actor; id names the cause (a dispatch id, a job).
func System(id string) Actor { return Actor{Kind: ActorSystem, ID: id} }

// Op is one K3 op as it arrives over REST, the socket or from Go code. The
// payloads stay raw JSON so every caller goes through the same strict parse
// in validation; Go callers build ops with CreateWindow, SetWindow and the
// other helpers in ops.go.
type Op struct {
	K      string          `json:"k"`
	ID     string          `json:"id,omitempty"`     // win.set, win.delete, win.restore, group.set, group.delete
	Window json.RawMessage `json:"window,omitempty"` // win.create
	Group  json.RawMessage `json:"group,omitempty"`  // group.create
	P      json.RawMessage `json:"p,omitempty"`      // win.set, group.set, space.set
}

// Op kinds (K3).
const (
	KWinCreate   = "win.create"
	KWinSet      = "win.set"
	KWinDelete   = "win.delete"
	KWinRestore  = "win.restore"
	KGroupCreate = "group.create"
	KGroupSet    = "group.set"
	KGroupDelete = "group.delete"
	KSpaceSet    = "space.set"
)

// Ack is a committed batch: K3's {t:"ack", op_id, seq}. Duplicate is true
// when op_id had already been committed and this is the original ack.
type Ack struct {
	OpID      uuid.UUID `json:"op_id"`
	Seq       int64     `json:"seq"`
	Duplicate bool      `json:"-"`
}

// Committed is what subscribers receive after a commit (OnCommitted): the
// journal entry as stored, for fan-out as K3 {t:"ops"} and for C's canvas
// SSE event. It never fires for a duplicate or a rejected batch.
type Committed struct {
	WorkspaceID uuid.UUID
	SpaceID     uuid.UUID
	Seq         int64
	OpID        uuid.UUID
	Actor       ActorRef
	Ops         []Op // validated and normalised (clamped, stripped, defaults filled)
	At          time.Time
}

// Reject codes (CONTRACTS error rules, K3 {t:"reject"}).
const (
	CodeInvalid   = "invalid"
	CodeForbidden = "forbidden"
	CodeNotFound  = "not_found"
	CodeConflict  = "conflict"
)

// ReasonSpaceFull is the K1 reason for the 251st window.
const ReasonSpaceFull = "space_full"

// Reject is a refused batch: K3's {t:"reject", op_id, code, message,
// reason?}. Nothing was written. Op is the index of the op that failed, or
// -1 for the batch as a whole.
type Reject struct {
	Code    string
	Reason  string
	Message string
	Op      int
}

func (r *Reject) Error() string {
	if r.Reason != "" {
		return fmt.Sprintf("canvassync: %s (%s): %s", r.Code, r.Reason, r.Message)
	}
	return fmt.Sprintf("canvassync: %s: %s", r.Code, r.Message)
}

// Status is the HTTP status for the REST transport (C's POST .../ops).
func (r *Reject) Status() int {
	switch r.Code {
	case CodeForbidden:
		return http.StatusForbidden
	case CodeNotFound:
		return http.StatusNotFound
	case CodeConflict:
		return http.StatusConflict
	default:
		return http.StatusBadRequest
	}
}

func reject(code string, op int, format string, args ...any) *Reject {
	return &Reject{Code: code, Op: op, Message: fmt.Sprintf(format, args...)}
}
