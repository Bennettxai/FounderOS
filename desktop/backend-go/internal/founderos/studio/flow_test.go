package studio_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// workerUpload opens, uploads and completes a small worker_output upload.
func (e *env) workerUpload(m machine, name string, data []byte) uuid.UUID {
	e.t.Helper()
	r := e.wcall("POST", "/studio/uploads", m.token, map[string]any{"name": name, "size_bytes": len(data), "content_type": "application/octet-stream"})
	want(e.t, r, 201)
	id := uuid.MustParse(r.body["id"].(string))
	want(e.t, e.wcall("PUT", "/studio/uploads/"+id.String()+"/parts/1", m.token, data), 200)
	want(e.t, e.wcall("POST", "/studio/uploads/"+id.String()+"/complete", m.token, map[string]any{}), 200)
	return id
}

func (e *env) runOf(job uuid.UUID) string {
	return e.scalar(`SELECT id::text FROM fos_studio_runs WHERE job_id = $1 ORDER BY started_at DESC LIMIT 1`, job)
}

// ---- M02-B06 progress and runs ----

func TestProgressThrottle2PerSecond(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Progress Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Throttle cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	p := map[string]any{"job_id": j, "phase": "Motion render", "phase_index": 7, "phase_count": 10, "unit": "frames", "done": 10, "total": 1260}
	want(t, e.wcall("POST", "/studio/progress", m.token, p), 200)
	p["done"] = 20
	wantErr(t, e.wcall("POST", "/studio/progress", m.token, p), 429, "progress_throttled")
	e.advance(600 * time.Millisecond)
	want(t, e.wcall("POST", "/studio/progress", m.token, p), 200)
	p["phase"], p["phase_index"] = "Audio master", 8
	want(t, e.wcall("POST", "/studio/progress", m.token, p), 200) // a step change always passes
	steps := e.scalar(`SELECT jsonb_array_length(steps)::text FROM fos_studio_runs WHERE job_id = $1`, j)
	if steps != "2" {
		t.Fatalf("steps %s", steps)
	}
}

func TestEtaOnlyAfter10s(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Eta Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Eta cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	send := func(done int) {
		want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Render", "phase_index": 1, "phase_count": 1,
			"unit": "frames", "done": done, "total": 1000}), 200)
	}
	run := func() map[string]any {
		r := e.call("GET", "/queue", e.owner, nil)
		return r.body["running"].([]any)[0].(map[string]any)["run"].(map[string]any)
	}
	send(100)
	e.advance(5 * time.Second)
	send(150)
	if r := run(); r["eta_s"] != nil || r["pct"].(float64) != 15 {
		t.Fatalf("eta before 10 s: %v pct %v", r["eta_s"], r["pct"])
	}
	e.advance(6 * time.Second)
	send(210)
	r := run()
	if r["eta_s"] == nil || r["eta_s"].(float64) <= 0 {
		t.Fatalf("no eta after 11 s of samples: %v", r)
	}
}

func TestRunQuestionAnswer(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Ask Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Ask cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Plan cut", "ask": "Use the drone shot as the hook?"}), 200)
	run := e.runOf(j)
	r := e.wcall("GET", "/studio/runs/"+run, m.token, nil)
	if r.body["question"] != "Use the drone shot as the hook?" || r.body["answer"] != nil {
		t.Fatalf("question: %s", r.raw)
	}
	wantErr(t, e.call("POST", "/runs/"+run+"/answer", e.member, map[string]any{"answer": "approved"}), 403, "role_required")
	want(t, e.call("POST", "/runs/"+run+"/answer", e.manager, map[string]any{"answer": "approved"}), 200)
	r = e.wcall("GET", "/studio/runs/"+run, m.token, nil)
	if r.body["answer"] != "approved" || r.body["answered_at"] == nil {
		t.Fatalf("answer: %s", r.raw)
	}
	want(t, e.wcall("POST", "/studio/jobs/"+j.String()+"/finish", m.token, map[string]any{"status": "done"}), 200)
	wantErr(t, e.call("POST", "/runs/"+run+"/answer", e.manager, map[string]any{"answer": "declined"}), 409, "run_finished")
}

func TestJobStreamResumeSnapshot(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Stream Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Stream cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	req := httptest.NewRequest("GET", "/api/v1/fos/studio/jobs/"+j.String()+"/stream", nil).WithContext(ctx)
	req.AddCookie(e.owner.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	req.Header.Set("Last-Event-ID", "41")
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { e.engine.ServeHTTP(w, req); close(done) }()
	time.Sleep(100 * time.Millisecond)
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Ingest", "unit": "steps", "done": 1, "total": 4}), 200)
	<-done
	body := w.Body.String()
	if !strings.HasPrefix(body, "event: snapshot") || !strings.Contains(body, "event: step") || !strings.Contains(body, "event: progress") {
		t.Fatalf("stream: %s", body)
	}
}

// ---- M02-B07 uploads, versions, media ----

func TestUploadChunks50MB(t *testing.T) {
	e := newEnv(t)
	size := studio.ChunkBytes + 10
	r := e.call("POST", "/uploads", e.manager, map[string]any{"purpose": "footage", "name": "C0042.MP4", "size_bytes": size, "content_type": "video/mp4"})
	want(t, r, 201)
	if r.body["chunk_bytes"].(float64) != 52428800 || r.body["parts_total"].(float64) != 2 {
		t.Fatalf("open: %s", r.raw)
	}
	id := r.body["id"].(string)
	wantErr(t, e.call("PUT", "/uploads/"+id+"/parts/1", e.manager, []byte("short")), 400, "upload_part_size")
	want(t, e.call("PUT", "/uploads/"+id+"/parts/1", e.manager, bytes.Repeat([]byte{7}, studio.ChunkBytes)), 200)
	wantErr(t, e.call("POST", "/uploads/"+id+"/complete", e.manager, nil), 409, "upload_incomplete")
	wantErr(t, e.call("PUT", "/uploads/"+id+"/parts/2", e.admin, bytes.Repeat([]byte{8}, 10)), 404, "not_found") // only the creator
	want(t, e.call("PUT", "/uploads/"+id+"/parts/2", e.manager, bytes.Repeat([]byte{8}, 10)), 200)
	r = e.call("POST", "/uploads/"+id+"/complete", e.manager, nil)
	want(t, r, 200)
	clip := r.body["clip"].(map[string]any)
	if clip["size_bytes"].(float64) != float64(size) || clip["url"] == nil {
		t.Fatalf("clip: %s", r.raw)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_jobs WHERE kind = 'footage_index' AND clip_id = $1`, clip["id"]); n != "1" {
		t.Fatalf("index jobs %s", n)
	}
	wantErr(t, e.call("POST", "/uploads", e.manager, map[string]any{"purpose": "asset", "name": "big.wav", "size_bytes": int64(3) << 30}), 400, "upload_too_large")
}

func TestUploadExpiry24h(t *testing.T) {
	e := newEnv(t)
	r := e.call("POST", "/uploads", e.manager, map[string]any{"purpose": "asset", "name": "a.mp3", "size_bytes": 4})
	want(t, r, 201)
	id := r.body["id"].(string)
	e.advance(25 * time.Hour)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT state FROM fos_studio_uploads WHERE id = $1`, id); st != "aborted" {
		t.Fatalf("state %s", st)
	}
	wantErr(t, e.call("PUT", "/uploads/"+id+"/parts/1", e.manager, []byte("abcd")), 409, "upload_closed")
}

func TestVersionMovesToReview(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Version Mac", false)
	ed := e.edit("Version cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	vid := e.workerUpload(m, "v1.mp4", []byte("mp4 bytes"))
	poster := e.workerUpload(m, "v1.jpg", []byte("jpg"))
	r := e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "poster_upload_id": poster, "duration_s": 31.5})
	want(t, r, 201)
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "review" {
		t.Fatalf("stage %s", st)
	}
	wantErr(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "duration_s": 3}), 409, "version_exists")
	open := e.wcall("POST", "/studio/uploads", m.token, map[string]any{"name": "v2.mp4", "size_bytes": 3})
	wantErr(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 2, "video_upload_id": open.body["id"], "duration_s": 3}), 409, "upload_incomplete")
}

func TestVersionPreviewOptional(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Preview Mac", false)
	ed := e.edit("Preview cut", "in_edit", 0)
	vid := e.workerUpload(m, "v1.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "duration_s": 3}), 201)
	r := e.call("GET", "/edits/"+ed.String(), e.owner, nil)
	v := r.body["versions"].([]any)[0].(map[string]any)
	if v["video_url"] == nil || v["preview_url"] != nil || v["poster_url"] != nil {
		t.Fatalf("version: %v", v)
	}
	prev := e.workerUpload(m, "v2.preview.mp4", []byte("p"))
	vid2 := e.workerUpload(m, "v2.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 2, "video_upload_id": vid2, "preview_upload_id": prev, "duration_s": 3}), 201)
	r = e.call("GET", "/edits/"+ed.String(), e.owner, nil)
	if r.body["edit"].(map[string]any)["preview_url"] == nil {
		t.Fatalf("edit preview: %s", r.raw)
	}
}

func TestMediaRangeDrive(t *testing.T) {
	e := newEnv(t)
	drive := e.s.FakeDrive()
	drive.Add(e.ws, "folder0000001", "driveFile0001", "C0001.MP4", []byte("0123456789"), e.clock())
	src := e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'drive_folder', 'Drive', 'folder0000001') RETURNING id`, e.ws)
	sh := e.shoot("Drive shoot")
	e.exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, origin, drive_file_id, filename, size_bytes) VALUES ($1, $2, $3, 'drive', 'driveFile0001', 'C0001.MP4', 10)`, e.ws, src, sh)
	ed := e.edit("Drive cut", "review", 1)
	e.exec(`INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id) VALUES ($1, $2, $3)`, e.ws, ed, sh)
	r := e.call("GET", "/edits/"+ed.String()+"/files", e.owner, nil)
	want(t, r, 200)
	url := r.body["clips"].([]any)[0].(map[string]any)["url"].(string)
	req := httptest.NewRequest("GET", url, nil)
	req.Header.Set("Range", "bytes=2-5")
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	body, _ := io.ReadAll(w.Body)
	if w.Code != http.StatusPartialContent || string(body) != "2345" {
		t.Fatalf("range %d %q", w.Code, body)
	}
}

// ---- M02-B08 edits, stages, notes ----

func TestStageRules(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Stage Mac", false)
	ed := e.edit("Stage cut", "in_edit", 1)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 409, "stage_move")
	r := e.wcall("PATCH", "/studio/edits/"+ed.String(), m.token, map[string]any{"stage": "approved"})
	if r.status != 409 || !contains(r.msg(), "only the user moves an edit") {
		t.Fatalf("worker approve: %s", r.raw)
	}
	e.exec(`UPDATE fos_studio_edits SET stage = 'review' WHERE id = $1`, ed)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/posts", e.manager, map[string]any{"platform": "instagram", "url": "https://instagram.com/p/x", "account": "main"}), 409, "stage_move")
	want(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 200)
	r = e.call("POST", "/edits/"+ed.String()+"/unapprove", e.manager, nil)
	want(t, r, 200)
	if r.body["stage"] != "review" || r.body["display_stage"] != "review" {
		t.Fatalf("unapprove: %s", r.raw)
	}
	want(t, e.wcall("PATCH", "/studio/edits/"+ed.String(), m.token, map[string]any{"stage": "in_edit", "progress": 0.4}), 200)
}

func TestNoteRules(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Note cut", "review", 1)
	r := e.call("POST", "/edits/"+ed.String()+"/notes", e.owner, map[string]any{"at_ms": 14000, "body": "Cut the pause"})
	want(t, r, 201)
	n := r.body["id"].(string)
	if r.body["status"] != "open" || r.body["version"].(float64) != 1 {
		t.Fatalf("note: %s", r.raw)
	}
	want(t, e.call("PATCH", "/notes/"+n, e.owner, map[string]any{"body": "Cut the long pause"}), 200)
	want(t, e.call("POST", "/notes/"+n+"/resolve", e.manager, nil), 200)
	wantErr(t, e.call("POST", "/notes/"+n+"/resolve", e.manager, nil), 409, "note_move")
	want(t, e.call("POST", "/notes/"+n+"/reopen", e.manager, nil), 200)
	sent := e.note(ed, 1, nil, "Sent note", "sent")
	wantErr(t, e.call("PATCH", "/notes/"+sent.String(), e.owner, map[string]any{"body": "x"}), 409, "note_not_open")
	wantErr(t, e.call("POST", "/notes/"+sent.String()+"/resolve", e.manager, nil), 409, "note_move")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/notes", e.owner, map[string]any{"body": strings.Repeat("x", 1001)}), 400, "invalid_body")
	e.exec(`UPDATE fos_studio_edits SET stage = 'posted' WHERE id = $1`, ed)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/notes", e.owner, map[string]any{"body": "late"}), 409, "posted_no_revisions")
}

func TestRequestRevisionOneTransaction(t *testing.T) {
	e := newEnv(t)
	e.mac("Rev Mac", false)
	ed := e.edit("Rev cut", "review", 1)
	a := e.note(ed, 1, ms(14000), "Cut the pause", "open")
	b := e.note(ed, 1, nil, "Louder music overall", "open")
	r := e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{"ask": "Tighter hook"})
	want(t, r, 201)
	job := r.body["job_id"].(string)
	if r.body["notes_sent"].(float64) != 2 {
		t.Fatalf("sent: %s", r.raw)
	}
	for _, n := range []uuid.UUID{a, b} {
		if st := e.scalar(`SELECT status || ':' || job_id FROM fos_studio_notes WHERE id = $1`, n); st != "sent:"+job {
			t.Fatalf("note %s", st)
		}
	}
	if ask := e.scalar(`SELECT ask FROM fos_studio_jobs WHERE id = $1`, job); ask != "Tighter hook\nLouder music overall" {
		t.Fatalf("ask %q", ask)
	}
	c := e.note(ed, 1, ms(2000), "Later note", "open")
	r = e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{})
	want(t, r, 201)
	if r.body["job_id"] != job {
		t.Fatal("a second request didn't join the queued revise job")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_jobs WHERE edit_id = $1 AND kind = 'revise'`, ed); n != "1" {
		t.Fatalf("%s revise jobs", n)
	}
	_ = c
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{}), 409, "nothing_to_revise")
}

func TestApproveRefusals(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Approve cut", "review", 2)
	n := e.note(ed, 2, nil, "Open note", "open")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 409, "notes_open")
	e.exec(`UPDATE fos_studio_notes SET status = 'resolved' WHERE id = $1`, n)
	e.job("revise", &ed, nil)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 409, "revisions_open")
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE edit_id = $1`, ed)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, map[string]any{"version": 1}), 409, "version_not_latest")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.member, nil), 403, "role_required")
	want(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, map[string]any{"version": 2}), 200)
}

func TestWorkerSeesOnlyJobNotes(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Notes Mac", false)
	ed := e.edit("Scoped cut", "review", 1)
	a := e.note(ed, 1, ms(1000), "Fix this", "open")
	b := e.note(ed, 1, ms(2000), "Not this one", "open")
	r := e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{"note_ids": []uuid.UUID{a}})
	want(t, r, 201)
	cl := e.claim(m, uuid.MustParse(r.body["job_id"].(string)))
	want(t, cl, 200)
	notes := cl.body["job"].(map[string]any)["notes"].([]any)
	if len(notes) != 1 || notes[0].(map[string]any)["id"] != a.String() {
		t.Fatalf("payload notes: %v", notes)
	}
	want(t, e.wcall("PATCH", "/studio/revisions/"+a.String(), m.token, map[string]any{"status": "fixing"}), 200)
	wantErr(t, e.wcall("PATCH", "/studio/revisions/"+b.String(), m.token, map[string]any{"status": "fixing"}), 404, "not_found")
	wantErr(t, e.wcall("PATCH", "/studio/revisions/"+a.String(), m.token, map[string]any{"status": "cant_do"}), 400, "cant_do_reason")
	want(t, e.wcall("PATCH", "/studio/revisions/"+a.String(), m.token, map[string]any{"status": "fixed"}), 200)
}

func TestNameLockedAfterApproval(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Draft name", "review", 1)
	want(t, e.call("PATCH", "/edits/"+ed.String(), e.owner, map[string]any{"name": "Austin reel"}), 200)
	want(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 200)
	wantErr(t, e.call("PATCH", "/edits/"+ed.String(), e.owner, map[string]any{"name": "Other"}), 409, "name_locked")
}

func TestUndoMarkPostedRestoresApproved(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Posted cut", "review", 1)
	want(t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 200)
	r := e.call("POST", "/actions", e.owner, map[string]any{"tool": "studio_mark_posted", "via": "card",
		"args": map[string]any{"edit": ed, "url": "https://instagram.com/p/abc", "account": "main"}})
	want(t, r, 201)
	act := r.body["action"].(map[string]any)
	if act["undo_until"] == nil {
		t.Fatalf("no undo: %s", r.raw)
	}
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "posted" {
		t.Fatalf("stage %s", st)
	}
	want(t, e.call("POST", "/actions/"+act["id"].(string)+"/undo", e.owner, nil), 201)
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "approved" {
		t.Fatalf("after undo %s", st)
	}
	wantErr(t, e.call("POST", "/actions/"+act["id"].(string)+"/undo", e.owner, nil), 409, "undo_used")
}

// ---- M02-B09 begin edit, spend, wake, idle, keepalive, settle ----

func TestBeginEditReservesForCloud(t *testing.T) {
	e := newEnv(t)
	e.cloud("Cloud A", ptrF(120), "running")
	sh := e.shoot("Nov 19 shoot")
	body := map[string]any{"shoot_ids": []uuid.UUID{sh}, "format": "short-form"}
	r := e.call("POST", "/edits/begin", e.owner, body)
	if r.status != 412 || !contains(r.msg(), "Runs on Cloud A: about $1.20/h while it runs (est. $0.60)") {
		t.Fatalf("412: %s", r.raw)
	}
	body["confirm"] = true
	r = e.call("POST", "/edits/begin", e.owner, body)
	want(t, r, 201)
	resv := e.scalar(`SELECT reservation_id::text FROM fos_studio_jobs WHERE id = $1`, r.body["job_id"])
	if resv == "" || e.scalar(`SELECT state FROM fos_spend_reservations WHERE id = $1`, resv) != "held" {
		t.Fatalf("reservation %q", resv)
	}
}

func TestBeginEditNoReserveOnMac(t *testing.T) {
	e := newEnv(t)
	e.mac("Home Mac", false)
	r := e.call("POST", "/edits/begin", e.owner, map[string]any{"shoot_ids": []uuid.UUID{e.shoot("Mac shoot")}, "format": "short-form"})
	want(t, r, 201)
	if v := e.scalar(`SELECT reservation_id::text FROM fos_studio_jobs WHERE id = $1`, r.body["job_id"]); v != "" {
		t.Fatalf("a Mac job reserved %s", v)
	}
	if w := r.body["warnings"].([]any); len(w) != 1 || !contains(str(w[0]), "no Mac here can grade") {
		t.Fatalf("warnings %v", w)
	}
	wantErr(t, e.call("POST", "/edits/begin", e.owner, map[string]any{"shoot_ids": make([]uuid.UUID, 13), "format": "short-form"}), 400, "invalid_shoots")
	wantErr(t, e.call("POST", "/edits/begin", e.member, map[string]any{"shoot_ids": []uuid.UUID{e.shoot("m")}, "format": "short-form"}), 400, "unknown_shoot")
}

func TestNullRate412(t *testing.T) {
	e := newEnv(t)
	e.cloud("No rate", nil, "running")
	body := map[string]any{"shoot_ids": []uuid.UUID{e.shoot("Null shoot")}, "format": "long-form"}
	r := e.call("POST", "/edits/begin", e.owner, body)
	if r.status != 412 || r.msg() != "No rate hasn't reported its rate; it bills by the hour while it runs" {
		t.Fatalf("412: %s", r.raw)
	}
	body["confirm"] = true
	want(t, e.call("POST", "/edits/begin", e.owner, body), 201)
}

// sandbox makes a real fake-MIOSA sandbox in M06 with a Studio profile.
func (e *env) sandbox(name string) machine {
	e.t.Helper()
	c, err := compute.From(e.d).CreateSandbox(e.ownerCtx(), compute.Actor{Kind: platform.ActorUser, ID: e.owner.ID, Role: platform.RoleOwner, Module: studio.Module},
		compute.SandboxSpec{Name: name, Size: "small", Role: compute.RoleStudioWorker, Assign: compute.AssignStudio, IdempotencyKey: "sb-" + uuid.NewString(), Confirm: compute.Confirm{Approved: true}})
	if err != nil {
		e.t.Fatal(err)
	}
	wid := e.id(`INSERT INTO fos_studio_workers (workspace_id, computer_id, kind, ready_at, size, idle_stop_min) VALUES ($1, $2, 'cloud', $3, 'small', 15) RETURNING id`, e.ws, c.ID, e.clock())
	return machine{computer: c.ID, worker: wid, name: name}
}

func TestAutoWakeOnQueue(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("Sleeper")
	e.exec(`UPDATE fos_computers SET cost_cents_per_hour = 60 WHERE id = $1`, sb.computer)
	if _, err := compute.From(e.d).Sleep(e.ownerCtx(), sb.computer, "test"); err != nil {
		t.Fatal(err)
	}
	if st := e.scalar(`SELECT status FROM fos_computers WHERE id = $1`, sb.computer); st != "asleep" {
		t.Fatalf("setup: %s", st)
	}
	r := e.call("POST", "/edits/begin", e.owner, map[string]any{"shoot_ids": []uuid.UUID{e.shoot("Wake shoot")}, "format": "short-form", "confirm": true})
	want(t, r, 201)
	if st := e.scalar(`SELECT status FROM fos_computers WHERE id = $1`, sb.computer); st != "running" {
		t.Fatalf("not woken: %s", st)
	}
	if v := e.scalar(`SELECT auto_off_since::text FROM fos_studio_workers WHERE id = $1`, sb.worker); v == "" {
		t.Fatal("auto_off_since not marked")
	}
}

func TestIdlePauseAfter15Min(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("Idler")
	e.exec(`UPDATE fos_studio_workers SET auto_off_since = $2 WHERE id = $1`, sb.worker, e.clock())
	e.advance(10 * time.Minute)
	e.s.IdleOnce(e.jobCtx())
	if st := e.scalar(`SELECT status FROM fos_computers WHERE id = $1`, sb.computer); st != "running" {
		t.Fatalf("paused early: %s", st)
	}
	e.advance(6 * time.Minute)
	e.s.IdleOnce(e.jobCtx())
	if st := e.scalar(`SELECT status FROM fos_computers WHERE id = $1`, sb.computer); st != "asleep" {
		t.Fatalf("after 16 idle minutes: %s", st)
	}
}

func TestKeepaliveEvery6h(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("Keeper")
	e.exec(`UPDATE fos_studio_workers SET wake = jsonb_build_object('keepalive_at', $2::timestamptz) WHERE id = $1`, sb.worker, e.clock())
	e.advance(5 * time.Hour)
	e.s.IdleOnce(e.jobCtx())
	before := e.scalar(`SELECT wake->>'keepalive_at' FROM fos_studio_workers WHERE id = $1`, sb.worker)
	e.advance(90 * time.Minute)
	e.s.IdleOnce(e.jobCtx())
	after := e.scalar(`SELECT wake->>'keepalive_at' FROM fos_studio_workers WHERE id = $1`, sb.worker)
	if before == after {
		t.Fatalf("no keepalive after 6.5 h (%s)", after)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_compute_actions WHERE computer_id = $1 AND action = 'keepalive'`, sb.computer); n == "0" {
		t.Fatal("no keepalive action in M06")
	}
}

func TestSettleFromComputeUsage(t *testing.T) {
	e := newEnv(t)
	c := e.cloud("Billing", ptrF(120), "running")
	tok, err := compute.From(e.d).MintWorkerToken(e.ownerCtx(), c.computer)
	if err != nil {
		t.Fatal(err)
	}
	c.token = tok
	r := e.call("POST", "/edits/begin", e.owner, map[string]any{"shoot_ids": []uuid.UUID{e.shoot("Settle shoot")}, "format": "short-form", "confirm": true})
	want(t, r, 201)
	job := uuid.MustParse(r.body["job_id"].(string))
	e.beat(c, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	want(t, e.claim(c, job), 200)
	e.advance(10 * time.Minute)
	e.exec(`INSERT INTO fos_usage_events (workspace_id, at, kind, unit, quantity, cost_cents, computer_id) VALUES ($1, $2, 'compute', 'seconds', 600, 42, $3)`, e.ws, e.clock(), c.computer)
	e.advance(time.Minute)
	want(t, e.wcall("POST", "/studio/jobs/"+job.String()+"/finish", c.token, map[string]any{"status": "done"}), 200)
	resv := e.scalar(`SELECT reservation_id::text FROM fos_studio_jobs WHERE id = $1`, job)
	if got := e.scalar(`SELECT state || ':' || coalesce(settled_cents::text, '') FROM fos_spend_reservations WHERE id = $1`, resv); got != "settled:42.0000" && got != "settled:42" {
		t.Fatalf("reservation %s", got)
	}
}

// ---- M02-B10 grade handoff ----

func (e *env) gradeSetup() (cloud, mac machine, parent uuid.UUID) {
	e.t.Helper()
	cloud = e.cloud("Cloud renderer", ptrF(100), "running")
	tok, err := compute.From(e.d).MintWorkerToken(e.ownerCtx(), cloud.computer)
	if err != nil {
		e.t.Fatal(err)
	}
	cloud.token = tok
	e.beat(cloud, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	parent = e.job("start_edit", ptrU(e.edit("Graded cut", "in_edit", 0)), &cloud.worker)
	want(e.t, e.claim(cloud, parent), 200)
	mac = e.mac("Resolve Mac", true)
	return
}

func TestGradeHoldsParent(t *testing.T) {
	e := newEnv(t)
	cloud, _, parent := e.gradeSetup()
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	want(t, r, 201)
	if r.body["kind"] != "grade" || r.body["worker_id"] != nil {
		t.Fatalf("grade: %s", r.raw)
	}
	if h := e.scalar(`SELECT status || ':' || hold FROM fos_studio_jobs WHERE id = $1`, parent); h != "running:grade" {
		t.Fatalf("parent %s", h)
	}
	again := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	want(t, again, 201)
	if again.body["id"] != r.body["id"] {
		t.Fatal("a second ask made a second grade job")
	}
	e.advance(200 * time.Second)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, parent); st != "running" {
		t.Fatalf("a held parent was swept: %s", st)
	}
}

func TestGradeOnlyOnMac(t *testing.T) {
	e := newEnv(t)
	cloud, mac, parent := e.gradeSetup()
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	g := uuid.MustParse(r.body["id"].(string))
	other := e.cloud("Cloud two", ptrF(100), "running")
	tok, _ := compute.From(e.d).MintWorkerToken(e.ownerCtx(), other.computer)
	other.token = tok
	e.beat(other, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	if r := e.claim(other, g); r.status != 409 || r.msg() != "Cloud two cannot grade" {
		t.Fatalf("cloud claimed a grade: %s", r.raw)
	}
	cl := e.claim(mac, g)
	want(t, cl, 200)
	up, _ := cl.body["job"].(map[string]any)["handoff"].(map[string]any)["graded_put_upload_id"].(string)
	if up == "" {
		t.Fatalf("no graded upload: %s", cl.raw)
	}
	want(t, e.wcall("PUT", "/studio/uploads/"+up+"/parts/1", mac.token, []byte("graded")), 200)
	want(t, e.wcall("POST", "/studio/uploads/"+up+"/complete", mac.token, map[string]any{}), 200)
	want(t, e.wcall("POST", "/studio/jobs/"+g.String()+"/finish", mac.token, map[string]any{"status": "done"}), 200)
	if h := e.scalar(`SELECT coalesce(hold, 'none') FROM fos_studio_jobs WHERE id = $1`, parent); h != "none" {
		t.Fatalf("hold %s", h)
	}
}

func TestGradeTimeout6h(t *testing.T) {
	e := newEnv(t)
	cloud, mac, parent := e.gradeSetup()
	want(t, e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent}), 201)
	e.exec(`UPDATE fos_studio_jobs SET created_at = $2 WHERE kind = 'grade' AND workspace_id = $1`, e.ws, e.clock().Add(-GradeAge))
	_ = mac
	e.s.SweepOnce(context.Background())
	if got := e.scalar(`SELECT status || ':' || reason FROM fos_studio_jobs WHERE id = $1`, parent); got != "failed:gave up waiting for the grade after 6 h" {
		t.Fatalf("parent %s", got)
	}
}

const GradeAge = 6*time.Hour + time.Minute

func TestGradeFailFailsParent(t *testing.T) {
	e := newEnv(t)
	cloud, mac, parent := e.gradeSetup()
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	g := r.body["id"].(string)
	want(t, e.claim(mac, uuid.MustParse(g)), 200)
	want(t, e.wcall("POST", "/studio/jobs/"+g+"/finish", mac.token, map[string]any{"status": "failed", "reason": "Resolve crashed"}), 200)
	if got := e.scalar(`SELECT status || ':' || reason FROM fos_studio_jobs WHERE id = $1`, parent); got != "failed:the grade failed: Resolve crashed" {
		t.Fatalf("parent %s", got)
	}
}

func TestGradeWaitsWithoutMac(t *testing.T) {
	e := newEnv(t)
	cloud := e.cloud("Lonely cloud", ptrF(100), "running")
	tok, _ := compute.From(e.d).MintWorkerToken(e.ownerCtx(), cloud.computer)
	cloud.token = tok
	e.beat(cloud, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	parent := e.job("start_edit", ptrU(e.edit("Waiting grade", "in_edit", 0)), nil)
	want(t, e.claim(cloud, parent), 200)
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	r = e.call("GET", "/jobs/"+r.body["id"].(string), e.owner, nil)
	if r.body["waiting_reason"] != "Waiting for a Mac with DaVinci Resolve. None is registered." {
		t.Fatalf("reason: %s", r.raw)
	}
}
