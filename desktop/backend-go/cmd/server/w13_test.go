package main

// W13-06 and W13-41 on the real route table: the desktop's app list and its
// boot set's upstream tenancy case (W01-SEC-04a's shape: a user of workspace
// B with A's ids gets nothing of A's).

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
)

func TestDesktopAppsOnRealRouter(t *testing.T) {
	r, _, u, ws := realRouter(t, false)
	w := send(r, http.MethodGet, "/api/v1/fos/desktop/apps", u, ws, nil)
	// The hosted build has no BusinessOS desktop on this machine (W01-SEC-07d):
	// the app list isn't mounted, so it answers 404 like any unknown path.
	if hosting.HostedBuild {
		if w.Code != http.StatusNotFound {
			t.Fatalf("hosted build: apps %d, want 404 (not mounted)", w.Code)
		}
		return
	}
	if w.Code != 200 {
		t.Fatalf("apps %d %s", w.Code, w.Body.String())
	}
	var body struct {
		Available bool
		Apps      []struct {
			ID     string
			Shown  bool
			Reason *string
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Apps) < 50 {
		t.Fatalf("only %d apps", len(body.Apps))
	}
	// Nothing upstream is remounted beyond the boot set, so every module
	// window that duplicates FounderOS is hidden, not shown broken (CR5).
	for _, a := range body.Apps {
		want := a.ID == "terminal" || a.ID == "notes"
		if a.Shown != want {
			t.Errorf("%s shown %v, want %v", a.ID, a.Shown, want)
		}
		if !a.Shown && (a.Reason == nil || *a.Reason == "") {
			t.Errorf("%s hidden without a reason", a.ID)
		}
	}
	// No session: 401, and no workspace header is needed with one.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/fos/desktop/apps", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != 401 {
		t.Fatalf("signed out %d", rec.Code)
	}
	req = httptest.NewRequest(http.MethodGet, "/api/v1/fos/desktop/apps", nil)
	req.AddCookie(u.Cookie())
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("without a workspace header %d %s", rec.Code, rec.Body.String())
	}
}

// TestDesktopBootSetTenancy is the upstream tenancy case for the two routes
// W13-41 remounts: they take no id, workspace or body, so every caller
// (another workspace's user naming A's workspace, A's owner, nobody) gets
// the same answer, with nothing of A's in it.
func TestDesktopBootSetTenancy(t *testing.T) {
	r, s, a, wsA := realRouter(t, false)
	owner := fostest.DB(t)
	b := fostest.NewUser(t, owner, "boot-b")
	fostest.NewWorkspace(t, owner, b, "boot b")
	for _, p := range []string{"/api/v1/osa/health", "/api/v1/osa/modes"} {
		asA := send(r, http.MethodGet, p, a, wsA, nil)
		asB := send(r, http.MethodGet, p, b, wsA, nil) // B names A's workspace
		req := httptest.NewRequest(http.MethodGet, p, nil)
		anon := httptest.NewRecorder()
		r.ServeHTTP(anon, req)
		if asA.Code != 200 || !s.reached(http.MethodGet, p) {
			t.Fatalf("%s: %d", p, asA.Code)
		}
		if asB.Code != asA.Code || asB.Body.String() != asA.Body.String() || anon.Body.String() != asA.Body.String() {
			t.Errorf("%s answers differ by caller: A %q, B %q, signed out %q", p, asA.Body.String(), asB.Body.String(), anon.Body.String())
		}
		for _, leak := range []string{wsA.String(), a.ID, a.Email, b.ID} {
			if strings.Contains(asB.Body.String(), leak) {
				t.Errorf("%s leaks %q", p, leak)
			}
		}
	}
	// The rest of OSA stays unmounted.
	for _, p := range []string{"/api/v1/osa/models", "/api/v1/osa/config"} {
		for _, m := range []string{http.MethodGet, http.MethodPost} {
			if w := send(r, m, p, a, wsA, nil); w.Code != 404 {
				t.Errorf("%s %s: %d", m, p, w.Code)
			}
		}
	}
}
