package canvassync

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// fixture is an in-memory space for the pure half of the matrix: the same
// prepare and plan (authorize, module check, default z, Apply) Commit runs,
// on rows built here instead of loaded.
type fixture struct {
	space, other                              uuid.UUID
	notes, term, loop, gone, old, foreign, g1 uuid.UUID
	mod                                       uuid.UUID
}

func newFixture(t *testing.T) *fixture {
	return &fixture{
		space: v7(t), other: v7(t), notes: v7(t), term: v7(t), loop: v7(t), gone: v7(t), old: v7(t),
		foreign: v7(t), g1: v7(t), mod: v7(t),
	}
}

var t0 = time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)

func (f *fixture) rows(live int) *Rows {
	r := NewRows(SpaceRow{ID: f.space, Name: "S", Settings: Settings{Grid: 16, Snap: true, Background: "dots"}, Seq: 7})
	win := func(id uuid.UUID, kind string, shareable bool, props string) *WindowRow {
		k, _ := DefaultKinds().Lookup(kind)
		var ref *Ref
		if k.RefType != nil {
			ref = &Ref{Type: *k.RefType, ID: "r-" + id.String()[:8]}
		}
		w := &WindowRow{ID: id, SpaceID: f.space, Kind: kind, Shareable: shareable, Ref: ref,
			Rect: Rect{W: k.Default.W, H: k.Default.H}, Z: "V", State: "normal", Props: raw(props),
			CreatedBy: ActorRef{ActorMember, "u"}, UpdatedBy: ActorRef{ActorMember, "u"}, CreatedAt: t0, UpdatedAt: t0}
		r.Windows[id] = w
		return w
	}
	win(f.notes, "notes", true, `{}`)
	win(f.term, "terminal_local", false, `{}`)
	win(f.loop, "browser_embed", true, `{"url":"http://127.0.0.1:5173/"}`)
	win(f.mod, "module", true, `{"path":"/lab"}`).Ref = &Ref{Type: "module_page", ID: "contentlab:home"}
	d := t0.Add(-time.Hour)
	win(f.gone, "notes", true, `{}`).DeletedAt = &d
	o := t0.Add(-31 * 24 * time.Hour)
	win(f.old, "notes", true, `{}`).DeletedAt = &o
	r.TakenWindows[f.foreign] = true
	r.Groups[f.g1] = &GroupRow{ID: f.g1, SpaceID: f.space, Name: "G", Z: "V", Version: 3, CreatedAt: t0}
	r.Live = live
	return r
}

// run is Commit without the database.
func (f *fixture) run(t *testing.T, rows *Rows, a Actor, mods Modules, ops ...Op) (Entry, error) {
	t.Helper()
	if mods == nil {
		mods = defaultModules{}
	}
	prep, rej := prepare(DefaultKinds(), mods, f.space, a, v7(t), 0, ops)
	if rej != nil {
		return Entry{}, rej
	}
	e, _, _, err := plan(rows, a, v7(t), prep, mods, "", rows.Space.Seq+1, t0)
	return e, err
}

// pathModules is a fake of P's registry: contentlab owns /lab/**.
type pathModules struct{ reserved map[string]bool }

func (m pathModules) Reserved(kind string) bool { return m.reserved[kind] }
func (m pathModules) ValidateWindow(ref *Ref, props json.RawMessage) error {
	var p struct{ Path string }
	_ = json.Unmarshal(props, &p)
	if ref == nil || !strings.HasPrefix(ref.ID, "contentlab:") || !strings.HasPrefix(p.Path, "/lab") {
		return errors.New("that path isn't in the module")
	}
	return nil
}

func winJSON(id uuid.UUID, kind, ref, rect, extra string) Op {
	s := fmt.Sprintf(`{"id":%q,"kind":%q,"ref":%s,"rect":%s,"props":{}%s}`, id, kind, ref, rect, extra)
	return Op{K: KWinCreate, Window: raw(s)}
}

func setJSON(id uuid.UUID, p string) Op { return Op{K: KWinSet, ID: id.String(), P: raw(p)} }

// M-03: the validation table of M §3.2.
func TestValidateOpMatrix(t *testing.T) {
	f := newFixture(t)
	member := Member("u1")
	system := System("dispatch-1")
	agent := Actor{Kind: ActorAgent, ID: "agent-1"}
	guest := func(role string, window uuid.UUID) Actor {
		return Actor{Kind: ActorGuest, ID: "g1", Guest: &GuestScope{Role: role, WindowID: window}}
	}
	spaceEdit, spaceView, spaceComment := guest(GuestEdit, uuid.Nil), guest(GuestView, uuid.Nil), guest(GuestComment, uuid.Nil)
	winEdit := guest(GuestEdit, f.notes)
	noteRef := `{"type":"notes_doc","id":"n1"}`
	rect := `{"x":0,"y":0,"w":400,"h":300}`
	move := `{"rect":{"x":5,"y":5,"w":400,"h":300}}`
	newNotes := func() Op { return winJSON(v7(t), "notes", noteRef, rect, "") }

	type tc struct {
		name   string
		actor  Actor
		live   int
		mods   Modules
		ops    []Op
		code   string // "" = committed
		reason string
	}
	cases := []tc{
		// Role x op x scope.
		{"member creates", member, 0, nil, []Op{newNotes()}, "", ""},
		{"member sets", member, 0, nil, []Op{setJSON(f.notes, `{"title":"t"}`)}, "", ""},
		{"member deletes", member, 0, nil, []Op{DeleteWindow(f.notes)}, "", ""},
		{"member restores", member, 0, nil, []Op{RestoreWindow(f.gone)}, "", ""},
		{"member groups", member, 0, nil, []Op{CreateGroup(v7(t), "G2", "W"), SetGroup(f.g1, ptr("G1"), nil), DeleteGroup(f.g1)}, "", ""},
		{"member space.set", member, 0, nil, []Op{SetSpace(ptr("New name"), &SpaceSettings{Grid: ptr(24)})}, "", ""},
		{"system creates", system, 0, nil, []Op{newNotes()}, "", ""},
		{"agent sets", agent, 0, nil, []Op{setJSON(f.notes, move)}, "", ""},
		{"agent creates", agent, 0, nil, []Op{newNotes()}, CodeForbidden, ""},
		{"agent deletes", agent, 0, nil, []Op{DeleteWindow(f.notes)}, CodeForbidden, ""},
		{"view guest sets", spaceView, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},
		{"comment guest sets", spaceComment, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},
		{"space edit guest moves", spaceEdit, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":1,"y":1,"w":400,"h":300},"z":"W","state":"minimized"}`)}, "", ""},
		{"space edit guest titles", spaceEdit, 0, nil, []Op{setJSON(f.notes, `{"title":"x"}`)}, CodeForbidden, ""},
		{"space edit guest props", spaceEdit, 0, nil, []Op{setJSON(f.notes, `{"props":{}}`)}, CodeForbidden, ""},
		{"space edit guest unknown key", spaceEdit, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":1,"y":1,"w":400,"h":300},"color":"red"}`)}, CodeForbidden, ""},
		{"space edit guest creates", spaceEdit, 0, nil, []Op{newNotes()}, CodeForbidden, ""},
		{"space edit guest deletes", spaceEdit, 0, nil, []Op{DeleteWindow(f.notes)}, CodeForbidden, ""},
		{"space edit guest restores", spaceEdit, 0, nil, []Op{RestoreWindow(f.gone)}, CodeForbidden, ""},
		{"space edit guest groups", spaceEdit, 0, nil, []Op{CreateGroup(v7(t), "G", "V")}, CodeForbidden, ""},
		{"space edit guest space.set", spaceEdit, 0, nil, []Op{SetSpace(ptr("x"), nil)}, CodeForbidden, ""},
		{"window edit guest moves", winEdit, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},
		{"guest on non-shareable", spaceEdit, 0, nil, []Op{setJSON(f.term, `{"rect":{"x":1,"y":1,"w":400,"h":300}}`)}, CodeNotFound, ""},
		{"guest on loopback embed", spaceEdit, 0, nil, []Op{setJSON(f.loop, `{"rect":{"x":1,"y":1,"w":500,"h":400}}`)}, CodeNotFound, ""},
		{"guest on deleted", spaceEdit, 0, nil, []Op{setJSON(f.gone, move)}, CodeNotFound, ""},
		{"guest on other space", spaceEdit, 0, nil, []Op{setJSON(f.foreign, move)}, CodeNotFound, ""},
		{"guest on unknown id", spaceEdit, 0, nil, []Op{setJSON(v7(t), move)}, CodeNotFound, ""},
		{"guest without scope", Actor{Kind: ActorGuest, ID: "g"}, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},
		{"unknown actor kind", Actor{Kind: "robot", ID: "r"}, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},
		{"actor without id", Actor{Kind: ActorMember}, 0, nil, []Op{setJSON(f.notes, move)}, CodeForbidden, ""},

		// Numbers.
		{"non-finite x", member, 0, nil, []Op{winJSON(v7(t), "notes", noteRef, `{"x":1e999,"y":0,"w":400,"h":300}`, "")}, CodeInvalid, ""},
		{"string x", member, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":"1","y":0,"w":400,"h":300}}`)}, CodeInvalid, ""},
		{"missing h", member, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":1,"y":0,"w":400}}`)}, CodeInvalid, ""},
		{"w below min", member, 0, nil, []Op{winJSON(v7(t), "notes", noteRef, `{"x":0,"y":0,"w":239,"h":300}`, "")}, CodeInvalid, ""},
		{"h above max", member, 0, nil, []Op{winJSON(v7(t), "notes", noteRef, `{"x":0,"y":0,"w":400,"h":2001}`, "")}, CodeInvalid, ""},
		{"set below min", member, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":0,"y":0,"w":10,"h":10}}`)}, CodeInvalid, ""},
		{"set w at max", member, 0, nil, []Op{setJSON(f.notes, `{"rect":{"x":0,"y":0,"w":1200,"h":2000}}`)}, "", ""},

		// z.
		{"z 64 chars", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"z":%q}`, rep("a", 64)))}, "", ""},
		{"z 65 chars", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"z":%q}`, rep("a", 65)))}, CodeInvalid, ""},
		{"z outside alphabet", member, 0, nil, []Op{setJSON(f.notes, `{"z":"a-b"}`)}, CodeInvalid, ""},
		{"z empty", member, 0, nil, []Op{setJSON(f.notes, `{"z":""}`)}, CodeInvalid, ""},

		// Props.
		{"props at 8 KB", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"props":{"t":%q}}`, rep("x", MaxPropsBytes-8)))}, "", ""},
		{"props 8 KB + 1", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"props":{"t":%q}}`, rep("x", MaxPropsBytes-7)))}, CodeInvalid, ""},
		{"create props 8 KB + 1", member, 0, nil, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"notes","ref":%s,"rect":%s,"props":{"t":%q}}`, v7(t), noteRef, rect, rep("x", MaxPropsBytes-7)))}}, CodeInvalid, ""},
		{"props fail the kind schema", member, 0, nil, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"brain","ref":{"type":"brain","id":"b"},"rect":{"x":0,"y":0,"w":600,"h":600},"props":{"level":"x"}}`, v7(t)))}}, CodeInvalid, ""},
		{"props not an object", member, 0, nil, []Op{setJSON(f.notes, `{"props":[1]}`)}, CodeInvalid, ""},
		{"terminal props with a cwd", member, 0, nil, []Op{setJSON(f.term, `{"props":{"cwd":"/Users/x"}}`)}, CodeInvalid, ""},

		// ref and kind.
		{"set changes ref", member, 0, nil, []Op{setJSON(f.notes, `{"ref":{"type":"notes_doc","id":"other"}}`)}, CodeInvalid, ""},
		{"set changes kind", member, 0, nil, []Op{setJSON(f.notes, `{"kind":"video"}`)}, CodeInvalid, ""},
		{"create with the wrong ref type", member, 0, nil, []Op{winJSON(v7(t), "notes", `{"type":"board","id":"b"}`, rect, "")}, CodeInvalid, ""},
		{"create without a needed ref", member, 0, nil, []Op{winJSON(v7(t), "notes", `null`, rect, "")}, CodeInvalid, ""},
		{"embed with a ref", member, 0, nil, []Op{winJSON(v7(t), "browser_embed", `{"type":"x","id":"y"}`, `{"x":0,"y":0,"w":800,"h":600}`, "")}, CodeInvalid, ""},
		{"embed without a ref", member, 0, nil, []Op{winJSON(v7(t), "browser_embed", `null`, `{"x":0,"y":0,"w":800,"h":600}`, "")}, "", ""},
		{"unknown kind", member, 0, nil, []Op{winJSON(v7(t), "spreadsheet", `null`, rect, "")}, CodeInvalid, ""},
		{"other space_id", member, 0, nil, []Op{winJSON(v7(t), "notes", noteRef, rect, fmt.Sprintf(`,"space_id":%q`, f.other))}, CodeInvalid, ""},

		// Batch size and ids.
		{"0 ops", member, 0, nil, nil, CodeInvalid, ""},
		{"100 ops", member, 0, nil, repeatOp(setJSON(f.notes, `{"title":"t"}`), 100), "", ""},
		{"101 ops", member, 0, nil, repeatOp(setJSON(f.notes, `{"title":"t"}`), 101), CodeInvalid, ""},
		{"window id not v7", member, 0, nil, []Op{winJSON(uuid.New(), "notes", noteRef, rect, "")}, CodeInvalid, ""},
		{"set id not a uuid", member, 0, nil, []Op{{K: KWinSet, ID: "w1", P: raw(`{"title":"t"}`)}}, CodeInvalid, ""},
		{"unknown op", member, 0, nil, []Op{{K: "win.move", ID: f.notes.String()}}, CodeInvalid, ""},
		{"empty win.set", member, 0, nil, []Op{setJSON(f.notes, `{}`)}, CodeInvalid, ""},
		{"only unknown keys", member, 0, nil, []Op{setJSON(f.notes, `{"color":"red"}`)}, CodeInvalid, ""},
		{"reused window id", member, 0, nil, []Op{winJSON(f.notes, "notes", noteRef, rect, "")}, CodeConflict, ""},
		{"id used by another space", member, 0, nil, []Op{winJSON(f.foreign, "notes", noteRef, rect, "")}, CodeConflict, ""},
		{"set on another space's window", member, 0, nil, []Op{setJSON(f.foreign, `{"title":"t"}`)}, CodeNotFound, ""},
		{"unknown group", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"group_id":%q}`, v7(t)))}, CodeNotFound, ""},
		{"join group", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"group_id":%q}`, f.g1))}, "", ""},
		{"leave group", member, 0, nil, []Op{setJSON(f.notes, `{"group_id":null}`)}, "", ""},
		{"delete twice", member, 0, nil, []Op{DeleteWindow(f.notes), DeleteWindow(f.notes)}, CodeNotFound, ""},
		{"restore after 30 days", member, 0, nil, []Op{RestoreWindow(f.old)}, CodeNotFound, ""},

		// Strings.
		{"title 200", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"title":%q}`, rep("é", 200)))}, "", ""},
		{"title 201", member, 0, nil, []Op{setJSON(f.notes, fmt.Sprintf(`{"title":%q}`, rep("é", 201)))}, CodeInvalid, ""},
		{"space name 121", member, 0, nil, []Op{SetSpace(ptr(rep("n", 121)), nil)}, CodeInvalid, ""},
		{"space name empty", member, 0, nil, []Op{SetSpace(ptr(""), nil)}, CodeInvalid, ""},
		{"grid 7", member, 0, nil, []Op{SetSpace(nil, &SpaceSettings{Grid: ptr(7)})}, CodeInvalid, ""},
		{"group name 81", member, 0, nil, []Op{CreateGroup(v7(t), rep("g", 81), "V")}, CodeInvalid, ""},

		// Space full (K1 limits.max_windows, CR52).
		{"250th window", member, 249, nil, []Op{newNotes()}, "", ""},
		{"251st window", member, 250, nil, []Op{newNotes()}, CodeConflict, ReasonSpaceFull},
		{"two creates over the cap", member, 249, nil, []Op{newNotes(), newNotes()}, CodeConflict, ReasonSpaceFull},
		{"restore into a full space", member, 250, nil, []Op{RestoreWindow(f.gone)}, CodeConflict, ReasonSpaceFull},
		{"delete then create when full", member, 250, nil, []Op{DeleteWindow(f.notes), newNotes()}, "", ""},

		// Kinds (K2, CP-P5) and P's module hooks.
		{"reserved whatsapp", member, 0, nil, []Op{winJSON(v7(t), "whatsapp", `{"type":"chat_bridge","id":"c"}`, `{"x":0,"y":0,"w":400,"h":400}`, "")}, CodeInvalid, ""},
		{"reserved user_module", member, 0, nil, []Op{winJSON(v7(t), "user_module", `{"type":"module_page","id":"x:y"}`, `{"x":0,"y":0,"w":600,"h":400}`, "")}, CodeInvalid, ""},
		{"reserved by P's hook", member, 0, pathModules{reserved: map[string]bool{"notes": true}}, []Op{newNotes()}, CodeInvalid, ""},
		{"module path inside", member, 0, pathModules{}, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"module","ref":{"type":"module_page","id":"contentlab:home"},"rect":{"x":0,"y":0,"w":800,"h":600},"props":{"path":"/lab/breakouts"}}`, v7(t)))}}, "", ""},
		{"module path outside its module", member, 0, pathModules{}, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"module","ref":{"type":"module_page","id":"contentlab:home"},"rect":{"x":0,"y":0,"w":800,"h":600},"props":{"path":"/settings/secrets"}}`, v7(t)))}}, CodeInvalid, ""},
		{"module set path outside", member, 0, pathModules{}, []Op{setJSON(f.mod, `{"props":{"path":"/settings"}}`)}, CodeInvalid, ""},
		{"module set path inside", member, 0, pathModules{}, []Op{setJSON(f.mod, `{"props":{"path":"/lab/x"}}`)}, "", ""},
		{"module without a path (default hook)", member, 0, nil, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"module","ref":{"type":"module_page","id":"contentlab:home"},"rect":{"x":0,"y":0,"w":800,"h":600},"props":{"path":"lab"}}`, v7(t)))}}, CodeInvalid, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := f.run(t, f.rows(c.live), c.actor, c.mods, c.ops...)
			if c.code == "" {
				if err != nil {
					t.Fatalf("want committed, got %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("want %s, committed", c.code)
			}
			r := asReject(t, err)
			if r.Code != c.code || r.Reason != c.reason {
				t.Fatalf("got %s/%s (%s), want %s/%s", r.Code, r.Reason, r.Message, c.code, c.reason)
			}
		})
	}

	t.Run("clamp", func(t *testing.T) {
		rows := f.rows(0)
		if _, err := f.run(t, rows, member, nil, setJSON(f.notes, `{"rect":{"x":5e6,"y":-7e6,"w":400,"h":300}}`)); err != nil {
			t.Fatal(err)
		}
		if r := rows.Windows[f.notes].Rect; r.X != MaxCoord || r.Y != -MaxCoord {
			t.Fatalf("not clamped: %+v", r)
		}
	})
	t.Run("title control characters stripped", func(t *testing.T) {
		rows := f.rows(0)
		if _, err := f.run(t, rows, member, nil, setJSON(f.notes, `{"title":"a\u0000b\u001bc\u007fd\u0085e"}`)); err != nil {
			t.Fatal(err)
		}
		if got := rows.Windows[f.notes].Title; got != "abcde" {
			t.Fatalf("title %q", got)
		}
	})
	t.Run("system origin stamped, client origin ignored", func(t *testing.T) {
		rows := f.rows(0)
		id := v7(t)
		o := &Origin{DispatchID: v7(t), AgentID: uuid.New()}
		sys := Actor{Kind: ActorSystem, ID: o.DispatchID.String(), Origin: o}
		if _, err := f.run(t, rows, sys, nil, winJSON(id, "notes", noteRef, rect, `,"created_by":{"kind":"member","id":"x"}`)); err != nil {
			t.Fatal(err)
		}
		w := rows.Windows[id]
		if w.Origin == nil || *w.Origin != *o || w.CreatedBy != (ActorRef{ActorSystem, sys.ID}) {
			t.Fatalf("window %+v", w)
		}
		id2 := v7(t)
		forged := fmt.Sprintf(`,"origin":{"dispatch_id":%q,"agent_id":%q}`, v7(t), uuid.New())
		if _, err := f.run(t, rows, member, nil, winJSON(id2, "notes", noteRef, rect, forged)); err != nil {
			t.Fatal(err)
		}
		if rows.Windows[id2].Origin != nil || rows.Windows[id2].CreatedBy.Kind != ActorMember {
			t.Fatalf("client origin kept: %+v", rows.Windows[id2])
		}
	})
	t.Run("defaults and normalised journal", func(t *testing.T) {
		rows := f.rows(0)
		e, err := f.run(t, rows, member, nil, newNotes(), newNotes())
		if err != nil {
			t.Fatal(err)
		}
		var a, b winCreate
		_ = json.Unmarshal(e.Ops[0].Window, &a)
		_ = json.Unmarshal(e.Ops[1].Window, &b)
		if a.Z != "V" || b.Z != "W" || a.State != "normal" || a.SpaceID != f.space {
			t.Fatalf("defaults: %+v %+v", a, b)
		}
	})
	t.Run("group delete frees its windows", func(t *testing.T) {
		rows := f.rows(0)
		g := f.g1
		rows.Windows[f.notes].GroupID = &g
		if _, err := f.run(t, rows, member, nil, DeleteGroup(f.g1)); err != nil {
			t.Fatal(err)
		}
		if rows.Windows[f.notes].GroupID != nil || rows.Groups[f.g1].DeletedAt == nil || rows.Windows[f.notes].Version != 8 {
			t.Fatalf("window %+v group %+v", rows.Windows[f.notes], rows.Groups[f.g1])
		}
	})
}

func repeatOp(op Op, n int) []Op {
	out := make([]Op, n)
	for i := range out {
		out[i] = op
	}
	return out
}

// M-03 against the database: the 251st window and a reserved kind through
// Commit itself, and the wire shape of a reject.
func TestValidateViaCommit(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	for batch := 0; batch < 3; batch++ {
		n := 100
		if batch == 2 {
			n = 50
		}
		ops := make([]Op, n)
		for i := range ops {
			ops[i] = CreateWindow(notesWindow(v7(t), float64(batch*100+i)*10))
		}
		e.commit(t, space, ops...)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_windows WHERE space_id = $1 AND deleted_at IS NULL`, space); n != 250 {
		t.Fatalf("windows %d", n)
	}
	_, err := Commit(e.ctx, e.app, space, e.member(), v7(t), 3, []Op{CreateWindow(notesWindow(v7(t), 0))})
	r := asReject(t, err)
	if r.Code != CodeConflict || r.Reason != ReasonSpaceFull || r.Status() != 409 {
		t.Fatalf("251st: %+v", r)
	}
	// Closed windows count; deleted ones don't.
	var first uuid.UUID
	_ = e.owner.QueryRow(e.ctx, `SELECT id FROM fos_canvas_windows WHERE space_id = $1 ORDER BY id LIMIT 1`, space).Scan(&first)
	e.commit(t, space, SetWindow(first, WindowPatch{State: ptr("docked")}))
	if _, err := Commit(e.ctx, e.app, space, e.member(), v7(t), 4, []Op{CreateWindow(notesWindow(v7(t), 0))}); err == nil {
		t.Fatal("a closed window freed a slot")
	}
	e.commit(t, space, DeleteWindow(first))
	e.commit(t, space, CreateWindow(notesWindow(v7(t), 0)))

	_, err = Commit(e.ctx, e.app, space, e.member(), v7(t), 0, []Op{{K: KWinCreate, Window: raw(fmt.Sprintf(`{"id":%q,"kind":"whatsapp","ref":{"type":"chat_bridge","id":"c"},"rect":{"x":0,"y":0,"w":400,"h":400},"props":{}}`, v7(t)))}})
	if r := asReject(t, err); r.Code != CodeInvalid || r.Status() != 400 {
		t.Fatalf("reserved: %+v", r)
	}
	// A space of another workspace, or none, is not_found.
	other := newEnv(t)
	foreign := other.space(t)
	_, err = Commit(e.ctx, e.app, foreign, e.member(), v7(t), 0, []Op{CreateWindow(notesWindow(v7(t), 0))})
	if r := asReject(t, err); r.Code != CodeNotFound || r.Status() != 404 {
		t.Fatalf("foreign space: %+v", r)
	}
	if _, err := Commit(e.ctx, e.app, v7(t), e.member(), v7(t), 0, []Op{CreateWindow(notesWindow(v7(t), 0))}); asReject(t, err).Code != CodeNotFound {
		t.Fatalf("no space: %v", err)
	}
	// No scope, no commit.
	if _, err := Commit(t.Context(), e.app, space, e.member(), v7(t), 0, []Op{CreateWindow(notesWindow(v7(t), 0))}); err == nil {
		t.Fatal("committed without a workspace scope")
	}
}

func TestParseOps(t *testing.T) {
	ops, err := ParseOps([]json.RawMessage{raw(`{"k":"win.delete","id":"0193b0a0-0000-7000-8000-000000000001"}`), raw(`{"k":"space.set","p":{"name":"x"}}`)})
	if err != nil || len(ops) != 2 || ops[0].K != KWinDelete || string(ops[1].P) != `{"name":"x"}` {
		t.Fatalf("%+v %v", ops, err)
	}
	for _, bad := range [][]json.RawMessage{nil, {raw(`[]`)}, {raw(`{"k":"win.set","id":7}`)}, repeatRaw(101)} {
		if _, err := ParseOps(bad); err == nil || asReject(t, err).Code != CodeInvalid {
			t.Fatalf("%s: %v", bad, err)
		}
	}
}

func repeatRaw(n int) []json.RawMessage {
	out := make([]json.RawMessage, n)
	for i := range out {
		out[i] = raw(`{"k":"win.delete","id":"x"}`)
	}
	return out
}
