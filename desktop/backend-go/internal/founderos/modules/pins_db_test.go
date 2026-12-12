package modules_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/modules"
)

func pinsOf(t *testing.T, r resp) string {
	t.Helper()
	var st modules.State
	r.json(t, &st)
	var ids []string
	for i, p := range st.Pins {
		if p.Position != i {
			t.Fatalf("positions not 0..n: %s", r.body)
		}
		ids = append(ids, p.Module)
	}
	return strings.Join(ids, ",")
}

// P-10: pins are per member, per workspace, at most 6, known modules only.
func TestPins(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("pins-a")
	b := e.tenant("pins-b")

	put := func(u *tenant, which int, pins []string) resp {
		user := u.member
		if which == 2 {
			user = u.member2
		}
		return e.do(http.MethodPut, api+"/apps/pins", &user, u.ws, map[string]any{"pins": pins})
	}
	get := func(u *tenant, which int) resp {
		user := u.member
		if which == 2 {
			user = u.member2
		}
		return e.do(http.MethodGet, api+"/apps/state", &user, u.ws, nil)
	}

	r := put(&a, 1, []string{"studio", "funnel"})
	want(t, r, http.StatusOK)
	if got := pinsOf(t, r); got != "studio,funnel" {
		t.Fatalf("pins %q", got)
	}
	if got := pinsOf(t, get(&a, 1)); got != "studio,funnel" {
		t.Fatalf("read back %q", got)
	}
	// Member B never reads A's pins.
	if got := pinsOf(t, get(&a, 2)); got != "" {
		t.Fatalf("member2 sees %q", got)
	}
	want(t, put(&a, 2, []string{"usage"}), http.StatusOK)
	if got := pinsOf(t, get(&a, 1)); got != "studio,funnel" {
		t.Fatalf("member2's pins changed member1's: %q", got)
	}
	// Workspace B gets not_found for A's workspace.
	r = e.do(http.MethodGet, api+"/apps/state", &b.member, a.ws, nil)
	want(t, r, http.StatusNotFound)
	r = e.do(http.MethodPut, api+"/apps/pins", &b.member, a.ws, map[string]any{"pins": []string{"studio"}})
	want(t, r, http.StatusNotFound)
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM fos_app_pins WHERE workspace_id = $1 AND user_id = $2`, a.ws, b.member.ID).Scan(&n)
	if n != 0 {
		t.Fatalf("workspace B's member wrote %d pins into A", n)
	}

	// A 7th pin is invalid; so are unknown modules, repeats and a bad body.
	seven := []string{"home", "chat", "studio", "contentlab", "funnel", "agents", "skills"}
	for name, body := range map[string]any{
		"seven":   map[string]any{"pins": seven},
		"unknown": map[string]any{"pins": []string{"acme"}},
		"repeat":  map[string]any{"pins": []string{"studio", "studio"}},
		"no pins": map[string]any{},
		"array":   []string{"studio"},
	} {
		r := e.do(http.MethodPut, api+"/apps/pins", &a.member, a.ws, body)
		want(t, r, http.StatusBadRequest)
		if c := r.errCode(t); c != "invalid" {
			t.Errorf("%s: code %s", name, c)
		}
	}
	if got := pinsOf(t, get(&a, 1)); got != "studio,funnel" {
		t.Fatalf("a refused put changed the pins: %q", got)
	}
	r = put(&a, 1, seven[:6])
	want(t, r, http.StatusOK)
	if got := pinsOf(t, r); got != strings.Join(seven[:6], ",") {
		t.Fatalf("six pins %q", got)
	}

	// A pin to a switched-off module is hidden, not deleted.
	want(t, put(&a, 1, []string{"studio", "funnel", "usage"}), http.StatusOK)
	e.switchOff(a.ws, "funnel")
	if got := pinsOf(t, get(&a, 1)); got != "studio,usage" {
		t.Fatalf("with funnel off: %q", got)
	}
	// Pinning it while off is invalid; re-ordering the visible ones keeps it.
	want(t, put(&a, 1, []string{"funnel"}), http.StatusBadRequest)
	want(t, put(&a, 1, []string{"usage", "studio"}), http.StatusOK)
	e.switchOn(a.ws, "funnel")
	if got := pinsOf(t, get(&a, 1)); got != "usage,studio,funnel" {
		t.Fatalf("funnel back on: %q", got)
	}
	// Unpin everything.
	r = put(&a, 1, []string{})
	want(t, r, http.StatusOK)
	if got := pinsOf(t, r); got != "" {
		t.Fatalf("after unpinning all: %q", got)
	}
}
