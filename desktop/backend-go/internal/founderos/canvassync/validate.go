package canvassync

import (
	"bytes"
	"encoding/json"
	"math"
	"net"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Limits from K1, K3 and M §3.2.
const (
	MaxOps        = 100
	MaxWindows    = 250 // K1 limits.max_windows (CR52)
	MaxCoord      = 1_000_000
	MaxZLen       = 64
	MaxTitleRunes = 200
	// The database's limits (C's migration 300), tighter than the
	// contract's 200 for these two fields.
	MaxSpaceNameRunes = 120
	MaxGroupNameRunes = 80
)

var zAlphabet = regexp.MustCompile(`^[0-9A-Za-z]{1,64}$`)

// The validated, normalised payloads. They marshal to the JSON the journal
// stores and the room fans out.

type winCreate struct {
	ID      uuid.UUID       `json:"id"`
	SpaceID uuid.UUID       `json:"space_id"`
	Kind    string          `json:"kind"`
	Ref     *Ref            `json:"ref"`
	Rect    Rect            `json:"rect"`
	Z       string          `json:"z,omitempty"` // empty until Commit fills the default
	State   string          `json:"state"`
	GroupID *uuid.UUID      `json:"group_id"`
	Title   string          `json:"title"`
	Locked  bool            `json:"locked"`
	Props   json.RawMessage `json:"props"`
	Origin  *Origin         `json:"origin,omitempty"`
}

type winPatch struct {
	Rect     *Rect           `json:"rect,omitempty"`
	Z        *string         `json:"z,omitempty"`
	State    *string         `json:"state,omitempty"`
	Title    *string         `json:"title,omitempty"`
	Locked   *bool           `json:"locked,omitempty"`
	GroupID  *uuid.UUID      `json:"-"`
	SetGroup bool            `json:"-"` // group_id present (GroupID nil means leave the group)
	Props    json.RawMessage `json:"props,omitempty"`
}

func (p winPatch) MarshalJSON() ([]byte, error) {
	type plain winPatch
	b, err := json.Marshal(plain(p))
	if err != nil || !p.SetGroup {
		return b, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	if p.GroupID == nil {
		m["group_id"] = json.RawMessage(`null`)
	} else {
		m["group_id"], _ = json.Marshal(p.GroupID.String())
	}
	return json.Marshal(m)
}

type groupCreate struct {
	ID      uuid.UUID `json:"id"`
	SpaceID uuid.UUID `json:"space_id"`
	Name    string    `json:"name"`
	Z       string    `json:"z"`
}

type groupPatch struct {
	Name *string `json:"name,omitempty"`
	Z    *string `json:"z,omitempty"`
}

type spacePatch struct {
	Name     *string        `json:"name,omitempty"`
	Settings *SpaceSettings `json:"settings,omitempty"`
}

// prepared is one op after the stateless checks.
type prepared struct {
	k       string
	id      uuid.UUID
	create  *winCreate
	patch   *winPatch
	gcreate *groupCreate
	gpatch  *groupPatch
	spatch  *spacePatch
}

// prepare runs every check that needs no rows: batch size, the actor's
// role, shapes, numbers, strings, props schemas and P's module hooks. It
// returns the ops normalised (clamped, stripped, defaults filled except z).
func prepare(reg *Registry, mods Modules, space uuid.UUID, actor Actor, opID uuid.UUID, baseSeq int64, ops []Op) ([]prepared, *Reject) {
	if opID.Version() != 7 || opID == uuid.Nil {
		return nil, reject(CodeInvalid, -1, "op_id must be a UUID v7")
	}
	if baseSeq < 0 {
		return nil, reject(CodeInvalid, -1, "base_seq must not be negative")
	}
	if len(ops) == 0 || len(ops) > MaxOps {
		return nil, reject(CodeInvalid, -1, "a batch holds 1 to %d ops", MaxOps)
	}
	if r := checkActor(actor); r != nil {
		return nil, r
	}
	out := make([]prepared, 0, len(ops))
	for i, op := range ops {
		if r := allowed(actor, op.K, i); r != nil {
			return nil, r
		}
		var p prepared
		var r *Reject
		switch op.K {
		case KWinCreate:
			p, r = prepWinCreate(reg, mods, space, actor, op, i)
		case KWinSet:
			p, r = prepWinSet(actor, op, i)
		case KWinDelete, KWinRestore, KGroupDelete:
			p.k = op.K
			p.id, r = parseV7(op.ID, i, "id")
		case KGroupCreate:
			p, r = prepGroupCreate(space, op, i)
		case KGroupSet:
			p, r = prepGroupSet(op, i)
		case KSpaceSet:
			p, r = prepSpaceSet(op, i)
		default:
			r = reject(CodeInvalid, i, "unknown op %q", op.K)
		}
		if r != nil {
			return nil, r
		}
		out = append(out, p)
	}
	return out, nil
}

func checkActor(a Actor) *Reject {
	if a.ID == "" || utf8.RuneCountInString(a.ID) > 255 {
		return reject(CodeForbidden, -1, "the actor has no id")
	}
	switch a.Kind {
	case ActorMember, ActorSystem, ActorAgent:
		return nil
	case ActorGuest:
		if a.Guest == nil {
			return reject(CodeForbidden, -1, "a guest needs a share scope")
		}
		return nil
	}
	return reject(CodeForbidden, -1, "unknown actor kind %q", a.Kind)
}

// allowed is the role column of M §3.2 for one op kind.
func allowed(a Actor, k string, i int) *Reject {
	switch a.Kind {
	case ActorMember, ActorSystem:
		return nil
	case ActorAgent:
		if k == KWinSet {
			return nil
		}
		return reject(CodeForbidden, i, "agents may only change windows")
	case ActorGuest:
		if a.Guest.Role != GuestEdit {
			return reject(CodeForbidden, i, "this link can't change the canvas")
		}
		if a.Guest.WindowID != uuid.Nil {
			return reject(CodeForbidden, i, "a window link can't move windows") // CP-M-7
		}
		if k != KWinSet {
			return reject(CodeForbidden, i, "only members can do that")
		}
		return nil
	}
	return reject(CodeForbidden, i, "not allowed")
}

func parseV7(s string, i int, field string) (uuid.UUID, *Reject) {
	id, err := uuid.Parse(s)
	if err != nil || id.Version() != 7 || len(s) != 36 {
		return uuid.Nil, reject(CodeInvalid, i, "%s must be a UUID v7", field)
	}
	return id, nil
}

// decodeObject decodes a JSON object into its raw fields.
func decodeObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' {
		return nil, false
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, false
	}
	return m, true
}

func isNull(raw json.RawMessage) bool { return string(bytes.TrimSpace(raw)) == "null" }

func decodeString(raw json.RawMessage) (string, bool) {
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", false
	}
	return s, true
}

func decodeRect(raw json.RawMessage, i int) (Rect, *Reject) {
	m, ok := decodeObject(raw)
	if !ok {
		return Rect{}, reject(CodeInvalid, i, "rect must be an object")
	}
	var v [4]float64
	for j, k := range []string{"x", "y", "w", "h"} {
		f, ok := m[k]
		if !ok {
			return Rect{}, reject(CodeInvalid, i, "rect needs %s", k)
		}
		if err := json.Unmarshal(f, &v[j]); err != nil || math.IsNaN(v[j]) || math.IsInf(v[j], 0) {
			return Rect{}, reject(CodeInvalid, i, "rect.%s must be a finite number", k)
		}
	}
	return Rect{X: clamp(v[0]), Y: clamp(v[1]), W: v[2], H: v[3]}, nil
}

func clamp(f float64) float64 { return math.Max(-MaxCoord, math.Min(MaxCoord, f)) }

// checkSize is K2's min and max for the kind.
func checkSize(k Kind, r Rect, i int) *Reject {
	if r.W < k.Min.W || r.W > k.Max.W || r.H < k.Min.H || r.H > k.Max.H {
		return reject(CodeInvalid, i, "a %s window is %gx%g to %gx%g", k.Kind, k.Min.W, k.Min.H, k.Max.W, k.Max.H)
	}
	return nil
}

func checkZ(z string, i int) *Reject {
	if !zAlphabet.MatchString(z) {
		return reject(CodeInvalid, i, "z must be 1 to %d characters of 0-9, A-Z, a-z", MaxZLen)
	}
	return nil
}

func checkState(s string, i int) *Reject {
	switch s {
	case "normal", "minimized", "docked":
		return nil
	}
	return reject(CodeInvalid, i, "state must be normal, minimized or docked")
}

// stripControl removes control characters (K3: titles are stripped, not
// refused).
func stripControl(s string) string {
	if !strings.ContainsFunc(s, unicode.IsControl) && utf8.ValidString(s) {
		return s
	}
	var b strings.Builder
	for _, r := range s {
		if r == utf8.RuneError || unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func checkText(raw json.RawMessage, i int, field string, min, max int) (string, *Reject) {
	s, ok := decodeString(raw)
	if !ok {
		return "", reject(CodeInvalid, i, "%s must be a string", field)
	}
	s = stripControl(s)
	if n := utf8.RuneCountInString(s); n < min || n > max {
		if min > 0 {
			return "", reject(CodeInvalid, i, "%s must be %d to %d characters", field, min, max)
		}
		return "", reject(CodeInvalid, i, "%s must be at most %d characters", field, max)
	}
	return s, nil
}

func decodeBool(raw json.RawMessage, i int, field string) (bool, *Reject) {
	var b bool
	if err := json.Unmarshal(raw, &b); err != nil {
		return false, reject(CodeInvalid, i, "%s must be true or false", field)
	}
	return b, nil
}

func decodeGroupRef(raw json.RawMessage, i int) (*uuid.UUID, *Reject) {
	if isNull(raw) {
		return nil, nil
	}
	s, ok := decodeString(raw)
	if !ok {
		return nil, reject(CodeInvalid, i, "group_id must be a UUID v7 or null")
	}
	id, r := parseV7(s, i, "group_id")
	if r != nil {
		return nil, r
	}
	return &id, nil
}

// canonicalProps validates props for the kind and returns them compact,
// with sorted keys.
func canonicalProps(reg *Registry, kind string, raw json.RawMessage, i int) (json.RawMessage, *Reject) {
	if err := reg.ValidateProps(kind, raw); err != nil {
		return nil, reject(CodeInvalid, i, "props: %v", err)
	}
	b, err := canonicalJSON(raw)
	if err != nil {
		return nil, reject(CodeInvalid, i, "props: %v", err)
	}
	return b, nil
}

func prepWinCreate(reg *Registry, mods Modules, space uuid.UUID, actor Actor, op Op, i int) (prepared, *Reject) {
	m, ok := decodeObject(op.Window)
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "win.create needs a window object")
	}
	for _, req := range []string{"id", "kind", "ref", "rect", "props"} {
		if _, ok := m[req]; !ok {
			return prepared{}, reject(CodeInvalid, i, "the window needs %s", req)
		}
	}
	idStr, _ := decodeString(m["id"])
	id, r := parseV7(idStr, i, "window id")
	if r != nil {
		return prepared{}, r
	}
	w := &winCreate{ID: id, SpaceID: space, State: "normal"}
	if raw, ok := m["space_id"]; ok && !isNull(raw) {
		s, _ := decodeString(raw)
		if sid, err := uuid.Parse(s); err != nil || sid != space {
			return prepared{}, reject(CodeInvalid, i, "the window's space_id is not this space")
		}
	}
	w.Kind, _ = decodeString(m["kind"])
	k, ok := reg.Lookup(w.Kind)
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "unknown window kind")
	}
	if mods.Reserved(w.Kind) || k.Available == "reserved" {
		return prepared{}, reject(CodeInvalid, i, "%s windows aren't available yet", w.Kind)
	}
	// ref: null for a kind with no ref_type, else {type: ref_type, id}.
	if isNull(m["ref"]) {
		if k.RefType != nil {
			return prepared{}, reject(CodeInvalid, i, "a %s window needs a ref of type %s", w.Kind, *k.RefType)
		}
	} else {
		rm, ok := decodeObject(m["ref"])
		if !ok || k.RefType == nil {
			return prepared{}, reject(CodeInvalid, i, "a %s window takes no ref", w.Kind)
		}
		var ref Ref
		var ok1, ok2 bool
		ref.Type, ok1 = decodeString(rm["type"])
		ref.ID, ok2 = decodeString(rm["id"])
		if !ok1 || !ok2 || ref.Type != *k.RefType || ref.ID == "" || utf8.RuneCountInString(ref.ID) > 200 || stripControl(ref.ID) != ref.ID {
			return prepared{}, reject(CodeInvalid, i, "a %s window needs a ref of type %s with an id of 1 to 200 characters", w.Kind, *k.RefType)
		}
		w.Ref = &ref
	}
	if w.Rect, r = decodeRect(m["rect"], i); r != nil {
		return prepared{}, r
	}
	if r = checkSize(k, w.Rect, i); r != nil {
		return prepared{}, r
	}
	if raw, ok := m["z"]; ok {
		w.Z, _ = decodeString(raw)
		if r = checkZ(w.Z, i); r != nil {
			return prepared{}, r
		}
	}
	if raw, ok := m["state"]; ok {
		w.State, _ = decodeString(raw)
		if r = checkState(w.State, i); r != nil {
			return prepared{}, r
		}
	}
	if raw, ok := m["group_id"]; ok {
		if w.GroupID, r = decodeGroupRef(raw, i); r != nil {
			return prepared{}, r
		}
	}
	if raw, ok := m["title"]; ok {
		if w.Title, r = checkText(raw, i, "title", 0, MaxTitleRunes); r != nil {
			return prepared{}, r
		}
	}
	if raw, ok := m["locked"]; ok {
		if w.Locked, r = decodeBool(raw, i, "locked"); r != nil {
			return prepared{}, r
		}
	}
	if w.Props, r = canonicalProps(reg, w.Kind, m["props"], i); r != nil {
		return prepared{}, r
	}
	if w.Kind == "module" {
		if err := mods.ValidateWindow(w.Ref, w.Props); err != nil {
			return prepared{}, reject(CodeInvalid, i, "%v", err)
		}
	}
	// created_by, origin, version and updated_* from a client are ignored
	// (K1); the server stamps origin for the system actor only.
	if actor.Kind == ActorSystem && actor.Origin != nil {
		o := *actor.Origin
		w.Origin = &o
	}
	return prepared{k: KWinCreate, id: id, create: w}, nil
}

// guestKeys are what a space-scoped edit guest may set (K3).
var guestKeys = map[string]bool{"rect": true, "z": true, "state": true}

func prepWinSet(actor Actor, op Op, i int) (prepared, *Reject) {
	id, r := parseV7(op.ID, i, "id")
	if r != nil {
		return prepared{}, r
	}
	m, ok := decodeObject(op.P)
	if !ok || len(m) == 0 {
		return prepared{}, reject(CodeInvalid, i, "win.set needs at least one property")
	}
	if _, ok := m["ref"]; ok {
		return prepared{}, reject(CodeInvalid, i, "a window's ref never changes")
	}
	if _, ok := m["kind"]; ok {
		return prepared{}, reject(CodeInvalid, i, "a window's kind never changes")
	}
	if actor.Kind == ActorGuest {
		for k := range m {
			if !guestKeys[k] {
				return prepared{}, reject(CodeForbidden, i, "guests can move, restack and dock windows only")
			}
		}
	}
	p := &winPatch{}
	known := 0
	for k, raw := range m {
		switch k {
		case "rect":
			rect, r := decodeRect(raw, i)
			if r != nil {
				return prepared{}, r
			}
			p.Rect = &rect
		case "z":
			z, _ := decodeString(raw)
			if r := checkZ(z, i); r != nil {
				return prepared{}, r
			}
			p.Z = &z
		case "state":
			s, _ := decodeString(raw)
			if r := checkState(s, i); r != nil {
				return prepared{}, r
			}
			p.State = &s
		case "title":
			t, r := checkText(raw, i, "title", 0, MaxTitleRunes)
			if r != nil {
				return prepared{}, r
			}
			p.Title = &t
		case "locked":
			b, r := decodeBool(raw, i, "locked")
			if r != nil {
				return prepared{}, r
			}
			p.Locked = &b
		case "group_id":
			g, r := decodeGroupRef(raw, i)
			if r != nil {
				return prepared{}, r
			}
			p.GroupID, p.SetGroup = g, true
		case "props":
			// Checked against the window's kind in Apply, which knows it.
			if _, ok := decodeObject(raw); !ok {
				return prepared{}, reject(CodeInvalid, i, "props must be an object")
			}
			p.Props = raw
		default:
			continue // unknown fields are ignored (CONTRACTS rules)
		}
		known++
	}
	if known == 0 {
		return prepared{}, reject(CodeInvalid, i, "win.set needs at least one property")
	}
	return prepared{k: KWinSet, id: id, patch: p}, nil
}

func prepGroupCreate(space uuid.UUID, op Op, i int) (prepared, *Reject) {
	m, ok := decodeObject(op.Group)
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "group.create needs a group object")
	}
	idStr, _ := decodeString(m["id"])
	id, r := parseV7(idStr, i, "group id")
	if r != nil {
		return prepared{}, r
	}
	g := &groupCreate{ID: id, SpaceID: space}
	if raw, ok := m["space_id"]; ok && !isNull(raw) {
		s, _ := decodeString(raw)
		if sid, err := uuid.Parse(s); err != nil || sid != space {
			return prepared{}, reject(CodeInvalid, i, "the group's space_id is not this space")
		}
	}
	raw, ok := m["name"]
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "the group needs a name")
	}
	if g.Name, r = checkText(raw, i, "group name", 0, MaxGroupNameRunes); r != nil {
		return prepared{}, r
	}
	g.Z, _ = decodeString(m["z"])
	if r = checkZ(g.Z, i); r != nil {
		return prepared{}, r
	}
	return prepared{k: KGroupCreate, id: id, gcreate: g}, nil
}

func prepGroupSet(op Op, i int) (prepared, *Reject) {
	id, r := parseV7(op.ID, i, "id")
	if r != nil {
		return prepared{}, r
	}
	m, ok := decodeObject(op.P)
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "group.set needs at least one property")
	}
	p := &groupPatch{}
	if raw, ok := m["name"]; ok {
		n, r := checkText(raw, i, "group name", 0, MaxGroupNameRunes)
		if r != nil {
			return prepared{}, r
		}
		p.Name = &n
	}
	if raw, ok := m["z"]; ok {
		z, _ := decodeString(raw)
		if r := checkZ(z, i); r != nil {
			return prepared{}, r
		}
		p.Z = &z
	}
	if p.Name == nil && p.Z == nil {
		return prepared{}, reject(CodeInvalid, i, "group.set needs a name or z")
	}
	return prepared{k: KGroupSet, id: id, gpatch: p}, nil
}

func prepSpaceSet(op Op, i int) (prepared, *Reject) {
	m, ok := decodeObject(op.P)
	if !ok {
		return prepared{}, reject(CodeInvalid, i, "space.set needs a name or settings")
	}
	p := &spacePatch{}
	if raw, ok := m["name"]; ok {
		n, r := checkText(raw, i, "space name", 1, MaxSpaceNameRunes)
		if r != nil {
			return prepared{}, r
		}
		p.Name = &n
	}
	if raw, ok := m["settings"]; ok {
		sm, ok := decodeObject(raw)
		if !ok || len(sm) == 0 {
			return prepared{}, reject(CodeInvalid, i, "settings must be an object with grid, snap or background")
		}
		s := &SpaceSettings{}
		if g, ok := sm["grid"]; ok {
			var n float64
			if err := json.Unmarshal(g, &n); err != nil || n != math.Trunc(n) || n < 8 || n > 64 {
				return prepared{}, reject(CodeInvalid, i, "grid must be a whole number from 8 to 64")
			}
			v := int(n)
			s.Grid = &v
		}
		if b, ok := sm["snap"]; ok {
			v, r := decodeBool(b, i, "snap")
			if r != nil {
				return prepared{}, r
			}
			s.Snap = &v
		}
		if b, ok := sm["background"]; ok {
			v, _ := decodeString(b)
			if v != "dots" && v != "plain" && v != "grid" {
				return prepared{}, reject(CodeInvalid, i, "background must be dots, plain or grid")
			}
			s.Background = &v
		}
		if s.Grid == nil && s.Snap == nil && s.Background == nil {
			return prepared{}, reject(CodeInvalid, i, "settings must set grid, snap or background")
		}
		p.Settings = s
	}
	if p.Name == nil && p.Settings == nil {
		return prepared{}, reject(CodeInvalid, i, "space.set needs a name or settings")
	}
	return prepared{k: KSpaceSet, spatch: p}, nil
}

// authorize is the scope column of M §3.2 for guests, after the rows are
// loaded: a guest's window must be in the space, not deleted, and
// shareable (a loopback or private browser_embed isn't, K2). Anything else
// is not_found, so a guest never learns that an id exists.
func authorize(rows *Rows, actor Actor, ops []prepared) *Reject {
	if actor.Kind != ActorGuest {
		return nil
	}
	for i, p := range ops {
		w, ok := rows.Windows[p.id]
		if !ok || w.DeletedAt != nil || !w.Shareable || (w.Kind == "browser_embed" && privateURL(w.Props)) {
			return reject(CodeNotFound, i, "not found")
		}
	}
	return nil
}

// privateURL reports a browser_embed whose URL names a loopback, link-local
// or private host literally (K2's loopback rule; the projection applies the
// resolving check in P4).
func privateURL(props json.RawMessage) bool {
	var p struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(props, &p) != nil || p.URL == "" {
		return false
	}
	u, err := url.Parse(p.URL)
	if err != nil {
		return true
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified())
}
