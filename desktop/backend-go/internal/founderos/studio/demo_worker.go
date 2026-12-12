package studio

// The demo workspace's Studio machines (W12 §3.2, §3.5, §3.9, W12-25).
//
// A demo workspace's worker client resolves to its fake (the `worker` slug),
// and no machine token ever authenticates there (W12-08), so no real worker
// can claim its jobs. This is that fake: in-process, and only in a demo
// scope, it plays the worker's side of the protocol through Studio's own
// service methods, as the demo workspace's own Studio machines. Each pass it
// beats for each machine (compute's Heartbeat, so the tiles read online),
// and a free machine claims the next job it may take (Claim's checks and
// queue order, unchanged), reports its phases (Progress), uploads its output
// (OpenUpload, PutPart, CompleteUpload), moves the notes the job carries
// (WorkerNote), registers the version (CreateVersion) and finishes (Finish).
// The output is from the verified media pack (demo/media) when it's on this
// machine, otherwise the fixture clip, tagged so every object is unique. It
// makes no outbound call: storage is FounderOS's own, and every client the
// service methods resolve is a demo scope's fake.
//
// It runs the render kinds (start_edit, revise, rerender); other kinds wait
// as they would for a worker that doesn't take them. A stop on a job one of
// the machines holds is honoured at the next safe point, as a worker would.
// The world's own queue (one running, three up next) belongs to the Render
// box (DemoSeedWorkers), so the free Studio Mac takes what a person queues.

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"hash/fnv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/demo/media"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// demoWorkerJob is the demo machines' job name (platform/jobs.go: fake).
const demoWorkerJob = "fos-studio-demo-worker"

// demoBundle is the release the demo machines report when no pipeline SHA
// is pinned (the version DemoSeedWorkers gives them).
const demoBundle = "2026.11.1"

// DemoBeatEvery is how often the demo machines beat between kicks: inside
// the 45 s online window, so their tiles stay online.
const DemoBeatEvery = 20 * time.Second

// demoKinds are the jobs the demo machines run: the ones that make a version.
var demoKinds = map[string]bool{"start_edit": true, "revise": true, "rerender": true}

// demoPass is one workspace's pass state: running, and whether a kick came
// in while it ran (the pass then goes round again).
type demoPass struct{ running, again bool }

// demoPace is the pause between a demo run's progress reports.
func (s *Service) demoPace() time.Duration {
	if s.DemoPace < 0 {
		return 0
	}
	if s.DemoPace == 0 {
		return 700 * time.Millisecond
	}
	return s.DemoPace
}

// kickDemoWork starts a pass for ctx's workspace when it's a demo workspace
// (after a queue change); in the background unless DemoSync.
func (s *Service) kickDemoWork(ctx context.Context) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !s.d.InDemo(ctx) {
		return
	}
	jctx := platform.JobScope(platform.OutsideTx(context.WithoutCancel(ctx)), sc.WorkspaceID, demoWorkerJob)
	if s.DemoSync {
		_ = s.DemoWorkOnce(jctx)
		return
	}
	s.demoWG.Add(1)
	go func() {
		defer s.demoWG.Done()
		if err := s.DemoWorkOnce(jctx); err != nil && s.d.Log != nil {
			s.d.Log.Warn("studio: demo machines", "workspace", sc.WorkspaceID, "err", err)
		}
	}()
}

// DemoWait blocks until every background demo pass has finished (tests).
func (s *Service) DemoWait() { s.demoWG.Wait() }

// demoBeatAll is the background beat: one pass per demo workspace.
func (s *Service) demoBeatAll(ctx context.Context) {
	s.eachWorkspace(ctx, demoWorkerJob, func(ctx context.Context) error {
		if !s.d.InDemo(ctx) {
			return nil
		}
		return s.DemoWorkOnce(ctx)
	})
}

// DemoWorkOnce is one pass of the demo workspace's Studio machines in ctx's
// scope: every machine beats, stops anything it was asked to stop, and each
// free one runs the next job it may take, until none is left. Outside a
// demo scope it does nothing. One pass runs per workspace at a time; a kick
// during a pass makes it go round once more.
func (s *Service) DemoWorkOnce(ctx context.Context) error {
	if !s.d.InDemo(ctx) {
		return nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	s.mu.Lock()
	if s.demoPasses == nil {
		s.demoPasses = map[uuid.UUID]*demoPass{}
	}
	p := s.demoPasses[sc.WorkspaceID]
	if p == nil {
		p = &demoPass{}
		s.demoPasses[sc.WorkspaceID] = p
	}
	if p.running {
		p.again = true
		s.mu.Unlock()
		return nil
	}
	p.running = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		p.running, p.again = false, false
		s.mu.Unlock()
	}()
	for round := 0; round < 50; round++ {
		ran, err := s.demoRound(ctx)
		if err != nil {
			return err
		}
		s.mu.Lock()
		again := p.again
		p.again = false
		s.mu.Unlock()
		if !ran && !again {
			return nil
		}
	}
	return nil
}

// demoRound beats every machine and runs at most one job per free machine.
// It reports whether it ran or stopped anything.
func (s *Service) demoRound(ctx context.Context) (bool, error) {
	var rows []workerRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = s.workers(ctx, tx)
		return err
	}); err != nil {
		return false, err
	}
	ran := false
	for _, wr := range rows {
		if wr.DeletedAt != nil || !wr.Enabled {
			continue
		}
		mctx := s.demoMachineScope(ctx, wr.Worker)
		s.demoBeat(mctx, wr.Worker, wr.CurrentJobID)
		if wr.CurrentJobID != nil {
			// Busy: honour a stop at this safe point, as a worker would.
			j, err := s.jobNow(ctx, *wr.CurrentJobID)
			if err == nil && j.Status == "running" && j.CancelRequested {
				if _, err := s.Finish(mctx, wr.Worker, j.ID, FinishBody{Status: "cancelled", Reason: "Stopped before it finished"}); err == nil {
					ran = true
				}
			}
			continue
		}
		j, ok, err := s.demoNextJob(ctx, wr)
		if err != nil {
			return ran, err
		}
		if !ok {
			continue
		}
		if err := s.demoRun(mctx, wr.Worker, j); err != nil {
			var pe *platform.Error
			if errors.As(err, &pe) && pe.Code == "claim_refused" {
				continue // someone else took it, or it changed: next round
			}
			return ran, err
		}
		ran = true
	}
	return ran, nil
}

// demoMachineScope is ctx as the machine w, the way RequireWorker builds it
// for a real worker's request (the machine, its Studio profile).
func (s *Service) demoMachineScope(ctx context.Context, w Worker) context.Context {
	sc, _ := platform.ScopeFrom(ctx)
	mctx := platform.WithScope(ctx, platform.Scope{WorkspaceID: sc.WorkspaceID, Actor: platform.ActorMachine,
		MachineID: w.ComputerID, MachineRole: string(compute.RoleStudioWorker), Demo: true})
	return context.WithValue(mctx, workerKey{}, w)
}

// demoRelease is the release the demo machines report: the pinned one when
// a pipeline SHA is set (so the release gate passes), the seeded one otherwise.
func (s *Service) demoRelease(w Worker) string {
	if s.env.ShaSet {
		return s.expectedRelease(workerRow{Worker: w})
	}
	return demoBundle
}

// demoBeat is the machine's heartbeat through compute, naming the job it runs.
func (s *Service) demoBeat(mctx context.Context, w Worker, job *uuid.UUID) {
	c := compute.From(s.d)
	if c == nil {
		return
	}
	caps := w.Caps
	if len(caps) == 0 {
		caps = workerCaps(w.Kind)
	}
	_, _ = c.Heartbeat(mctx, compute.Heartbeat{BundleVersion: s.demoRelease(w), SelfCheck: compute.SelfCheck{OK: true, Failing: []string{}},
		Caps: caps, RunningJobID: job})
}

// jobNow reads a job in ctx's workspace.
func (s *Service) jobNow(ctx context.Context, id uuid.UUID) (Job, error) {
	var j Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		j, err = getJob(ctx, tx, id)
		return err
	})
	return j, err
}

// demoNextJob is the job wr would take next, when it's a render kind: the
// head of what Claim lets it take (queueFor), so the queue's order holds.
func (s *Service) demoNextJob(ctx context.Context, wr workerRow) (Job, bool, error) {
	var out Job
	var ok bool
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cc, err := s.claimContext(ctx, tx)
		if err != nil {
			return err
		}
		fresh, err := s.loadWorker(ctx, tx, wr.ID)
		if err != nil {
			return err
		}
		all, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		if s.workerHolds(cc, fresh, s.now()) != "" {
			return nil
		}
		mine, err := s.queueFor(ctx, tx, cc, fresh, workerNameIndex(all))
		if err != nil || len(mine) == 0 {
			return err
		}
		if demoKinds[mine[0].Kind] && mine[0].EditID != nil {
			out, ok = mine[0], true
		}
		return nil
	})
	return out, ok, err
}

// demoPhase is one phase of a demo run.
type demoPhase struct {
	name, unit string
	total      float64
	steps      int
	message    string
}

// demoRun runs job j on machine w, start to finish, through the worker
// protocol. A stop asked for mid-run finishes it cancelled.
func (s *Service) demoRun(mctx context.Context, w Worker, j Job) error {
	cp, err := s.Claim(mctx, w, j.ID)
	if err != nil {
		return err
	}
	cj := cp.Job
	s.demoBeat(mctx, w, &j.ID)
	for _, n := range cj.Notes {
		_, _ = s.WorkerNote(mctx, w, n.ID, RevisionPatch{Status: "fixing"})
	}
	aspect := "9:16"
	if cj.Format != nil && *cj.Format == "long-form" {
		aspect = "16:9"
	}
	dur := s.demoDuration(mctx, *cj.EditID, aspect)
	frames := float64(int(dur*30 + 0.5))
	phases := []demoPhase{
		{name: "Reading the brief", unit: "steps", total: 3, steps: 3, message: "Pulling the footage and the notes"},
		{name: "Cutting", unit: "steps", total: 4, steps: 4, message: "Cutting the hook to the beat"},
		{name: "Render", unit: "frames", total: frames, steps: 6, message: "Rendering"},
		{name: "Uploading", unit: "percent", total: 100, steps: 3, message: "Uploading the render"},
	}
	stopped := func() bool {
		cur, err := s.jobNow(mctx, j.ID)
		return err != nil || cur.Status != "running" || cur.CancelRequested
	}
	for i, ph := range phases {
		for k := 1; k <= ph.steps; k++ {
			if stopped() {
				return s.demoStop(mctx, w, j.ID)
			}
			done := ph.total * float64(k) / float64(ph.steps)
			unit, total := ph.unit, ph.total
			in := ProgressInput{RunID: &cj.RunID, Phase: ph.name, PhaseIndex: i + 1, PhaseCount: len(phases), Unit: &unit, Done: &done, Total: &total, Message: ph.message}
			if _, err := s.Progress(mctx, w, in); err != nil && !errors.Is(err, errThrottled) {
				return s.demoFail(mctx, w, j.ID, err)
			}
			s.demoBeat(mctx, w, &j.ID)
			if d := s.demoPace(); d > 0 {
				time.Sleep(d)
			}
		}
	}
	if stopped() {
		return s.demoStop(mctx, w, j.ID)
	}
	video, poster, err := s.demoOutput(mctx, j.ID, aspect)
	if err != nil {
		return s.demoFail(mctx, w, j.ID, err)
	}
	number := 1
	if cj.LatestVersion != nil {
		number = *cj.LatestVersion + 1
	}
	vid, err := s.demoUpload(mctx, fmt.Sprintf("v%d.mp4", number), "video/mp4", video)
	if err != nil {
		return s.demoFail(mctx, w, j.ID, err)
	}
	pid, err := s.demoUpload(mctx, fmt.Sprintf("v%d-poster.png", number), "image/png", poster)
	if err != nil {
		return s.demoFail(mctx, w, j.ID, err)
	}
	for _, n := range cj.Notes {
		_, _ = s.WorkerNote(mctx, w, n.ID, RevisionPatch{Status: "fixed"})
	}
	jobID := j.ID
	if _, err := s.CreateVersion(mctx, w, VersionCreate{EditID: *cj.EditID, Number: number, VideoUploadID: vid, PosterUploadID: &pid,
		DurationS: dur, JobID: &jobID}); err != nil {
		return s.demoFail(mctx, w, j.ID, err)
	}
	_, err = s.Finish(mctx, w, j.ID, FinishBody{Status: "done"})
	s.demoBeat(mctx, w, nil)
	return err
}

func (s *Service) demoStop(mctx context.Context, w Worker, job uuid.UUID) error {
	_, err := s.Finish(mctx, w, job, FinishBody{Status: "cancelled", Reason: "Stopped before it finished"})
	s.demoBeat(mctx, w, nil)
	if err != nil && platform.AsError(err).Code == "job_closed" {
		return nil
	}
	return err
}

// demoFail finishes the job failed with err's message, as a worker reports
// a run that broke.
func (s *Service) demoFail(mctx context.Context, w Worker, job uuid.UUID, cause error) error {
	_, err := s.Finish(mctx, w, job, FinishBody{Status: "failed", Reason: clip(cause.Error(), 280)})
	s.demoBeat(mctx, w, nil)
	if err != nil {
		return errors.Join(cause, err)
	}
	return cause
}

// demoDuration is the length of the edit's latest version, or a pack tour's
// or the format's usual length for a first render.
func (s *Service) demoDuration(ctx context.Context, edit uuid.UUID, aspect string) float64 {
	var d *float64
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT duration_s::float8 FROM fos_studio_versions WHERE edit_id = $1 ORDER BY number DESC LIMIT 1`, edit).Scan(&d)
	})
	if d != nil && *d > 0 {
		return *d
	}
	if aspect == "16:9" {
		return 480
	}
	return 42
}

// demoOutput is the run's video and poster: from the verified media pack
// when this machine has it, otherwise the fixture clip and a generated
// still; each tagged with the job, so no two objects share a sha256.
func (s *Service) demoOutput(ctx context.Context, job uuid.UUID, aspect string) (video, poster []byte, err error) {
	sc, _ := platform.ScopeFrom(ctx)
	tag := "pinecrest " + sc.WorkspaceID.String() + "/render/" + job.String()
	h := fnv.New32a()
	_, _ = h.Write([]byte(job.String()))
	pick := int(h.Sum32())
	if p, _ := demoPack(); p != nil {
		for _, k := range aspectKinds(aspect) {
			if items := p.Items(k); len(items) > 0 {
				if b, err := p.Read(items[pick%len(items)]); err == nil {
					video = tagMP4(b, tag)
				}
				break
			}
		}
		if items := p.Items(media.KindPoster); len(items) > 0 {
			if b, err := p.Read(items[pick%len(items)]); err == nil {
				if tagged, err := tagPNG(b, tag); err == nil {
					poster = tagged
				}
			}
		}
	}
	if video == nil {
		clip, err := base64.StdEncoding.DecodeString(demoClipMP4)
		if err != nil {
			return nil, nil, err
		}
		video = tagMP4(clip, tag)
	}
	if poster == nil {
		if poster, err = stillBytes(sc.WorkspaceID.String() + job.String()); err != nil {
			return nil, nil, err
		}
	}
	return video, poster, nil
}

// demoUpload stores b as worker output through the upload routes' service
// methods and returns the complete upload's id.
func (s *Service) demoUpload(ctx context.Context, name, ct string, b []byte) (uuid.UUID, error) {
	up, err := s.OpenUpload(ctx, UploadCreate{Name: name, SizeBytes: int64(len(b)), ContentType: ct}, true)
	if err != nil {
		return uuid.Nil, err
	}
	for n := 1; n <= up.PartsTotal; n++ {
		from := (n - 1) * up.ChunkBytes
		to := min(len(b), from+up.ChunkBytes)
		if _, err := s.PutPart(ctx, up.ID, n, bytes.NewReader(b[from:to])); err != nil {
			return uuid.Nil, err
		}
	}
	if _, err := s.CompleteUpload(ctx, up.ID, ""); err != nil {
		return uuid.Nil, err
	}
	return up.ID, nil
}

// ---- the world's own queue ----

// demoAttachQueue puts the world's queue on the Render box (the cloud
// Studio machine): its running render is that machine's, with a run at the
// world's progress, and its three waiting jobs are for it. So the queue
// reads as the world wrote it (one running, three up next) and the free
// Studio Mac takes what a person queues. Only the world's own rows (its
// queued and running edits' jobs, at their world times) are touched, and
// only while unattached: safe to run at every boot.
func demoAttachQueue(ctx context.Context, d *platform.Deps, tx pgx.Tx, w *world.World) (attachedRun *uuid.UUID, box *workerRow, err error) {
	sc, _ := platform.ScopeFrom(ctx)
	var boxID, boxComputer uuid.UUID
	var boxName string
	err = tx.QueryRow(ctx, `SELECT w.id, w.computer_id, c.name FROM fos_studio_workers w JOIN fos_computers c ON c.id = w.computer_id
		WHERE w.kind = 'cloud' AND c.deleted_at IS NULL ORDER BY w.created_at, w.id LIMIT 1`).Scan(&boxID, &boxComputer, &boxName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	for _, e := range w.Edits {
		if e.State != "running" && e.State != "queued" {
			continue
		}
		edit := demoID(sc.WorkspaceID, "edit", e.Key)
		if e.State == "queued" {
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET worker_id = $2 WHERE edit_id = $1 AND kind = 'start_edit' AND status = 'queued'
				AND abs(extract(epoch FROM created_at - $3::timestamptz)) < 1 AND worker_id IS NULL`, edit, boxID, e.At); err != nil {
				return nil, nil, err
			}
			continue
		}
		var job uuid.UUID
		var claimed *time.Time
		var format *string
		err := tx.QueryRow(ctx, `SELECT j.id, j.claimed_at, e.format FROM fos_studio_jobs j JOIN fos_studio_edits e ON e.id = j.edit_id
			WHERE j.edit_id = $1 AND j.kind = 'start_edit' AND j.status = 'running'
			AND abs(extract(epoch FROM j.created_at - $2::timestamptz)) < 1 AND j.taken_by_worker_id IS NULL`,
			edit, e.At).Scan(&job, &claimed, &format)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		at := e.At.Add(40 * time.Minute)
		if claimed != nil {
			at = *claimed
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET worker_id = $2, taken_by_worker_id = $2 WHERE id = $1`, job, boxID); err != nil {
			return nil, nil, err
		}
		if err := setWorkerJob(ctx, tx, boxID, &job, at); err != nil {
			return nil, nil, err
		}
		run, err := insertRun(ctx, tx, sc.WorkspaceID, &job, &edit, &boxID, "job", "start_edit", clip(e.Name, 160), format, at)
		if err != nil {
			return nil, nil, err
		}
		frames := float64(e.DurationS) * 30
		if frames <= 0 {
			frames = 1260
		}
		done := float64(int(frames * 0.62))
		unit := "frames"
		steps := []RunStep{
			{Phase: "Reading the brief", Index: 1, StartedAt: at, FinishedAt: ptr(at.Add(2 * time.Minute))},
			{Phase: "Cutting", Index: 2, StartedAt: at.Add(2 * time.Minute), FinishedAt: ptr(at.Add(9 * time.Minute))},
			{Phase: "Render", Index: 3, StartedAt: at.Add(9 * time.Minute)},
		}
		if err := saveRunProgress(ctx, tx, Run{ID: run, Phase: "Render", PhaseIndex: 3, PhaseCount: 4, Unit: &unit, Done: &done, Total: &frames,
			Message: "Cutting the hook to the beat", Steps: steps, Samples: []Sample{}, Segments: []Segment{}}, at.Add(30*time.Minute)); err != nil {
			return nil, nil, err
		}
		attachedRun = &job
	}
	return attachedRun, &workerRow{Worker: Worker{ID: boxID, ComputerID: boxComputer, Name: boxName}}, nil
}

// DemoAttachQueue runs demoAttachQueue in the demo workspace in ctx and
// tells compute which job the Render box is running.
func DemoAttachQueue(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Only the demo workspace.")
	}
	var job *uuid.UUID
	var box *workerRow
	if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		job, box, err = demoAttachQueue(ctx, d, tx, w)
		return err
	}); err != nil {
		return err
	}
	if job != nil && box != nil {
		if c := compute.From(d); c != nil {
			if err := c.SetRunningJob(ctx, box.ComputerID, job); err != nil && platform.AsError(err).Status != 404 {
				return err
			}
		}
	}
	return nil
}
