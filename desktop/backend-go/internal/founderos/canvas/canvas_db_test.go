package canvas_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/canvas"
	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// C's routes on the real stack: founderos.Build, Postgres with RLS as
// fos_app, and the upstream session middleware.

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	svc    *canvas.Service
	engine *gin.Engine
	ws     uuid.UUID
	owner  fostest.User
	admin  fostest.User
	member fostest.User
	other  fostest.User // a second member
}

func newEnv(t *testing.T) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "canvas-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true, "stripe": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, svc: canvas.From(d), engine: gin.New()}
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "canvas-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "canvas "+t.Name())
	e.admin, e.member, e.other = fostest.NewUser(t, pool, "canvas-admin"), fostest.NewUser(t, pool, "canvas-member"), fostest.NewUser(t, pool, "canvas-other")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	fostest.AddMember(t, pool, e.ws, e.other, "member")
	return e
}

type resp struct {
	status int
	raw    string
	body   map[string]any
}

func (e *env) call(method, path string, u fostest.User, body any) resp {
	return e.callWS(method, path, u, body, e.ws)
}

func (e *env) callWS(method, path string, u fostest.User, body any, ws uuid.UUID) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, "/api/v1/fos/canvas"+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

func want(t *testing.T, r resp, status int) resp {
	t.Helper()
	if r.status != status {
		t.Fatalf("status %d, want %d: %s", r.status, status, r.raw)
	}
	return r
}

func wantErr(t *testing.T, r resp, status int, code, reason string) {
	t.Helper()
	if r.status != status {
		t.Fatalf("status %d, want %d: %s", r.status, status, r.raw)
	}
	er, _ := r.body["error"].(map[string]any)
	if er["code"] != code {
		t.Fatalf("code %v, want %s: %s", er["code"], code, r.raw)
	}
	if reason != "" && er["reason"] != reason {
		t.Fatalf("reason %v, want %s: %s", er["reason"], reason, r.raw)
	}
}

func str(m map[string]any, k string) string { s, _ := m[k].(string); return s }

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (e *env) space(u fostest.User) string {
	e.t.Helper()
	return str(want(e.t, e.call("GET", "/spaces/default", u, nil), 200).body, "id")
}

// seedWindow inserts a window row as the table owner, for the read paths'
// tests. Production code never writes window rows outside canvassync.Commit
// (CR40); this test helper stands in for a committed create.
func (e *env) seedWindow(space string, kind string, x, y float64, state string) uuid.UUID {
	e.t.Helper()
	id, _ := uuid.NewV7()
	refType, refID := any(nil), any(nil)
	k, _ := canvassync.DefaultKinds().Lookup(kind)
	if k.RefType != nil {
		refType, refID = *k.RefType, "ref-"+id.String()[:8]
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_canvas_windows
		(id, workspace_id, space_id, kind, shareable, ref_type, ref_id, x, y, w, h, z, state, title, props, created_by_kind, created_by_id, updated_by_kind, updated_by_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'a0', $12, 'Seeded', '{}', 'member', $13, 'member', $13)`,
		id, e.ws, space, kind, k.Shareable, refType, refID, x, y, k.Default.W, k.Default.H, state, e.owner.ID); err != nil {
		e.t.Fatalf("seed window: %v", err)
	}
	return id
}

// ---- C-70 spaces ----

func TestDefaultSpacePerMember(t *testing.T) {
	e := newEnv(t)
	a := e.space(e.owner)
	if a2 := e.space(e.owner); a2 != a {
		t.Fatalf("the default space was made twice: %s then %s", a, a2)
	}
	b := e.space(e.member)
	if b == a {
		t.Fatal("two members share one default space")
	}
	r := want(t, e.call("GET", "/spaces/default", e.member, nil), 200).body
	if r["name"] != "Work" || r["default"] != true || r["seq"].(float64) != 0 {
		t.Fatalf("default space: %v", r)
	}
	lim := r["limits"].(map[string]any)
	if lim["max_windows"].(float64) != 250 {
		t.Fatalf("limits: %v", lim)
	}
	st := r["settings"].(map[string]any)
	if st["grid"].(float64) != 16 || st["snap"] != true || st["background"] != "dots" {
		t.Fatalf("settings: %v", st)
	}
	// Concurrent first visits make one space.
	c := fostest.NewUser(t, e.pool, "canvas-race")
	fostest.AddMember(t, e.pool, e.ws, c, "member")
	var wg sync.WaitGroup
	ids := make([]string, 8)
	for i := range ids {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ids[i] = str(e.call("GET", "/spaces/default", c, nil).body, "id")
		}(i)
	}
	wg.Wait()
	for _, id := range ids {
		if id != ids[0] || id == "" {
			t.Fatalf("concurrent first visits: %v", ids)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_canvas_spaces WHERE owner_user_id = $1 AND is_default`, c.ID); n != 1 {
		t.Fatalf("%d default spaces", n)
	}
	// Every member's spaces are visible to every member (Q-C-2).
	list := want(t, e.call("GET", "/spaces", e.other, nil), 200).body["spaces"].([]any)
	if len(list) < 3 {
		t.Fatalf("listed %d spaces", len(list))
	}
}

func TestSpacesCRUD(t *testing.T) {
	e := newEnv(t)
	r := want(t, e.call("POST", "/spaces", e.member, map[string]any{"name": "  Launch week  "}), 201).body
	id := str(r, "id")
	if r["name"] != "Launch week" || r["default"] != false || uuid.MustParse(id).Version() != 7 {
		t.Fatalf("created: %v", r)
	}
	wantErr(t, e.call("POST", "/spaces", e.member, map[string]any{"name": ""}), 400, "invalid", "")
	wantErr(t, e.call("POST", "/spaces", e.member, map[string]any{"name": strings.Repeat("x", 121)}), 400, "invalid", "")
	wantErr(t, e.call("POST", "/spaces", e.member, map[string]any{}), 400, "invalid", "")
	list := want(t, e.call("GET", "/spaces", e.member, nil), 200).body["spaces"].([]any)
	found := false
	for _, s := range list {
		found = found || str(s.(map[string]any), "id") == id
	}
	if !found {
		t.Fatal("the new space isn't listed")
	}
	// Rename is a space.set op through canvassync.Commit (CR40): without the
	// commit path it answers unavailable and writes nothing.
	if !hasCommit(e) {
		wantErr(t, e.call("PATCH", "/"+id, e.member, map[string]any{"name": "Renamed"}), 503, "unavailable", "commit_unavailable")
	} else {
		r = want(t, e.call("PATCH", "/"+id, e.member, map[string]any{"name": "Renamed", "settings": map[string]any{"grid": 24}}), 200).body
		if r["name"] != "Renamed" || r["settings"].(map[string]any)["grid"].(float64) != 24 || r["seq"].(float64) != 1 {
			t.Fatalf("renamed: %v", r)
		}
	}
	want(t, e.call("DELETE", "/"+id, e.member, nil), 204)
	wantErr(t, e.call("GET", "/"+id+"/state", e.member, nil), 404, "not_found", "")
	wantErr(t, e.call("DELETE", "/"+id, e.member, nil), 404, "not_found", "")
	wantErr(t, e.call("GET", "/"+uuid.NewString()+"/state", e.member, nil), 404, "not_found", "")
	wantErr(t, e.call("GET", "/not-a-uuid/state", e.member, nil), 404, "not_found", "")
}

func TestSpaceDeleteRole(t *testing.T) {
	e := newEnv(t)
	id := str(want(t, e.call("POST", "/spaces", e.member, map[string]any{"name": "Mine"}), 201).body, "id")
	wantErr(t, e.call("DELETE", "/"+id, e.other, nil), 403, "forbidden", "")
	want(t, e.call("DELETE", "/"+id, e.admin, nil), 204)
	id2 := str(want(t, e.call("POST", "/spaces", e.member, map[string]any{"name": "Mine too"}), 201).body, "id")
	want(t, e.call("DELETE", "/"+id2, e.member, nil), 204)
	// A member's Work space can't be deleted, by anyone.
	def := e.space(e.member)
	wantErr(t, e.call("DELETE", "/"+def, e.owner, nil), 409, "conflict", "default_space")
}

// ---- state, trash ----

func TestStateReadsLiveWindows(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	w1 := e.seedWindow(sp, "notes", 0, 0, "normal")
	e.seedWindow(sp, "browser_embed", 500, 0, "docked")
	gone := e.seedWindow(sp, "table", 900, 0, "normal")
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_canvas_windows SET deleted_at = now() WHERE id = $1`, gone); err != nil {
		t.Fatal(err)
	}
	st := want(t, e.call("GET", "/"+sp+"/state", e.member, nil), 200).body
	wins := st["windows"].([]any)
	if len(wins) != 2 {
		t.Fatalf("want the 2 live windows (closed included, deleted not), got %d", len(wins))
	}
	for _, w := range wins {
		m := w.(map[string]any)
		if _, ok := m["shareable"]; ok {
			t.Fatal("shareable is never on the wire (K1)")
		}
		if str(m, "id") == w1.String() {
			ref := m["ref"].(map[string]any)
			if ref["type"] != "notes_doc" || m["rect"].(map[string]any)["w"].(float64) != 400 {
				t.Fatalf("window: %v", m)
			}
		}
	}
	tr := want(t, e.call("GET", "/"+sp+"/trash", e.member, nil), 200).body["windows"].([]any)
	if len(tr) != 1 || str(tr[0].(map[string]any), "id") != gone.String() {
		t.Fatalf("trash: %v", tr)
	}
}

// C-23: the nightly purge removes windows deleted more than 30 days ago.
func TestPurgeAfter30Days(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	old := e.seedWindow(sp, "notes", 0, 0, "normal")
	recent := e.seedWindow(sp, "notes", 500, 0, "normal")
	keep := e.seedWindow(sp, "notes", 1000, 0, "normal")
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE fos_canvas_windows SET deleted_at = now() - interval '30 days 1 minute' WHERE id = $1`, old); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE fos_canvas_windows SET deleted_at = now() - interval '29 days 23 hours' WHERE id = $1`, recent); err != nil {
		t.Fatal(err)
	}
	n, err := e.svc.PurgeOnce(platform.JobScope(ctx, e.ws, canvas.PurgeJob))
	if err != nil || n != 1 {
		t.Fatalf("purged %d, %v; want 1", n, err)
	}
	if e.count(`SELECT count(*) FROM fos_canvas_windows WHERE id = ANY($1)`, []uuid.UUID{old, recent, keep}) != 2 {
		t.Fatal("wrong rows purged")
	}
	if p, ok := e.d.Jobs.Policy(canvas.PurgeJob); !ok || p != platform.DemoFake {
		t.Fatalf("the purge job declares no demo policy: %v %v", p, ok)
	}
}

// ---- C-83 viewports ----

func TestViewportPersonal(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	r := want(t, e.call("GET", "/"+sp+"/viewport", e.member, nil), 200).body
	if r["zoom"].(float64) != 1 || r["view"] != "space" {
		t.Fatalf("default viewport: %v", r)
	}
	want(t, e.call("PUT", "/"+sp+"/viewport", e.owner, map[string]any{"x": -120.5, "y": 40, "zoom": 0.75, "view": "grid"}), 204)
	want(t, e.call("PUT", "/"+sp+"/viewport", e.member, map[string]any{"x": 9, "y": 9, "zoom": 1.5}), 204)
	a := want(t, e.call("GET", "/"+sp+"/viewport", e.owner, nil), 200).body
	if a["x"].(float64) != -120.5 || a["zoom"].(float64) != 0.75 || a["view"] != "grid" || a["user_id"] != e.owner.ID {
		t.Fatalf("owner's viewport: %v", a)
	}
	b := want(t, e.call("GET", "/"+sp+"/viewport", e.member, nil), 200).body
	if b["x"].(float64) != 9 || b["view"] != "space" {
		t.Fatalf("A's viewport reached B: %v", b)
	}
	for _, bad := range []map[string]any{{"x": 0, "y": 0, "zoom": 3}, {"x": 2e6, "y": 0, "zoom": 1}, {"x": 0, "y": 0}, {"x": 0, "y": 0, "zoom": 1, "view": "map"}} {
		wantErr(t, e.call("PUT", "/"+sp+"/viewport", e.owner, bad), 400, "invalid", "")
	}
}

// ---- C-62 layouts ----

func TestLayoutsCRUD(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	w1 := e.seedWindow(sp, "notes", 0, 0, "normal")
	e.seedWindow(sp, "notes", 500, 0, "minimized")
	// Save current: every live window's position.
	l := want(t, e.call("POST", "/"+sp+"/layouts", e.member, map[string]any{"name": "Morning"}), 201).body
	if len(l["windows"].([]any)) != 2 || l["created_by"].(map[string]any)["id"] != e.member.ID {
		t.Fatalf("saved: %v", l)
	}
	id := str(l, "id")
	wantErr(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": "morning"}), 409, "conflict", "name_taken")
	explicit := []map[string]any{{"window_id": w1, "rect": map[string]any{"x": 10, "y": 20, "w": 400, "h": 480}, "state": "normal", "z": "a1"}}
	want(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": "Evening", "windows": explicit}), 201)
	wantErr(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": "Bad", "windows": []map[string]any{{"window_id": w1, "rect": map[string]any{"x": 1e7, "y": 0, "w": 1, "h": 1}, "state": "normal", "z": "a1"}}}), 400, "invalid", "")
	r := want(t, e.call("PATCH", "/"+sp+"/layouts/"+id, e.owner, map[string]any{"name": "Morning focus"}), 200).body
	if r["name"] != "Morning focus" {
		t.Fatalf("renamed: %v", r)
	}
	wantErr(t, e.call("PATCH", "/"+sp+"/layouts/"+id, e.owner, map[string]any{"name": "Evening"}), 409, "conflict", "name_taken")
	list := want(t, e.call("GET", "/"+sp+"/layouts", e.other, nil), 200).body["layouts"].([]any)
	if len(list) != 2 {
		t.Fatalf("layouts are shared with the space's members: %d", len(list))
	}
	want(t, e.call("DELETE", "/"+sp+"/layouts/"+id, e.owner, nil), 204)
	wantErr(t, e.call("DELETE", "/"+sp+"/layouts/"+id, e.owner, nil), 404, "not_found", "")
	// A layout id from another space is not found here.
	sp2 := str(want(t, e.call("POST", "/spaces", e.owner, map[string]any{"name": "Two"}), 201).body, "id")
	l2 := str(want(t, e.call("POST", "/"+sp2+"/layouts", e.owner, map[string]any{"name": "X"}), 201).body, "id")
	wantErr(t, e.call("PATCH", "/"+sp+"/layouts/"+l2, e.owner, map[string]any{"name": "Y"}), 404, "not_found", "")
}

func TestLayoutCap50(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	for i := 0; i < canvas.MaxLayouts; i++ {
		want(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": fmt.Sprintf("L%02d", i), "windows": []any{}}), 201)
	}
	wantErr(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": "One more", "windows": []any{}}), 409, "conflict", "layout_cap")
}

// ---- C-44 notes ----

func TestNotesBlockLWW(t *testing.T) {
	e := newEnv(t)
	doc := want(t, e.call("POST", "/notes", e.owner, map[string]any{"title": "Plan"}), 201).body["doc"].(map[string]any)
	id := str(doc, "id")
	bid := uuid.Must(uuid.NewV7()).String()
	b := want(t, e.call("PUT", "/notes/"+id+"/blocks/"+bid, e.owner, map[string]any{"ord": "a0", "kind": "h1", "text": "First"}), 200).body
	if b["version"].(float64) != 1 {
		t.Fatalf("block: %v", b)
	}
	// Two writers, in server order: the last one wins, whole block.
	want(t, e.call("PUT", "/notes/"+id+"/blocks/"+bid, e.member, map[string]any{"ord": "a0", "kind": "todo", "text": "Member's"}), 200)
	b = want(t, e.call("PUT", "/notes/"+id+"/blocks/"+bid, e.other, map[string]any{"ord": "a0", "kind": "todo", "text": "Other's", "checked": true}), 200).body
	if b["version"].(float64) != 3 || b["updated_by"] != e.other.ID {
		t.Fatalf("after two writes: %v", b)
	}
	got := want(t, e.call("GET", "/notes/"+id, e.owner, nil), 200).body
	blocks := got["blocks"].([]any)
	if len(blocks) != 1 || blocks[0].(map[string]any)["text"] != "Other's" || blocks[0].(map[string]any)["checked"] != true {
		t.Fatalf("read back: %v", blocks)
	}
	want(t, e.call("DELETE", "/notes/"+id+"/blocks/"+bid, e.owner, nil), 204)
	if n := len(want(t, e.call("GET", "/notes/"+id, e.owner, nil), 200).body["blocks"].([]any)); n != 0 {
		t.Fatalf("deleted block still listed: %d", n)
	}
	wantErr(t, e.call("PUT", "/notes/"+id+"/blocks/"+bid, e.owner, map[string]any{"ord": "a0", "kind": "quote", "text": "x"}), 400, "invalid", "")
	wantErr(t, e.call("PUT", "/notes/"+uuid.NewString()+"/blocks/"+bid, e.owner, map[string]any{"ord": "a0", "kind": "p"}), 404, "not_found", "")
	// A block id from another document is not found under this one.
	doc2 := str(want(t, e.call("POST", "/notes", e.owner, nil), 201).body["doc"].(map[string]any), "id")
	b2 := uuid.Must(uuid.NewV7()).String()
	want(t, e.call("PUT", "/notes/"+doc2+"/blocks/"+b2, e.owner, map[string]any{"ord": "a0", "kind": "p", "text": "x"}), 200)
	wantErr(t, e.call("PUT", "/notes/"+id+"/blocks/"+b2, e.owner, map[string]any{"ord": "a0", "kind": "p", "text": "y"}), 404, "not_found", "")
}

func TestNotesBlockCaps(t *testing.T) {
	e := newEnv(t)
	id := str(want(t, e.call("POST", "/notes", e.owner, nil), 201).body["doc"].(map[string]any), "id")
	wantErr(t, e.call("PUT", "/notes/"+id+"/blocks/"+uuid.NewString(), e.owner, map[string]any{"ord": "a0", "kind": "p", "text": strings.Repeat("x", 8001)}), 400, "invalid", "")
	want(t, e.call("PUT", "/notes/"+id+"/blocks/"+uuid.NewString(), e.owner, map[string]any{"ord": "a0", "kind": "p", "text": strings.Repeat("é", 8000)}), 200)
	// Fill to 2,000 blocks directly, then one more through the API is refused.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_canvas_note_blocks (id, workspace_id, doc_id, ord, kind, updated_by)
		SELECT gen_random_uuid(), $1, $2, 'b' || g, 'p', 'seed' FROM generate_series(1, 1999) g`, e.ws, id); err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.call("PUT", "/notes/"+id+"/blocks/"+uuid.NewString(), e.owner, map[string]any{"ord": "z", "kind": "p"}), 409, "conflict", "block_cap")
}

// ---- C-46 boards ----

func TestBoardItemCap(t *testing.T) {
	e := newEnv(t)
	id := str(want(t, e.call("POST", "/boards", e.owner, map[string]any{"title": "Ideas"}), 201).body["board"].(map[string]any), "id")
	it := want(t, e.call("POST", "/boards/"+id+"/items", e.member, map[string]any{"kind": "sticky", "z": "a0", "data": map[string]any{"x": 10, "y": 10, "w": 200, "h": 120, "text": "Ship it"}}), 201).body
	iid := str(it, "id")
	it = want(t, e.call("PUT", "/boards/"+id+"/items/"+iid, e.other, map[string]any{"kind": "sticky", "z": "a1", "data": map[string]any{"x": 20, "y": 10, "w": 200, "h": 120, "text": "Ship it now"}}), 200).body
	if it["version"].(float64) != 2 || it["updated_by"] != e.other.ID {
		t.Fatalf("last writer: %v", it)
	}
	wantErr(t, e.call("PUT", "/boards/"+id+"/items/"+iid, e.other, map[string]any{"kind": "text", "z": "a1", "data": map[string]any{"x": 1, "y": 1, "text": "t"}}), 400, "invalid", "")
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_canvas_board_items (id, workspace_id, board_id, kind, data, z, updated_by)
		SELECT gen_random_uuid(), $1, $2, 'text', '{"x":0,"y":0,"text":"t"}', 'b' || g, 'seed' FROM generate_series(1, 1999) g`, e.ws, id); err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.call("POST", "/boards/"+id+"/items", e.owner, map[string]any{"kind": "text", "z": "z", "data": map[string]any{"x": 0, "y": 0, "text": "one more"}}), 409, "conflict", "item_cap")
	// Updating an existing item still works at the cap.
	want(t, e.call("PUT", "/boards/"+id+"/items/"+iid, e.owner, map[string]any{"kind": "sticky", "z": "a2", "data": map[string]any{"x": 0, "y": 0, "w": 100, "h": 100}}), 200)
	want(t, e.call("DELETE", "/boards/"+id+"/items/"+iid, e.owner, nil), 204)
	items := want(t, e.call("GET", "/boards/"+id+"/items", e.owner, nil), 200).body["items"].([]any)
	if len(items) != 1999 {
		t.Fatalf("items after delete: %d", len(items))
	}
}

// ---- C-45 table sources ----

func TestTableSourcesReadOnly(t *testing.T) {
	e := newEnv(t)
	got := want(t, e.call("GET", "/tables/sources", e.member, nil), 200).body["sources"].([]any)
	if len(got) != len(canvas.TableSources) || len(got) != 4 {
		t.Fatalf("sources: %d", len(got))
	}
	for _, s := range canvas.TableSources {
		ri, ok := routeFor(e.d, http.MethodGet, s.Endpoint)
		if !ok {
			t.Errorf("%s: %s is not a registered GET route", s.Key, s.Endpoint)
			continue
		}
		if ri.Class != platform.ClassRead {
			t.Errorf("%s: %s is class %s; a table source only reads", s.Key, s.Endpoint, ri.Class)
		}
		if ri.MinRole.String() != s.MinRole {
			t.Errorf("%s: min_role %s, but the endpoint needs %s", s.Key, s.MinRole, ri.MinRole)
		}
		if s.Key == "funnel.leads" && s.GuestSafe {
			t.Error("Funnel leads hold personal data and are never guest_safe (CR63)")
		}
		if len(s.Columns) == 0 || s.Rows == "" {
			t.Errorf("%s: no columns or rows path", s.Key)
		}
	}
	// No table write route exists under /canvas.
	for _, r := range e.d.Routes.All() {
		if strings.Contains(r.Path, "/canvas/tables") && r.Method != http.MethodGet {
			t.Errorf("a writable table route: %s %s", r.Method, r.Path)
		}
	}
}

// routeFor finds the registered route a concrete path matches (":name"
// segments match any one segment).
func routeFor(d *platform.Deps, method, path string) (platform.RouteInfo, bool) {
	want := strings.Split(path, "/")
	for _, r := range d.Routes.All() {
		if r.Method != method {
			continue
		}
		got := strings.Split(r.Path, "/")
		if len(got) != len(want) {
			continue
		}
		ok := true
		for i := range got {
			if got[i] != want[i] && !strings.HasPrefix(got[i], ":") {
				ok = false
				break
			}
		}
		if ok {
			return r, true
		}
	}
	return platform.RouteInfo{}, false
}

// ---- C-43 widgets ----

func TestWidgetCatalog(t *testing.T) {
	e := newEnv(t)
	got := want(t, e.call("GET", "/widgets", e.member, nil), 200).body["widgets"].([]any)
	last := got[len(got)-1].(map[string]any)
	if last["key"] != "canvas.activity" || last["label"] != "Space activity" {
		t.Fatalf("Space activity: %v", last)
	}
	// With P's manifests registered, the catalog is their widgets plus Space activity.
	e.svc.SetWidgetSource(func(context.Context) ([]canvas.ManifestWidget, error) {
		return []canvas.ManifestWidget{
			{ID: "home.spend", Title: "Spend", Default: canvas.WH{W: 360, H: 240}},
			{ID: "home.kpis", Title: "KPIs", Default: canvas.WH{W: 480, H: 100}},
		}, nil
	})
	defer e.svc.SetWidgetSource(nil)
	got = want(t, e.call("GET", "/widgets", e.member, nil), 200).body["widgets"].([]any)
	var keys []string
	for _, w := range got {
		keys = append(keys, str(w.(map[string]any), "key"))
	}
	if strings.Join(keys, ",") != "home.spend,home.kpis,canvas.activity" {
		t.Fatalf("catalog: %v", keys)
	}
	kpis := got[1].(map[string]any)["default"].(map[string]any)
	if kpis["h"].(float64) != 120 {
		t.Fatalf("a default under the widget kind's min is clamped: %v", kpis)
	}
}

// ---- config and kinds over HTTP ----

func TestCanvasConfigAndKindsRoutes(t *testing.T) {
	e := newEnv(t)
	c := want(t, e.call("GET", "/config", e.member, nil), 200).body
	if c["max_windows"].(float64) != 250 || c["budgets"].(map[string]any)["webgl"].(float64) != float64(canvas.MeasuredBudgets.WebGL) {
		t.Fatalf("config: %v", c)
	}
	k := want(t, e.call("GET", "/kinds", e.member, nil), 200)
	if k.raw != string(canvas.KindsJSON()) {
		t.Fatal("GET /canvas/kinds is not the K2 file")
	}
}

// ---- C-87 tenancy ----

func TestCanvasTenancy(t *testing.T) {
	e := newEnv(t)
	// Workspace B, with one of everything.
	bOwner := fostest.NewUser(t, e.pool, "canvas-b")
	wsB := fostest.NewWorkspace(t, e.pool, bOwner, "canvas B "+t.Name())
	spB := str(want(t, e.callWS("GET", "/spaces/default", bOwner, nil, wsB), 200).body, "id")
	layoutB := str(want(t, e.callWS("POST", "/"+spB+"/layouts", bOwner, map[string]any{"name": "B"}, wsB), 201).body, "id")
	noteB := str(want(t, e.callWS("POST", "/notes", bOwner, nil, wsB), 201).body["doc"].(map[string]any), "id")
	blockB := uuid.Must(uuid.NewV7()).String()
	want(t, e.callWS("PUT", "/notes/"+noteB+"/blocks/"+blockB, bOwner, map[string]any{"ord": "a0", "kind": "p", "text": "B's"}, wsB), 200)
	boardB := str(want(t, e.callWS("POST", "/boards", bOwner, nil, wsB), 201).body["board"].(map[string]any), "id")
	itemB := str(want(t, e.callWS("POST", "/boards/"+boardB+"/items", bOwner, map[string]any{"kind": "text", "z": "a0", "data": map[string]any{"x": 0, "y": 0, "text": "B"}}, wsB), 201).body, "id")

	// A member of A asks for each of B's ids in workspace A: not_found, every time.
	sticky := map[string]any{"kind": "text", "z": "a0", "data": map[string]any{"x": 0, "y": 0, "text": "A"}}
	block := map[string]any{"ord": "a0", "kind": "p", "text": "A"}
	cases := []struct {
		method, path string
		body         any
	}{
		{"PATCH", "/" + spB, map[string]any{"name": "x"}},
		{"DELETE", "/" + spB, nil},
		{"GET", "/" + spB + "/state", nil},
		{"POST", "/" + spB + "/ops", map[string]any{"op_id": uuid.Must(uuid.NewV7()), "base_seq": 0, "ops": []any{map[string]any{"k": "win.delete", "id": uuid.NewString()}}}},
		{"GET", "/" + spB + "/ops", nil},
		{"GET", "/" + spB + "/trash", nil},
		{"GET", "/" + spB + "/layouts", nil},
		{"POST", "/" + spB + "/layouts", map[string]any{"name": "steal"}},
		{"PATCH", "/" + spB + "/layouts/" + layoutB, map[string]any{"name": "x"}},
		{"DELETE", "/" + spB + "/layouts/" + layoutB, nil},
		{"POST", "/" + spB + "/layouts/" + layoutB + "/apply", nil},
		{"GET", "/" + spB + "/viewport", nil},
		{"PUT", "/" + spB + "/viewport", map[string]any{"x": 0, "y": 0, "zoom": 1}},
		{"GET", "/notes/" + noteB, nil},
		{"PUT", "/notes/" + noteB + "/blocks/" + blockB, block},
		{"DELETE", "/notes/" + noteB + "/blocks/" + blockB, nil},
		{"GET", "/boards/" + boardB + "/items", nil},
		{"POST", "/boards/" + boardB + "/items", sticky},
		{"PUT", "/boards/" + boardB + "/items/" + itemB, sticky},
		{"DELETE", "/boards/" + boardB + "/items/" + itemB, nil},
	}
	for _, c := range cases {
		r := e.call(c.method, c.path, e.owner, c.body)
		if r.status != 404 || str(r.body["error"].(map[string]any), "code") != "not_found" {
			t.Errorf("%s %s with B's id from A: %d %s", c.method, c.path, r.status, r.raw)
		}
	}
	// B's rows are untouched.
	if e.count(`SELECT count(*) FROM fos_canvas_note_blocks WHERE id = $1 AND text = 'B''s' AND deleted_at IS NULL`, blockB) != 1 ||
		e.count(`SELECT count(*) FROM fos_canvas_board_items WHERE id = $1 AND deleted_at IS NULL`, itemB) != 1 ||
		e.count(`SELECT count(*) FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL`, spB) != 1 ||
		e.count(`SELECT count(*) FROM fos_canvas_layouts WHERE id = $1 AND name = 'B'`, layoutB) != 1 {
		t.Fatal("a call from A changed B's rows")
	}
	// A space list from A never shows B's space.
	for _, s := range want(t, e.call("GET", "/spaces", e.owner, nil), 200).body["spaces"].([]any) {
		if str(s.(map[string]any), "id") == spB {
			t.Fatal("A listed B's space")
		}
	}
	// A viewer is below every canvas route's minimum role.
	viewer := fostest.NewUser(t, e.pool, "canvas-viewer")
	fostest.AddMember(t, e.pool, e.ws, viewer, "viewer")
	if r := e.call("GET", "/spaces", viewer, nil); r.status != 403 {
		t.Fatalf("viewer: %d", r.status)
	}
	// Every canvas route is a member session route registered through platform.Routes.
	n := 0
	for _, r := range e.d.Routes.All() {
		if strings.HasPrefix(r.Path, "/api/v1/fos/canvas") {
			n++
			if r.Kind != platform.KindSession || r.MinRole != platform.RoleMember {
				t.Errorf("%s %s: kind %s, min %s", r.Method, r.Path, r.Kind, r.MinRole)
			}
		}
	}
	if n < 30 {
		t.Fatalf("only %d canvas routes registered", n)
	}
}

// ---- C-80 migrations and the immutability trigger ----

func TestCanvasMigrations(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tables := []string{"fos_canvas_spaces", "fos_canvas_windows", "fos_canvas_groups", "fos_canvas_layouts", "fos_canvas_viewports",
		"fos_canvas_notes", "fos_canvas_note_blocks", "fos_canvas_boards", "fos_canvas_board_items"}
	for _, tb := range tables {
		var rls, forced bool
		if err := e.pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tb).Scan(&rls, &forced); err != nil {
			t.Fatalf("%s: %v", tb, err)
		}
		if !rls || !forced {
			t.Errorf("%s: RLS enabled %v, forced %v", tb, rls, forced)
		}
		if e.count(`SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, tb) != 1 {
			t.Errorf("%s: no workspace policy", tb)
		}
	}
	if e.count(`SELECT count(*) FROM pg_trigger WHERE tgname = 'fos_canvas_windows_immutable'`) != 1 {
		t.Fatal("no immutability trigger")
	}
	// The column checks: a non-finite or out-of-range rect, props over 8 KB, a 65-char z.
	sp := e.space(e.owner)
	for name, q := range map[string]string{
		"NaN x":        `x = 'NaN'`,
		"infinite y":   `y = 'Infinity'`,
		"x over 1e6":   `x = 1000001`,
		"zero width":   `w = 0`,
		"props over the 16 KB backstop": `props = jsonb_build_object('s', repeat('x', 17000))`,
		"z 65 chars":   `z = repeat('a', 65)`,
		"bad state":    `state = 'maximized'`,
	} {
		id := e.seedWindow(sp, "notes", 0, 0, "normal")
		if _, err := e.pool.Exec(ctx, `UPDATE fos_canvas_windows SET `+q+` WHERE id = $1`, id); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	// The default "Work" space is unique per member.
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id, is_default) VALUES ($1, $2, 'Work 2', $3, true)`,
		uuid.Must(uuid.NewV7()), e.ws, e.owner.ID); err == nil {
		t.Fatal("a second default space for one member")
	}
}

func TestWindowImmutableColumns(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	sp := e.space(e.owner)
	sp2 := str(want(t, e.call("POST", "/spaces", e.owner, map[string]any{"name": "Other"}), 201).body, "id")
	id := e.seedWindow(sp, "notes", 0, 0, "normal")
	for col, val := range map[string]string{
		"kind":            `'table'`,
		"ref_type":        `'board'`,
		"ref_id":          `'other'`,
		"shareable":       `NOT shareable`,
		"space_id":        `'` + sp2 + `'`,
		"created_by_kind": `'system'`,
		"created_by_id":   `'someone'`,
		"origin":          `'{"dispatch_id":"x"}'`,
	} {
		_, err := e.pool.Exec(ctx, `UPDATE fos_canvas_windows SET `+col+` = `+val+` WHERE id = $1`, id)
		if err == nil || !strings.Contains(err.Error(), "immutable") {
			t.Errorf("update of %s: %v", col, err)
		}
	}
	// The mutable columns still change.
	if _, err := e.pool.Exec(ctx, `UPDATE fos_canvas_windows SET x = 10, title = 'Moved', state = 'docked', props = '{"content_zoom":1.5}', version = 2 WHERE id = $1`, id); err != nil {
		t.Fatalf("a mutable update failed: %v", err)
	}
}

// ---- C-81 the REST op path calls the one commit path ----

type recorder struct {
	mu    sync.Mutex
	calls []canvas.Batch
	space []uuid.UUID
	actor []canvas.Actor
	seen  map[uuid.UUID]int64
	next  int64
	fail  error
}

func (r *recorder) commit(_ context.Context, space uuid.UUID, actor canvas.Actor, b canvas.Batch) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, b)
	r.space = append(r.space, space)
	r.actor = append(r.actor, actor)
	if r.fail != nil {
		return 0, r.fail
	}
	if s, ok := r.seen[b.OpID]; ok {
		return s, nil
	}
	r.next++
	r.seen[b.OpID] = r.next
	return r.next, nil
}

func withRecorder(e *env) *recorder {
	r := &recorder{seen: map[uuid.UUID]int64{}}
	e.svc.SetCommitter(r.commit)
	e.t.Cleanup(e.svc.ResetCommitter)
	return r
}

func hasCommit(*env) bool { return true }

func opBody(ops ...any) map[string]any {
	return map[string]any{"op_id": uuid.Must(uuid.NewV7()), "base_seq": 0, "ops": ops}
}

func TestRESTOpsCallsCommit(t *testing.T) {
	e := newEnv(t)
	rec := withRecorder(e)
	sp := e.space(e.member)
	before := e.count(`SELECT count(*) FROM fos_canvas_windows`)
	body := opBody(map[string]any{"k": "win.set", "id": uuid.NewString(), "p": map[string]any{"title": "x"}})
	want(t, e.call("POST", "/"+sp+"/ops", e.member, body), 200)
	if len(rec.calls) != 1 || rec.space[0].String() != sp || rec.actor[0] != (canvas.Actor{Kind: "member", ID: e.member.ID}) {
		t.Fatalf("commit calls: %+v %v %v", rec.calls, rec.space, rec.actor)
	}
	if string(rec.calls[0].Ops[0]) == "" || rec.calls[0].OpID.String() != body["op_id"].(uuid.UUID).String() {
		t.Fatalf("the batch reached Commit changed: %+v", rec.calls[0])
	}
	if e.count(`SELECT count(*) FROM fos_canvas_windows`) != before {
		t.Fatal("the REST handler wrote window rows itself")
	}
	// Without the commit path, nothing is written and the answer is honest.
	e.svc.SetCommitter(nil)
	wantErr(t, e.call("POST", "/"+sp+"/ops", e.member, opBody(map[string]any{"k": "win.delete", "id": uuid.NewString()})), 503, "unavailable", "commit_unavailable")
}

func TestRESTOpsAckShape(t *testing.T) {
	e := newEnv(t)
	withRecorder(e)
	sp := e.space(e.member)
	body := opBody(map[string]any{"k": "win.delete", "id": uuid.NewString()})
	r := want(t, e.call("POST", "/"+sp+"/ops", e.member, body), 200)
	if len(r.body) != 2 || r.body["op_id"] != body["op_id"].(uuid.UUID).String() || r.body["seq"].(float64) != 1 {
		t.Fatalf("ack: %s", r.raw)
	}
	// Frame rules before Commit: op_id v7, 1 to 100 ops, at most 16 KB.
	wantErr(t, e.call("POST", "/"+sp+"/ops", e.member, map[string]any{"op_id": uuid.NewString(), "base_seq": 0, "ops": []any{map[string]any{"k": "win.delete"}}}), 400, "invalid", "")
	wantErr(t, e.call("POST", "/"+sp+"/ops", e.member, opBody()), 400, "invalid", "")
	many := make([]any, 101)
	for i := range many {
		many[i] = map[string]any{"k": "win.delete", "id": uuid.NewString()}
	}
	wantErr(t, e.call("POST", "/"+sp+"/ops", e.member, opBody(many...)), 400, "invalid", "")
	big := opBody(map[string]any{"k": "win.set", "id": uuid.NewString(), "p": map[string]any{"props": map[string]any{"s": strings.Repeat("x", 17000)}}})
	r = e.call("POST", "/"+sp+"/ops", e.member, big)
	if r.status != 413 || str(r.body["error"].(map[string]any), "code") != "invalid" {
		t.Fatalf("a frame over 16 KB: %d %s", r.status, r.raw)
	}
}

func TestRESTOpsRejectShape(t *testing.T) {
	e := newEnv(t)
	rec := withRecorder(e)
	sp := e.space(e.member)
	for _, c := range []struct {
		err    *canvas.CommitError
		status int
	}{
		{&canvas.CommitError{Code: "conflict", Reason: "space_full", Message: "This space holds 250 windows."}, 409},
		{&canvas.CommitError{Code: "invalid", Message: "ref can't change."}, 400},
		{&canvas.CommitError{Code: "forbidden", Message: "No."}, 403},
		{&canvas.CommitError{Code: "not_found", Message: "Not found."}, 404},
	} {
		rec.fail = c.err
		r := e.call("POST", "/"+sp+"/ops", e.member, opBody(map[string]any{"k": "win.delete", "id": uuid.NewString()}))
		wantErr(t, r, c.status, c.err.Code, c.err.Reason)
		if str(r.body["error"].(map[string]any), "message") != c.err.Message {
			t.Fatalf("message: %s", r.raw)
		}
	}
}

func TestRESTOpsDuplicateOpID(t *testing.T) {
	e := newEnv(t)
	withRecorder(e)
	sp := e.space(e.member)
	body := opBody(map[string]any{"k": "win.delete", "id": uuid.NewString()})
	a := want(t, e.call("POST", "/"+sp+"/ops", e.member, body), 200)
	want(t, e.call("POST", "/"+sp+"/ops", e.member, opBody(map[string]any{"k": "win.delete", "id": uuid.NewString()})), 200)
	b := want(t, e.call("POST", "/"+sp+"/ops", e.member, body), 200)
	if a.raw != b.raw {
		t.Fatalf("a repeated op_id got %s, then %s", a.raw, b.raw)
	}
}

// ---- through canvassync.Commit (CR40) ----

func newWin(kind string, x, y float64) map[string]any {
	k, _ := canvassync.DefaultKinds().Lookup(kind)
	id := uuid.Must(uuid.NewV7())
	var ref any
	if k.RefType != nil {
		ref = map[string]any{"type": *k.RefType, "id": "ref-" + id.String()[:8]}
	}
	return map[string]any{"id": id.String(), "kind": kind, "ref": ref, "rect": map[string]any{"x": x, "y": y, "w": k.Default.W, "h": k.Default.H}, "z": "a0", "props": map[string]any{}, "title": kind}
}

func (e *env) ops(sp string, u fostest.User, ops ...any) resp {
	e.t.Helper()
	return e.call("POST", "/"+sp+"/ops", u, opBody(ops...))
}

func create(w map[string]any) map[string]any { return map[string]any{"k": "win.create", "window": w} }
func set(id any, p map[string]any) map[string]any {
	return map[string]any{"k": "win.set", "id": id, "p": p}
}

func (e *env) window(sp, id string) map[string]any {
	e.t.Helper()
	for _, w := range want(e.t, e.call("GET", "/"+sp+"/state", e.owner, nil), 200).body["windows"].([]any) {
		if m := w.(map[string]any); m["id"] == id {
			return m
		}
	}
	return nil
}

// C-20: moving a group is one batch, so one seq and one journal entry.
func TestGroupMoveOneBatch(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	a, b := newWin("notes", 0, 0), newWin("notes", 500, 0)
	g := uuid.Must(uuid.NewV7()).String()
	want(t, e.ops(sp, e.owner, create(a), create(b), map[string]any{"k": "group.create", "group": map[string]any{"id": g, "name": "Pair", "z": "a0"}}), 200)
	want(t, e.ops(sp, e.owner, set(a["id"], map[string]any{"group_id": g}), set(b["id"], map[string]any{"group_id": g})), 200)
	before := e.count(`SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, sp)
	r := want(t, e.ops(sp, e.owner,
		set(a["id"], map[string]any{"rect": map[string]any{"x": 100, "y": 100, "w": 400, "h": 480}}),
		set(b["id"], map[string]any{"rect": map[string]any{"x": 600, "y": 100, "w": 400, "h": 480}})), 200)
	if e.count(`SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, sp) != before+1 {
		t.Fatal("a group move took more than one journal entry")
	}
	seq := r.body["seq"].(float64)
	st := want(t, e.call("GET", "/"+sp+"/state", e.owner, nil), 200).body
	if len(st["groups"].([]any)) != 1 {
		t.Fatalf("groups: %v", st["groups"])
	}
	for _, id := range []any{a["id"], b["id"]} {
		w := e.window(sp, id.(string))
		if w["version"].(float64) != seq || w["group_id"] != g || w["rect"].(map[string]any)["y"].(float64) != 100 {
			t.Fatalf("member %v after the move: %v", id, w)
		}
	}
}

// C-23: close keeps the ref; delete goes to the Trash and restores.
func TestCloseKeepsRef(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	w := newWin("browser_local", 0, 0)
	w["kind"], w["ref"] = "agent_chat", map[string]any{"type": "thread", "id": "t-keep"}
	w["rect"] = map[string]any{"x": 0, "y": 0, "w": 440, "h": 600}
	want(t, e.ops(sp, e.owner, create(w)), 200)
	want(t, e.ops(sp, e.owner, set(w["id"], map[string]any{"state": "docked"})), 200)
	got := e.window(sp, w["id"].(string))
	if got["state"] != "docked" || got["ref"].(map[string]any)["id"] != "t-keep" {
		t.Fatalf("closed window: %v", got)
	}
	wantErr(t, e.ops(sp, e.owner, set(w["id"], map[string]any{"ref": map[string]any{"type": "thread", "id": "other"}})), 400, "invalid", "")
}

func TestDeleteRestore(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	w := newWin("notes", 0, 0)
	want(t, e.ops(sp, e.owner, create(w)), 200)
	want(t, e.ops(sp, e.owner, map[string]any{"k": "win.delete", "id": w["id"]}), 200)
	if e.window(sp, w["id"].(string)) != nil {
		t.Fatal("a deleted window is still in the state")
	}
	tr := want(t, e.call("GET", "/"+sp+"/trash", e.owner, nil), 200).body["windows"].([]any)
	if len(tr) != 1 {
		t.Fatalf("trash: %v", tr)
	}
	want(t, e.ops(sp, e.owner, map[string]any{"k": "win.restore", "id": w["id"]}), 200)
	if e.window(sp, w["id"].(string)) == nil {
		t.Fatal("restore didn't bring it back")
	}
}

// C-29: the 251st window through the REST path is 409 space_full; closed
// windows count, deleted ones don't.
func TestRESTSpaceCap250(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	var batch []any
	var first string
	for i := 0; i < 250; i++ {
		w := newWin("notes", float64(i*10), 0)
		if i == 0 {
			first = w["id"].(string)
		}
		batch = append(batch, create(w))
		// A client frame is at most 16 KB (CR60), so the client splits: 40 creates fit.
		if len(batch) == 40 || i == 249 {
			want(t, e.ops(sp, e.owner, batch...), 200)
			batch = nil
		}
	}
	want(t, e.ops(sp, e.owner, set(first, map[string]any{"state": "docked"})), 200)
	wantErr(t, e.ops(sp, e.owner, create(newWin("notes", 0, 900))), 409, "conflict", "space_full")
	want(t, e.ops(sp, e.owner, map[string]any{"k": "win.delete", "id": first}), 200)
	want(t, e.ops(sp, e.owner, create(newWin("notes", 0, 900))), 200)
}

// C-62: applying a layout is one batch (up to 100 windows): named windows
// take their rects, others pack to the right.
func TestLayoutApplyOneBatch(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	a, b, c := newWin("notes", 0, 0), newWin("notes", 500, 0), newWin("notes", 1000, 0)
	want(t, e.ops(sp, e.owner, create(a), create(b)), 200)
	l := str(want(t, e.call("POST", "/"+sp+"/layouts", e.owner, map[string]any{"name": "Two"}), 201).body, "id")
	want(t, e.ops(sp, e.owner, create(c),
		set(a["id"], map[string]any{"rect": map[string]any{"x": 3000, "y": 3000, "w": 400, "h": 480}}),
		set(b["id"], map[string]any{"rect": map[string]any{"x": 4000, "y": 3000, "w": 400, "h": 480}})), 200)
	before := e.count(`SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, sp)
	want(t, e.call("POST", "/"+sp+"/layouts/"+l+"/apply", e.owner, nil), 200)
	if e.count(`SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, sp) != before+1 {
		t.Fatal("apply took more than one batch")
	}
	if r := e.window(sp, a["id"].(string))["rect"].(map[string]any); r["x"].(float64) != 0 || r["y"].(float64) != 0 {
		t.Fatalf("a: %v", r)
	}
	if r := e.window(sp, c["id"].(string))["rect"].(map[string]any); r["x"].(float64) != 924 || r["y"].(float64) != 0 {
		t.Fatalf("c packed at %v, want x 924 (right of the layout's box), y 0", r)
	}
}

// C-82: GET ops?after returns the journal in order; a second tab hears the canvas event.
func TestOpsAfterSeq(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	for i := 0; i < 3; i++ {
		want(t, e.ops(sp, e.owner, create(newWin("notes", float64(i*500), 0))), 200)
	}
	got := want(t, e.call("GET", "/"+sp+"/ops?after=1", e.member, nil), 200).body["ops"].([]any)
	if len(got) != 2 || got[0].(map[string]any)["seq"].(float64) != 2 || got[1].(map[string]any)["seq"].(float64) != 3 {
		t.Fatalf("after 1: %v", got)
	}
	first := got[0].(map[string]any)
	if first["actor"].(map[string]any)["id"] != e.owner.ID || len(first["ops"].([]any)) != 1 {
		t.Fatalf("entry: %v", first)
	}
	if n := len(want(t, e.call("GET", "/"+sp+"/ops?after=3", e.member, nil), 200).body["ops"].([]any)); n != 0 {
		t.Fatalf("after the last seq: %d", n)
	}
	wantErr(t, e.call("GET", "/"+sp+"/ops?limit=1001", e.member, nil), 400, "invalid", "")
}

func TestCanvasTopicEvent(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	sub := e.d.Events.Subscribe(e.ws)
	defer sub.Close()
	r := want(t, e.ops(sp, e.owner, create(newWin("notes", 0, 0))), 200)
	deadline := time.After(2 * time.Second)
	for {
		var ev platform.Event
		select {
		case ev = <-sub.C:
		case <-deadline:
			t.Fatal("no canvas event after a commit")
		}
		if ev.Topic != "canvas" {
			continue
		}
		var d struct {
			SpaceID string `json:"space_id"`
			Seq     int64  `json:"seq"`
		}
		_ = json.Unmarshal(ev.Data, &d)
		if d.SpaceID != sp || float64(d.Seq) != r.body["seq"].(float64) {
			t.Fatalf("event: %+v %s", ev, ev.Data)
		}
		return
	}
}

// C-84: window state survives a restart: a fresh Build on the same database reads the same rects, z and states.
func TestStateSurvivesRestart(t *testing.T) {
	e := newEnv(t)
	sp := e.space(e.owner)
	a, b := newWin("notes", 10, 20), newWin("table", 700, 40)
	want(t, e.ops(sp, e.owner, create(a), create(b)), 200)
	want(t, e.ops(sp, e.owner, set(a["id"], map[string]any{"z": "b5", "state": "minimized"}), set(b["id"], map[string]any{"rect": map[string]any{"x": 701.5, "y": 41, "w": 900, "h": 520}})), 200)
	before := want(t, e.call("GET", "/"+sp+"/state", e.owner, nil), 200).raw

	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "canvas-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true, "stripe": true}
	d2 := founderos.Build(cfg, fostest.AppFor(t, e.pool), nil)
	e2 := &env{t: t, pool: e.pool, d: d2, svc: canvas.From(d2), engine: gin.New(), ws: e.ws, owner: e.owner}
	founderos.RegisterRoutes(e2.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, e.pool)), d2)
	after := want(t, e2.call("GET", "/"+sp+"/state", e.owner, nil), 200).raw
	if before != after {
		t.Fatalf("state changed across a restart:\n%s\n%s", before, after)
	}
}
