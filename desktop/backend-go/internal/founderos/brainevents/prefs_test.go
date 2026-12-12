package brainevents_test

// B-73 (migration 331): Calm, Show all and the last level per user per
// workspace, each person's own row; the answer says whether the Instrument
// is on for the server (FOS_INSTRUMENT, CR83).

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func (e *env) put(path string, u *fostest.User, ws uuid.UUID, body string) resp {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req := httptest.NewRequest(http.MethodPut, path, bytes.NewBufferString(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

func prefsOf(t *testing.T, r resp) brainevents.Prefs {
	t.Helper()
	if r.code != http.StatusOK {
		t.Fatalf("prefs %d %s", r.code, r.body)
	}
	var p brainevents.Prefs
	if err := json.Unmarshal(r.body, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestInstrumentPrefsPerUser(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("prefs-a"), e.tenant("prefs-b")
	fostest.AddMember(t, e.pool, b.ws, a.member, "member")
	path := api + "/instrument/prefs"

	// No row: the defaults, and the Instrument is off until FOS_INSTRUMENT=on.
	p := prefsOf(t, e.do(http.MethodGet, path, &a.member, a.ws))
	if p.Calm || p.ShowAllDocs || p.LastLevel != nil || p.Instrument != "off" {
		t.Fatalf("defaults %+v", p)
	}
	// A partial PUT merges: calm, then the level, each keeping the other.
	p = prefsOf(t, e.put(path, &a.member, a.ws, `{"calm": true}`))
	if !p.Calm || p.ShowAllDocs || p.LastLevel != nil {
		t.Fatalf("after calm %+v", p)
	}
	p = prefsOf(t, e.put(path, &a.member, a.ws, `{"last_level": "documents", "show_all_docs": true}`))
	if !p.Calm || !p.ShowAllDocs || p.LastLevel == nil || *p.LastLevel != brainevents.LevelDocuments {
		t.Fatalf("after level %+v", p)
	}
	if got := prefsOf(t, e.do(http.MethodGet, path, &a.member, a.ws)); got.LastLevel == nil || !got.Calm {
		t.Fatalf("not kept: %+v", got)
	}
	// Per user: the owner of the same workspace has their own row.
	if o := prefsOf(t, e.do(http.MethodGet, path, &a.owner, a.ws)); o.Calm || o.LastLevel != nil {
		t.Fatalf("the owner sees the member's prefs: %+v", o)
	}
	// Per workspace: the same person in another workspace starts fresh.
	if o := prefsOf(t, e.do(http.MethodGet, path, &a.member, b.ws)); o.Calm || o.LastLevel != nil {
		t.Fatalf("prefs leaked across workspaces: %+v", o)
	}
	// null clears the level; a bad level or body is refused.
	if p := prefsOf(t, e.put(path, &a.member, a.ws, `{"last_level": null}`)); p.LastLevel != nil || !p.Calm {
		t.Fatalf("null level %+v", p)
	}
	for _, body := range []string{`{"last_level": "core"}`, `{"calm": "yes"}`, `not json`} {
		if r := e.put(path, &a.member, a.ws, body); r.code != http.StatusBadRequest {
			t.Fatalf("%s: %d", body, r.code)
		}
	}
	// Viewers are refused; no session is 401; another workspace's member 404.
	if r := e.do(http.MethodGet, path, &a.viewer, a.ws); r.code != http.StatusForbidden {
		t.Fatalf("viewer %d", r.code)
	}
	if r := e.do(http.MethodGet, path, nil, a.ws); r.code != http.StatusUnauthorized {
		t.Fatalf("no session %d", r.code)
	}
	if r := e.do(http.MethodGet, path, &b.owner, a.ws); r.code != http.StatusNotFound {
		t.Fatalf("B's owner on A %d", r.code)
	}
	// One row per person per workspace, in the database too.
	var n int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM fos_instrument_prefs WHERE workspace_id = $1`, a.ws).Scan(&n); err != nil || n != 1 {
		t.Fatalf("%d rows (%v)", n, err)
	}
	// FOS_INSTRUMENT=on is answered on the same route.
	t.Setenv(brainevents.InstrumentEnv, "on")
	if p := prefsOf(t, e.do(http.MethodGet, path, &a.member, a.ws)); p.Instrument != "on" {
		t.Fatalf("FOS_INSTRUMENT=on answered %q", p.Instrument)
	}
}
