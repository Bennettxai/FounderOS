package demo_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// TestDemoRenderRunsToDone (W12-25, W12 §3.2, §3.9): a render a person
// queues in the demo workspace runs to done on the demo workspace's own
// Studio machines, the fake behind the worker slug: queued, then running
// (claimed by the Studio Mac, phases reported), then done, with a new
// version whose video is a stored MP4 the edit page plays. No worker token
// is involved (W12-08 holds), the world's own queue stays as the world wrote
// it (one running on the Render box, three up next for it), and the same
// pass does nothing for a real workspace.
func TestDemoRenderRunsToDone(t *testing.T) {
	e := newEnv(t)
	st := studio.From(e.d)
	st.DemoPace = -1
	d := e.turnOn()

	// The world's queue is on the Render box.
	world := func() (running, upNext int) {
		running = e.count(`SELECT count(*) FROM fos_studio_jobs j JOIN fos_studio_workers w ON w.id = j.taken_by_worker_id
			WHERE j.workspace_id = $1 AND j.status = 'running' AND w.kind = 'cloud'`, d)
		upNext = e.count(`SELECT count(*) FROM fos_studio_jobs j JOIN fos_studio_workers w ON w.id = j.worker_id
			WHERE j.workspace_id = $1 AND j.status = 'queued' AND w.kind = 'cloud'`, d)
		return
	}
	if r, q := world(); r != 1 || q != 3 {
		t.Fatalf("the world's queue: %d running and %d up next on the Render box, want 1 and 3", r, q)
	}

	// The edit in review with the most open notes, as the suite picks it.
	var edit uuid.UUID
	var before int
	if err := e.pool.QueryRow(context.Background(), `SELECT e.id, max(v.number) FROM fos_studio_edits e JOIN fos_studio_versions v ON v.edit_id = e.id
		WHERE e.workspace_id = $1 AND e.stage = 'review' GROUP BY e.id
		ORDER BY (SELECT count(*) FROM fos_studio_notes n WHERE n.edit_id = e.id AND n.status = 'open') DESC, e.id LIMIT 1`, d).Scan(&edit, &before); err != nil {
		t.Fatal(err)
	}
	r := e.call(http.MethodPost, "/api/v1/fos/studio/edits/"+edit.String()+"/rerender", e.owner, d, map[string]any{})
	if r.code != http.StatusCreated {
		t.Fatalf("rerender %d %s", r.code, r.raw)
	}
	job := r.body["job_id"].(string)
	status := func() string {
		g := e.call(http.MethodGet, "/api/v1/fos/studio/jobs/"+job, e.owner, d, nil)
		s, _ := g.body["status"].(string)
		return s
	}
	// The kick after the enqueue runs in the background: wait for it.
	st.DemoWait()
	if got := status(); got != "done" {
		// A pass that lost the race to the enqueue: run one now.
		if err := st.DemoWorkOnce(platform.JobScope(context.Background(), d, "fos-studio-demo-worker")); err != nil {
			t.Fatal(err)
		}
		if got = status(); got != "done" {
			t.Fatalf("job %s is %s after a pass, want done", job, got)
		}
	}

	// Queued, then claimed by the Studio Mac, then done, in the activity.
	var kinds []string
	rows, err := e.pool.Query(context.Background(), `SELECT type FROM fos_activity WHERE workspace_id = $1 AND subject_kind = 'job' AND subject_id = $2 ORDER BY id`, d, job)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		kinds = append(kinds, k)
	}
	rows.Close()
	if len(kinds) < 3 || kinds[0] != "job.queued" || kinds[1] != "job.claimed" || kinds[len(kinds)-1] != "job.done" {
		t.Fatalf("job activity %v, want job.queued, job.claimed ... job.done", kinds)
	}
	var machine, phase string
	var steps int
	if err := e.pool.QueryRow(context.Background(), `SELECT w.kind, r.phase, jsonb_array_length(r.steps) FROM fos_studio_jobs j
		JOIN fos_studio_workers w ON w.id = j.taken_by_worker_id JOIN fos_studio_runs r ON r.job_id = j.id
		WHERE j.id = $1 AND r.outcome = 'done'`, job).Scan(&machine, &phase, &steps); err != nil {
		t.Fatal(err)
	}
	if machine != "mac" || phase != "Uploading" || steps != 4 {
		t.Errorf("the run: on %s, last phase %q, %d steps; want the Studio Mac, Uploading, 4", machine, phase, steps)
	}

	// A new version, in review, whose video plays: an MP4 from storage.
	w := e.call(http.MethodGet, "/api/v1/fos/studio/edits/"+edit.String(), e.owner, d, nil)
	if ed, _ := w.body["edit"].(map[string]any); w.code != 200 || ed["stage"] != "review" {
		t.Fatalf("edit %d %v", w.code, ed)
	}
	vers, _ := w.body["versions"].([]any)
	var latest map[string]any
	for _, v := range vers {
		if m := v.(map[string]any); int(m["number"].(float64)) == before+1 {
			latest = m
		}
	}
	if latest == nil {
		t.Fatalf("no v%d in %v", before+1, vers)
	}
	url, _ := latest["video_url"].(string)
	if url == "" {
		t.Fatalf("v%d has no video url: %v", before+1, latest)
	}
	req := httptest.NewRequest(http.MethodGet, url, nil)
	req.AddCookie(e.owner.Cookie())
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	body, _ := io.ReadAll(rec.Body)
	if rec.Code != 200 || !bytes.Equal(body[4:8], []byte("ftyp")) || rec.Header().Get("Content-Type") != "video/mp4" {
		t.Fatalf("v%d video: %d %q %d bytes", before+1, rec.Code, rec.Header().Get("Content-Type"), len(body))
	}

	// The world's queue is as it was; no worker token was made or used.
	if r, q := world(); r != 1 || q != 3 {
		t.Errorf("after the render the world's queue has %d running and %d up next, want 1 and 3", r, q)
	}
	if n := e.count(`SELECT count(*) FROM fos_worker_tokens WHERE workspace_id = $1 AND last_used_at IS NOT NULL`, d); n != 0 {
		t.Errorf("%d machine tokens used in the demo workspace", n)
	}

	// A real workspace's job never runs on the demo machines.
	if err := st.DemoWorkOnce(platform.JobScope(context.Background(), e.ws, "fos-studio-demo-worker")); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_studio_runs WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Errorf("%d runs in the real workspace", n)
	}
}
