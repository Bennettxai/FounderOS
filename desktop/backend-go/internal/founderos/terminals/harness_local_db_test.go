//go:build !fos_hosted

package terminals_test

// Electron main's harness routes (harness_local.go): the launch and refusal
// events through security.HarnessEvent (S-H-14) and this Mac's binary pins
// through security.DecidePin and ConfirmHarnessPin (S-H-07).

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

const local = "/api/v1/fos/local/harness"

func (e *tenv) securityEvents(action string) []map[string]any {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT detail FROM fos_security_events WHERE workspace_id = $1 AND action = $2 ORDER BY id`, e.ws, action)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			e.t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, m)
	}
	return out
}

func TestHarnessEventRouteWritesSecurityEvent(t *testing.T) {
	e := newEnv(t)
	sha := strings.Repeat("ab", 32)
	launch := map[string]any{"preset_id": "claude", "binary_realpath": "/opt/homebrew/bin/claude", "binary_sha256": sha, "initiator": "owner"}
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, local+"/events", launch), http.StatusNoContent)
	refusal := map[string]any{"refused": true, "reason": "cwd", "preset_id": "codex", "initiator": "dispatch"}
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, local+"/events", refusal), http.StatusNoContent)

	// Nothing but the named fields: a prompt, env or argv field is refused,
	// and so is a value that isn't its field's shape.
	for _, bad := range []map[string]any{
		{"preset_id": "claude", "binary_realpath": "/usr/bin/claude", "initiator": "owner", "prompt": "hi"},
		{"preset_id": "claude", "binary_realpath": "/usr/bin/claude", "initiator": "owner", "argv": []string{"x"}},
		{"preset_id": "claude", "binary_realpath": "/usr/bin/claude", "initiator": "owner", "env": map[string]string{"A": "1"}},
		{"preset_id": "claude", "binary_realpath": "/usr/bin/claude --print hi", "initiator": "owner"},
		{"refused": true, "reason": "fix the build", "preset_id": "claude", "initiator": "owner"},
		{"preset_id": "claude", "binary_realpath": "/usr/bin/claude", "initiator": "guest"},
	} {
		want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, local+"/events", bad), http.StatusBadRequest)
	}
	// Only the operator on a registered Mac: not a page (no secret), not
	// the operator without the machine, not a member.
	want(t, e.do(e.as(e.owner), http.MethodPost, local+"/events", launch), http.StatusForbidden)
	want(t, e.do(e.as(e.owner).operator(), http.MethodPost, local+"/events", launch), http.StatusForbidden)
	want(t, e.do(e.as(e.member).on(e.macA), http.MethodPost, local+"/events", launch), http.StatusForbidden)

	launches, refusals := e.securityEvents("harness.launch"), e.securityEvents("harness.refused")
	if len(launches) != 1 || len(refusals) != 1 {
		t.Fatalf("%d launch and %d refusal events, want 1 and 1", len(launches), len(refusals))
	}
	keys := func(m map[string]any) string {
		var k []string
		for x := range m {
			k = append(k, x)
		}
		sort.Strings(k)
		return strings.Join(k, ",")
	}
	if got := keys(launches[0]); got != "binary_realpath,binary_sha256,initiator,preset_id" {
		t.Fatalf("launch detail keys %s", got)
	}
	if got := keys(refusals[0]); got != "initiator,preset_id,reason" || refusals[0]["reason"] != "cwd" {
		t.Fatalf("refusal detail %v", refusals[0])
	}
}

func TestHarnessPinRoutes(t *testing.T) {
	e := newEnv(t)
	pins := func(mac [16]byte) []terminals.HarnessPinRow {
		var out []terminals.HarnessPinRow
		r := e.do(e.as(e.owner).on(mac), http.MethodGet, local+"/pins", nil)
		want(t, r, http.StatusOK)
		r.json(t, &out)
		return out
	}
	if p := pins(e.macA); len(p) != 0 {
		t.Fatalf("pins before any confirmation: %v", p)
	}
	confirm := func(mac [16]byte, preset, realpath string) string {
		r := e.do(e.as(e.owner).on(mac), http.MethodPost, local+"/pins", map[string]any{"preset_id": preset, "realpath": realpath, "sha256": strings.Repeat("0f", 32)})
		want(t, r, http.StatusOK)
		return r.m(t)["decision"].(string)
	}
	// The first confirmation pins; the same realpath again is ok; a new one
	// replaces it (DecidePin said needs_confirm, ConfirmHarnessPin wrote it).
	if d := confirm(e.macA, "claude", "/opt/homebrew/bin/claude"); d != "confirmed" {
		t.Fatalf("first: %s", d)
	}
	if d := confirm(e.macA, "claude", "/opt/homebrew/bin/claude"); d != "ok" {
		t.Fatalf("same realpath: %s", d)
	}
	if d := confirm(e.macA, "claude", "/usr/local/bin/claude"); d != "confirmed" {
		t.Fatalf("changed realpath: %s", d)
	}
	p := pins(e.macA)
	if len(p) != 1 || p[0].Realpath != "/usr/local/bin/claude" || p[0].Command != "claude" || p[0].SourceID == nil || *p[0].SourceID != "claude" {
		t.Fatalf("Mac A pins %+v", p)
	}
	if n := len(e.securityEvents("harness.pin_confirmed")); n != 2 {
		t.Fatalf("%d pin_confirmed events, want 2", n)
	}
	// Mac B sees nothing of Mac A's pin.
	if p := pins(e.macB); len(p) != 0 {
		t.Fatalf("Mac B sees %v", p)
	}
	// Refused: a relative realpath, an unknown preset, a page, the cloud computer.
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, local+"/pins", map[string]any{"preset_id": "claude", "realpath": "bin/claude"}), http.StatusBadRequest)
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, local+"/pins", map[string]any{"preset_id": "no-such-preset", "realpath": "/usr/bin/x"}), http.StatusNotFound)
	want(t, e.do(e.as(e.owner), http.MethodGet, local+"/pins", nil), http.StatusForbidden)
	want(t, e.do(e.as(e.owner).on(e.cloud), http.MethodGet, local+"/pins", nil), http.StatusForbidden)
}
