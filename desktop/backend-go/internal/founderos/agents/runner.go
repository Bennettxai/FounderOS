package agents

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The runner seam (spec/v3/workstreams/A-agents.md §3.7, A-20). One
// interface in front of M05's runtime: where an agent's run does its work.
//
//   - native: M05's runtime on this install, exactly as today (runner_native.go).
//   - harness: a local harness session T launches on the owner's Mac, through
//     T's HarnessBridge (§3.8, CR68; runner_harness.go). Operator only, no cost.
//   - miosa: a MIOSA cloud agent run (§3.9, D51; runner_miosa.go), with
//     retries, a circuit breaker, a local fallback and uptime telemetry
//     (runner_health.go).
//
// Local first (D51): an agent's default runner is native. Every run row
// records runner, runner_ref, attempt and fallback_from (migration 336). On
// the wire (K7 runner fields) miosa is named cloud; the database,
// conductor_plan and the routes keep miosa.
//
// M05's semantics stay as they are: the tool loop, the gate by class,
// approvals and Spend.Reserve all run inside the native runner unchanged.
// The seam adds nothing in front of them but the choice of where to run.

// Runner kinds.
const (
	RunnerNative  = "native"
	RunnerHarness = "harness"
	RunnerMiosa   = "miosa"
)

// Fallback runner for cloud agents (fos_agents.fallback_runner).
const FallbackNone = "none"

// RunnerOnWire is the K7 name of a runner: miosa goes out as cloud (CR73).
func RunnerOnWire(r string) string {
	if r == RunnerMiosa {
		return "cloud"
	}
	return r
}

// ValidRunner reports whether r is a runner kind.
func ValidRunner(r string) bool { return r == RunnerNative || r == RunnerHarness || r == RunnerMiosa }

// Runner availability reasons (§3.6 step 3).
const (
	ReasonNotConfigured     = "not_configured"
	ReasonOperatorOnly      = "operator_only"
	ReasonRunnerUnavailable = "runner_unavailable"
)

// RunTarget is where a dispatched run works (§3.6): a window and its kind.
// RefID is the window's ref: a harness session (terminal_local) or a MIOSA
// computer or sandbox (terminal_cloud, computer, browser_cloud).
type RunTarget struct {
	WindowID *uuid.UUID     `json:"window_id,omitempty"`
	Kind     string         `json:"kind,omitempty"`
	RefID    string         `json:"ref_id,omitempty"`
	Existing bool           `json:"existing,omitempty"` // the window was there before the dispatch
	Params   map[string]any `json:"params,omitempty"`
}

// RunSpec is one run handed to a runner. The run row exists already (status
// queued), written by whoever accepted the work (M05's dispatch, A's plan).
type RunSpec struct {
	RunID      uuid.UUID
	AgentID    uuid.UUID
	ThreadID   *uuid.UUID
	DispatchID *uuid.UUID
	Task       string // the work, ≤ 4,000 chars
	Target     RunTarget

	// The agent's runner settings (fos_agents.runner, harness_preset,
	// fallback_runner). RunSpecFor fills them from the agent.
	Runner         string
	HarnessPreset  string
	FallbackRunner string

	// Native only: the runtime's route note and the turn's prompt (runJob).
	Note, Prompt string

	// The S threat model's two checks on a harness run (S H7, H8):
	// GuestText is set when the run carries a guest's words (refused,
	// S-H-11); Tainted when it has read outside text (W01-SEC-09a), and then
	// a harness launch needs Approved (an approval the person decided),
	// whatever grant applies (S-H-12).
	GuestText bool
	Tainted   bool
	Approved  bool

	// Set by the driver: the attempt this start is, and the runner the work
	// fell back from.
	Attempt      int
	FallbackFrom string
}

// RunEvent is what Watch reports (§3.7): running, waiting, output, exited.
type RunEvent struct {
	Kind    string // running | waiting | output | exited
	Text    string // output: a line; exited: the summary or the real error
	Code    *int   // exited: a harness's exit code
	Outcome string // exited: ok | error | cancelled
	ErrCode string // exited with error: a stable code (exit_2, http_503, ...)
}

// Run event kinds.
const (
	RunEvRunning = "running"
	RunEvWaiting = "waiting"
	RunEvOutput  = "output"
	RunEvExited  = "exited"
)

// Outcomes (K7 dispatch.finished).
const (
	OutcomeOK        = "ok"
	OutcomeError     = "error"
	OutcomeCancelled = "cancelled"
)

// Runner is the seam (§3.7). Watch sends events on out until the run exits
// (its last event is exited) or ctx ends, then closes out.
type Runner interface {
	Kind() string
	Available(ctx context.Context, sc platform.Scope) (ok bool, reason string)
	Start(ctx context.Context, spec RunSpec) (ref string, err error)
	Watch(ctx context.Context, ref string, out chan<- RunEvent)
	Cancel(ctx context.Context, ref string) error
}

// RunResult is how a run ended, after any cloud fallback.
type RunResult struct {
	RunID        uuid.UUID
	Outcome      string // ok | error | cancelled
	Runner       string // where it finally ran
	FallbackFrom string
	Attempt      int
	Message      string // the summary, or the real error
	ErrCode      string
	Code         *int // a harness's exit code
}

// RunnerObserver hears what the runners do, so A's K7 emitter (k7.go) can
// publish dispatch.updated and agent.state. Every call happens after the
// row change it reports has committed.
type RunnerObserver interface {
	// RunnerUpdated is a cloud retry or a fallback (K7 dispatch.updated).
	RunnerUpdated(ctx context.Context, spec RunSpec, attempt int, runner, note string)
	// RunnerEvent is a runner's state for the agent (running is working,
	// waiting is needs_you, exited ends the run).
	RunnerEvent(ctx context.Context, spec RunSpec, runner string, ev RunEvent)
}

type runnerKey struct{}

// runnerHub holds the runners and the observer for one Deps.
type runnerHub struct {
	mu       sync.RWMutex
	runners  map[string]Runner
	observer RunnerObserver
	circuit  *circuits
	live     map[uuid.UUID]*runnerLive // run id -> the run a runner is working
}

// runnerLive is a run in flight on a runner, so Cancel can reach it.
type runnerLive struct {
	runner    string
	ref       string
	cancel    context.CancelFunc
	done      chan struct{}
	mu        sync.Mutex
	cancelled bool // stopped from here: the exit is cancelled, whatever code it had
}

func (l *runnerLive) stopped() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.cancelled
}

var runnerMu sync.Mutex

func (s *Service) runnerHub() *runnerHub {
	runnerMu.Lock()
	defer runnerMu.Unlock()
	if v, ok := s.d.Lookup(runnerKey{}); ok {
		return v.(*runnerHub)
	}
	h := &runnerHub{runners: map[string]Runner{}, circuit: newCircuits(), live: map[uuid.UUID]*runnerLive{}}
	h.observer = activityObserver{s: s}
	h.runners[RunnerNative] = &nativeRunner{s: s}
	h.runners[RunnerHarness] = &harnessRunner{s: s}
	h.runners[RunnerMiosa] = &miosaRunner{s: s}
	s.d.Provide(runnerKey{}, h)
	return h
}

// RunnerFor returns the runner of kind k (nil for an unknown kind).
func (s *Service) RunnerFor(k string) Runner {
	h := s.runnerHub()
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.runners[k]
}

// SetRunner replaces a runner (tests, and a fake in demo mode).
func (s *Service) SetRunner(r Runner) {
	h := s.runnerHub()
	h.mu.Lock()
	h.runners[r.Kind()] = r
	h.mu.Unlock()
}

// SetRunnerObserver puts A's K7 emitter in front of the runners. The
// default writes dispatch.updated as an activity row (published after
// commit) and nothing for state.
func (s *Service) SetRunnerObserver(o RunnerObserver) {
	h := s.runnerHub()
	h.mu.Lock()
	h.observer = o
	h.mu.Unlock()
}

func (s *Service) observer() RunnerObserver {
	h := s.runnerHub()
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.observer
}

// RunnerAvailable is §3.6 step 3 for one runner kind.
func (s *Service) RunnerAvailable(ctx context.Context, kind string) (bool, string) {
	r := s.RunnerFor(kind)
	if r == nil {
		return false, ReasonRunnerUnavailable
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return false, ReasonRunnerUnavailable
	}
	return r.Available(ctx, sc)
}

// Which window kinds each runner works in (§3.6). New windows it can open;
// existing windows it accepts.
var (
	runnerNewKinds = map[string]map[string]bool{
		RunnerNative:  {"agent_chat": true, "notes": true, "table": true, "canvas_board": true},
		RunnerHarness: {"terminal_local": true},
		RunnerMiosa:   {"terminal_cloud": true, "computer": true, "browser_cloud": true},
	}
	runnerExistingKinds = map[string]map[string]bool{
		RunnerNative:  {"agent_chat": true, "notes": true, "table": true, "canvas_board": true, "module": true, "browser_cloud": true},
		RunnerHarness: {"terminal_local": true},
		RunnerMiosa:   {"terminal_cloud": true, "computer": true, "browser_cloud": true},
	}
)

// RunnerAcceptsKind reports whether runner can work in a window of kind
// (existing: the window was already there). A target outside a runner's
// row is refused with kind_mismatch (§3.6).
func RunnerAcceptsKind(runner, kind string, existing bool) bool {
	if existing {
		return runnerExistingKinds[runner][kind]
	}
	return runnerNewKinds[runner][kind]
}

// RanWhere is the receipt's line for where the work ran (§3.7).
func RanWhere(runner, fallbackFrom string) string {
	switch {
	case fallbackFrom == RunnerMiosa:
		return "Cloud was unavailable, so this ran on this Mac"
	case runner == RunnerMiosa:
		return "Ran in the cloud"
	default:
		return "Ran on this Mac"
	}
}

// RunSpecFor fills spec's runner settings from its agent (runner,
// harness_preset, fallback_runner), unless the spec already names a runner
// (a conductor_plan step may).
func (s *Service) RunSpecFor(ctx context.Context, spec RunSpec) (RunSpec, error) {
	var set agentRunnerSettings
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		set, err = getAgentRunner(ctx, tx, spec.AgentID)
		return notFound(err)
	})
	if err != nil {
		return spec, err
	}
	if spec.Runner == "" {
		spec.Runner = set.Runner
	}
	if spec.HarnessPreset == "" {
		spec.HarnessPreset = set.HarnessPreset
	}
	if spec.FallbackRunner == "" {
		spec.FallbackRunner = set.FallbackRunner
	}
	return spec, nil
}

// StartRun starts spec's run on its runner and watches it to the end on a
// goroutine. A cloud run is tried, retried and, when the attempts run out
// or the circuit is open, falls back (§3.9). done (may be nil) hears the
// result once. The returned error is a refusal before anything started
// (the run row is then failed with it).
func (s *Service) StartRun(ctx context.Context, spec RunSpec, done func(RunResult)) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return platform.ErrNoScope
	}
	if spec.Runner == "" {
		var err error
		if spec, err = s.RunSpecFor(ctx, spec); err != nil {
			return err
		}
	}
	if !ValidRunner(spec.Runner) {
		return platform.BadRequest("invalid_runner", "runner must be native, harness or miosa.")
	}
	if spec.Attempt == 0 {
		spec.Attempt = 1
	}
	bg := platform.WithScope(context.WithoutCancel(ctx), sc)
	runCtx, cancel := context.WithCancel(bg)
	lr := &runnerLive{runner: spec.Runner, cancel: cancel, done: make(chan struct{})}
	h := s.runnerHub()
	h.mu.Lock()
	h.live[spec.RunID] = lr
	h.mu.Unlock()
	finish := func(res RunResult) {
		h.mu.Lock()
		delete(h.live, spec.RunID)
		h.mu.Unlock()
		cancel()
		close(lr.done)
		if done != nil {
			done(res)
		}
	}

	if spec.Runner == RunnerMiosa {
		s.runs.Add(1)
		go func() {
			defer s.runs.Done()
			finish(s.runCloud(runCtx, spec, lr))
		}()
		return nil
	}
	r := s.RunnerFor(spec.Runner)
	if ok, reason := r.Available(ctx, sc); !ok {
		finish(RunResult{RunID: spec.RunID, Outcome: OutcomeError, Runner: spec.Runner, Attempt: spec.Attempt, ErrCode: reason,
			Message: unavailableLine(spec.Runner, reason)})
		_ = s.failRun(bg, spec.RunID, reason, unavailableLine(spec.Runner, reason))
		return platform.Forbidden(reason, unavailableLine(spec.Runner, reason))
	}
	ref, err := s.startOn(runCtx, r, spec)
	if err != nil {
		e := platform.AsError(err)
		finish(RunResult{RunID: spec.RunID, Outcome: OutcomeError, Runner: spec.Runner, Attempt: spec.Attempt, ErrCode: e.Code, Message: e.Message})
		return err
	}
	lr.ref = ref
	s.runs.Add(1)
	go func() {
		defer s.runs.Done()
		finish(s.watchRun(runCtx, r, spec, ref, lr))
	}()
	return nil
}

// startOn records the runner on the run row, then starts it. A start error
// fails the row with the real message.
func (s *Service) startOn(ctx context.Context, r Runner, spec RunSpec) (string, error) {
	if err := s.setRunRunner(ctx, spec.RunID, r.Kind(), nil, spec.Attempt, spec.FallbackFrom); err != nil {
		return "", err
	}
	ref, err := r.Start(ctx, spec)
	if err != nil {
		e := platform.AsError(err)
		_ = s.failRun(ctx, spec.RunID, e.Code, e.Message)
		return "", err
	}
	if ref != "" && r.Kind() != RunnerNative {
		if err := s.setRunRunner(ctx, spec.RunID, r.Kind(), &ref, spec.Attempt, spec.FallbackFrom); err != nil {
			return ref, err
		}
	}
	return ref, nil
}

// watchRun follows a started run to its end and reports it.
func (s *Service) watchRun(ctx context.Context, r Runner, spec RunSpec, ref string, lr *runnerLive) RunResult {
	events := make(chan RunEvent, 16)
	go r.Watch(ctx, ref, events)
	obs := s.observer()
	res := RunResult{RunID: spec.RunID, Runner: r.Kind(), FallbackFrom: spec.FallbackFrom, Attempt: spec.Attempt}
	native := r.Kind() == RunnerNative
	for ev := range events {
		switch ev.Kind {
		case RunEvRunning:
			if !native {
				_ = s.markRunRunning(ctx, spec.RunID)
			}
		case RunEvExited:
			if lr != nil && lr.stopped() && ev.Outcome != OutcomeOK {
				ev.Outcome, ev.ErrCode, ev.Text = OutcomeCancelled, "", "Stopped."
			}
			res.Outcome, res.Message, res.ErrCode, res.Code = ev.Outcome, ev.Text, ev.ErrCode, ev.Code
			if !native { // the native runtime finishes its own row
				s.endRun(ctx, spec.RunID, ev)
			}
		}
		if r.Kind() == RunnerHarness {
			s.noteHarnessWait(ctx, spec, ev)
		}
		obs.RunnerEvent(ctx, spec, r.Kind(), ev)
	}
	if res.Outcome == "" { // the watch ended without an exit: the run was stopped from here
		res.Outcome, res.Message = OutcomeCancelled, "Stopped."
		if !native {
			s.endRun(ctx, spec.RunID, RunEvent{Kind: RunEvExited, Outcome: OutcomeCancelled, Text: res.Message})
		}
	}
	return res
}

// CancelRun stops a run on whatever runner it's on (§3.4 Stop, a plan's
// cancel). A native run is cancelled through M05's cancel.
func (s *Service) CancelRun(ctx context.Context, runID uuid.UUID) error {
	h := s.runnerHub()
	h.mu.RLock()
	lr := h.live[runID]
	h.mu.RUnlock()
	if lr == nil {
		return nil
	}
	lr.mu.Lock()
	lr.cancelled = true
	lr.mu.Unlock()
	r := s.RunnerFor(lr.runner)
	var err error
	if r != nil && lr.ref != "" {
		err = r.Cancel(ctx, lr.ref)
	}
	select {
	case <-lr.done:
	case <-time.After(5 * time.Second):
		lr.cancel()
	}
	return err
}

// ---- run rows ----

// setRunRunner records where the run works (fos_agent_runs, migration 336).
func (s *Service) setRunRunner(ctx context.Context, run uuid.UUID, runner string, ref *string, attempt int, fallbackFrom string) error {
	return s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_agent_runs SET runner = $2, runner_ref = coalesce($3, runner_ref), attempt = $4,
			fallback_from = nullif($5, '') WHERE id = $1`, run, runner, ref, attempt, fallbackFrom)
		return err
	})
}

// markRunRunning moves a queued run that a non-native runner started to
// running (the native runtime does its own).
func (s *Service) markRunRunning(ctx context.Context, run uuid.UUID) error {
	return s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_agent_runs SET status = 'running', started_at = coalesce(started_at, $2)
			WHERE id = $1 AND status IN ('queued', 'waiting_approval')`, run, s.now())
		return err
	})
}

// endRun finishes a non-native run's row and runs M05's after-run work
// (the task, the dispatch, touchAgentRun). No usage row and no cost: a
// harness runs on the owner's subscription, a cloud run is billed by MIOSA
// against the user's own harness account.
func (s *Service) endRun(ctx context.Context, run uuid.UUID, ev RunEvent) {
	ctx = context.WithoutCancel(ctx)
	status, ok := RunDone, true
	switch ev.Outcome {
	case OutcomeError:
		status, ok = RunFailed, false
	case OutcomeCancelled:
		status, ok = RunCancelled, false
	}
	end := runEnd{status: status, ok: &ok, summary: ev.Text}
	if ev.Outcome == OutcomeError {
		code, msg := ev.ErrCode, clip(ev.Text, 2000)
		if code == "" {
			code = "runner_error"
		}
		end.errCode, end.errMsg = &code, &msg
	}
	outer := ctx
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRun(ctx, tx, run)
		if err != nil {
			return err
		}
		if r.Status == RunDone || r.Status == RunFailed || r.Status == RunCancelled {
			return nil
		}
		r, err = finishRun(ctx, tx, run, s.now(), end)
		if err != nil {
			return err
		}
		if err := touchAgentRun(ctx, tx, r.AgentID, s.now(), ok); err != nil {
			return err
		}
		platform.AfterCommit(ctx, func() { s.afterRun(outer, r) })
		return nil
	})
}

// failRun fails a run before its runner started it.
func (s *Service) failRun(ctx context.Context, run uuid.UUID, code, msg string) error {
	s.endRun(ctx, run, RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: code, Text: msg})
	return nil
}

func unavailableLine(runner, reason string) string {
	switch {
	case runner == RunnerHarness && reason == ReasonOperatorOnly:
		return "Local harnesses run only in the FounderOS app on this Mac, in local operator mode."
	case runner == RunnerMiosa && reason == ReasonNotConfigured:
		return "Cloud runs need MIOSA set up in Connections."
	case reason == ReasonNotConfigured:
		return "This runner isn't set up yet."
	}
	return fmt.Sprintf("The %s runner isn't available right now.", runner)
}

// agentRunnerSettings is an agent's runner columns (migration 336).
type agentRunnerSettings struct {
	Runner         string
	HarnessPreset  string
	FallbackRunner string
}

func getAgentRunner(ctx context.Context, tx pgx.Tx, id uuid.UUID) (agentRunnerSettings, error) {
	var a agentRunnerSettings
	var preset *string
	err := tx.QueryRow(ctx, `SELECT runner, harness_preset, fallback_runner FROM fos_agents WHERE id = $1`, id).
		Scan(&a.Runner, &preset, &a.FallbackRunner)
	a.HarnessPreset = deref(preset)
	return a, err
}

// ---- the default observer ----

// activityObserver writes dispatch.updated as an activity row on the agents
// topic, published after its transaction commits. A's k7.go replaces it.
type activityObserver struct{ s *Service }

func (o activityObserver) RunnerUpdated(ctx context.Context, spec RunSpec, attempt int, runner, note string) {
	if spec.DispatchID == nil {
		return
	}
	data := map[string]any{"dispatch_id": *spec.DispatchID, "attempt": attempt, "runner": RunnerOnWire(runner), "note": note}
	_ = o.s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		_, err := o.s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "dispatch.updated",
			SubjectKind: "dispatch", SubjectID: spec.DispatchID.String(), Summary: clip(note, 500), Data: data,
			ActorKind: platform.ActorSystem, ActorID: "agents.runner"})
		return err
	})
}

func (o activityObserver) RunnerEvent(ctx context.Context, spec RunSpec, runner string, ev RunEvent) {
}
