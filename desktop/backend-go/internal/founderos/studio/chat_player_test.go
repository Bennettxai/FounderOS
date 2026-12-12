package studio_test

import "testing"

// TestInlinePlayerAnchor (W09-07): the inline player keeps the message it
// plays under, so a reload puts it back under its card.
func TestInlinePlayerAnchor(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Anchored reel", "review", 2)
	th := e.thread(e.owner, &ed)
	want(t, e.call("PUT", "/threads/"+th.String()+"/player", e.owner, map[string]any{"edit_id": ed, "version": 2, "at_ms": 9000, "anchor": "msg-41"}), 204)
	r := e.call("GET", "/threads/"+th.String()+"/player", e.owner, nil)
	want(t, r, 200)
	p := r.body["player"].(map[string]any)
	if p["anchor"] != "msg-41" || p["version"] != 2.0 || p["at_ms"] != 9000.0 {
		t.Fatalf("player %v", p)
	}
	wantErr(t, e.call("PUT", "/threads/"+th.String()+"/player", e.owner, map[string]any{"edit_id": ed, "version": 2, "at_ms": 0, "anchor": ""}), 400, "invalid_player")
}
