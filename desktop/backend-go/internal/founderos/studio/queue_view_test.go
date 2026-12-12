package studio_test

import (
	"testing"
	"time"
)

// TestWorkerDevice (W09-21): migration 253's device: cloud workers are cloud,
// a Mac is null (a generic Mac) until its owner picks the model.
func TestWorkerDevice(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Studio Mac", false)
	r := e.call("GET", "/workers", e.member, nil)
	want(t, r, 200)
	w := r.body["items"].([]any)[0].(map[string]any)
	if w["device"] != nil {
		t.Fatalf("a new Mac is %v", w["device"])
	}
	r = e.call("PATCH", "/workers/"+m.worker.String(), e.manager, map[string]any{"device": "mac_studio"})
	want(t, r, 200)
	if r.body["device"] != "mac_studio" {
		t.Fatalf("device %v", r.body["device"])
	}
	wantErr(t, e.call("PATCH", "/workers/"+m.worker.String(), e.manager, map[string]any{"device": "cloud"}), 400, "invalid_device")
	wantErr(t, e.call("PATCH", "/workers/"+m.worker.String(), e.manager, map[string]any{"device": "toaster"}), 400, "invalid_device")
	wantErr(t, e.call("PATCH", "/workers/"+m.worker.String(), e.member, map[string]any{"device": "imac"}), 403, "role_required")
	r = e.call("PATCH", "/workers/"+m.worker.String(), e.manager, map[string]any{"device": ""})
	want(t, r, 200)
	if r.body["device"] != nil {
		t.Fatal("clearing the device")
	}
	// A cloud worker made through the service is pictured as cloud.
	e.cloudEnv(nil)
	r = e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 1, "preset_id": "light", "confirm": true})
	want(t, r, 201)
	made := r.body["made"].([]any)
	if len(made) != 1 || made[0].(map[string]any)["device"] != "cloud" {
		t.Fatalf("cloud worker %v", made)
	}
	if n := e.scalar(`SELECT count(*)::text FROM pg_constraint WHERE conrelid = 'fos_studio_workers'::regclass AND pg_get_constraintdef(oid) LIKE '%mac_studio%'`); n != "1" {
		t.Fatal("no device check")
	}
}

// TestQueueSummaryAndReview (W09-19, W09-25): GET /queue's summary (combined
// progress and four counts, no time left until 10 s of samples) and review
// rows (videos at review, oldest first, unseen when the latest version is new).
func TestQueueSummaryAndReview(t *testing.T) {
	e := newEnv(t)
	r := e.call("GET", "/queue", e.member, nil)
	want(t, r, 200)
	sm := r.body["summary"].(map[string]any)
	if sm["in_queue"] != 0.0 || sm["pct"] != 0.0 || sm["eta_s"] != nil || len(r.body["review"].([]any)) != 0 {
		t.Fatalf("empty %v %v", sm, r.body["review"])
	}
	m := e.mac("Queue Mac", false)
	ed := e.edit("Running cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	e.job("revise", nil, nil)
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Render", "phase_index": 3, "phase_count": 4, "unit": "frames", "done": 120, "total": 600}), 200)
	r = e.call("GET", "/queue", e.owner, nil)
	sm = r.body["summary"].(map[string]any)
	// One running at 20%, one queued at 0: 10% of the queue done.
	if sm["in_queue"] != 2.0 || sm["running"] != 1.0 || sm["waiting"] != 1.0 || sm["pct"] != 10.0 || sm["eta_s"] != nil {
		t.Fatalf("summary %v", sm)
	}

	// Review: oldest stage change first, unseen while the latest version is new.
	a := e.edit("Older review", "review", 1)
	b := e.edit("Newer review", "review", 2)
	e.exec(`UPDATE fos_studio_edits SET stage_changed_at = now() - interval '2 hours' WHERE id = $1`, a)
	e.exec(`UPDATE fos_studio_versions SET seen_at = now() WHERE edit_id = $1`, a)
	set := e.edit("Set aside", "review", 1)
	e.exec(`UPDATE fos_studio_edits SET set_aside = true WHERE id = $1`, set)
	r = e.call("GET", "/queue", e.owner, nil)
	rv := r.body["review"].([]any)
	if len(rv) != 2 {
		t.Fatalf("review %v", rv)
	}
	r0, r1 := rv[0].(map[string]any), rv[1].(map[string]any)
	if r0["edit_id"] != a.String() || r0["unseen"] != false || r0["version"] != 1.0 || r1["edit_id"] != b.String() || r1["unseen"] != true || r1["version"] != 2.0 {
		t.Fatalf("rows %v %v", r0, r1)
	}
	// A member sees only their own.
	if r := e.call("GET", "/queue", e.member, nil); len(r.body["review"].([]any)) != 0 {
		t.Fatal("a member saw the owner's review rows")
	}
	e.exec(`UPDATE fos_studio_edits SET handoff = 'team', handoff_user_id = $2 WHERE id = $1`, b, e.member.ID)
	if r := e.call("GET", "/queue", e.member, nil); len(r.body["review"].([]any)) != 1 {
		t.Fatal("a member doesn't see the video passed to them")
	}
	_ = time.Second
}

// TestReviewReadyOncePerVersion (W09-62): a new version at review publishes
// edit.review_ready once, with the owner and the handoff user.
func TestReviewReadyOncePerVersion(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Review Mac", false)
	ed := e.edit("Phone review", "in_edit", 0)
	e.exec(`UPDATE fos_studio_edits SET handoff = 'team', handoff_user_id = $2 WHERE id = $1`, ed, e.member.ID)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	vid := e.workerUpload(m, "v1.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "duration_s": 10}), 201)
	wantErr(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "duration_s": 10}), 409, "version_exists")
	count := func() string {
		return e.scalar(`SELECT count(*)::text FROM fos_activity WHERE workspace_id = $1 AND topic = 'studio' AND type = 'edit.review_ready' AND subject_id = $2`, e.ws, ed.String())
	}
	if n := count(); n != "1" {
		t.Fatalf("%s review_ready events for v1", n)
	}
	data := e.scalar(`SELECT data::text FROM fos_activity WHERE workspace_id = $1 AND type = 'edit.review_ready' AND subject_id = $2`, e.ws, ed.String())
	for _, part := range []string{`"version": 1`, `"owner_user_id": "` + e.owner.ID + `"`, `"handoff_user_id": "` + e.member.ID + `"`, `"edit_id": "` + ed.String() + `"`} {
		if !contains(data, part) {
			t.Fatalf("data %s lacks %s", data, part)
		}
	}
	vid2 := e.workerUpload(m, "v2.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 2, "video_upload_id": vid2, "duration_s": 10}), 201)
	if n := count(); n != "2" {
		t.Fatalf("%s events after v2", n)
	}
	// A style demo's version doesn't notify.
	st := e.id(`INSERT INTO fos_studio_edits (workspace_id, kind, name, format, owner_user_id) VALUES ($1, 'style_demo', 'Demo', 'short-form', $2) RETURNING id`, e.ws, e.owner.ID)
	vid3 := e.workerUpload(m, "d1.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": st, "number": 1, "video_upload_id": vid3, "duration_s": 10}), 201)
	if n := e.scalar(`SELECT count(*)::text FROM fos_activity WHERE workspace_id = $1 AND type = 'edit.review_ready' AND subject_id = $2`, e.ws, st.String()); n != "0" {
		t.Fatal("a style demo notified")
	}
}
