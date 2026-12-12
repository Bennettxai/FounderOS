package agents

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The MIOSA runner (A §3.9, D51, A-22): a cloud agent run on a MIOSA
// sandbox or computer, under the user's own harness account.
//
//   - Retries: after the first attempt, up to 3 more, waiting 2 s, 8 s and
//     30 s, on timeouts, 5xx and 429 session_ceiling (Retry-After honoured
//     up to 60 s). No retry on any other 4xx. "Retrying in the cloud (2 of
//     3)" is the second of those 3 retries.
//   - The start times out at 30 s if the run hasn't reached running.
//   - Each attempt writes a fos_runner_attempts row; each retry and each
//     fallback goes out as K7 dispatch.updated {attempt, runner, note}, the
//     note carrying the plain reason (and fallback_from on a fallback).
//   - When the attempts run out, or the circuit is open, the step falls back
//     to the agent's fallback_runner: native by default, harness only when
//     the agent names it and this Mac is in operator mode, or none. The run
//     row records fallback_from = miosa. With no fallback the run fails
//     with MIOSA's real message.
//   - The circuit breaker and the uptime line are runner_health.go's.

// The schedule (package vars so tests can shrink them; the values are §3.9's).
var (
	MiosaRetryWaits    = []time.Duration{2 * time.Second, 8 * time.Second, 30 * time.Second}
	MiosaRetryAfterCap = 60 * time.Second
	MiosaStartTimeout  = 30 * time.Second
	MiosaStartPoll     = time.Second
	MiosaPoll          = 2 * time.Second
)

// MiosaRetries is how many times a failed start is tried again.
func MiosaRetries() int { return len(MiosaRetryWaits) }

type miosaRunner struct{ s *Service }

func (r *miosaRunner) Kind() string { return RunnerMiosa }

// Available: MIOSA must be set up (FOS_MIOSA_API_KEY, or the fake).
func (r *miosaRunner) Available(ctx context.Context, sc platform.Scope) (bool, string) {
	if _, ok := miosa.AgentRunsFor(platform.WithScope(ctx, sc), r.s.d); !ok {
		return false, ReasonNotConfigured
	}
	return true, ""
}

// cloudTarget is the MIOSA machine a step runs on: the target window's ref
// (a computer for computer, browser_cloud and terminal_cloud windows), or
// params.target_id with params.target_kind.
func cloudTarget(t RunTarget) (id, kind string) {
	id, kind = t.RefID, "computer"
	if v, ok := t.Params["target_id"].(string); ok && v != "" {
		id = v
	}
	if v, ok := t.Params["target_kind"].(string); ok && (v == "sandbox" || v == "computer") {
		kind = v
	}
	return id, kind
}

// Start is one attempt: create the run and wait (at most MiosaStartTimeout)
// for it to reach running. A run that never gets there is cancelled and
// the attempt is a timeout.
func (r *miosaRunner) Start(ctx context.Context, spec RunSpec) (string, error) {
	sc, _ := platform.ScopeFrom(ctx)
	c, ok := miosa.AgentRunsFor(ctx, r.s.d)
	if !ok {
		return "", &miosa.RunAttemptError{Status: 401, Code: "NOT_CONFIGURED", Message: "MIOSA isn't set up in Connections."}
	}
	target, kind := cloudTarget(spec.Target)
	if target == "" {
		return "", &miosa.RunAttemptError{Status: 400, Code: "no_target", Message: "A cloud run needs a computer or sandbox to run on."}
	}
	provider, _ := spec.Target.Params["provider"].(string)
	in := miosa.AgentRunInput{WorkspaceID: sc.WorkspaceID, Prompt: spec.Task, TargetID: target, TargetKind: kind, Provider: provider,
		RunID: spec.RunID.String()}
	if spec.DispatchID != nil {
		in.DispatchID = spec.DispatchID.String()
	}
	sctx, cancel := context.WithTimeout(ctx, MiosaStartTimeout)
	defer cancel()
	run, err := c.StartAgentRun(sctx, in)
	if err != nil {
		if sctx.Err() != nil && ctx.Err() == nil {
			return "", &miosa.RunAttemptError{Timeout: true, Message: "The cloud run didn't start within 30 seconds."}
		}
		return "", err
	}
	for !run.Started() {
		t := time.NewTimer(MiosaStartPoll)
		select {
		case <-sctx.Done():
			t.Stop()
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			_ = c.CancelAgentRun(context.WithoutCancel(ctx), run.ID)
			return "", &miosa.RunAttemptError{Timeout: true, Message: "The cloud run didn't start within 30 seconds."}
		case <-t.C:
		}
		next, err := c.GetAgentRun(sctx, run.ID)
		if err != nil {
			var ae *miosa.RunAttemptError
			if errors.As(err, &ae) && !ae.Retryable() {
				return "", err
			}
			continue
		}
		run = next
	}
	return run.ID, nil
}

// Watch reads the run's status until it ends.
func (r *miosaRunner) Watch(ctx context.Context, ref string, out chan<- RunEvent) {
	defer close(out)
	c, ok := miosa.AgentRunsFor(ctx, r.s.d)
	if !ok {
		out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: ReasonNotConfigured, Text: unavailableLine(RunnerMiosa, ReasonNotConfigured)}
		return
	}
	out <- RunEvent{Kind: RunEvRunning}
	misses := 0
	for {
		run, err := c.GetAgentRun(ctx, ref)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			var ae *miosa.RunAttemptError
			if misses++; misses >= 5 || (errors.As(err, &ae) && !ae.Retryable()) {
				out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: attemptCode(err), Text: "Lost track of the cloud run: " + err.Error()}
				return
			}
		} else {
			misses = 0
			if done, ok := run.Terminal(); done {
				ev := RunEvent{Kind: RunEvExited, Code: run.ExitCode, Text: clip(strings.TrimSpace(run.Output), 2000)}
				switch {
				case ok:
					ev.Outcome = OutcomeOK
				case run.Cancelled():
					ev.Outcome = OutcomeCancelled
				default:
					ev.Outcome, ev.ErrCode = OutcomeError, "cloud_run_failed"
					if msg := strings.TrimSpace(run.Stderr); msg != "" {
						ev.Text = clip(msg, 2000)
					}
					if ev.Text == "" {
						ev.Text = "The cloud run failed."
					}
				}
				out <- ev
				return
			}
		}
		t := time.NewTimer(MiosaPoll)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
	}
}

// Cancel cancels the cloud run.
func (r *miosaRunner) Cancel(ctx context.Context, ref string) error {
	c, ok := miosa.AgentRunsFor(ctx, r.s.d)
	if !ok {
		return platform.NotFound()
	}
	return c.CancelAgentRun(ctx, ref)
}

// attemptOutcome classifies a failed attempt for fos_runner_attempts.
func attemptOutcome(err error) (outcome, code string, retry bool, wait time.Duration) {
	var ae *miosa.RunAttemptError
	if !errors.As(err, &ae) {
		return "error", "start_failed", false, 0
	}
	code = attemptCode(err)
	switch {
	case ae.Timeout:
		return "timeout", code, true, 0
	case ae.Status == 429 && ae.Retryable():
		w := ae.RetryAfter
		if w > MiosaRetryAfterCap {
			w = MiosaRetryAfterCap
		}
		return "rate_limited", code, true, w
	case ae.Status == 429:
		return "rate_limited", code, false, 0
	case ae.Status == 0 || ae.Status >= 500:
		return "unavailable", code, true, 0
	}
	return "error", code, false, 0
}

// attemptCode is a stable, message-free code for an attempt's failure.
func attemptCode(err error) string {
	var ae *miosa.RunAttemptError
	if !errors.As(err, &ae) {
		return "start_failed"
	}
	switch {
	case ae.Timeout:
		return "timeout"
	case ae.NotConfigured():
		return ReasonNotConfigured
	case ae.Code != "":
		c := strings.ToLower(ae.Code)
		var b strings.Builder
		for _, r := range c {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' {
				b.WriteRune(r)
			}
		}
		if s := b.String(); s != "" && len(s) <= 64 {
			return s
		}
	case ae.Status == 0:
		return "unreachable"
	}
	return fmt.Sprintf("http_%d", ae.Status)
}

// runCloud runs a miosa step: attempts, retries, then the fallback.
func (s *Service) runCloud(ctx context.Context, spec RunSpec, lr *runnerLive) RunResult {
	sc, _ := platform.ScopeFrom(ctx)
	r := s.RunnerFor(RunnerMiosa)
	obs := s.observer()
	res := RunResult{RunID: spec.RunID, Runner: RunnerMiosa, Attempt: spec.Attempt}
	var lastErr error
	note := ""

	allow, trial := s.circuitAllow(sc.WorkspaceID)
	if ok, reason := r.Available(ctx, sc); !ok {
		lastErr = platform.Forbidden(reason, unavailableLine(RunnerMiosa, reason))
		note = "Cloud runs aren't set up"
		allow = false
	} else if !allow {
		note = "Cloud runs paused: 3 of the last 5 failed"
	}
	if allow {
		first := spec.Attempt
		max := first + MiosaRetries()
		for attempt := first; attempt <= max; attempt++ {
			res.Attempt = attempt
			spec.Attempt = attempt
			if err := s.setRunRunner(ctx, spec.RunID, RunnerMiosa, nil, attempt, ""); err != nil {
				lastErr = err
				break
			}
			aid, t0 := s.beginAttempt(ctx, sc, spec.RunID, RunnerMiosa, attempt)
			ref, err := r.Start(ctx, spec)
			if err == nil {
				s.endAttempt(ctx, aid, t0, "ok", "")
				s.circuitRecord(ctx, sc.WorkspaceID, true, trial)
				_ = s.setRunRunner(ctx, spec.RunID, RunnerMiosa, &ref, attempt, "")
				lr.mu.Lock()
				lr.ref = ref
				lr.mu.Unlock()
				return s.watchRun(ctx, r, spec, ref, lr)
			}
			if ctx.Err() != nil { // stopped from here while starting
				s.endAttempt(ctx, aid, t0, "error", "cancelled")
				s.endRun(ctx, spec.RunID, RunEvent{Kind: RunEvExited, Outcome: OutcomeCancelled, Text: "Stopped."})
				res.Outcome, res.Message = OutcomeCancelled, "Stopped."
				return res
			}
			outcome, code, retry, wait := attemptOutcome(err)
			s.endAttempt(ctx, aid, t0, outcome, code)
			s.circuitRecord(ctx, sc.WorkspaceID, false, trial)
			trial = false
			lastErr = err
			if !retry || attempt >= max {
				break
			}
			n := attempt - first + 1 // the retry about to happen, 1 to 3
			if wait == 0 {
				wait = MiosaRetryWaits[n-1]
			}
			obs.RunnerUpdated(ctx, spec, attempt+1, RunnerMiosa, fmt.Sprintf("Retrying in the cloud (%d of %d)", n, MiosaRetries()))
			t := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				t.Stop()
				s.endRun(ctx, spec.RunID, RunEvent{Kind: RunEvExited, Outcome: OutcomeCancelled, Text: "Stopped."})
				res.Outcome, res.Message = OutcomeCancelled, "Stopped."
				return res
			case <-t.C:
			}
		}
		note = "Cloud was unavailable"
	}
	msg := "MIOSA couldn't run this."
	if lastErr != nil {
		msg = lastErr.Error()
		if e := platform.AsError(lastErr); e != nil && e.Message != "" && !errors.As(lastErr, new(*miosa.RunAttemptError)) {
			msg = e.Message
		}
	}
	return s.cloudFallback(ctx, spec, lr, res, note, msg, attemptCode(lastErr))
}

// cloudFallback moves a cloud step to the agent's fallback runner, or fails
// it with MIOSA's real message when there's none.
func (s *Service) cloudFallback(ctx context.Context, spec RunSpec, lr *runnerLive, res RunResult, why, msg, code string) RunResult {
	sc, _ := platform.ScopeFrom(ctx)
	obs := s.observer()
	fb := spec.FallbackRunner
	if fb == "" {
		fb = RunnerNative
	}
	if fb == RunnerHarness {
		if ok, _ := s.RunnerFor(RunnerHarness).Available(ctx, sc); !ok {
			fb = FallbackNone // harness only on this Mac in operator mode (Q-A6)
		}
	}
	if fb == FallbackNone || fb == RunnerMiosa {
		ev := RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: code, Text: msg}
		s.endRun(ctx, spec.RunID, ev)
		obs.RunnerEvent(ctx, spec, RunnerMiosa, ev)
		res.Outcome, res.Message, res.ErrCode = OutcomeError, msg, code
		return res
	}
	next := spec
	next.Runner, next.FallbackFrom, next.Attempt = fb, RunnerMiosa, res.Attempt
	if next.Attempt == 0 {
		next.Attempt = 1
	}
	where := "on this Mac"
	if fb == RunnerHarness {
		where = "in a terminal on this Mac"
	}
	obs.RunnerUpdated(ctx, spec, next.Attempt, fb, fmt.Sprintf("%s, so this runs %s (fallback_from: miosa)", why, where))
	r := s.RunnerFor(fb)
	lr.mu.Lock()
	lr.runner = fb
	lr.mu.Unlock()
	ref, err := s.startOn(ctx, r, next)
	if err != nil {
		e := platform.AsError(err)
		res.Runner, res.FallbackFrom, res.Outcome, res.Message, res.ErrCode = fb, RunnerMiosa, OutcomeError, e.Message, e.Code
		return res
	}
	lr.mu.Lock()
	lr.ref = ref
	lr.mu.Unlock()
	return s.watchRun(ctx, r, next, ref, lr)
}

// ---- attempt rows (fos_runner_attempts) ----

func (s *Service) beginAttempt(ctx context.Context, sc platform.Scope, run uuid.UUID, runner string, attempt int) (uuid.UUID, time.Time) {
	t0 := s.now()
	var id uuid.UUID
	_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO fos_runner_attempts (workspace_id, run_id, runner, attempt, started_at)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (run_id, runner, attempt) DO UPDATE SET started_at = excluded.started_at, finished_at = NULL, outcome = NULL,
				error_code = NULL, latency_ms = NULL
			RETURNING id`, sc.WorkspaceID, run, runner, attempt, t0).Scan(&id)
	})
	return id, t0
}

func (s *Service) endAttempt(ctx context.Context, id uuid.UUID, t0 time.Time, outcome, code string) {
	if id == uuid.Nil {
		return
	}
	now := s.now()
	ms := int(now.Sub(t0) / time.Millisecond)
	if ms < 0 {
		ms = 0
	}
	_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_runner_attempts SET finished_at = $2, outcome = $3, error_code = nullif($4, ''), latency_ms = $5
			WHERE id = $1`, id, now, outcome, code, ms)
		return err
	})
}
