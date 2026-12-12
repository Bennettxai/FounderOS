package studio_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/demo/media"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// TestDemoRenderFromPack (W12-25, W12 §3.9): with the verified media pack
// on the machine, a render the demo machines run takes its video from the
// pack (the tour of the edit's frame, tagged so it's its own object) and its
// poster from the pack's stills; queue order and the world's queue hold.
func TestDemoRenderFromPack(t *testing.T) {
	fixDir := filepath.Join("testdata", "demo-media")
	pack, err := media.Open(fixDir, fixtureManifest(t, fixDir))
	if err != nil {
		t.Fatal(err)
	}
	demoPackForTest = pack
	defer func() { demoPackForTest = nil }()
	e, demo, w := demoStudio(t)
	e.s.OnlyWorkspaces(e.ws, demo)
	e.s.DemoPace = -1
	e.s.DemoSync = true
	jctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := compute.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	if err := studio.DemoSeedWorkers(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	// Twice is the same as once: the world's queue is attached once.
	if err := studio.DemoAttachQueue(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	if n := e.countIn(`SELECT count(*) FROM fos_studio_runs WHERE workspace_id = $1`, demo); n != 1 {
		t.Fatalf("%d runs after attaching the world's queue twice, want the running render's one", n)
	}

	var edit uuid.UUID
	var format string
	var before int
	if err := e.pool.QueryRow(context.Background(), `SELECT e.id, e.format, max(v.number) FROM fos_studio_edits e JOIN fos_studio_versions v ON v.edit_id = e.id
		WHERE e.workspace_id = $1 AND e.stage = 'review' GROUP BY e.id ORDER BY e.id LIMIT 1`, demo).Scan(&edit, &format, &before); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/fos/studio/edits/"+edit.String()+"/rerender", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(e.owner.Cookie())
	req.Header.Set(platform.WorkspaceHeader, demo.String())
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("rerender %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		JobID uuid.UUID `json:"job_id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	// DemoSync: the kick after the enqueue ran the job in the request.
	var status string
	var key, poster string
	if err := e.pool.QueryRow(context.Background(), `SELECT j.status, v.video_key, v.poster_key FROM fos_studio_jobs j
		JOIN fos_studio_versions v ON v.job_id = j.id WHERE j.id = $1 AND v.number = $2`, created.JobID, before+1).Scan(&status, &key, &poster); err != nil {
		t.Fatalf("the render's version: %v", err)
	}
	if status != "done" {
		t.Fatalf("job %s", status)
	}
	kind := media.KindTour9x16
	if format == "long-form" {
		kind = media.KindTour16x9
	}
	tour := pack.Items(kind)[0]
	want, _ := pack.Read(tour)
	st := storage.From(e.d)
	read := func(k string) []byte {
		rc, _, err := st.Get(context.Background(), k, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer rc.Close()
		b, _ := io.ReadAll(rc)
		return b
	}
	if v := read(key); !bytes.HasPrefix(v, want) || len(v) == len(want) {
		t.Errorf("the render's video isn't the pack's %s tour, tagged", kind)
	}
	stills := pack.Items(media.KindPoster)
	p := read(poster)
	found := false
	for _, it := range stills {
		b, _ := pack.Read(it)
		if bytes.HasPrefix(p, b[:len(b)-12]) && bytes.Contains(p, []byte("tEXtComment")) {
			found = true
		}
	}
	if !found {
		t.Error("the render's poster isn't a pack still")
	}
	// The world's queue: one running and three up next, all the Render box's.
	if n := e.countIn(`SELECT count(*) FROM fos_studio_jobs j JOIN fos_studio_workers w ON w.id = coalesce(j.taken_by_worker_id, j.worker_id)
		WHERE j.workspace_id = $1 AND j.status IN ('running', 'queued') AND w.kind = 'cloud'`, demo); n != 4 {
		t.Errorf("the Render box holds %d of the world's jobs, want 4", n)
	}
}

// TestDemoMachinesStopWhenAsked: a stop on a job a demo machine holds
// finishes it cancelled at the next pass, as a worker stops at a safe point,
// and the real workspace's queue is never touched.
func TestDemoMachinesStopWhenAsked(t *testing.T) {
	e, demo, w := demoStudio(t)
	e.s.OnlyWorkspaces(e.ws, demo)
	e.s.DemoPace = -1
	jctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := compute.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	if err := studio.DemoSeedWorkers(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	var job uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM fos_studio_jobs WHERE workspace_id = $1 AND status = 'running'`, demo).Scan(&job); err != nil {
		t.Fatal(err)
	}
	octx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})
	if _, err := e.s.CancelJob(octx, job); err != nil {
		t.Fatal(err)
	}
	if err := e.s.DemoWorkOnce(platform.JobScope(context.Background(), demo, "fos-studio-demo-worker")); err != nil {
		t.Fatal(err)
	}
	var status string
	_ = e.pool.QueryRow(context.Background(), `SELECT status FROM fos_studio_jobs WHERE id = $1`, job).Scan(&status)
	if status != "cancelled" {
		t.Fatalf("the stopped render is %s, want cancelled", status)
	}
	// With the Render box free, its own three jobs run in order.
	if n := e.countIn(`SELECT count(*) FROM fos_studio_jobs WHERE workspace_id = $1 AND status = 'done'`, demo); n != 3 {
		t.Errorf("%d jobs done after the stop, want the Render box's three up next", n)
	}
	if err := e.s.DemoWorkOnce(platform.JobScope(context.Background(), e.ws, "fos-studio-demo-worker")); err != nil {
		t.Fatal(err)
	}
	if n := e.countIn(`SELECT count(*) FROM fos_studio_runs WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Errorf("%d runs in the real workspace", n)
	}
}
