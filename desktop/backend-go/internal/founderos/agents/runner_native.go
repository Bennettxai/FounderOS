package agents

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The native runner (A §3.7, A-20): M05's runtime as it is today. Start
// puts the run on its (thread, agent) lane exactly as M05's own paths do
// (enqueueJob); the turn, its tool rows, approvals, spend hold and stream
// are M05's, untouched. Watch reports the row's real states.

// NativePoll is how often Watch re-reads a run that waits on an approval
// (the approval path settles it; the resume run is M05's).
var NativePoll = 2 * time.Second

type nativeRunner struct{ s *Service }

func (r *nativeRunner) Kind() string { return RunnerNative }

// Available: the native runner needs only a model. Without one the run
// fails honestly inside M05's turn (model_not_configured), so the seam
// reports not_configured up front.
func (r *nativeRunner) Available(ctx context.Context, sc platform.Scope) (bool, string) {
	if err := r.s.requireModel(platform.WithScope(ctx, sc)); err != nil {
		return false, ReasonNotConfigured
	}
	return true, ""
}

// Start enqueues the run's turn. The run row must be queued.
func (r *nativeRunner) Start(ctx context.Context, spec RunSpec) (string, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return "", platform.ErrNoScope
	}
	var run Run
	if err := r.s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = getRun(ctx, tx, spec.RunID)
		return notFound(err)
	}); err != nil {
		return "", err
	}
	if run.Status != RunQueued {
		return "", platform.Conflict("not_queued", "This run has already started.")
	}
	job := runJob{RunID: run.ID, WorkspaceID: sc.WorkspaceID, AgentID: run.AgentID, ThreadID: run.ThreadID,
		UserID: sc.UserID, Role: sc.Role, Note: spec.Note, Extra: spec.Prompt}
	if run.visibility != nil {
		job.UserID = *run.visibility
	}
	r.s.enqueueJob(job)
	return run.ID.String(), nil
}

// Watch reports running at once (the run is on its lane), then the row's
// end: done is ok, failed is error with the real message, cancelled is
// cancelled. A run that stops to wait on an approval reports waiting, and
// Watch reads the row again until the approval path settles it.
func (r *nativeRunner) Watch(ctx context.Context, ref string, out chan<- RunEvent) {
	defer close(out)
	id, err := uuid.Parse(ref)
	if err != nil {
		out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: "bad_ref", Text: "This run can't be found."}
		return
	}
	out <- RunEvent{Kind: RunEvRunning}
	ctlMu.Lock()
	c := ctls[id]
	ctlMu.Unlock()
	if c != nil {
		select {
		case <-c.done:
		case <-ctx.Done():
			return
		}
	}
	waiting := false
	for {
		var run Run
		err := r.s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
			var err error
			run, err = getRun(ctx, tx, id)
			return err
		})
		if err != nil {
			out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: "run_lost", Text: "This run's record can't be read."}
			return
		}
		switch run.Status {
		case RunDone, RunFailed, RunCancelled:
			out <- nativeExit(run)
			return
		case RunWaitingApproval:
			if !waiting {
				waiting = true
				out <- RunEvent{Kind: RunEvWaiting, Text: "Waiting for an approval."}
			}
		}
		t := time.NewTimer(NativePoll)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
	}
}

func nativeExit(run Run) RunEvent {
	ev := RunEvent{Kind: RunEvExited, Text: run.Summary}
	switch {
	case run.Status == RunDone && (run.OK == nil || *run.OK):
		ev.Outcome = OutcomeOK
	case run.Status == RunCancelled:
		ev.Outcome = OutcomeCancelled
	default:
		ev.Outcome, ev.ErrCode = OutcomeError, deref(run.ErrorCode)
		if m := deref(run.ErrorMessage); m != "" {
			ev.Text = m
		}
	}
	return ev
}

// Cancel stops the turn through M05's own cancel: a queued run is
// cancelled at once, a running one stops at its next token and keeps its
// output so far.
func (r *nativeRunner) Cancel(ctx context.Context, ref string) error {
	id, err := uuid.Parse(ref)
	if err != nil {
		return platform.NotFound()
	}
	var run Run
	if err := r.s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = getRun(ctx, tx, id)
		return notFound(err)
	}); err != nil {
		return err
	}
	if run.ThreadID != nil {
		_, err := r.s.Cancel(ctx, *run.ThreadID, id, true)
		return err
	}
	// A thread-less run (a dispatch with no thread): the same steps as
	// M05's Cancel, without the thread check.
	if run.Status == RunQueued {
		r.s.lanes.drop(laneKey(run.ThreadID, run.AgentID), run.ID)
		if err := r.s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := cancelQueuedRun(ctx, tx, id, r.s.now())
			return err
		}); err != nil {
			return err
		}
		r.s.finishCtl(id)
		return nil
	}
	ctlMu.Lock()
	c := ctls[id]
	ctlMu.Unlock()
	if c != nil && c.cancel != nil {
		c.cancel()
	}
	return nil
}

// PrepareInput is a run to write before a runner starts it.
type PrepareInput struct {
	AgentID    uuid.UUID
	ThreadID   *uuid.UUID
	Trigger    string // dispatch (default), manual, ...
	Prompt     string // the turn's instruction
	DispatchID *uuid.UUID
	TaskID     *uuid.UUID
	Reason     string
	Visibility *string
	Note       string
}

// PrepareRun writes a queued run for a runner to start (the run row exists
// before StartRun, as every M05 run's does). It doesn't enqueue: StartRun
// does, on the chosen runner.
func (s *Service) PrepareRun(ctx context.Context, in PrepareInput) (RunSpec, error) {
	if in.Trigger == "" {
		in.Trigger = TriggerDispatch
	}
	var spec RunSpec
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, in.AgentID)
		if err != nil {
			return notFound(err)
		}
		var reason *string
		if in.Reason != "" {
			reason = &in.Reason
		}
		run, _, err := s.startWorkRun(ctx, tx, workRun{agent: a, kind: in.Trigger, prompt: in.Prompt, thread: in.ThreadID,
			task: in.TaskID, dispatch: in.DispatchID, reason: reason, visibility: in.Visibility, note: in.Note, held: true})
		if err != nil {
			return err
		}
		set, err := getAgentRunner(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		spec = RunSpec{RunID: run.ID, AgentID: a.ID, ThreadID: in.ThreadID, DispatchID: in.DispatchID, Task: in.Prompt,
			Runner: set.Runner, HarnessPreset: set.HarnessPreset, FallbackRunner: set.FallbackRunner,
			Note: in.Note, Prompt: in.Prompt, Attempt: 1}
		return nil
	})
	return spec, err
}
