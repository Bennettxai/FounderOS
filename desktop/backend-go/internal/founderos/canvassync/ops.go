package canvassync

import (
	"encoding/json"

	"github.com/google/uuid"
)

// Helpers for Go callers (A's dispatch, C's layouts) to build K3 ops. They
// produce the same JSON a client sends, so every op goes through one parse.

// Rect is K1's rect in world units.
type Rect struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// NewWindow is the window of a win.create. Empty optional fields take K1's
// defaults: z after the space's current top, state "normal", no group, no
// title, unlocked. Props nil means {}.
type NewWindow struct {
	ID      uuid.UUID       `json:"id"`
	Kind    string          `json:"kind"`
	Ref     *Ref            `json:"ref"`
	Rect    Rect            `json:"rect"`
	Z       string          `json:"z,omitempty"`
	State   string          `json:"state,omitempty"`
	GroupID *uuid.UUID      `json:"group_id,omitempty"`
	Title   string          `json:"title,omitempty"`
	Locked  bool            `json:"locked,omitempty"`
	Props   json.RawMessage `json:"props"`
}

// CreateWindow is a win.create op.
func CreateWindow(w NewWindow) Op {
	if len(w.Props) == 0 {
		w.Props = json.RawMessage(`{}`)
	}
	b, _ := json.Marshal(w)
	return Op{K: KWinCreate, Window: b}
}

// WindowPatch is the p of a win.set. Nil fields are left alone. To take a
// window out of its group, set ClearGroup.
type WindowPatch struct {
	Rect       *Rect
	Z          *string
	State      *string
	Title      *string
	Locked     *bool
	GroupID    *uuid.UUID
	ClearGroup bool
	Props      json.RawMessage
}

// SetWindow is a win.set op.
func SetWindow(id uuid.UUID, p WindowPatch) Op {
	m := map[string]any{}
	if p.Rect != nil {
		m["rect"] = p.Rect
	}
	if p.Z != nil {
		m["z"] = *p.Z
	}
	if p.State != nil {
		m["state"] = *p.State
	}
	if p.Title != nil {
		m["title"] = *p.Title
	}
	if p.Locked != nil {
		m["locked"] = *p.Locked
	}
	if p.ClearGroup {
		m["group_id"] = nil
	} else if p.GroupID != nil {
		m["group_id"] = p.GroupID.String()
	}
	if len(p.Props) > 0 {
		m["props"] = p.Props
	}
	b, _ := json.Marshal(m)
	return Op{K: KWinSet, ID: id.String(), P: b}
}

// DeleteWindow is a win.delete op (a soft delete, restorable for 30 days).
func DeleteWindow(id uuid.UUID) Op { return Op{K: KWinDelete, ID: id.String()} }

// RestoreWindow is a win.restore op.
func RestoreWindow(id uuid.UUID) Op { return Op{K: KWinRestore, ID: id.String()} }

// CreateGroup is a group.create op.
func CreateGroup(id uuid.UUID, name, z string) Op {
	b, _ := json.Marshal(map[string]any{"id": id.String(), "name": name, "z": z})
	return Op{K: KGroupCreate, Group: b}
}

// SetGroup is a group.set op; nil fields are left alone.
func SetGroup(id uuid.UUID, name, z *string) Op {
	m := map[string]any{}
	if name != nil {
		m["name"] = *name
	}
	if z != nil {
		m["z"] = *z
	}
	b, _ := json.Marshal(m)
	return Op{K: KGroupSet, ID: id.String(), P: b}
}

// DeleteGroup is a group.delete op; its windows leave the group.
func DeleteGroup(id uuid.UUID) Op { return Op{K: KGroupDelete, ID: id.String()} }

// SpaceSettings is a space.set settings patch; nil fields are left alone.
type SpaceSettings struct {
	Grid       *int    `json:"grid,omitempty"`
	Snap       *bool   `json:"snap,omitempty"`
	Background *string `json:"background,omitempty"`
}

// SetSpace is a space.set op.
func SetSpace(name *string, settings *SpaceSettings) Op {
	m := map[string]any{}
	if name != nil {
		m["name"] = *name
	}
	if settings != nil {
		m["settings"] = settings
	}
	b, _ := json.Marshal(m)
	return Op{K: KSpaceSet, P: b}
}

// ParseOps decodes the ops of a K3 batch as they arrive in a REST body or a
// socket frame. Anything that isn't an op object is an invalid *Reject;
// Commit checks the rest.
func ParseOps(raw []json.RawMessage) ([]Op, error) {
	if len(raw) == 0 || len(raw) > MaxOps {
		return nil, reject(CodeInvalid, -1, "a batch holds 1 to %d ops", MaxOps)
	}
	out := make([]Op, len(raw))
	for i, r := range raw {
		if _, ok := decodeObject(r); !ok {
			return nil, reject(CodeInvalid, i, "an op must be an object")
		}
		if err := json.Unmarshal(r, &out[i]); err != nil {
			return nil, reject(CodeInvalid, i, "op %d is malformed", i)
		}
	}
	return out, nil
}
