package canvassync

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	"github.com/google/uuid"
)

// Rows is the state Apply works on: one space's row and some or all of its
// windows and groups. Commit loads only the rows a batch touches (plus the
// space's live window count); LoadSpace loads everything, for replay and
// snapshots.
type Rows struct {
	Space   SpaceRow
	Windows map[uuid.UUID]*WindowRow
	Groups  map[uuid.UUID]*GroupRow
	// Live is the number of windows in the space that aren't deleted
	// (closed ones count): K1's limits.max_windows applies to it.
	Live int
	// Ids already used by a window or group of another space in this
	// workspace (a partial load sees them; a create must not reuse them).
	TakenWindows map[uuid.UUID]bool
	TakenGroups  map[uuid.UUID]bool

	touchedW     map[uuid.UUID]bool
	touchedG     map[uuid.UUID]bool
	touchedSpace bool
}

// SpaceRow is the part of fos_canvas_spaces the commit path owns.
type SpaceRow struct {
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	Settings  Settings  `json:"settings"`
	Seq       int64     `json:"seq"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Settings is K1's space settings.
type Settings struct {
	Grid       int    `json:"grid"`
	Snap       bool   `json:"snap"`
	Background string `json:"background"`
}

// WindowRow is one fos_canvas_windows row.
type WindowRow struct {
	ID        uuid.UUID       `json:"id"`
	SpaceID   uuid.UUID       `json:"space_id"`
	Kind      string          `json:"kind"`
	Shareable bool            `json:"shareable"`
	Ref       *Ref            `json:"ref"`
	Rect      Rect            `json:"rect"`
	Z         string          `json:"z"`
	State     string          `json:"state"`
	GroupID   *uuid.UUID      `json:"group_id"`
	Title     string          `json:"title"`
	Locked    bool            `json:"locked"`
	Props     json.RawMessage `json:"props"`
	Version   int64           `json:"version"`
	CreatedBy ActorRef        `json:"created_by"`
	Origin    *Origin         `json:"origin"`
	UpdatedBy ActorRef        `json:"updated_by"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
	DeletedAt *time.Time      `json:"deleted_at"`
}

// GroupRow is one fos_canvas_groups row.
type GroupRow struct {
	ID        uuid.UUID  `json:"id"`
	SpaceID   uuid.UUID  `json:"space_id"`
	Name      string     `json:"name"`
	Z         string     `json:"z"`
	Version   int64      `json:"version"`
	CreatedAt time.Time  `json:"created_at"`
	DeletedAt *time.Time `json:"deleted_at"`
}

// NewRows is an empty state for a space.
func NewRows(space SpaceRow) *Rows {
	return &Rows{
		Space:        space,
		Windows:      map[uuid.UUID]*WindowRow{},
		Groups:       map[uuid.UUID]*GroupRow{},
		TakenWindows: map[uuid.UUID]bool{},
		TakenGroups:  map[uuid.UUID]bool{},
	}
}

// Entry is one journal row: a committed batch.
type Entry struct {
	Seq   int64     `json:"seq"`
	OpID  uuid.UUID `json:"op_id"`
	Actor ActorRef  `json:"actor"`
	At    time.Time `json:"at"`
	Ops   []Op      `json:"ops"`
}

// RestoreWindow is how long a deleted window can be restored (K1).
const RestoreWindowFor = 30 * 24 * time.Hour

// Apply applies one journal entry to rows. It is deterministic: it reads
// nothing but rows, the entry and the embedded K2 registry, so Commit and
// replay produce the same rows from the same entries (M-05). It enforces
// the checks that need state: ids exist in this space (not_found), ids
// aren't reused (conflict), the space isn't full (conflict, space_full),
// and a window's size and props fit its kind (invalid).
//
// On error, rows may be partly changed and must be discarded.
func Apply(rows *Rows, e Entry) error {
	if e.Seq != rows.Space.Seq+1 {
		return fmt.Errorf("canvassync: entry seq %d does not follow %d", e.Seq, rows.Space.Seq)
	}
	if rows.touchedW == nil {
		rows.touchedW, rows.touchedG = map[uuid.UUID]bool{}, map[uuid.UUID]bool{}
	}
	at := e.At.UTC()
	reg := DefaultKinds()
	for i, op := range e.Ops {
		var err *Reject
		switch op.K {
		case KWinCreate:
			err = applyWinCreate(rows, reg, e, at, op, i)
		case KWinSet:
			err = applyWinSet(rows, reg, e, at, op, i)
		case KWinDelete:
			err = applyWinDelete(rows, e, at, op, i)
		case KWinRestore:
			err = applyWinRestore(rows, e, at, op, i)
		case KGroupCreate:
			err = applyGroupCreate(rows, e, at, op, i)
		case KGroupSet:
			err = applyGroupSet(rows, e, op, i)
		case KGroupDelete:
			err = applyGroupDelete(rows, e, at, op, i)
		case KSpaceSet:
			err = applySpaceSet(rows, op, i)
		default:
			err = reject(CodeInvalid, i, "unknown op %q", op.K)
		}
		if err != nil {
			return err
		}
	}
	rows.Space.Seq = e.Seq
	// C's touch trigger sets updated_at = now() on every space UPDATE, and
	// every commit updates the space row (its seq), in a transaction whose
	// now() is e.At.
	rows.Space.UpdatedAt = at
	rows.touchedSpace = true
	return nil
}

func opID(op Op, i int) (uuid.UUID, *Reject) { return parseV7(op.ID, i, "id") }

// liveWindow is a window of this space that isn't deleted.
func liveWindow(rows *Rows, id uuid.UUID, i int) (*WindowRow, *Reject) {
	w, ok := rows.Windows[id]
	if !ok || w.DeletedAt != nil || w.SpaceID != rows.Space.ID {
		return nil, reject(CodeNotFound, i, "no such window")
	}
	return w, nil
}

func liveGroup(rows *Rows, id uuid.UUID, i int) (*GroupRow, *Reject) {
	g, ok := rows.Groups[id]
	if !ok || g.DeletedAt != nil || g.SpaceID != rows.Space.ID {
		return nil, reject(CodeNotFound, i, "no such group")
	}
	return g, nil
}

func touchW(rows *Rows, w *WindowRow, e Entry, at time.Time) {
	w.Version = e.Seq
	w.UpdatedBy = e.Actor
	w.UpdatedAt = at
	rows.touchedW[w.ID] = true
}

func applyWinCreate(rows *Rows, reg *Registry, e Entry, at time.Time, op Op, i int) *Reject {
	var c winCreate
	if err := json.Unmarshal(op.Window, &c); err != nil {
		return reject(CodeInvalid, i, "bad window")
	}
	k, ok := reg.Lookup(c.Kind)
	if !ok {
		return reject(CodeInvalid, i, "unknown window kind")
	}
	if r := checkSize(k, c.Rect, i); r != nil {
		return r
	}
	if r := checkZ(c.Z, i); r != nil {
		return r
	}
	if _, used := rows.Windows[c.ID]; used || rows.TakenWindows[c.ID] {
		return reject(CodeConflict, i, "that window id is already used")
	}
	if c.GroupID != nil {
		if _, r := liveGroup(rows, *c.GroupID, i); r != nil {
			return r
		}
	}
	if rows.Live >= MaxWindows {
		r := reject(CodeConflict, i, "This space holds %d windows. Close or delete some to add more.", MaxWindows)
		r.Reason = ReasonSpaceFull
		return r
	}
	props, r := canonicalProps(reg, c.Kind, c.Props, i)
	if r != nil {
		return r
	}
	w := &WindowRow{
		ID: c.ID, SpaceID: rows.Space.ID, Kind: c.Kind, Shareable: k.Shareable, Ref: c.Ref,
		Rect: c.Rect, Z: c.Z, State: c.State, GroupID: c.GroupID, Title: c.Title, Locked: c.Locked,
		Props: props, CreatedBy: e.Actor, Origin: c.Origin, CreatedAt: at,
	}
	rows.Windows[w.ID] = w
	rows.Live++
	touchW(rows, w, e, at)
	return nil
}

func applyWinSet(rows *Rows, reg *Registry, e Entry, at time.Time, op Op, i int) *Reject {
	id, r := opID(op, i)
	if r != nil {
		return r
	}
	w, r := liveWindow(rows, id, i)
	if r != nil {
		return r
	}
	var p winPatch
	if err := json.Unmarshal(op.P, &p); err != nil {
		return reject(CodeInvalid, i, "bad win.set")
	}
	k, _ := reg.Lookup(w.Kind)
	if p.Rect != nil {
		if r := checkSize(k, *p.Rect, i); r != nil {
			return r
		}
		w.Rect = *p.Rect
	}
	if p.Z != nil {
		w.Z = *p.Z
	}
	if p.State != nil {
		w.State = *p.State
	}
	if p.Title != nil {
		w.Title = *p.Title
	}
	if p.Locked != nil {
		w.Locked = *p.Locked
	}
	if p.SetGroup {
		if p.GroupID != nil {
			if _, r := liveGroup(rows, *p.GroupID, i); r != nil {
				return r
			}
		}
		w.GroupID = p.GroupID
	}
	if len(p.Props) > 0 {
		props, r := canonicalProps(reg, w.Kind, p.Props, i)
		if r != nil {
			return r
		}
		w.Props = props
	}
	touchW(rows, w, e, at)
	return nil
}

func applyWinDelete(rows *Rows, e Entry, at time.Time, op Op, i int) *Reject {
	id, r := opID(op, i)
	if r != nil {
		return r
	}
	w, r := liveWindow(rows, id, i)
	if r != nil {
		return r
	}
	t := at
	w.DeletedAt = &t
	rows.Live--
	touchW(rows, w, e, at)
	return nil
}

func applyWinRestore(rows *Rows, e Entry, at time.Time, op Op, i int) *Reject {
	id, r := opID(op, i)
	if r != nil {
		return r
	}
	w, ok := rows.Windows[id]
	if !ok || w.SpaceID != rows.Space.ID {
		return reject(CodeNotFound, i, "no such window")
	}
	if w.DeletedAt != nil {
		if at.Sub(*w.DeletedAt) > RestoreWindowFor {
			return reject(CodeNotFound, i, "no such window")
		}
		if rows.Live >= MaxWindows {
			r := reject(CodeConflict, i, "This space holds %d windows. Close or delete some to add more.", MaxWindows)
			r.Reason = ReasonSpaceFull
			return r
		}
		w.DeletedAt = nil
		rows.Live++
		if w.GroupID != nil {
			if g, ok := rows.Groups[*w.GroupID]; !ok || g.DeletedAt != nil {
				w.GroupID = nil
			}
		}
	}
	touchW(rows, w, e, at)
	return nil
}

func applyGroupCreate(rows *Rows, e Entry, at time.Time, op Op, i int) *Reject {
	var c groupCreate
	if err := json.Unmarshal(op.Group, &c); err != nil {
		return reject(CodeInvalid, i, "bad group")
	}
	if _, used := rows.Groups[c.ID]; used || rows.TakenGroups[c.ID] {
		return reject(CodeConflict, i, "that group id is already used")
	}
	g := &GroupRow{ID: c.ID, SpaceID: rows.Space.ID, Name: c.Name, Z: c.Z, Version: e.Seq, CreatedAt: at}
	rows.Groups[g.ID] = g
	rows.touchedG[g.ID] = true
	return nil
}

func applyGroupSet(rows *Rows, e Entry, op Op, i int) *Reject {
	id, r := opID(op, i)
	if r != nil {
		return r
	}
	g, r := liveGroup(rows, id, i)
	if r != nil {
		return r
	}
	var p groupPatch
	if err := json.Unmarshal(op.P, &p); err != nil {
		return reject(CodeInvalid, i, "bad group.set")
	}
	if p.Name != nil {
		g.Name = *p.Name
	}
	if p.Z != nil {
		g.Z = *p.Z
	}
	g.Version = e.Seq
	rows.touchedG[g.ID] = true
	return nil
}

func applyGroupDelete(rows *Rows, e Entry, at time.Time, op Op, i int) *Reject {
	id, r := opID(op, i)
	if r != nil {
		return r
	}
	g, r := liveGroup(rows, id, i)
	if r != nil {
		return r
	}
	t := at
	g.DeletedAt = &t
	g.Version = e.Seq
	rows.touchedG[g.ID] = true
	// Its windows leave it. Commit loads every window of the group.
	for _, w := range rows.Windows {
		if w.GroupID != nil && *w.GroupID == id {
			w.GroupID = nil
			touchW(rows, w, e, at)
		}
	}
	return nil
}

func applySpaceSet(rows *Rows, op Op, i int) *Reject {
	var p spacePatch
	if err := json.Unmarshal(op.P, &p); err != nil {
		return reject(CodeInvalid, i, "bad space.set")
	}
	if p.Name != nil {
		rows.Space.Name = *p.Name
	}
	if s := p.Settings; s != nil {
		if s.Grid != nil {
			rows.Space.Settings.Grid = *s.Grid
		}
		if s.Snap != nil {
			rows.Space.Settings.Snap = *s.Snap
		}
		if s.Background != nil {
			rows.Space.Settings.Background = *s.Background
		}
	}
	return nil
}

func (p *winPatch) UnmarshalJSON(b []byte) error {
	type plain winPatch
	var q plain
	if err := json.Unmarshal(b, &q); err != nil {
		return err
	}
	*p = winPatch(q)
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		return err
	}
	if raw, ok := m["group_id"]; ok {
		p.SetGroup = true
		if !isNull(raw) {
			var id uuid.UUID
			if err := json.Unmarshal(raw, &id); err != nil {
				return err
			}
			p.GroupID = &id
		}
	}
	return nil
}

// canonicalJSON re-encodes JSON with sorted keys, no spaces, no HTML
// escaping and numbers as float64, so the same value always has the same
// bytes, whether it came from a client or back from Postgres jsonb.
func canonicalJSON(raw []byte) (json.RawMessage, error) {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return json.RawMessage(bytes.TrimRight(buf.Bytes(), "\n")), nil
}

// Canonical is rows as canonical JSON: the space, then every window and
// group of the space sorted by id, every column included. Replay is proved
// by comparing these bytes (M-05).
func (r *Rows) Canonical() ([]byte, error) {
	type out struct {
		Space   SpaceRow     `json:"space"`
		Windows []*WindowRow `json:"windows"`
		Groups  []*GroupRow  `json:"groups"`
	}
	o := out{Space: r.Space, Windows: []*WindowRow{}, Groups: []*GroupRow{}}
	o.Space.UpdatedAt = o.Space.UpdatedAt.UTC()
	for _, w := range r.Windows {
		if w.SpaceID == r.Space.ID {
			c := *w
			c.CreatedAt, c.UpdatedAt = c.CreatedAt.UTC(), c.UpdatedAt.UTC()
			if c.DeletedAt != nil {
				t := c.DeletedAt.UTC()
				c.DeletedAt = &t
			}
			o.Windows = append(o.Windows, &c)
		}
	}
	for _, g := range r.Groups {
		if g.SpaceID == r.Space.ID {
			c := *g
			c.CreatedAt = c.CreatedAt.UTC()
			if c.DeletedAt != nil {
				t := c.DeletedAt.UTC()
				c.DeletedAt = &t
			}
			o.Groups = append(o.Groups, &c)
		}
	}
	sort.Slice(o.Windows, func(a, b int) bool { return o.Windows[a].ID.String() < o.Windows[b].ID.String() })
	sort.Slice(o.Groups, func(a, b int) bool { return o.Groups[a].ID.String() < o.Groups[b].ID.String() })
	b, err := json.Marshal(o)
	if err != nil {
		return nil, err
	}
	return canonicalJSON(b)
}

// zDigits is the fractional-index alphabet, in byte order.
const zDigits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// keyAfter returns a z key that sorts after k bytewise (and after every key
// that starts with k's shortened prefix): the last digit that isn't 'z' is
// incremented and the rest dropped. "" gives "V", the middle.
func keyAfter(k string) string {
	for i := len(k) - 1; i >= 0; i-- {
		if k[i] != 'z' {
			j := bytes.IndexByte([]byte(zDigits), k[i])
			if j < 0 {
				break
			}
			return k[:i] + string(zDigits[j+1])
		}
	}
	if len(k) >= MaxZLen {
		return k[:MaxZLen]
	}
	return k + "V"
}
