package studio_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// TestToolCaptureIdea (W09-17): studio_capture_idea saves at once with a
// receipt and Undo, links the thread it came from, and answers a duplicate
// with "You already have this one" and Open, Merge, Keep both.
func TestToolCaptureIdea(t *testing.T) {
	e := newEnv(t)
	th := e.thread(e.owner, nil)
	d := e.runTool(e.owner, platform.RoleOwner, &th, "cap-1", "studio_capture_idea", map[string]any{"title": "Why I quit agencies", "hook": "Margins", "tags": []string{"Story"}})
	if d["ok"] != true || cardKind(d) != "idea" || d["action_id"] == nil || d["undo_until"] == nil {
		t.Fatalf("capture %v", d)
	}
	it := d["card"].(map[string]any)["idea"].(map[string]any)
	id := it["id"].(string)
	if it["source"] != "chat" || fmt.Sprint(it["tags"]) != "[story]" || it["captured_from"].(map[string]any)["id"] != th.String() {
		t.Fatalf("idea %v", it)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'thread' AND ref = $2 AND role = 'origin'`, id, th.String()); n != "1" {
		t.Fatal("no thread origin link")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_actions WHERE tool = 'studio_capture_idea' AND ok`); n != "1" {
		t.Fatal("no receipt of record")
	}
	// The same idea again: You already have this one, with the three choices.
	dup := e.runTool(e.owner, platform.RoleOwner, &th, "cap-2", "studio_capture_idea", map[string]any{"title": "why I quit agencies", "hook": "margins!"})
	c := dup["card"].(map[string]any)
	if dup["ok"] != false || dup["code"] != "idea_exists" || dup["message"] != "You already have this one." || c["duplicate"] != true ||
		fmt.Sprint(c["choices"]) != "[open merge keep_both]" || c["idea"].(map[string]any)["id"] != id {
		t.Fatalf("duplicate %v", dup)
	}
	// Keep both saves it.
	kb := e.runTool(e.owner, platform.RoleOwner, &th, "cap-3", "studio_capture_idea", map[string]any{"title": "why I quit agencies", "hook": "margins!", "keep_both": true})
	if kb["ok"] != true {
		t.Fatalf("keep both %v", kb)
	}
	// Undo removes the captured idea.
	want(t, e.call("POST", "/actions/"+d["action_id"].(string)+"/undo", e.owner, nil), 201)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE id = $1`, id); n != "0" {
		t.Fatal("undo kept the idea")
	}
	// A used idea's capture can't be undone.
	used := e.runTool(e.owner, platform.RoleOwner, &th, "cap-4", "studio_capture_idea", map[string]any{"title": "Studio tour"})
	uid := used["card"].(map[string]any)["idea"].(map[string]any)["id"].(string)
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"idea_id": uid, "day": "2026-12-11", "platforms": []string{"instagram"}}), 201)
	wantErr(t, e.call("POST", "/actions/"+used["action_id"].(string)+"/undo", e.owner, nil), 409, "undo_blocked")
}

// TestToolSearchIdeas (W09-17): studio_search_ideas calls the same search as
// GET /ideas and returns an idea_list card (at most 12) naming its index.
func TestToolSearchIdeas(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < 14; i++ {
		want(t, e.capture(map[string]any{"title": fmt.Sprintf("Reel idea %02d", i), "tags": []string{"reels"}}), 201)
	}
	want(t, e.capture(map[string]any{"title": "Podcast idea", "tags": []string{"audio"}}), 201)
	d := e.runTool(e.owner, platform.RoleOwner, nil, "s-1", "studio_search_ideas", map[string]any{"tags": []string{"reels"}})
	c := d["card"].(map[string]any)
	if d["ok"] != true || cardKind(d) != "idea_list" || len(c["items"].([]any)) != 12 || c["more"] != true || c["index"] != "postgres" {
		t.Fatalf("list %v", d)
	}
	if fmt.Sprint(c["filter"]) != "map[tags:[reels]]" {
		t.Fatalf("filter %v", c["filter"])
	}
	d = e.runTool(e.owner, platform.RoleOwner, nil, "s-2", "studio_search_ideas", map[string]any{"q": "podcast"})
	if it := d["card"].(map[string]any)["items"].([]any); len(it) != 1 || d["summary"] != "1 idea." {
		t.Fatalf("q %v", d)
	}
	// Made about X: nothing yet.
	d = e.runTool(e.owner, platform.RoleOwner, nil, "s-3", "studio_search_ideas", map[string]any{"q": "podcast", "made": true})
	if it := d["card"].(map[string]any)["items"].([]any); len(it) != 0 {
		t.Fatalf("made %v", it)
	}
	_ = uuid.Nil
}
