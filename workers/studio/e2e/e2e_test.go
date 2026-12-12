//go:build integration

// Package e2e walks Studio jobs end to end on a real FounderOS Go server and
// a real Postgres database, with the real watcher binary and the fake worker
// (spec/modules/M02-studio.md 6.16, items M02-W02 and M02-W09):
//
//	go test -tags=integration ./... (from workers/studio/e2e; FOS_TEST_DB_PREFIX=fos_worker)
//
// A Mac is registered through M06 (POST /compute/machines, role
// studio_worker) and given its Studio profile; footage is uploaded through
// the session API; Begin edit queues a job. The watcher beats, self-checks
// through `fos-worker doctor`, polls, claims, runs `fos-worker run --job` with
// the fake, and finishes. Nothing renders and no model is called.
package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

var phases = []string{"ingest", "transcribe", "plan cut", "cut QA", "grade plan", "conform", "motion render", "audio master", "upload", "register"}

type server struct {
	t     *testing.T
	d     *platform.Deps
	pool  *pgxpool.Pool
	url   string
	ws    uuid.UUID
	owner fostest.User
}

func studioDir(t *testing.T) string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Dir(filepath.Dir(file))
}

func newServer(t *testing.T) *server {
	t.Helper()
	gin.SetMode(gin.TestMode)
	// Arm the release gate (6.4 check 6): a fake worker must report fake-<adapter version> and pass its self-check.
	t.Setenv("GLASSJAW_PIPELINE_SHA", "974cc95987ff8533642b01f9bc22a92f0285b297")
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "studio-worker-e2e-secret"
	cfg.Fakes = map[string]bool{"llm": true, "miosa": true, "worker": true, "drive": true, "zernio": true, "apify": true, "oe": true}
	d := founderos.Build(cfg, pool, nil)
	engine := gin.New()
	founderos.RegisterRoutes(engine.Group("/api/v1"), middleware.AuthMiddleware(pool), d)
	srv := httptest.NewServer(engine)
	t.Cleanup(srv.Close)
	s := &server{t: t, d: d, pool: pool, url: srv.URL}
	s.owner = fostest.NewUser(t, pool, "e2e-owner")
	s.ws = fostest.NewWorkspace(t, pool, s.owner, "worker e2e "+t.Name())
	return s
}

func (s *server) call(method, path string, body any, out any) int {
	s.t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case []byte:
		rd = bytes.NewReader(b)
	default:
		j, _ := json.Marshal(b)
		rd = bytes.NewReader(j)
	}
	req, _ := http.NewRequest(method, s.url+"/api/v1/fos"+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(platform.WorkspaceHeader, s.ws.String())
	req.AddCookie(s.owner.Cookie())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if out != nil && resp.StatusCode < 300 {
		if err := json.Unmarshal(raw, out); err != nil {
			s.t.Fatalf("%s %s: %v: %s", method, path, err, raw)
		}
	}
	if resp.StatusCode >= 300 {
		s.t.Logf("%s %s: %d %s", method, path, resp.StatusCode, raw)
	}
	return resp.StatusCode
}

func (s *server) must(method, path string, body any, out any, want int) {
	s.t.Helper()
	if got := s.call(method, path, body, out); got != want {
		s.t.Fatalf("%s %s: %d, want %d", method, path, got, want)
	}
}

func (s *server) scalar(q string, args ...any) string {
	s.t.Helper()
	var v *string
	if err := s.pool.QueryRow(context.Background(), q, args...).Scan(&v); err != nil {
		s.t.Fatalf("%s: %v", q, err)
	}
	if v == nil {
		return ""
	}
	return *v
}

// registerMac is the "Register a Mac" path: M06 registration with role
// studio_worker (the token is shown once), then the Studio profile.
func (s *server) registerMac(name string, canGrade ...bool) (token string, computer uuid.UUID) {
	var m struct {
		Computer struct {
			ID uuid.UUID `json:"id"`
		} `json:"computer"`
		Token string `json:"token"`
	}
	s.must("POST", "/compute/machines", map[string]any{"name": name, "platform": "macos", "role": "studio_worker"}, &m, 201)
	s.must("POST", "/studio/workers", map[string]any{"computer_id": m.Computer.ID, "can_grade": len(canGrade) > 0 && canGrade[0]}, nil, 201)
	return m.Token, m.Computer.ID
}

// cloudWorker is a running MIOSA sandbox already set up as a Studio worker
// (what fos-studio-provision leaves behind), with a machine token minted the
// way Go mints one for a box.
func (s *server) cloudWorker(name string) (token string, worker uuid.UUID) {
	s.t.Helper()
	ctx := context.Background()
	var cid uuid.UUID
	if err := s.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, role, name, status, size, cost_cents_per_hour, caps)
		VALUES ($1, 'miosa_sandbox', 'studio_worker', $2, 'running', 'medium', 12, '{edit,render,train}') RETURNING id`, s.ws, name).Scan(&cid); err != nil {
		s.t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `INSERT INTO fos_studio_workers (workspace_id, computer_id, kind, size) VALUES ($1, $2, 'cloud', 'medium') RETURNING id`,
		s.ws, cid).Scan(&worker); err != nil {
		s.t.Fatal(err)
	}
	tok, err := compute.From(s.d).MintWorkerToken(platform.JobScope(ctx, s.ws, "worker-e2e"), cid)
	if err != nil {
		s.t.Fatal(err)
	}
	return tok, worker
}

// makeClip generates the 12 s test clip with ffmpeg in a temp folder: three
// 4 s scenes with hard cuts, speech from macOS say (a tone elsewhere), and
// camera and capture-time tags. Nothing large is committed.
func makeClip(t *testing.T) []byte {
	t.Helper()
	ff, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Fatal("the real index job needs ffmpeg on this machine")
	}
	dir := t.TempDir()
	audio := []string{"-f", "lavfi", "-i", "sine=frequency=330:sample_rate=16000:duration=12"}
	if say, err := exec.LookPath("say"); err == nil {
		aiff := filepath.Join(dir, "speech.aiff")
		if out, err := exec.Command(say, "-o", aiff, "So this is the night walk through Austin. And that is the whole city lit up.").CombinedOutput(); err != nil {
			t.Fatalf("say: %v %s", err, out)
		}
		audio = []string{"-i", aiff}
	}
	out := filepath.Join(dir, "C4934.MP4")
	args := append([]string{"-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4", "-f", "lavfi", "-i", "color=c=0x2040c0:s=640x360:r=30:d=4",
		"-f", "lavfi", "-i", "smptebars=s=640x360:r=30:d=4"}, audio...)
	args = append(args, "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]apad=whole_dur=12[a]", "-map", "[v]", "-map", "[a]", "-t", "12",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", "-c:a", "aac", "-b:a", "64k", "-movflags", "use_metadata_tags",
		"-metadata", "com.apple.quicktime.make=Sony", "-metadata", "com.apple.quicktime.model=FX3", "-metadata", "creation_time=2026-11-19T21:04:00Z", out)
	if b, err := exec.Command(ff, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v %s", err, b)
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// uploadClip uploads the generated clip through the session API and puts it in a shoot.
func (s *server) uploadClip(t *testing.T) (shoot uuid.UUID, clip uuid.UUID) {
	data := makeClip(t)
	var up struct {
		ID         uuid.UUID `json:"id"`
		PartsTotal int       `json:"parts_total"`
	}
	s.must("POST", "/studio/uploads", map[string]any{"purpose": "footage", "name": "C4934.MP4", "size_bytes": len(data), "content_type": "video/mp4"}, &up, 201)
	s.must("PUT", fmt.Sprintf("/studio/uploads/%s/parts/1", up.ID), data, nil, 200)
	var done struct {
		Clip *struct {
			ID uuid.UUID `json:"id"`
		} `json:"clip"`
	}
	s.must("POST", fmt.Sprintf("/studio/uploads/%s/complete", up.ID), map[string]any{}, &done, 200)
	if done.Clip == nil {
		t.Fatal("completing a footage upload made no clip")
	}
	// Shoots come from organizing a dump; seed one directly and put the clip in it.
	if err := s.pool.QueryRow(context.Background(), `INSERT INTO fos_studio_shoots (workspace_id, title, shot_on) VALUES ($1, 'Austin night walk', '2026-11-19') RETURNING id`, s.ws).Scan(&shoot); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(context.Background(), `UPDATE fos_studio_clips SET shoot_id = $2 WHERE id = $1`, done.Clip.ID, shoot); err != nil {
		t.Fatal(err)
	}
	return shoot, done.Clip.ID
}

type job struct {
	ID     string  `json:"id"`
	Kind   string  `json:"kind"`
	Status string  `json:"status"`
	Reason *string `json:"reason"`
}

func (s *server) waitJob(id string, want ...string) job {
	s.t.Helper()
	deadline := time.Now().Add(150 * time.Second)
	var j job
	for time.Now().Before(deadline) {
		s.must("GET", "/studio/jobs/"+id, nil, &j, 200)
		for _, w := range want {
			if j.Status == w {
				return j
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	s.t.Fatalf("job %s is still %s (reason %v), want %v", id, j.Status, j.Reason, want)
	return j
}

func (s *server) steps(jobID string) []string {
	s.t.Helper()
	var raw string
	err := s.pool.QueryRow(context.Background(), `SELECT steps::text FROM fos_studio_runs WHERE job_id = $1 ORDER BY started_at DESC LIMIT 1`, jobID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // not claimed yet
	}
	if err != nil {
		s.t.Fatal(err)
	}
	var st []struct {
		Phase string `json:"phase"`
	}
	_ = json.Unmarshal([]byte(raw), &st)
	out := []string{}
	for _, x := range st {
		out = append(out, x.Phase)
	}
	return out
}

// ---------- the worker processes ----------

type watcherProc struct {
	cmd  *exec.Cmd
	logs *lockedBuf
	done chan struct{}
}

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

var buildOnce sync.Once
var watcherBin string

func buildWatcher(t *testing.T) string {
	buildOnce.Do(func() {
		dir, err := os.MkdirTemp("", "fos-e2e-bin-")
		if err != nil {
			t.Fatal(err)
		}
		watcherBin = filepath.Join(dir, "fos-watcher")
		cmd := exec.Command("go", "build", "-o", watcherBin, "./cmd/fos-watcher")
		cmd.Dir = studioDir(t)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("building the watcher: %v\n%s", err, out)
		}
	})
	return watcherBin
}

func fosWorker(t *testing.T) string {
	bin := filepath.Join(studioDir(t), ".venv", "bin", "fos-worker")
	if _, err := os.Stat(bin); err != nil {
		cmd := exec.Command("uv", "sync", "--frozen")
		cmd.Dir = studioDir(t)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("uv sync: %v\n%s", err, out)
		}
	}
	return bin
}

// startWatcher runs the real watcher with worker.json pointing at the server
// and the fake scenario named, in its own state folder.
func startWatcher(t *testing.T, s *server, token, scenario, state string) *watcherProc {
	t.Helper()
	home := t.TempDir()
	cfgPath := filepath.Join(home, "worker.json")
	cfg, _ := json.Marshal(map[string]any{"api_url": s.url, "token": token, "fake": scenario, "worker_cmd": []string{fosWorker(t)}})
	if err := os.WriteFile(cfgPath, cfg, 0o600); err != nil {
		t.Fatal(err)
	}
	p := &watcherProc{logs: &lockedBuf{}, done: make(chan struct{})}
	p.cmd = exec.Command(buildWatcher(t), "--config", cfgPath, "--state", state)
	// footage_index runs the real indexer under the fake; the whisper model is named by path because HOME moves.
	p.cmd.Env = append(os.Environ(), "HOME="+home, "FOS_WORKER_STATE="+state, "FOS_WORKER_REAL_KINDS=footage_index")
	if realHome, err := os.UserHomeDir(); err == nil {
		if m := filepath.Join(realHome, ".cache", "whisper-cpp", "ggml-base.bin"); fileExists(m) {
			p.cmd.Env = append(p.cmd.Env, "GLASSJAW_WHISPER_MODEL="+m)
		}
	}
	p.cmd.Stdout, p.cmd.Stderr = p.logs, p.logs
	if err := p.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { _ = p.cmd.Wait(); close(p.done) }()
	t.Cleanup(func() { p.stop(t) })
	return p
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func (p *watcherProc) stop(t *testing.T) {
	select {
	case <-p.done:
		return
	default:
	}
	_ = p.cmd.Process.Signal(os.Interrupt)
	select {
	case <-p.done:
	case <-time.After(20 * time.Second):
		_ = p.cmd.Process.Kill()
		<-p.done
	}
	if t.Failed() {
		t.Logf("watcher log:\n%s", p.logs.String())
	}
}

// ---------- the test ----------

func TestFakeWorkerWalksJobsThroughGo(t *testing.T) {
	s := newServer(t)
	token, computer := s.registerMac("Edit bay Mac")
	shoot, clip := s.uploadClip(t)
	var begun struct {
		EditID uuid.UUID `json:"edit_id"`
		JobID  uuid.UUID `json:"job_id"`
	}
	s.must("POST", "/studio/edits/begin", map[string]any{"shoot_ids": []uuid.UUID{shoot}, "format": "short-form", "notes": "Cut a 45 s reel"}, &begun, 201)

	state := t.TempDir()
	w := startWatcher(t, s, token, "ok", state)

	// 1. start_edit: every phase, v1 lands, the edit moves to review.
	j := s.waitJob(begun.JobID.String(), "done", "failed", "cancelled")
	if j.Status != "done" {
		t.Fatalf("start_edit ended %s: %v\n%s", j.Status, j.Reason, w.logs.String())
	}
	if got := s.steps(begun.JobID.String()); strings.Join(got, ",") != strings.Join(phases, ",") {
		t.Fatalf("phases %v, want %v", got, phases)
	}
	// The motion render's 12 filmstrip segments add up to its 1260 frames.
	if v := s.scalar(`SELECT sum((sg->>'frames')::int)::text FROM fos_studio_versions v, jsonb_array_elements(v.segments) sg
		WHERE v.edit_id = $1 AND v.number = 1`, begun.EditID); v != "1260" {
		t.Fatalf("v1 segments cover %s frames, want 1260", v)
	}
	if v := s.scalar(`SELECT jsonb_array_length(segments)::text FROM fos_studio_versions WHERE edit_id = $1 AND number = 1`, begun.EditID); v != "12" {
		t.Fatalf("v1 has %s segments, want 12", v)
	}
	if st := s.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, begun.EditID); st != "review" {
		t.Fatalf("edit stage %s, want review", st)
	}
	if v := s.scalar(`SELECT (preview_key IS NOT NULL AND poster_key IS NOT NULL)::text FROM fos_studio_versions WHERE edit_id = $1 AND number = 1`, begun.EditID); v != "true" {
		t.Fatal("v1 has no poster or preview")
	}
	// The heartbeat carried the fake's self-check through fos-worker doctor.
	if v := s.scalar(`SELECT bundle_version FROM fos_computers WHERE id = $1`, computer); v != "fake-0.1.0" {
		t.Fatalf("bundle_version %q", v)
	}
	if v := s.scalar(`SELECT array_to_string(caps, ',') FROM fos_computers WHERE id = $1`, computer); v != "edit,render,train" {
		t.Fatalf("caps %q", v)
	}
	// The fixture skills synced.
	if v := s.scalar(`SELECT string_agg(slug, ',' ORDER BY slug) FROM fos_studio_skills WHERE workspace_id = $1`, s.ws); v != "fos-fixture-cut,fos-fixture-feel" {
		t.Fatalf("skills %q", v)
	}

	// 2. The footage upload queued an index job behind the edit: shots land on the clip.
	idx := s.scalar(`SELECT id::text FROM fos_studio_jobs WHERE workspace_id = $1 AND kind = 'footage_index' ORDER BY created_at DESC LIMIT 1`, s.ws)
	if idx == "" {
		t.Fatal("the footage upload queued no footage_index job")
	}
	if j := s.waitJob(idx, "done", "failed", "cancelled"); j.Status != "done" {
		t.Fatalf("footage_index ended %s: %v", j.Status, j.Reason)
	}
	// The real indexer ran on the 12 s clip: probe, three scenes (cut at 4 s and 8 s), 3 keyframes each.
	if n := s.scalar(`SELECT count(*)::text FROM fos_studio_shots WHERE clip_id = $1`, clip); n != "3" {
		t.Fatalf("%s shots on the clip, want 3", n)
	}
	if v := s.scalar(`SELECT string_agg(round(t_in_ms / 1000.0)::text || '-' || round(t_out_ms / 1000.0)::text, ',' ORDER BY t_in_ms) FROM fos_studio_shots WHERE clip_id = $1`, clip); v != "0-4,4-8,8-12" {
		t.Fatalf("shots %s, want 0-4,4-8,8-12", v)
	}
	if v := s.scalar(`SELECT bool_and(cardinality(keyframe_keys) = 3 AND thumb_key IS NOT NULL AND t_out_ms - t_in_ms <= 20000)::text FROM fos_studio_shots WHERE clip_id = $1`, clip); v != "true" {
		t.Fatal("a shot lacks its 3 keyframes or thumb, or is over 20 s")
	}
	if v := s.scalar(`SELECT concat_ws('|', abs(duration_ms - 12000) <= 100, width, height, vcodec, has_audio, camera, to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'))
		FROM fos_studio_clips WHERE id = $1`, clip); v != "t|640|360|h264|t|Sony FX3|2026-11-19 21:04" {
		t.Fatalf("probe %q", v)
	}
	lines := s.scalar(`SELECT count(*)::text FROM fos_studio_transcripts WHERE clip_id = $1`, clip)
	if _, err := exec.LookPath("whisper-cli"); err == nil {
		if lines == "0" {
			t.Fatalf("whisper-cli is here but the clip has no transcript (status line %q)", s.scalar(`SELECT status_line FROM fos_studio_jobs WHERE id = $1`, idx))
		}
	} else if sl := s.scalar(`SELECT status_line FROM fos_studio_jobs WHERE id = $1`, idx); !strings.Contains(sl, "Transcript skipped") {
		t.Fatalf("no whisper and no skip reason: %q", sl)
	}
	t.Logf("index: 3 shots, %s transcript lines", lines)
	// Studio search finds the clip's shots (keyword search runs on the file name, transcript and captions).
	var found struct {
		Items []struct {
			ClipID uuid.UUID `json:"clip_id"`
		} `json:"items"`
	}
	q := "C4934"
	if lines != "0" {
		q = "Austin"
	}
	s.must("GET", "/studio/footage/search?q="+q, nil, &found, 200)
	if len(found.Items) == 0 || found.Items[0].ClipID != clip {
		t.Fatalf("searching %q found %+v", q, found.Items)
	}
	// Go tags the shots with its own model access (fos-studio-tag, the cheap role) once the index lands.
	deadlineTag := time.Now().Add(20 * time.Second)
	for {
		st := s.scalar(`SELECT index_state || ':' || coalesce(index_error, '') FROM fos_studio_clips WHERE id = $1`, clip)
		if strings.HasPrefix(st, "tagged") || strings.Contains(st, "Tagging parked") || time.Now().After(deadlineTag) {
			t.Logf("after the index: %s", st)
			break
		}
		time.Sleep(300 * time.Millisecond)
	}

	// 3. revise: two notes, one revision request; the fake marks them fixing then fixed and v2 lands.
	for _, n := range []map[string]any{{"at_ms": 14000, "body": "Use the night shot here"}, {"at_ms": nil, "body": "Tighten the open"}} {
		s.must("POST", "/studio/edits/"+begun.EditID.String()+"/notes", n, nil, 201)
	}
	var rev struct {
		JobID uuid.UUID `json:"job_id"`
	}
	s.must("POST", "/studio/edits/"+begun.EditID.String()+"/revisions", map[string]any{"ask": "Fix both notes"}, &rev, 201)
	if j := s.waitJob(rev.JobID.String(), "done", "failed", "cancelled"); j.Status != "done" {
		t.Fatalf("revise ended %s: %v", j.Status, j.Reason)
	}
	if v := s.scalar(`SELECT string_agg(status, ',' ORDER BY created_at) FROM fos_studio_notes WHERE edit_id = $1`, begun.EditID); v != "fixed,fixed" {
		t.Fatalf("notes %q, want fixed,fixed", v)
	}
	if v := s.scalar(`SELECT max(number)::text FROM fos_studio_versions WHERE edit_id = $1`, begun.EditID); v != "2" {
		t.Fatalf("latest version %s, want 2", v)
	}
	if b, _ := os.ReadFile(filepath.Join(state, "pending.json")); strings.TrimSpace(string(b)) != "{}" && len(b) > 0 {
		t.Fatalf("pending finishes left: %s", b)
	}
	w.stop(t)

	// 4. cancel: the same Mac, the cancel scenario. The job waits at conform until the Queue cancels it;
	// the watcher stops the process group and finishes it cancelled.
	w2 := startWatcher(t, s, token, "cancel", state)
	var again struct {
		JobID uuid.UUID `json:"job_id"`
	}
	s.must("POST", "/studio/edits/"+begun.EditID.String()+"/rerender", map[string]any{}, &again, 201)
	deadline := time.Now().Add(90 * time.Second)
	for {
		st := s.steps(again.JobID.String())
		if len(st) > 0 && st[len(st)-1] == "conform" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the cancel job never reached conform: %v\n%s", st, w2.logs.String())
		}
		time.Sleep(300 * time.Millisecond)
	}
	s.must("POST", "/studio/jobs/"+again.JobID.String()+"/cancel", map[string]any{}, nil, 200)
	if j := s.waitJob(again.JobID.String(), "done", "failed", "cancelled"); j.Status != "cancelled" {
		t.Fatalf("cancel ended %s: %v", j.Status, j.Reason)
	}
	w2.stop(t)

	// The machine token never reached the watcher's log.
	for _, l := range []string{w.logs.String(), w2.logs.String()} {
		if strings.Contains(l, token) {
			t.Fatal("the machine token is in the watcher log")
		}
	}
}

// TestGradeHandoffThroughGo: a cloud worker edits footage that isn't graded,
// hands the grade to a Mac with Resolve through FounderOS storage (job.tgz up,
// a grade job, graded.tgz back on the open-ended upload), then resumes and
// renders. Both are real watchers running the fake (grade_cloud, grade_mac).
func TestGradeHandoffThroughGo(t *testing.T) {
	s := newServer(t)
	macToken, _ := s.registerMac("Grading Mac", true)
	cloudToken, cloudID := s.cloudWorker("Studio Editor 1")
	shoot, _ := s.uploadClip(t)
	var begun struct {
		EditID uuid.UUID `json:"edit_id"`
		JobID  uuid.UUID `json:"job_id"`
	}
	s.must("POST", "/studio/edits/begin", map[string]any{"shoot_ids": []uuid.UUID{shoot}, "format": "short-form", "worker_id": cloudID, "confirm": true}, &begun, 201)
	cloud := startWatcher(t, s, cloudToken, "grade_cloud", t.TempDir())
	mac := startWatcher(t, s, macToken, "grade_mac", t.TempDir())
	j := s.waitJob(begun.JobID.String(), "done", "failed", "cancelled")
	if j.Status != "done" {
		t.Fatalf("the cloud edit ended %s: %v\ncloud:\n%s\nmac:\n%s", j.Status, j.Reason, cloud.logs.String(), mac.logs.String())
	}
	grade := s.scalar(`SELECT id::text FROM fos_studio_jobs WHERE parent_job_id = $1 AND kind = 'grade'`, begun.JobID)
	if grade == "" {
		t.Fatal("no grade job was asked for")
	}
	if v := s.scalar(`SELECT j.status || '|' || c.name FROM fos_studio_jobs j JOIN fos_studio_workers w ON w.id = j.taken_by_worker_id
		JOIN fos_computers c ON c.id = w.computer_id WHERE j.id = $1`, grade); v != "done|Grading Mac" {
		t.Fatalf("grade job %q, want done on the Mac", v)
	}
	if v := s.scalar(`SELECT u.state || '|' || (u.size_bytes > 0)::text FROM fos_studio_jobs j JOIN fos_studio_uploads u ON u.id = (j.payload->'handoff'->>'graded_upload_id')::uuid
		WHERE j.id = $1`, grade); v != "complete|true" {
		t.Fatalf("graded.tgz upload %q", v)
	}
	if v := s.scalar(`SELECT u.state FROM fos_studio_jobs j JOIN fos_studio_uploads u ON u.id = (j.payload->'handoff'->>'job_upload_id')::uuid WHERE j.id = $1`, grade); v != "complete" {
		t.Fatalf("job.tgz upload %q", v)
	}
	if v := s.scalar(`SELECT coalesce(hold, '') FROM fos_studio_jobs WHERE id = $1`, begun.JobID); v != "" {
		t.Fatalf("the parent still holds %q", v)
	}
	got := s.steps(begun.JobID.String())
	if strings.Join(got, ",") != strings.Join(phases, ",") {
		t.Fatalf("parent phases %v", got)
	}
	if v := s.scalar(`SELECT max(number)::text FROM fos_studio_versions WHERE edit_id = $1`, begun.EditID); v != "1" {
		t.Fatalf("version %q, want 1", v)
	}
}
