package main

// W12-06 and W01-SEC-10d: upstream routes and the demo workspace. Every
// allow-listed upstream route has a demo policy; a refused one answers 404
// for a demo workspace without reaching upstream; a shim answers a realistic
// success and writes nothing upstream (an invite sends no email).

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"

	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// TestUpstreamDemoPolicy: a policy per allow-listed upstream route, and no
// policy for a route that isn't on the list.
func TestUpstreamDemoPolicy(t *testing.T) {
	allow := firewall.Default()
	for _, k := range allow.Keys() {
		path := k[strings.IndexByte(k, ' ')+1:]
		if firewall.IsFounderOS(path) {
			continue
		}
		if _, ok := firewall.DemoPolicies[k]; !ok {
			t.Errorf("%s: allow-listed with no demo policy (allow, shim or refuse in firewall/demo.go)", k)
		}
	}
	for k := range firewall.DemoPolicies {
		if _, ok := allow[k]; !ok {
			if _, cond := conditionalRoutes[k]; !cond {
				t.Errorf("%s has a demo policy but isn't on the allow-list", k)
			}
		}
	}
}

func demoRouter(t *testing.T) (*testRouter, fostest.User, string, string) {
	t.Helper()
	r, s, u, ws := realRouter(t, false)
	d := founderos.Current()
	owner := fostest.DB(t)
	d.Upstream = fostest.UpstreamFor(t, owner)
	demo := fostest.NewDemoWorkspace(t, owner, u, ws)
	return &testRouter{r: r, s: s}, u, ws.String(), demo.String()
}

// TestUpstreamDemoRefused404: a route with no demo policy (refuse) answers
// the firewall's 404 for a demo workspace and never reaches upstream; the
// same route for the real workspace still runs.
func TestUpstreamDemoRefused404(t *testing.T) {
	tr, u, real, demo := demoRouter(t)
	// An allow-listed route with no demo policy: an M10 OAuth callback.
	path := "/api/v1/integrations/slack/callback"
	if firewall.PolicyFor("GET "+path) != firewall.DemoRefuse {
		t.Fatalf("%s isn't refused", path)
	}
	w := tr.send(http.MethodGet, path, u, demo)
	if w.Code != http.StatusNotFound || strings.TrimSpace(w.Body.String()) != "404 page not found" || tr.s.reached(http.MethodGet, path) {
		t.Fatalf("refused route for demo: %d %q reached=%v", w.Code, w.Body.String(), tr.s.reached(http.MethodGet, path))
	}
	_ = tr.send(http.MethodGet, path, u, real)
	if !tr.s.reached(http.MethodGet, path) {
		t.Fatal("the real workspace's request was stopped too")
	}
}

// TestInviteShimSendsNothing: an upstream invite for the demo workspace
// answers 201 and creates no invite (so no email), and a stranger gets 404.
func TestInviteShimSendsNothing(t *testing.T) {
	tr, u, _, demo := demoRouter(t)
	path := "/api/v1/workspaces/" + demo + "/invites"
	before := countInvites(t, demo)
	w := tr.sendBody(http.MethodPost, path, u, demo, `{"email":"new.hire@harborlinehomes.co","role":"member"}`)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), `"status":"pending"`) {
		t.Fatalf("invite shim: %d %s", w.Code, w.Body.String())
	}
	if tr.s.reached(http.MethodPost, path) {
		t.Fatal("the invite reached upstream's handler")
	}
	if n := countInvites(t, demo); n != before {
		t.Fatalf("an invite row was written: %d -> %d", before, n)
	}
	stranger := fostest.NewUser(t, fostest.DB(t), "stranger")
	if w := tr.sendBody(http.MethodPost, path, stranger, demo, `{"email":"x@harborlinehomes.co"}`); w.Code != http.StatusNotFound {
		t.Fatalf("stranger: %d", w.Code)
	}
	// Role changes and removals are shimmed the same way.
	mpath := "/api/v1/workspaces/" + demo + "/members/" + u.ID
	if w := tr.sendBody(http.MethodPut, mpath, u, demo, `{"role":"admin"}`); w.Code != http.StatusOK || tr.s.reached(http.MethodPut, mpath) {
		t.Fatalf("member role shim: %d", w.Code)
	}
}

// TestUpstreamRoutesRefuseDemoWorkspace is W01-SEC-10d's name: no upstream
// handler with side effects runs for a demo workspace.
func TestUpstreamRoutesRefuseDemoWorkspace(t *testing.T) {
	t.Run("refused", TestUpstreamDemoRefused404)
	t.Run("shim", TestInviteShimSendsNothing)
}

func countInvites(t *testing.T, ws string) int {
	var n int
	if err := fostest.DB(t).QueryRow(context.Background(), `SELECT count(*) FROM workspace_invites WHERE workspace_id = $1`, ws).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

type testRouter struct {
	r *gin.Engine
	s *spy
}

func (tr *testRouter) send(method, path string, u fostest.User, ws string) *httptest.ResponseRecorder {
	return send(tr.r, method, path, u, uuid.MustParse(ws), nil)
}

func (tr *testRouter) sendBody(method, path string, u fostest.User, ws, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(platform.WorkspaceHeader, ws)
	req.AddCookie(u.Cookie())
	w := httptest.NewRecorder()
	tr.r.ServeHTTP(w, req)
	return w
}
