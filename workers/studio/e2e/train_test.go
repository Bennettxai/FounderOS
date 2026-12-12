//go:build integration

package e2e

import (
	"testing"
	"time"
)

// TestStyleTrainingThroughGo: a Mac that passed the train check takes a
// skill_train job on the real Go server with the fake (no download, no
// model): the claim carries the sources, the demo edit and style_version; the
// fake reports each source fetched, registers v1 on the demo edit and posts
// the demo, so the style goes to review. A revision renders v2 into the same
// demo edit as style version 2.
func TestStyleTrainingThroughGo(t *testing.T) {
	s := newServer(t)
	token, computer := s.registerMac("Training Mac")
	w := startWatcher(t, s, token, "ok", t.TempDir())
	worker := s.scalar(`SELECT id::text FROM fos_studio_workers WHERE computer_id = $1`, computer)
	deadline := time.Now().Add(60 * time.Second)
	for s.scalar(`SELECT ('train' = ANY(caps))::text FROM fos_computers WHERE id = $1`, computer) != "true" {
		if time.Now().After(deadline) {
			t.Fatalf("the Mac never passed the train check:\n%s", w.logs.String())
		}
		time.Sleep(200 * time.Millisecond)
	}
	var trained struct {
		StyleID string `json:"style_id"`
		JobID   string `json:"job_id"`
	}
	s.must("POST", "/studio/styles/train", map[string]any{"name": "Bold cuts", "purpose": "Fast cuts with bold captions", "test_footage": "talking", "worker_id": worker,
		"sources": []map[string]any{{"kind": "link", "url": "https://www.instagram.com/reel/abc"}, {"kind": "link", "url": "https://youtu.be/xyz"}}}, &trained, 201)
	if j := s.waitJob(trained.JobID, "done", "failed", "cancelled"); j.Status != "done" {
		t.Fatalf("skill_train ended %s: %v\n%s", j.Status, j.Reason, w.logs.String())
	}
	if v := s.scalar(`SELECT status || '|' || version FROM fos_studio_styles WHERE id = $1`, trained.StyleID); v != "review|1" {
		t.Fatalf("style %q, want review|1", v)
	}
	demo := s.scalar(`SELECT edit_id::text FROM fos_studio_jobs WHERE id = $1`, trained.JobID)
	if v := s.scalar(`SELECT e.kind || '|' || string_agg(v.number::text, ',' ORDER BY v.number) FROM fos_studio_edits e JOIN fos_studio_versions v ON v.edit_id = e.id
		WHERE e.id = $1 GROUP BY e.kind`, demo); v != "style_demo|1" {
		t.Fatalf("demo edit %q, want style_demo|1", v)
	}
	if v := s.scalar(`SELECT string_agg(state, ',') FROM fos_studio_style_sources WHERE style_id = $1`, trained.StyleID); v != "fetched,fetched" {
		t.Fatalf("sources %q", v)
	}
	if v := s.scalar(`SELECT number || '|' || demo_edit_id FROM fos_studio_style_versions WHERE style_id = $1`, trained.StyleID); v != "1|"+demo {
		t.Fatalf("style version %q", v)
	}

	var revised struct {
		JobID string `json:"job_id"`
	}
	s.must("POST", "/studio/styles/"+trained.StyleID+"/revise", map[string]any{"ask": "Bigger captions"}, &revised, 201)
	if j := s.waitJob(revised.JobID, "done", "failed", "cancelled"); j.Status != "done" {
		t.Fatalf("skill_revise ended %s: %v\n%s", j.Status, j.Reason, w.logs.String())
	}
	if v := s.scalar(`SELECT edit_id::text FROM fos_studio_jobs WHERE id = $1`, revised.JobID); v != demo {
		t.Fatalf("the revision rendered into %s, not the demo edit %s", v, demo)
	}
	if v := s.scalar(`SELECT status || '|' || version FROM fos_studio_styles WHERE id = $1`, trained.StyleID); v != "review|2" {
		t.Fatalf("revised style %q, want review|2", v)
	}
	if v := s.scalar(`SELECT string_agg(number::text, ',' ORDER BY number) FROM fos_studio_versions WHERE edit_id = $1`, demo); v != "1,2" {
		t.Fatalf("demo versions %q, want 1,2", v)
	}
}
