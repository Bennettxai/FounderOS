package studio

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// jobLabel is how a job is named in a reason ("{video}").
func jobLabel(j Job) string {
	if j.EditName != nil && *j.EditName != "" {
		return *j.EditName
	}
	switch j.Kind {
	case "footage_index":
		return "Footage indexing"
	case "skill_train", "skill_revise":
		return "Style training"
	case "smoke":
		return "The test edit"
	case "grade":
		return "The colour grade"
	}
	return "This job"
}

func trainingKind(k string) bool { return k == "skill_train" || k == "skill_revise" }

// claimCtx is what the §6.4 checks read once per claim or filter.
type claimCtx struct {
	settings Settings
	manifest map[string]string
	roleOf   func(user string) string
	ws       uuid.UUID
}

func (s *Service) claimContext(ctx context.Context, tx pgx.Tx) (claimCtx, error) {
	st, err := s.SettingsNow(ctx, tx)
	if err != nil {
		return claimCtx{}, err
	}
	m, err := skillManifest(ctx, tx)
	if err != nil {
		return claimCtx{}, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	roles := map[string]string{}
	return claimCtx{settings: st, manifest: m, ws: sc.WorkspaceID, roleOf: func(u string) string {
		if r, ok := roles[u]; ok {
			return r
		}
		r := userRole(ctx, tx, sc.WorkspaceID, u)
		roles[u] = r
		return r
	}}, nil
}

// refusal is one §6.4 claim refusal; fail means the job itself fails
// (check 11, a skill that changed since enqueue).
type refusal struct {
	msg  string
	fail bool
}

// workerHolds is the worker-level part of the checks (2, 3 and 6): the
// poll reports it as paused.
func (s *Service) workerHolds(cc claimCtx, w workerRow, now time.Time) string {
	switch {
	case cc.settings.QueuePaused:
		return "the queue is paused"
	case !w.Enabled:
		return w.Name + " is switched off"
	case w.Paused || !w.TakesWork:
		return w.Name + " is paused"
	case w.ReadyAt == nil:
		return w.Name + " is not ready yet"
	case !w.online(now):
		return w.Name + " is offline"
	}
	return s.releaseGate(w, nil)
}

// releaseGate is check 6, armed only when GLASSJAW_PIPELINE_SHA is set.
func (s *Service) releaseGate(w workerRow, need []string) string {
	if !s.env.ShaSet {
		return ""
	}
	if w.SelfCheck == nil {
		return w.Name + " has not run its self-check yet"
	}
	if !w.SelfCheck.OK || len(w.SelfCheck.Failing) > 0 {
		f := w.SelfCheck.Failing
		if len(f) > 4 {
			f = f[:4]
		}
		return w.Name + " failed its self-check: " + strings.Join(f, ", ")
	}
	if want := s.expectedRelease(w); w.BundleVersion == nil || *w.BundleVersion != want {
		return fmt.Sprintf("%s is on %s; the release is %s. It updates before it takes work", w.Name, deref(w.BundleVersion), want)
	}
	return ""
}

// capsGate is check 6's caps line (armed with the release gate).
func (s *Service) capsGate(w workerRow, need []string) string {
	if !s.env.ShaSet {
		return ""
	}
	if m := missing(need, w.Caps); len(m) > 0 {
		return w.Name + " cannot " + strings.Join(m, ", ") + " yet"
	}
	return ""
}

// jobChecks are the per-job checks 4 to 8 and 11 for worker w (the poll's
// filters and part of the claim).
func (s *Service) jobChecks(ctx context.Context, tx pgx.Tx, cc claimCtx, j Job, w workerRow, workerNames map[uuid.UUID]string) *refusal {
	if j.WorkerID != nil && *j.WorkerID != w.ID {
		name := workerNames[*j.WorkerID]
		if name == "" {
			name = "another worker"
		}
		return &refusal{msg: fmt.Sprintf("%s is for %s", jobLabel(j), name)}
	}
	if j.Kind == "grade" && (!w.CanGrade || w.Kind != "mac") {
		return &refusal{msg: w.Name + " cannot grade"}
	}
	if j.Kind != "grade" {
		if msg := s.capsGate(w, capsFor(j.Kind)); msg != "" {
			return &refusal{msg: msg}
		}
	}
	if trainingKind(j.Kind) {
		if len(missing([]string{"train"}, w.Caps)) > 0 {
			return &refusal{msg: w.Name + " has not passed the train check"}
		}
		if j.StyleID != nil {
			if n, _ := sourcesPending(ctx, tx, *j.StyleID); n > 0 {
				return &refusal{msg: styleName(ctx, tx, *j.StyleID) + " waits for its uploads to finish"}
			}
		}
	}
	if w.Kind == "mac" && j.Kind != "grade" {
		owner := j.Payload.OwnerUserID
		if owner == "" && j.RequestedByKind == "user" {
			owner = deref(j.RequestedByID)
		}
		if owner != "" && strings.EqualFold(cc.roleOf(owner), "member") {
			return &refusal{msg: fmt.Sprintf("%s is a team member's; it runs on a cloud worker, never on %s", jobLabel(j), w.Name)}
		}
	}
	for _, p := range j.Skills {
		if v, ok := cc.manifest[p.Slug]; !ok || v != p.Version {
			return &refusal{msg: p.Slug + " changed since this was queued. Queue it again to use the new version", fail: true}
		}
	}
	return nil
}

func workerNameIndex(ws []workerRow) map[uuid.UUID]string {
	m := map[uuid.UUID]string{}
	for _, w := range ws {
		m[w.ID] = w.Name
	}
	return m
}

// queueFor is what worker w may take, in claim order (the poll, check 10).
func (s *Service) queueFor(ctx context.Context, tx pgx.Tx, cc claimCtx, w workerRow, names map[uuid.UUID]string) ([]Job, error) {
	q, err := queuedJobs(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := []Job{}
	for _, j := range q {
		if j.Hold != nil {
			continue
		}
		if r := s.jobChecks(ctx, tx, cc, j, w, names); r == nil {
			out = append(out, j)
		}
	}
	return out, nil
}

var errClaimFailedJob = errors.New("job failed at claim")

// Claim is POST /fos-worker/studio/jobs/:id/claim: the §6.4 refusal list
// in order, then running, the profile busy, a run row, the queue session,
// activity and job.claimed.
func (s *Service) Claim(ctx context.Context, w Worker, jobID uuid.UUID) (ClaimPayload, error) {
	var out ClaimPayload
	var failMsg string
	now := s.now()
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return syncProfile(ctx, tx, w.ID, now) }); err != nil {
		return out, err
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := lockWorker(ctx, tx, w.ID); err != nil {
			return err
		}
		wr, err := s.loadWorker(ctx, tx, w.ID)
		if err != nil {
			return err
		}
		j, err := lockJob(ctx, tx, jobID)
		if err != nil {
			return err
		}
		cc, err := s.claimContext(ctx, tx)
		if err != nil {
			return err
		}
		if j.Status != "queued" || j.Hold != nil {
			st := j.Status
			if j.Hold != nil {
				st = "held for the colour grade"
			}
			return platform.Conflict("claim_refused", fmt.Sprintf("%s is %s", jobLabel(j), st))
		}
		if msg := s.workerHolds(cc, wr, now); msg != "" {
			return platform.Conflict("claim_refused", msg)
		}
		all, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		names := workerNameIndex(all)
		if r := s.jobChecks(ctx, tx, cc, j, wr, names); r != nil {
			if r.fail {
				failMsg = r.msg
				if err := finishJobRow(ctx, tx, j.ID, "failed", ptr(clip(r.msg, 300)), nil, now); err != nil {
					return err
				}
				return s.event(ctx, tx, "job.failed", "job", j.ID.String(), jobLabel(j)+" failed: "+r.msg, map[string]any{"job_id": j.ID, "reason": r.msg})
			}
			return platform.Conflict("claim_refused", r.msg)
		}
		if other, ok, err := maybe[Job](ctx, tx, jobSelect+` WHERE j.taken_by_worker_id = $1 AND j.status = 'running'`, wr.ID); err != nil {
			return err
		} else if ok {
			return platform.Conflict("claim_refused", fmt.Sprintf("%s is still running on %s; one job at a time", jobLabel(other), wr.Name))
		}
		mine, err := s.queueFor(ctx, tx, cc, wr, names)
		if err != nil {
			return err
		}
		if len(mine) > 0 && mine[0].ID != j.ID {
			return platform.Conflict("claim_refused", fmt.Sprintf("%s is ahead in the queue", jobLabel(mine[0])))
		}
		busy, err := runningCount(ctx, tx)
		if err != nil {
			return err
		}
		if err := claimJobRow(ctx, tx, j.ID, wr.ID, now); err != nil {
			if isUnique(err, "uq_fos_studio_jobs_one_per_worker") {
				return platform.Conflict("claim_refused", "Another job is still running on "+wr.Name+"; one job at a time")
			}
			return err
		}
		if err := setWorkerJob(ctx, tx, wr.ID, &j.ID, now); err != nil {
			return err
		}
		if busy == 0 {
			if err := ensureSettings(ctx, tx, cc.ws); err != nil {
				return err
			}
			if err := setSessionStart(ctx, tx, now); err != nil {
				return err
			}
		}
		var format *string
		if j.Payload.Format != "" {
			format = &j.Payload.Format
		}
		runID, err := insertRun(ctx, tx, cc.ws, &j.ID, j.EditID, &wr.ID, "job", j.Kind, jobLabel(j), format, now)
		if err != nil {
			return err
		}
		if c := compute.From(s.d); c != nil {
			if err := c.SetRunningJob(ctx, wr.ComputerID, &j.ID); err != nil && platform.AsError(err).Status != 404 {
				return err
			}
		}
		if err := s.event(ctx, tx, "job.claimed", "job", j.ID.String(), wr.Name+" took "+jobLabel(j)+".",
			map[string]any{"job_id": j.ID, "worker_id": wr.ID, "run_id": runID}); err != nil {
			return err
		}
		j.Status = "running"
		out, err = s.claimPayload(ctx, tx, j, runID)
		return err
	})
	if err != nil {
		return out, err
	}
	if failMsg != "" {
		s.bus.publish(jobKey(jobID), "outcome", map[string]any{"outcome": "failed", "error": failMsg})
		return out, platform.Conflict("claim_refused", failMsg)
	}
	s.bus.publish(jobKey(jobID), "status", map[string]any{"status": "running", "worker": w.Name})
	s.queueChanged(ctx, jobID)
	return out, nil
}

// Poll is GET /fos-worker/studio/jobs (§5.4, §6.4): with queue=1 the jobs
// this worker may take, in order; otherwise its own by status.
func (s *Service) Poll(ctx context.Context, w Worker, queue bool, status string) (PollReply, error) {
	out := PollReply{Jobs: []JobSummary{}, Cancel: []uuid.UUID{}, PollEveryS: PollEverySec}
	now := s.now()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := syncProfile(ctx, tx, w.ID, now); err != nil {
			return err
		}
		wr, err := s.loadWorker(ctx, tx, w.ID)
		if err != nil {
			return err
		}
		cc, err := s.claimContext(ctx, tx)
		if err != nil {
			return err
		}
		hold := s.workerHolds(cc, wr, now)
		out.Paused = hold != "" && !strings.HasSuffix(hold, "is offline")
		if s.env.ShaSet && wr.Behind {
			rel := s.expectedRelease(wr)
			out.Update = &rel
		}
		cancels, err := jobsWhere(ctx, tx, `j.taken_by_worker_id = $1 AND j.status = 'running' AND j.cancel_requested`, wr.ID)
		if err != nil {
			return err
		}
		for _, j := range cancels {
			out.Cancel = append(out.Cancel, j.ID)
		}
		var list []Job
		switch {
		case queue:
			if !out.Paused {
				all, err := s.workers(ctx, tx)
				if err != nil {
					return err
				}
				if list, err = s.queueFor(ctx, tx, cc, wr, workerNameIndex(all)); err != nil {
					return err
				}
			}
		default:
			st := status
			if st != "queued" && st != "running" {
				st = "running"
			}
			if list, err = jobsWhere(ctx, tx, `j.taken_by_worker_id = $1 AND j.status = $2 ORDER BY j.position`, wr.ID, st); err != nil {
				return err
			}
		}
		for _, j := range list {
			out.Jobs = append(out.Jobs, JobSummary{ID: j.ID, Ref: j.Ref, Kind: j.Kind, Status: j.Status, Hold: j.Hold, EditID: j.EditID, EditName: j.EditName, Position: j.Position})
		}
		return nil
	})
	return out, err
}

// ---- waiting reasons (§6.4) ----

func ago(d time.Duration) string {
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%d s", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h", int(d.Hours()))
	}
	return fmt.Sprintf("%d d", int(d.Hours()/24))
}

// waitingReason says why a queued job isn't running, from the same checks
// run against every worker.
func (s *Service) waitingReason(ctx context.Context, tx pgx.Tx, cc claimCtx, j Job, ws []workerRow) string {
	now := s.now()
	if j.Hold != nil {
		return "Waiting for the colour grade"
	}
	if cc.settings.QueuePaused {
		return "Waiting: the queue is paused"
	}
	if j.ApprovalID != nil {
		ap, err := s.d.Approvals.Get(ctx, *j.ApprovalID)
		if err == nil && ap.Status == platform.ApprovalPending {
			name := "a cloud worker"
			if j.WorkerID != nil {
				name = workerNameIndex(ws)[*j.WorkerID]
			}
			return "Waiting for approval to wake " + name
		}
	}
	if j.Kind == "grade" {
		macs, online := 0, 0
		for _, w := range ws {
			if w.Kind == "mac" && w.CanGrade && w.Enabled {
				macs++
				if w.online(now) {
					online++
				}
			}
		}
		if macs == 0 {
			return "Waiting for a Mac with DaVinci Resolve. None is registered."
		}
		if online == 0 {
			return "Waiting for a Mac that can grade (none online)"
		}
	}
	if j.WorkerID != nil {
		for _, w := range ws {
			if w.ID == *j.WorkerID && !w.online(now) && w.State != "asleep" && w.State != "stopped" {
				if w.LastSeenAt == nil {
					return fmt.Sprintf("Waiting for %s (never connected)", w.Name)
				}
				return fmt.Sprintf("Waiting for %s (offline %s)", w.Name, ago(now.Sub(*w.LastSeenAt)))
			}
		}
	}
	if len(ws) == 0 {
		return "Waiting for a machine. None is registered."
	}
	names := workerNameIndex(ws)
	first := ""
	cloud := false
	for _, w := range ws {
		if w.Kind == "cloud" {
			cloud = true
		}
		hold := s.workerHolds(cc, w, now)
		if hold == "" {
			if r := s.jobChecks(ctx, tx, cc, j, w, names); r == nil {
				if w.CurrentJobID != nil {
					hold = w.Name + " is busy"
				} else {
					return "Waiting for " + w.Name + " to pick it up"
				}
			} else {
				hold = r.msg
			}
		}
		if first == "" {
			first = hold
		}
	}
	owner := j.Payload.OwnerUserID
	if owner != "" && strings.EqualFold(cc.roleOf(owner), "member") && !cloud {
		return "Team members' edits run on cloud workers. Ask an admin to add one."
	}
	if first == "" {
		return "Waiting for a free worker"
	}
	return "Waiting: " + first
}

// ---- queue view ----

// Queue is GET /queue (a member sees only their own jobs).
func (s *Service) Queue(ctx context.Context) (QueueView, error) {
	a := actorFrom(ctx)
	out := QueueView{Running: []QueueRunning{}, Next: []Job{}, Waiting: []QueueWaiting{}, Held: []Job{}, FailedToday: []Job{}}
	now := s.now()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cc, err := s.claimContext(ctx, tx)
		if err != nil {
			return err
		}
		out.Paused = cc.settings.QueuePaused
		ws, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		byID := map[uuid.UUID]workerRow{}
		for _, w := range ws {
			byID[w.ID] = w
		}
		jobs, err := jobsWhere(ctx, tx, `j.status IN ('queued', 'running') OR (j.status = 'failed' AND j.finished_at > $1)
			ORDER BY (j.kind = 'footage_index'), j.position`, now.Add(-24*time.Hour))
		if err != nil {
			return err
		}
		for _, j := range jobs {
			if a.member() && deref(j.RequestedByID) != a.UserID && j.Payload.OwnerUserID != a.UserID {
				continue
			}
			switch {
			case j.Status == "running" && j.Hold != nil:
				out.Held = append(out.Held, j)
			case j.Status == "running":
				r, _, _ := openRunForJob(ctx, tx, j.ID)
				qr := QueueRunning{Job: j}
				if r.ID != uuid.Nil {
					s.decorateRun(&r)
					qr.Run = &r
				}
				if j.TakenByWorkerID != nil {
					if w, ok := byID[*j.TakenByWorkerID]; ok {
						qr.Worker = &w.Worker
					}
				}
				out.Running = append(out.Running, qr)
			case j.Status == "failed":
				out.FailedToday = append(out.FailedToday, j)
			default:
				reason := s.waitingReason(ctx, tx, cc, j, ws)
				if strings.HasPrefix(reason, "Waiting for ") && strings.HasSuffix(reason, " to pick it up") {
					out.Next = append(out.Next, j)
				} else {
					j.WaitingReason = &reason
					out.Waiting = append(out.Waiting, QueueWaiting{Job: j, Reason: reason})
				}
			}
		}
		if cc.settings.SessionStartedAt != nil {
			n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_jobs WHERE created_at >= $1 OR (finished_at >= $1)`, *cc.settings.SessionStartedAt)
			if err != nil {
				return err
			}
			d, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_jobs WHERE status = 'done' AND finished_at >= $1`, *cc.settings.SessionStartedAt)
			if err != nil {
				return err
			}
			out.Session = QueueSession{Done: d, Total: n}
		}
		out.Summary = queueSummary(out)
		out.Review, err = s.reviewRows(ctx, tx, a)
		return err
	})
	return out, err
}

// GetJob is GET /jobs/:id with its waiting reason.
func (s *Service) GetJob(ctx context.Context, id uuid.UUID) (Job, error) {
	a := actorFrom(ctx)
	var j Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = getJob(ctx, tx, id); err != nil {
			return err
		}
		if a.member() && deref(j.RequestedByID) != a.UserID && j.Payload.OwnerUserID != a.UserID {
			return platform.NotFound()
		}
		if j.Status == "queued" || j.Hold != nil {
			cc, err := s.claimContext(ctx, tx)
			if err != nil {
				return err
			}
			ws, err := s.workers(ctx, tx)
			if err != nil {
				return err
			}
			r := s.waitingReason(ctx, tx, cc, j, ws)
			j.WaitingReason = &r
		}
		return nil
	})
	return j, err
}

// SetPaused is POST /queue/pause.
func (s *Service) SetPaused(ctx context.Context, paused bool) error {
	sc, _ := platform.ScopeFrom(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureSettings(ctx, tx, sc.WorkspaceID); err != nil {
			return err
		}
		if err := setQueuePaused(ctx, tx, paused); err != nil {
			return err
		}
		word := "resumed"
		if paused {
			word = "paused"
		}
		return s.event(ctx, tx, "queue.paused", "queue", sc.WorkspaceID.String(), "The Studio queue is "+word+".", map[string]any{"paused": paused})
	})
}

// Reorder is PATCH /queue: the given queued jobs take their positions in
// that order.
func (s *Service) Reorder(ctx context.Context, order []uuid.UUID) error {
	if len(order) == 0 || len(order) > 500 {
		return platform.BadRequest("invalid_order", "order lists 1 to 500 job ids.")
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		pos := []int64{}
		for _, id := range order {
			j, err := lockJob(ctx, tx, id)
			if err != nil {
				return err
			}
			if j.Status != "queued" {
				return platform.Conflict("job_not_queued", "Only a waiting job moves in the queue.")
			}
			pos = append(pos, j.Position)
		}
		sort.Slice(pos, func(i, k int) bool { return pos[i] < pos[k] })
		for i, id := range order {
			if err := setJobPosition(ctx, tx, id, pos[i]); err != nil {
				return err
			}
		}
		return s.event(ctx, tx, "queue.reordered", "queue", "", "The queue was reordered.", map[string]any{"order": order})
	})
}

// CancelJob is POST /jobs/:id/cancel: queued becomes cancelled; running
// gets cancel_requested (the worker stops at its next safe point).
func (s *Service) CancelJob(ctx context.Context, id uuid.UUID) (Job, error) {
	a := actorFrom(ctx)
	var j Job
	now := s.now()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = lockJob(ctx, tx, id); err != nil {
			return err
		}
		if a.member() && (j.Status != "queued" || (deref(j.RequestedByID) != a.UserID && j.Payload.OwnerUserID != a.UserID)) {
			return platform.Forbidden("role_required", "A team member can cancel only their own waiting jobs.")
		}
		switch j.Status {
		case "queued":
			if err := finishJobRow(ctx, tx, j.ID, "cancelled", ptr("Cancelled before it started"), nil, now); err != nil {
				return err
			}
			if err := s.releaseJobNotes(ctx, tx, j); err != nil {
				return err
			}
		case "running":
			if err := setJobFields(ctx, tx, j.ID, nil, ptr(true), nil, false); err != nil {
				return err
			}
		default:
			return platform.Conflict("job_closed", jobLabel(j)+" has already finished.")
		}
		if err := s.event(ctx, tx, "job.cancelled", "job", j.ID.String(), jobLabel(j)+" was cancelled.", map[string]any{"job_id": j.ID, "was": j.Status}); err != nil {
			return err
		}
		j, err = getJob(ctx, tx, id)
		return err
	})
	if err == nil && j.Status == "cancelled" {
		s.releaseReservation(ctx, j)
		s.bus.publish(jobKey(id), "outcome", map[string]any{"outcome": "cancelled"})
	}
	return j, err
}

// MoveJob is PATCH /jobs/:id {worker_id|null}.
func (s *Service) MoveJob(ctx context.Context, id uuid.UUID, worker *uuid.UUID) (Job, error) {
	var j Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = lockJob(ctx, tx, id); err != nil {
			return err
		}
		if j.Status != "queued" {
			return platform.Conflict("job_not_queued", "Only a waiting job moves.")
		}
		if worker != nil {
			w, err := s.loadWorker(ctx, tx, *worker)
			if err != nil {
				return platform.BadRequest("unknown_worker", "That worker doesn't exist.")
			}
			if j.Kind == "grade" && !w.CanGrade {
				return platform.Conflict("cannot_grade", w.Name+" cannot grade.")
			}
		}
		if err := setJobWorker(ctx, tx, id, worker); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "job.moved", "job", id.String(), jobLabel(j)+" moved.", map[string]any{"job_id": id, "worker_id": worker}); err != nil {
			return err
		}
		j, err = getJob(ctx, tx, id)
		return err
	})
	return j, err
}

// ---- finish ----

// Finish is POST /fos-worker/studio/jobs/:id/finish. A repeat of the same
// terminal status answers the job (the watcher re-sends pending finishes).
func (s *Service) Finish(ctx context.Context, w Worker, id uuid.UUID, in FinishBody) (Job, error) {
	switch in.Status {
	case "done", "cancelled":
	case "failed":
		if strings.TrimSpace(in.Reason) == "" {
			return Job{}, platform.BadRequest("reason_required", "A failed job needs a reason.")
		}
	default:
		return Job{}, platform.BadRequest("invalid_status", "status is done, failed or cancelled.")
	}
	var j Job
	now := s.now()
	var notice *jobNotice
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = lockJob(ctx, tx, id); err != nil {
			return err
		}
		switch j.Status {
		case "done", "failed", "cancelled":
			if j.Status == in.Status {
				return nil
			}
			return platform.Conflict("job_closed", fmt.Sprintf("%s is already %s.", jobLabel(j), j.Status))
		}
		if j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
			return platform.Conflict("job_not_yours", jobLabel(j)+" isn't running on this worker.")
		}
		// A grade is done only once graded.tgz is up: the parent pulls it next.
		if j.Kind == "grade" && in.Status == "done" && j.ParentJobID != nil {
			ok := false
			if h := j.Payload.Handoff; h != nil && h.GradedUploadID != nil {
				if u, err := getUpload(ctx, tx, *h.GradedUploadID); err == nil && u.State == "complete" {
					ok = true
				}
			}
			if !ok {
				return platform.Conflict("graded_missing", "graded.tgz hasn't finished uploading.")
			}
		}
		var reason *string
		if in.Reason != "" {
			reason = ptr(clip(in.Reason, 300))
		}
		var usageJSON any
		if in.Usage != nil {
			usageJSON = jsonOf(in.Usage)
		}
		if err := finishJobRow(ctx, tx, id, in.Status, reason, usageJSON, now); err != nil {
			return err
		}
		if r, ok, err := openRunForJob(ctx, tx, id); err != nil {
			return err
		} else if ok {
			if err := finishRunRow(ctx, tx, r.ID, in.Status, reason, now); err != nil {
				return err
			}
		}
		if err := setWorkerJob(ctx, tx, w.ID, nil, now); err != nil {
			return err
		}
		if c := compute.From(s.d); c != nil {
			if err := c.SetRunningJob(ctx, w.ComputerID, nil); err != nil && platform.AsError(err).Status != 404 {
				return err
			}
		}
		if in.Status != "done" {
			if err := s.releaseJobNotes(ctx, tx, j); err != nil {
				return err
			}
		}
		if err := s.afterFinish(ctx, tx, j, in.Status, deref(reason), now); err != nil {
			return err
		}
		summary := fmt.Sprintf("%s %s on %s.", jobLabel(j), map[string]string{"done": "finished", "failed": "failed", "cancelled": "was cancelled"}[in.Status], w.Name)
		if err := s.event(ctx, tx, "job."+in.Status, "job", id.String(), summary, map[string]any{"job_id": id, "reason": reason}); err != nil {
			return err
		}
		notice = &jobNotice{job: j, status: in.Status, reason: deref(reason)}
		j, err = getJob(ctx, tx, id)
		return err
	})
	if err != nil {
		return j, err
	}
	if notice != nil {
		s.settleJob(ctx, j, w, in)
		s.bus.publish(jobKey(id), "outcome", map[string]any{"outcome": in.Status, "error": nilIfBlank(in.Reason)})
		s.queueChanged(ctx, id)
		if in.Status != "done" {
			s.threadNotice(ctx, *notice)
		}
	}
	return j, nil
}

func nilIfBlank(s string) *string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return &s
}

// afterFinish is the per-kind follow-up: a grade releases or fails its
// parent (§6.6).
func (s *Service) afterFinish(ctx context.Context, tx pgx.Tx, j Job, status, reason string, now time.Time) error {
	if j.Kind == "grade" && j.ParentJobID != nil {
		parent, err := lockJob(ctx, tx, *j.ParentJobID)
		if err != nil {
			return err
		}
		if parent.Status != "running" {
			return nil
		}
		if status == "done" {
			return setJobFields(ctx, tx, parent.ID, ptr("Graded; conforming"), nil, nil, true)
		}
		msg := fmt.Sprintf("the grade %s: %s", status, firstNonEmpty(reason, "no reason given"))
		return s.failRunning(ctx, tx, parent, msg, now)
	}
	return nil
}

// failRunning fails a running job from Go (grade failures, timeouts).
func (s *Service) failRunning(ctx context.Context, tx pgx.Tx, j Job, msg string, now time.Time) error {
	if err := finishJobRow(ctx, tx, j.ID, "failed", ptr(clip(msg, 300)), nil, now); err != nil {
		return err
	}
	if r, ok, err := openRunForJob(ctx, tx, j.ID); err != nil {
		return err
	} else if ok {
		if err := finishRunRow(ctx, tx, r.ID, "failed", &msg, now); err != nil {
			return err
		}
	}
	if j.TakenByWorkerID != nil {
		if err := setWorkerJob(ctx, tx, *j.TakenByWorkerID, nil, now); err != nil {
			return err
		}
	}
	if err := s.releaseJobNotes(ctx, tx, j); err != nil {
		return err
	}
	AfterCommitPublish(ctx, s, j.ID, "outcome", map[string]any{"outcome": "failed", "error": msg})
	return s.event(ctx, tx, "job.failed", "job", j.ID.String(), jobLabel(j)+" failed: "+msg, map[string]any{"job_id": j.ID, "reason": msg})
}

// AfterCommitPublish publishes a stream event once the tx commits.
func AfterCommitPublish(ctx context.Context, s *Service, job uuid.UUID, ev string, data any) {
	platform.AfterCommit(ctx, func() { s.bus.publish(jobKey(job), ev, data) })
}

// releaseJobNotes returns a revise job's sent notes to open when the job
// didn't finish (they were never fixed).
func (s *Service) releaseJobNotes(ctx context.Context, tx pgx.Tx, j Job) error {
	if j.Kind != "revise" {
		return nil
	}
	_, err := tx.Exec(ctx, `UPDATE fos_studio_notes SET status = 'open', job_id = NULL WHERE job_id = $1 AND status IN ('sent', 'fixing')`, j.ID)
	return err
}

// settleJob closes the job's spend: a cloud job settles from M06's compute
// usage between claim and finish; a Mac job records Claude session seconds
// with no cost (Q5).
func (s *Service) settleJob(ctx context.Context, j Job, w Worker, in FinishBody) {
	bg := context.WithoutCancel(ctx)
	if w.Kind == "mac" && in.Usage != nil {
		if u := usage.From(s.d); u != nil {
			_, _ = u.Record(bg, platform.UsageEvent{At: s.now(), Kind: platform.UsageOther, Quantity: in.Usage.ClaudeSessionS,
				Unit: "claude_session_s", Module: Module, ComputerID: &w.ComputerID, JobID: j.ID.String(), UserID: deref(j.RequestedByID)})
		}
	}
	if j.ReservationID == nil {
		return
	}
	var actual *float64
	if j.ClaimedAt != nil {
		_ = s.tx(bg, func(ctx context.Context, tx pgx.Tx) error {
			v, err := computeCents(ctx, tx, w.ComputerID, *j.ClaimedAt, deref(j.FinishedAt))
			if err == nil && v != nil {
				actual = v
			}
			return nil
		})
	}
	r := &platform.Reservation{ID: *j.ReservationID}
	if sc, ok := platform.ScopeFrom(ctx); ok {
		r.WorkspaceID = sc.WorkspaceID
	}
	if actual == nil {
		_ = s.d.Spend.Release(bg, r)
		return
	}
	_ = s.d.Spend.Settle(bg, r, ptr(math.Round(*actual*10000)/10000), nil)
}

func (s *Service) releaseReservation(ctx context.Context, j Job) {
	if j.ReservationID == nil {
		return
	}
	r := &platform.Reservation{ID: *j.ReservationID}
	_ = s.d.Spend.Release(context.WithoutCancel(ctx), r)
}

// computeCents sums M06's compute usage for a machine over a window (the
// settle source for a cloud job, §6.15).
func computeCents(ctx context.Context, tx pgx.Tx, computer uuid.UUID, from, to time.Time) (*float64, error) {
	var v *float64
	err := tx.QueryRow(ctx, `SELECT sum(cost_cents)::float8 FROM fos_usage_events WHERE kind = 'compute' AND computer_id = $1
		AND at >= $2 AND at <= $3 AND cost_cents IS NOT NULL`, computer, from, to).Scan(&v)
	return v, err
}

// ---- handlers ----

func (s *Service) wPoll(c *gin.Context) {
	v, err := s.Poll(ctxOf(c), workerOf(c), c.Query("queue") == "1", c.Query("status"))
	out(c, 200, v, err)
}

func (s *Service) wClaim(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Claim(ctxOf(c), workerOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) wFinish(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[FinishBody](c)
	if !ok {
		return
	}
	v, err := s.Finish(ctxOf(c), workerOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) wJobPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[JobPatchWorker](c)
	if !ok {
		return
	}
	w := workerOf(c)
	var j Job
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = lockJob(ctx, tx, id); err != nil {
			return err
		}
		if j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
			return platform.Conflict("job_not_yours", jobLabel(j)+" isn't running on this worker.")
		}
		line := ""
		if in.StatusLine != nil {
			line = *in.StatusLine
		}
		if err := setJobFields(ctx, tx, id, &line, nil, nil, false); err != nil {
			return err
		}
		j, err = getJob(ctx, tx, id)
		return err
	})
	out(c, 200, j, err)
}

func (s *Service) wJobStatus(c *gin.Context) {
	id, _ := pid(c, "id")
	var v JobStatusView
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		j, err := getJob(ctx, tx, id)
		v = JobStatusView{ID: j.ID, Kind: j.Kind, Status: j.Status, Hold: j.Hold, Reason: j.Reason}
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hQueue(c *gin.Context) {
	v, err := s.Queue(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hQueueOrder(c *gin.Context) {
	in, ok := body[QueueOrder](c)
	if !ok {
		return
	}
	if err := s.Reorder(ctxOf(c), in.Order); err != nil {
		platform.Fail(c, err)
		return
	}
	v, err := s.Queue(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hQueuePause(c *gin.Context) {
	in, ok := body[PauseBody](c)
	if !ok {
		return
	}
	out(c, 200, in, s.SetPaused(ctxOf(c), in.Paused))
}

func (s *Service) hJob(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.GetJob(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hJobCancel(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.CancelJob(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hJobMove(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[JobMove](c)
	if !ok {
		return
	}
	v, err := s.MoveJob(ctxOf(c), id, in.WorkerID)
	out(c, http.StatusOK, v, err)
}
