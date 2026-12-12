package terminals_test

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// Q-T-8 (T-24): Electron main registers this Mac through M06's existing
// POST /compute/machines; the row it gets is an own_machine row that
// Terminals accepts as X-FOS-Machine-ID, GET /compute/computers/{id} is how
// main checks a stored id is still live, and a row from another workspace
// never counts.
func TestMachineRegisteredThroughComputeRoute(t *testing.T) {
	e := newEnv(t)
	r := e.do(e.as(e.owner), http.MethodPost, "/api/v1/fos/compute/machines", map[string]any{"name": "Brodys-MacBook", "platform": "macos", "role": "general"})
	want(t, r, http.StatusCreated)
	var made struct {
		Computer struct {
			ID   uuid.UUID `json:"id"`
			Kind string    `json:"kind"`
		} `json:"computer"`
		Token string `json:"token"`
	}
	r.json(t, &made)
	if made.Computer.Kind != "own_machine" || made.Token == "" {
		t.Fatalf("registered %+v", made)
	}
	// The stored-id check main runs on a later launch.
	g := e.do(e.as(e.owner), http.MethodGet, "/api/v1/fos/compute/computers/"+made.Computer.ID.String(), nil)
	want(t, g, http.StatusOK)
	if k := g.m(t)["kind"]; k != "own_machine" {
		t.Fatalf("kind %v", k)
	}
	// Terminals takes it as this Mac, and serves its paths to it only.
	p := e.do(e.as(e.owner).on(made.Computer.ID), http.MethodPost, api+"/projects", map[string]any{"name": "App", "repo_path": "/Users/brody/app"})
	want(t, p, http.StatusCreated)
	if got := p.m(t)["repo_path"]; got != "/Users/brody/app" {
		t.Fatalf("path %v", got)
	}
	// The same Mac registered in another workspace is that workspace's row only.
	other := fostest.NewWorkspace(t, e.pool, e.owner, "terminals other")
	o := e.do(req{u: e.owner, ws: other}, http.MethodPost, "/api/v1/fos/compute/machines", map[string]any{"name": "Brodys-MacBook", "platform": "macos"})
	want(t, o, http.StatusCreated)
	var otherMac struct {
		Computer struct {
			ID uuid.UUID `json:"id"`
		} `json:"computer"`
	}
	o.json(t, &otherMac)
	x := e.do(e.as(e.owner).on(otherMac.Computer.ID), http.MethodPost, api+"/projects", map[string]any{"name": "X", "repo_path": "/Users/brody/x"})
	want(t, x, http.StatusForbidden)
	if code, _ := x.errOf(t); code != "machine_required" {
		t.Fatalf("code %q", code)
	}
}
