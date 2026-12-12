package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Runner seam tests (2.2 A-20 to A-23): native matches M05's turn, the
// harness runner over a fake HarnessBridge, the MIOSA runner against the
// agent-run fake, the circuit breaker and the uptime line.

// ---- helpers ----

func (e *env) userScope(tn tenant) context.Context {
	return scope(tn.ws, tn.owner, platform.RoleOwner)
}

// runnerAgent makes an agent and sets its runner columns.
func (e *env) runnerAgent(tn tenant, name, runner, preset, fallback string) agents.Agent {
	e.t.Helper()
	a := e.agent(tn, name, "Worker", "Does the work.")
	var p *string
	if preset != "" {
		p = &preset
	}
	e.exec(`UPDATE fos_agents SET runner = $2, harness_preset = $3, fallback_runner = $4 WHERE id = $1`, a.ID, runner, p, fallback)
	return a
}

type runRow struct {
	Status, Runner          string
	Ref, FallbackFrom, Code *string
	Attempt                 int
	OK                      *bool
	Cost                    *float64
}

func (e *env) runRow(id uuid.UUID) runRow {
	e.t.Helper()
	var r runRow
	if err := e.pool.QueryRow(context.Background(), `SELECT status, runner, runner_ref, fallback_from, error_code, attempt, ok, cost_cents
		FROM fos_agent_runs WHERE id = $1`, id).Scan(&r.Status, &r.Runner, &r.Ref, &r.FallbackFrom, &r.Code, &r.Attempt, &r.OK, &r.Cost); err != nil {
		e.t.Fatalf("run %s: %v", id, err)
	}
	return r
}

// startRun prepares a run for agent a and starts it; the result arrives on
// the returned channel.
func (e *env) startRun(tn tenant, a agents.Agent, mod func(*agents.RunSpec)) (agents.RunSpec, chan agents.RunResult, error) {
	e.t.Helper()
	ctx := e.userScope(tn)
	did := uuid.New()
	spec, err := e.s.PrepareRun(ctx, agents.PrepareInput{AgentID: a.ID, Prompt: "Write the launch note.", DispatchID: nil})
	if err != nil {
		e.t.Fatalf("prepare: %v", err)
	}
	spec.DispatchID = &did
	if mod != nil {
		mod(&spec)
	}
	done := make(chan agents.RunResult, 1)
	err = e.s.StartRun(ctx, spec, func(r agents.RunResult) { done <- r })
	return spec, done, err
}

func waitResult(t *testing.T, ch chan agents.RunResult) agents.RunResult {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(15 * time.Second):
		t.Fatal("run never finished")
	}
	return agents.RunResult{}
}

// k7Sub collects the workspace's events of the given types.
type k7Sub struct {
	mu  sync.Mutex
	evs []platform.Event
	sub *platform.Subscription
}

func (e *env) subscribe(ws uuid.UUID) *k7Sub {
	k := &k7Sub{sub: e.d.Events.Subscribe(ws)}
	go func() {
		for ev := range k.sub.C {
			k.mu.Lock()
			k.evs = append(k.evs, ev)
			k.mu.Unlock()
		}
	}()
	e.t.Cleanup(k.sub.Close)
	return k
}

func (k *k7Sub) of(typ string) []map[string]any {
	k.mu.Lock()
	defer k.mu.Unlock()
	var out []map[string]any
	for _, ev := range k.evs {
		if ev.Type == typ {
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			out = append(out, m)
		}
	}
	return out
}

// ---- A-20: the seam, native ----

// TestNativeRunnerMatchesTurn: a run started through the native runner ends
// exactly as the same prompt does through M05's own path.
func TestNativeRunnerMatchesTurn(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("native-runner")
	a := e.agent(tn, "Ledger", "Bookkeeper", "Keeps the books.")

	r := e.do(http.MethodPost, api+"/agents/"+a.ID.String()+"/run", &tn.owner, tn.ws, map[string]any{"prompt": "Write the launch note."})
	want(t, r, http.StatusAccepted)
	var rr agents.RunReceipt
	r.json(t, &rr)
	m05 := e.waitRun(rr.RunID)

	ctx := e.userScope(tn)
	spec, err := e.s.PrepareRun(ctx, agents.PrepareInput{AgentID: a.ID, Trigger: agents.TriggerManual, Prompt: "Write the launch note."})
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	done := make(chan agents.RunResult, 1)
	if err := e.s.StartRun(ctx, spec, func(r agents.RunResult) { done <- r }); err != nil {
		t.Fatalf("start: %v", err)
	}
	res := waitResult(t, done)
	seam := e.waitRun(spec.RunID)

	var aSum, bSum string
	var aSteps, bSteps int
	var aModel, bModel *string
	_ = e.pool.QueryRow(context.Background(), `SELECT summary, steps, model FROM fos_agent_runs WHERE id = $1`, rr.RunID).Scan(&aSum, &aSteps, &aModel)
	_ = e.pool.QueryRow(context.Background(), `SELECT summary, steps, model FROM fos_agent_runs WHERE id = $1`, spec.RunID).Scan(&bSum, &bSteps, &bModel)
	if m05 != seam || aSum != bSum || aSteps != bSteps || val(aModel) != val(bModel) {
		t.Fatalf("native runner differs from M05's turn: %s/%q/%d/%v vs %s/%q/%d/%v", m05, aSum, aSteps, val(aModel), seam, bSum, bSteps, val(bModel))
	}
	if res.Outcome != agents.OutcomeOK || res.Runner != agents.RunnerNative {
		t.Fatalf("result %+v", res)
	}
	row := e.runRow(spec.RunID)
	if row.Runner != agents.RunnerNative || row.Attempt != 1 || row.FallbackFrom != nil {
		t.Fatalf("row %+v", row)
	}
	if got := agents.RanWhere(row.Runner, ""); got != "Ran on this Mac" {
		t.Fatalf("receipt line %q", got)
	}
}

func val[T any](p *T) T {
	var z T
	if p == nil {
		return z
	}
	return *p
}

// ---- A-21: the harness runner over a fake bridge ----

type fakeBridge struct {
	mu        sync.Mutex
	available bool
	reason    string
	launches  []agents.HarnessLaunch
	prompts   map[uuid.UUID][]string
	stops     []uuid.UUID
	sessions  map[uuid.UUID]agents.HarnessSession
	watchers  map[uuid.UUID][]chan agents.HarnessState
	last      uuid.UUID
}

func newFakeBridge() *fakeBridge {
	return &fakeBridge{available: true, prompts: map[uuid.UUID][]string{}, sessions: map[uuid.UUID]agents.HarnessSession{},
		watchers: map[uuid.UUID][]chan agents.HarnessState{}}
}

func (b *fakeBridge) Available(context.Context) (bool, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.available, b.reason
}

func (b *fakeBridge) Launch(_ context.Context, l agents.HarnessLaunch) (uuid.UUID, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if l.GuestText {
		return uuid.Nil, platform.Forbidden("guest", "T refuses a guest-rooted launch.")
	}
	b.launches = append(b.launches, l)
	id := uuid.New()
	b.sessions[id] = agents.HarnessSession{Harness: true, Status: "working"}
	b.last = id
	return id, nil
}

func (b *fakeBridge) Prompt(_ context.Context, s uuid.UUID, text string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.prompts[s] = append(b.prompts[s], text)
	return nil
}

func (b *fakeBridge) Watch(_ context.Context, s uuid.UUID) (<-chan agents.HarnessState, func(), error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	ch := make(chan agents.HarnessState, 8)
	b.watchers[s] = append(b.watchers[s], ch)
	return ch, func() {}, nil
}

func (b *fakeBridge) Stop(_ context.Context, s uuid.UUID) error {
	b.mu.Lock()
	b.stops = append(b.stops, s)
	b.mu.Unlock()
	code := 130
	b.emit(s, "exited", &code)
	return nil
}

func (b *fakeBridge) Session(_ context.Context, s uuid.UUID) (agents.HarnessSession, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	ses, ok := b.sessions[s]
	if !ok {
		return ses, platform.NotFound()
	}
	return ses, nil
}

func (b *fakeBridge) emit(s uuid.UUID, state string, code *int) {
	b.mu.Lock()
	ws := append([]chan agents.HarnessState(nil), b.watchers[s]...)
	b.mu.Unlock()
	for _, ch := range ws {
		ch <- agents.HarnessState{SessionID: s, State: state, Code: code}
	}
}

func (b *fakeBridge) lastLaunch() (agents.HarnessLaunch, uuid.UUID) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.launches) == 0 {
		return agents.HarnessLaunch{}, uuid.Nil
	}
	return b.launches[len(b.launches)-1], b.last
}

func (e *env) harnessEnv(name string) (tenant, *fakeBridge, agents.Agent, uuid.UUID) {
	tn := e.tenant(name)
	b := newFakeBridge()
	agents.UseHarness(e.d, b)
	preset := uuid.New()
	a := e.runnerAgent(tn, "Claude", agents.RunnerHarness, preset.String(), "native")
	return tn, b, a, preset
}

func harnessTarget(s *agents.RunSpec) {
	s.Target = agents.RunTarget{Kind: "terminal_local", Params: map[string]any{"term_workspace_id": uuid.New().String()}}
}

// TestHarnessRunnerLifecycle: a new terminal launches the preset with the
// task (T applies the prompt transport); started is running, exit 0
// finishes ok, any other code error with the code, a stop cancelled.
func TestHarnessRunnerLifecycle(t *testing.T) {
	e := newEnv(t)
	tn, b, a, preset := e.harnessEnv("harness-life")
	obs := &recordingObserver{}
	e.s.SetRunnerObserver(obs)

	spec, done, err := e.startRun(tn, a, harnessTarget)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	l, sid := b.lastLaunch()
	if l.PresetID != preset || l.Prompt != "Write the launch note." || l.RunID != spec.RunID {
		t.Fatalf("launch %+v", l)
	}
	e.waitFor("running", func() bool { return e.runRow(spec.RunID).Status == agents.RunRunning })
	if row := e.runRow(spec.RunID); row.Runner != agents.RunnerHarness || val(row.Ref) != sid.String() {
		t.Fatalf("row %+v", row)
	}
	b.emit(sid, "started", nil)
	zero := 0
	b.emit(sid, "exited", &zero)
	if res := waitResult(t, done); res.Outcome != agents.OutcomeOK {
		t.Fatalf("exit 0: %+v", res)
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunDone || !val(row.OK) {
		t.Fatalf("row after exit 0: %+v", row)
	}

	// A non-zero exit finishes error with the code.
	spec, done, _ = e.startRun(tn, a, harnessTarget)
	_, sid = b.lastLaunch()
	two := 2
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	b.emit(sid, "exited", &two)
	res := waitResult(t, done)
	if res.Outcome != agents.OutcomeError || val(res.Code) != 2 || res.ErrCode != "exit_2" {
		t.Fatalf("exit 2: %+v", res)
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunFailed || val(row.Code) != "exit_2" {
		t.Fatalf("row after exit 2: %+v", row)
	}

	// A stop finishes cancelled, whatever code the shell gave.
	spec, done, _ = e.startRun(tn, a, harnessTarget)
	_, sid = b.lastLaunch()
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	if err := e.s.CancelRun(e.userScope(tn), spec.RunID); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if res := waitResult(t, done); res.Outcome != agents.OutcomeCancelled {
		t.Fatalf("stop: %+v", res)
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunCancelled {
		t.Fatalf("row after stop: %+v", row)
	}
	if len(b.stops) != 1 {
		t.Fatalf("stops %v", b.stops)
	}
}

// TestHarnessExistingNeedsWaiting: an existing terminal takes the task with
// Prompt only when its harness sits quiet waiting for input; one that may
// be showing its own permission prompt never does (Q-A5).
func TestHarnessExistingNeedsWaiting(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-existing")
	waiting, asking, shell := uuid.New(), uuid.New(), uuid.New()
	b.sessions[waiting] = agents.HarnessSession{Harness: true, Status: "finished"}
	b.sessions[asking] = agents.HarnessSession{Harness: true, Status: "needs_attention"}
	b.sessions[shell] = agents.HarnessSession{Harness: false, Status: "finished"}
	existing := func(id uuid.UUID) func(*agents.RunSpec) {
		return func(s *agents.RunSpec) {
			s.Target = agents.RunTarget{Kind: "terminal_local", RefID: id.String(), Existing: true}
		}
	}
	for _, id := range []uuid.UUID{asking, shell} {
		_, done, err := e.startRun(tn, a, existing(id))
		if platform.AsError(err).Code != "kind_mismatch" {
			t.Fatalf("session %v: err %v", b.sessions[id], err)
		}
		<-done
		if len(b.prompts[id]) != 0 {
			t.Fatalf("prompted a session that wasn't waiting: %v", b.prompts[id])
		}
	}
	spec, _, err := e.startRun(tn, a, existing(waiting))
	if err != nil {
		t.Fatalf("waiting session: %v", err)
	}
	if got := b.prompts[waiting]; len(got) != 1 || got[0] != "Write the launch note." {
		t.Fatalf("prompts %v", got)
	}
	if len(b.launches) != 0 {
		t.Fatal("an existing terminal launched a new harness")
	}
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[waiting]) > 0 })
	zero := 0
	b.emit(waiting, "exited", &zero)
	e.waitFor("done", func() bool { return e.runRow(spec.RunID).Status == agents.RunDone })
}

// TestHarnessOperatorOnly: without a connected Electron (or a bridge at
// all, or in a demo workspace) the runner answers operator_only and starts
// nothing.
func TestHarnessOperatorOnly(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-operator")
	b.available, b.reason = false, agents.ReasonOperatorOnly
	ok, reason := e.s.RunnerAvailable(e.userScope(tn), agents.RunnerHarness)
	if ok || reason != agents.ReasonOperatorOnly {
		t.Fatalf("available %v %q", ok, reason)
	}
	spec, _, err := e.startRun(tn, a, harnessTarget)
	if platform.AsError(err).Code != agents.ReasonOperatorOnly {
		t.Fatalf("err %v", err)
	}
	if len(b.launches) != 0 {
		t.Fatal("launched without the bridge")
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunFailed || val(row.Code) != agents.ReasonOperatorOnly {
		t.Fatalf("row %+v", row)
	}
	// With no bridge wired, the real adapter's T bridge has no Electron.
	e2 := newEnv(t)
	tn2 := e2.tenant("harness-nobridge")
	if ok, reason := e2.s.RunnerAvailable(e2.userScope(tn2), agents.RunnerHarness); ok || reason != agents.ReasonOperatorOnly {
		t.Fatalf("real bridge without Electron: %v %q", ok, reason)
	}
	// A demo scope never runs a harness.
	demo := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: tn.ws, Actor: platform.ActorUser, UserID: tn.owner.ID, Role: platform.RoleOwner, Demo: true})
	b.available = true
	if ok, reason := e.s.RunnerAvailable(demo, agents.RunnerHarness); ok || reason != agents.ReasonOperatorOnly {
		t.Fatalf("demo: %v %q", ok, reason)
	}
}

type recordingObserver struct {
	mu      sync.Mutex
	updates []string
	events  []agents.RunEvent
}

func (o *recordingObserver) RunnerUpdated(_ context.Context, _ agents.RunSpec, attempt int, runner, note string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.updates = append(o.updates, agents.RunnerOnWire(runner)+": "+note)
}

func (o *recordingObserver) RunnerEvent(_ context.Context, _ agents.RunSpec, _ string, ev agents.RunEvent) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.events = append(o.events, ev)
}

func (o *recordingObserver) kinds() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	var out []string
	for _, ev := range o.events {
		out = append(out, ev.Kind)
	}
	return out
}

// TestHarnessWaitingIsNeedsYou: waiting for input reaches the observer as
// waiting (needs_you, "may be waiting"); the run stays running, and A never
// prompts the harness on its own.
func TestHarnessWaitingIsNeedsYou(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-waiting")
	obs := &recordingObserver{}
	e.s.SetRunnerObserver(obs)
	spec, done, _ := e.startRun(tn, a, harnessTarget)
	_, sid := b.lastLaunch()
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	b.emit(sid, "waiting", nil)
	e.waitFor("waiting", func() bool {
		for _, k := range obs.kinds() {
			if k == agents.RunEvWaiting {
				return true
			}
		}
		return false
	})
	if st := e.runRow(spec.RunID).Status; st != agents.RunRunning {
		t.Fatalf("status while waiting %q", st)
	}
	if len(b.prompts[sid]) != 0 {
		t.Fatal("A answered the harness itself")
	}
	b.emit(sid, "started", nil)
	zero := 0
	b.emit(sid, "exited", &zero)
	waitResult(t, done)
	got := obs.kinds()
	if len(got) < 4 || got[0] != agents.RunEvRunning || got[1] != agents.RunEvWaiting || got[2] != agents.RunEvRunning || got[len(got)-1] != agents.RunEvExited {
		t.Fatalf("events %v", got)
	}
}

// TestHarnessCostAbsent: a harness run writes no usage row and no cost.
func TestHarnessCostAbsent(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-cost")
	spec, done, _ := e.startRun(tn, a, harnessTarget)
	_, sid := b.lastLaunch()
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	zero := 0
	b.emit(sid, "exited", &zero)
	waitResult(t, done)
	if row := e.runRow(spec.RunID); row.Cost != nil {
		t.Fatalf("cost %v", *row.Cost)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE agent_id = $1`, a.ID); n != 0 {
		t.Fatalf("usage rows %d", n)
	}
}

// TestHarnessGuestRunRefused: a run carrying a guest's words never reaches
// T (S H7, S-H-11).
func TestHarnessGuestRunRefused(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-guest")
	spec, _, err := e.startRun(tn, a, func(s *agents.RunSpec) { harnessTarget(s); s.GuestText = true })
	if platform.AsError(err).Code != "guest" {
		t.Fatalf("err %v", err)
	}
	if len(b.launches) != 0 {
		t.Fatal("a guest's run reached the bridge")
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunFailed || val(row.Code) != "guest" {
		t.Fatalf("row %+v", row)
	}
}

// TestHarnessTaintedRunNeedsApproval: a run that read outside text starts a
// harness only once a person approved it, whatever grant applies (S H8,
// S-H-12).
func TestHarnessTaintedRunNeedsApproval(t *testing.T) {
	e := newEnv(t)
	tn, b, a, _ := e.harnessEnv("harness-taint")
	_, _, err := e.startRun(tn, a, func(s *agents.RunSpec) { harnessTarget(s); s.Tainted = true })
	if platform.AsError(err).Code != "confirm_required" {
		t.Fatalf("err %v", err)
	}
	if len(b.launches) != 0 {
		t.Fatal("a tainted run launched without approval")
	}
	_, done, err := e.startRun(tn, a, func(s *agents.RunSpec) { harnessTarget(s); s.Tainted, s.Approved = true, true })
	if err != nil {
		t.Fatalf("approved: %v", err)
	}
	if len(b.launches) != 1 {
		t.Fatalf("launches %d", len(b.launches))
	}
	_, sid := b.lastLaunch()
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	zero := 0
	b.emit(sid, "exited", &zero)
	waitResult(t, done)
}

// ---- A-22: the MIOSA runner against the agent-run fake ----

func fastCloud(t *testing.T) {
	old := []any{agents.MiosaRetryWaits, agents.MiosaStartTimeout, agents.MiosaStartPoll, agents.MiosaPoll, agents.NativePoll}
	agents.MiosaRetryWaits = []time.Duration{20 * time.Millisecond, 40 * time.Millisecond, 60 * time.Millisecond}
	agents.MiosaStartTimeout, agents.MiosaStartPoll, agents.MiosaPoll, agents.NativePoll = 300*time.Millisecond, 20*time.Millisecond, 20*time.Millisecond, 50*time.Millisecond
	t.Cleanup(func() {
		agents.MiosaRetryWaits = old[0].([]time.Duration)
		agents.MiosaStartTimeout, agents.MiosaStartPoll, agents.MiosaPoll, agents.NativePoll = old[1].(time.Duration), old[2].(time.Duration), old[3].(time.Duration), old[4].(time.Duration)
	})
}

func (e *env) cloudEnv(name, fallback string) (tenant, agents.Agent, *fakes.MiosaAgentRuns) {
	tn := e.tenant(name)
	a := e.runnerAgent(tn, "Scout", agents.RunnerMiosa, "", fallback)
	f := fakes.MiosaAgentRunsFake()
	f.Reset(tn.ws.String())
	return tn, a, f
}

func cloudTarget(s *agents.RunSpec) {
	s.Target = agents.RunTarget{Kind: "computer", RefID: "computer-fake-1"}
	s.Prompt = s.Task
}

func newCloudEnv(t *testing.T) *env {
	fastCloud(t)
	return newEnv(t, func(c *platform.Config) { c.Fakes["miosa"] = true })
}

type attemptRow struct {
	Attempt int
	Outcome string
	Code    *string
	At      time.Time
}

func (e *env) attempts(run uuid.UUID) []attemptRow {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT attempt, outcome, error_code, started_at FROM fos_runner_attempts
		WHERE run_id = $1 ORDER BY attempt`, run)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []attemptRow
	for rows.Next() {
		var a attemptRow
		var oc *string
		if err := rows.Scan(&a.Attempt, &oc, &a.Code, &a.At); err != nil {
			e.t.Fatal(err)
		}
		a.Outcome = val(oc)
		out = append(out, a)
	}
	return out
}

// TestMiosaRetrySchedule: a 503, a timeout and a 429 session_ceiling are
// retried on the 2, 8 and 30 s schedule (shrunk here), each attempt a row;
// the fourth attempt starts the run in the cloud.
func TestMiosaRetrySchedule(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-retry", "native")
	f.Script(tn.ws.String(),
		fakes.AgentRunAnswer{Status: 503, Code: "unavailable"},
		fakes.AgentRunAnswer{Hang: true},
		fakes.AgentRunAnswer{Status: 429, Code: "session_ceiling"},
	)
	t0 := time.Now()
	spec, done, err := e.startRun(tn, a, cloudTarget)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	res := waitResult(t, done)
	if res.Outcome != agents.OutcomeOK || res.Runner != agents.RunnerMiosa || res.Attempt != 4 {
		t.Fatalf("result %+v", res)
	}
	got := e.attempts(spec.RunID)
	wantOut := []string{"unavailable", "timeout", "rate_limited", "ok"}
	if len(got) != 4 {
		t.Fatalf("attempts %+v", got)
	}
	for i, w := range wantOut {
		if got[i].Attempt != i+1 || got[i].Outcome != w {
			t.Fatalf("attempt %d: %+v, want %s", i+1, got[i], w)
		}
	}
	// The waits: at least 20, 40 and 60 ms between the attempts (plus the
	// 300 ms start timeout of the hanging one).
	if el := time.Since(t0); el < 400*time.Millisecond {
		t.Fatalf("finished in %v: the schedule wasn't waited", el)
	}
	if gap := got[1].At.Sub(got[0].At); gap < 20*time.Millisecond {
		t.Fatalf("first wait %v", gap)
	}
	if gap := got[3].At.Sub(got[2].At); gap < 60*time.Millisecond {
		t.Fatalf("third wait %v", gap)
	}
	row := e.runRow(spec.RunID)
	if row.Runner != agents.RunnerMiosa || row.Attempt != 4 || row.Status != agents.RunDone || row.Ref == nil || row.FallbackFrom != nil {
		t.Fatalf("row %+v", row)
	}
	if agents.RanWhere(row.Runner, "") != "Ran in the cloud" {
		t.Fatal("receipt line")
	}
	if f.Creates(tn.ws.String()) != 4 {
		t.Fatalf("creates %d", f.Creates(tn.ws.String()))
	}
}

// TestMiosaNoRetryOn4xx: any other 4xx (including a plain 429) is one
// attempt, then the fallback.
func TestMiosaNoRetryOn4xx(t *testing.T) {
	for _, ans := range []fakes.AgentRunAnswer{{Status: 400, Code: "invalid"}, {Status: 404, Code: "not_found"}, {Status: 429, Code: "rate_limited"}} {
		e := newCloudEnv(t)
		tn, a, f := e.cloudEnv("miosa-4xx", "none")
		f.Script(tn.ws.String(), ans)
		spec, done, _ := e.startRun(tn, a, cloudTarget)
		res := waitResult(t, done)
		if res.Outcome != agents.OutcomeError || f.Creates(tn.ws.String()) != 1 {
			t.Fatalf("%d: result %+v, creates %d", ans.Status, res, f.Creates(tn.ws.String()))
		}
		if got := e.attempts(spec.RunID); len(got) != 1 {
			t.Fatalf("%d: attempts %+v", ans.Status, got)
		}
	}
}

// TestMiosaStartTimeout: a run that never reaches running in 30 s (300 ms
// here) is a timeout attempt, and the fake's run is cancelled.
func TestMiosaStartTimeout(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-timeout", "none")
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Hang: true}, fakes.AgentRunAnswer{Hang: true}, fakes.AgentRunAnswer{Hang: true}, fakes.AgentRunAnswer{Hang: true})
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	res := waitResult(t, done)
	if res.Outcome != agents.OutcomeError {
		t.Fatalf("result %+v", res)
	}
	got := e.attempts(spec.RunID)
	if len(got) != 4 {
		t.Fatalf("attempts %+v", got)
	}
	for _, g := range got {
		if g.Outcome != "timeout" {
			t.Fatalf("attempt %+v", g)
		}
	}
	cancels := 0
	for _, r := range f.Requests() {
		if len(r) > 7 && r[len(r)-7:] == "/cancel" && contains(r, tn.ws.String()) {
			cancels++
		}
	}
	if cancels != 4 {
		t.Fatalf("cancels %d: %v", cancels, f.Requests())
	}
}

// TestMiosaFallbackNative: when the attempts run out the step falls back to
// the native worker; the row records fallback_from = miosa and the receipt
// says the cloud was unavailable.
func TestMiosaFallbackNative(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-fallback", "native")
	for i := 0; i < 4; i++ {
		f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 502})
	}
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	res := waitResult(t, done)
	if res.Outcome != agents.OutcomeOK || res.Runner != agents.RunnerNative || res.FallbackFrom != agents.RunnerMiosa {
		t.Fatalf("result %+v", res)
	}
	row := e.runRow(spec.RunID)
	if row.Runner != agents.RunnerNative || val(row.FallbackFrom) != agents.RunnerMiosa || row.Status != agents.RunDone {
		t.Fatalf("row %+v", row)
	}
	if got := agents.RanWhere(row.Runner, val(row.FallbackFrom)); got != "Cloud was unavailable, so this ran on this Mac" {
		t.Fatalf("receipt line %q", got)
	}
}

// TestMiosaNoFallbackErrors: with fallback none the run fails with MIOSA's
// real message.
func TestMiosaNoFallbackErrors(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-nofallback", "none")
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 422, Code: "OWN_CREDENTIALS_REQUIRED", Message: "Connect your Claude account first."})
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	res := waitResult(t, done)
	if res.Outcome != agents.OutcomeError || res.ErrCode != agents.ReasonNotConfigured {
		t.Fatalf("result %+v", res)
	}
	var msg *string
	_ = e.pool.QueryRow(context.Background(), `SELECT error_message FROM fos_agent_runs WHERE id = $1`, spec.RunID).Scan(&msg)
	if m := val(msg); m == "" || !contains(m, "Connect your Claude account first.") {
		t.Fatalf("message %q", m)
	}
	if row := e.runRow(spec.RunID); row.Status != agents.RunFailed || row.Runner != agents.RunnerMiosa {
		t.Fatalf("row %+v", row)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// TestMiosaRetryEmitsDispatchUpdated: each retry and the fallback go out as
// dispatch.updated with the attempt, the runner and the plain reason.
func TestMiosaRetryEmitsDispatchUpdated(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-updated", "native")
	sub := e.subscribe(tn.ws)
	for i := 0; i < 4; i++ {
		f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 500})
	}
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	var ups []map[string]any
	e.waitFor("dispatch.updated", func() bool { ups = sub.of("dispatch.updated"); return len(ups) == 4 })
	notes := []string{"Retrying in the cloud (1 of 3)", "Retrying in the cloud (2 of 3)", "Retrying in the cloud (3 of 3)"}
	for i, n := range notes {
		if ups[i]["note"] != n || ups[i]["runner"] != "cloud" || int(ups[i]["attempt"].(float64)) != i+2 ||
			ups[i]["dispatch_id"] != spec.DispatchID.String() {
			t.Fatalf("update %d: %v", i, ups[i])
		}
	}
	if fb := ups[3]; fb["runner"] != "native" || !contains(fb["note"].(string), "fallback_from: miosa") {
		t.Fatalf("fallback update %v", fb)
	}
}

// TestK7RunnerMiosaIsCloud: on the wire the miosa runner is cloud; in the
// database it stays miosa.
func TestK7RunnerMiosaIsCloud(t *testing.T) {
	if agents.RunnerOnWire(agents.RunnerMiosa) != "cloud" || agents.RunnerOnWire(agents.RunnerNative) != "native" ||
		agents.RunnerOnWire(agents.RunnerHarness) != "harness" {
		t.Fatal("wire names")
	}
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("miosa-wire", "native")
	sub := e.subscribe(tn.ws)
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 503})
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	e.waitFor("update", func() bool { return len(sub.of("dispatch.updated")) >= 1 })
	if u := sub.of("dispatch.updated")[0]; u["runner"] != "cloud" {
		t.Fatalf("wire runner %v", u["runner"])
	}
	if row := e.runRow(spec.RunID); row.Runner != "miosa" {
		t.Fatalf("db runner %q", row.Runner)
	}
}

// TestMiosaLiveAgentRun runs one real cloud run (FOS_LIVE_SPEND_OK=1 and a
// MIOSA key, plus FOS_LIVE_MIOSA_TARGET naming a running computer).
func TestMiosaLiveAgentRun(t *testing.T) {
	if os.Getenv("FOS_LIVE_SPEND_OK") != "1" || os.Getenv("FOS_MIOSA_API_KEY") == "" || os.Getenv("FOS_LIVE_MIOSA_TARGET") == "" {
		t.Skip("live: needs FOS_LIVE_SPEND_OK=1, FOS_MIOSA_API_KEY and FOS_LIVE_MIOSA_TARGET (a running computer)")
	}
	fastCloud(t)
	agents.MiosaStartTimeout, agents.MiosaPoll = 30*time.Second, 2*time.Second
	e := newEnv(t, func(c *platform.Config) { c.MIOSA.APIKey = os.Getenv("FOS_MIOSA_API_KEY") })
	tn := e.tenant("miosa-live")
	a := e.runnerAgent(tn, "Scout", agents.RunnerMiosa, "", "none")
	_, done, err := e.startRun(tn, a, func(s *agents.RunSpec) {
		s.Target = agents.RunTarget{Kind: "computer", RefID: os.Getenv("FOS_LIVE_MIOSA_TARGET")}
		s.Task = "Print the date and exit."
	})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	res := waitResult(t, done)
	t.Logf("live MIOSA agent run: %+v", res)
}

// ---- A-23: the circuit breaker and the uptime line ----

// TestCircuitOpens3of5: 3 failed attempts of the last 5 within 10 minutes
// open the circuit for 5 minutes; a new cloud step then goes straight to
// its fallback without calling MIOSA, and the bar says why.
func TestCircuitOpens3of5(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("circuit-open", "native")
	ctx := e.userScope(tn)
	// Two good runs, then a step whose 3 failures make 3 of the last 5.
	for i := 0; i < 2; i++ {
		_, done, _ := e.startRun(tn, a, cloudTarget)
		if r := waitResult(t, done); r.Outcome != agents.OutcomeOK {
			t.Fatalf("good run %+v", r)
		}
	}
	if st, _ := e.s.CircuitState(ctx); st != "closed" {
		t.Fatalf("circuit %s", st)
	}
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503})
	_, done, _ := e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	st, until := e.s.CircuitState(ctx)
	if st != "open" || until == nil || until.Sub(time.Now()) > 5*time.Minute+time.Second || until.Sub(time.Now()) < 4*time.Minute {
		t.Fatalf("circuit %s until %v", st, until)
	}
	if e.s.CircuitLine(ctx) != "Cloud runs paused: 3 of the last 5 failed" {
		t.Fatalf("line %q", e.s.CircuitLine(ctx))
	}
	before := f.Creates(tn.ws.String())
	spec, done, _ := e.startRun(tn, a, cloudTarget)
	res := waitResult(t, done)
	if f.Creates(tn.ws.String()) != before {
		t.Fatal("an open circuit still called MIOSA")
	}
	if res.Runner != agents.RunnerNative || res.FallbackFrom != agents.RunnerMiosa {
		t.Fatalf("result %+v", res)
	}
	if got := e.attempts(spec.RunID); len(got) != 0 {
		t.Fatalf("attempts while open %+v", got)
	}
}

// TestCircuitTrialAfter5m: after 5 minutes one trial run goes through; a
// second step meanwhile still falls back; the trial's success closes it.
func TestCircuitTrialAfter5m(t *testing.T) {
	e := newCloudEnv(t)
	tn, a, f := e.cloudEnv("circuit-trial", "native")
	ctx := e.userScope(tn)
	clock := time.Now()
	var cmu sync.Mutex
	e.d.Now = func() time.Time { cmu.Lock(); defer cmu.Unlock(); return clock }
	advance := func(d time.Duration) { cmu.Lock(); clock = clock.Add(d); cmu.Unlock() }
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503})
	_, done, _ := e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	if st, _ := e.s.CircuitState(ctx); st != "open" {
		t.Fatalf("circuit %s", st)
	}
	advance(4 * time.Minute)
	before := f.Creates(tn.ws.String())
	_, done, _ = e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	if f.Creates(tn.ws.String()) != before {
		t.Fatal("tried the cloud before 5 minutes")
	}
	advance(90 * time.Second)
	// The trial: hold it in the cloud (a few running polls) while a second
	// step asks; the second falls back.
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Queued: 10})
	_, trial, _ := e.startRun(tn, a, cloudTarget)
	e.waitFor("trial created", func() bool { return f.Creates(tn.ws.String()) == before+1 })
	spec2, second, _ := e.startRun(tn, a, cloudTarget)
	if r := waitResult(t, second); r.Runner != agents.RunnerNative || r.FallbackFrom != agents.RunnerMiosa {
		t.Fatalf("second step during the trial %+v", r)
	}
	if got := e.attempts(spec2.RunID); len(got) != 0 {
		t.Fatalf("second step attempted %+v", got)
	}
	if r := waitResult(t, trial); r.Runner != agents.RunnerMiosa || r.Outcome != agents.OutcomeOK {
		t.Fatalf("trial %+v", r)
	}
	if st, _ := e.s.CircuitState(ctx); st != "closed" {
		t.Fatalf("after the trial %s", st)
	}
	// A failed trial opens it for another 5 minutes.
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503}, fakes.AgentRunAnswer{Status: 503})
	_, done, _ = e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	advance(5*time.Minute + time.Second)
	f.Script(tn.ws.String(), fakes.AgentRunAnswer{Status: 400})
	_, done, _ = e.startRun(tn, a, cloudTarget)
	waitResult(t, done)
	if st, until := e.s.CircuitState(ctx); st != "open" || until == nil {
		t.Fatalf("after a failed trial %s", st)
	}
}

// TestRunnerHealthRates: the ok rate over 24 h, 7 d and 90 d from the
// attempt rows.
func TestRunnerHealthRates(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("health-rates")
	a := e.agent(tn, "Scout", "Worker", "Looks.")
	now := time.Now()
	seedAttempts(e, tn, a, []attemptSeed{{now.Add(-time.Hour), 9, 1}, {now.Add(-3 * 24 * time.Hour), 8, 2}, {now.Add(-30 * 24 * time.Hour), 10, 10}})
	r := e.do(http.MethodGet, api+"/agents/runners/health", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var h agents.RunnersHealth
	r.json(t, &h)
	check := func(name string, got agents.OkRate, ok, total int, rate float64) {
		if got.OK != ok || got.Total != total || got.Rate == nil || *got.Rate < rate-0.001 || *got.Rate > rate+0.001 {
			t.Fatalf("%s: %+v, want %d/%d", name, got, ok, total)
		}
	}
	check("24h", h.Miosa.OK24h, 9, 10, 0.9)
	check("7d", h.Miosa.OK7d, 17, 20, 0.85)
	check("90d", h.Miosa.OK90d, 27, 40, 0.675)
	if h.Miosa.Circuit != "closed" || h.Native.ModelState != "configured" || h.Harness.Available || val(h.Harness.Reason) != agents.ReasonOperatorOnly {
		t.Fatalf("health %+v", h)
	}
}

// TestRunnerHealthNullUnder10: under 10 attempts the rate is absent.
func TestRunnerHealthNullUnder10(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("health-null")
	a := e.agent(tn, "Scout", "Worker", "Looks.")
	seedAttempts(e, tn, a, []attemptSeed{{time.Now().Add(-time.Hour), 8, 1}})
	r := e.do(http.MethodGet, api+"/agents/runners/health", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var raw map[string]map[string]any
	r.json(t, &raw)
	for _, k := range []string{"ok_24h", "ok_7d", "ok_90d"} {
		w := raw["miosa"][k].(map[string]any)
		if v, present := w["rate"]; !present || v != nil || w["total"].(float64) != 9 {
			t.Fatalf("%s: %v", k, w)
		}
	}
}

type attemptSeed struct {
	at       time.Time
	ok, fail int
}

func seedAttempts(e *env, tn tenant, a agents.Agent, seeds []attemptSeed) {
	e.t.Helper()
	for _, s := range seeds {
		for i := 0; i < s.ok+s.fail; i++ {
			outcome := "ok"
			if i >= s.ok {
				outcome = "error"
			}
			var run uuid.UUID
			if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status, runner)
				VALUES ($1, $2, 'dispatch', 'done', 'miosa') RETURNING id`, tn.ws, a.ID).Scan(&run); err != nil {
				e.t.Fatal(err)
			}
			e.exec(`INSERT INTO fos_runner_attempts (workspace_id, run_id, runner, attempt, started_at, finished_at, outcome)
				VALUES ($1, $2, 'miosa', 1, $3, $3, $4)`, tn.ws, run, s.at, outcome)
		}
	}
}

// ---- A-26: an agent's runner fields ----

// TestAgentRunnerFields: Hire agent's Runner and Fallback round-trip on the
// agent shapes; a This Mac agent needs a preset, and the fields validate.
func TestAgentRunnerFields(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("runner-fields")
	a := e.agent(tn, "Plain", "Worker", "Works.")
	if a.Runner != agents.RunnerNative || a.FallbackRunner != agents.RunnerNative || a.HarnessPreset != nil {
		t.Fatalf("defaults %q %q %v", a.Runner, a.FallbackRunner, a.HarnessPreset)
	}
	preset := uuid.NewString()
	r := e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "Claude", "runner": "harness", "harness_preset": preset})
	want(t, r, http.StatusCreated)
	var h agents.Agent
	r.json(t, &h)
	if h.Runner != agents.RunnerHarness || val(h.HarnessPreset) != preset {
		t.Fatalf("harness agent %+v", h)
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "NoPreset", "runner": "harness"}), http.StatusBadRequest, "harness_preset_required")
	wantErr(t, e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "Bad", "runner": "cloud"}), http.StatusBadRequest, "invalid_runner")
	wantErr(t, e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "BadFb", "runner": "miosa", "fallback_runner": "miosa"}), http.StatusBadRequest, "invalid_fallback_runner")
	// Edit: to Cloud with no fallback; the preset goes with the harness.
	r = e.do(http.MethodPatch, api+"/agents/"+h.ID.String(), &tn.manager, tn.ws, map[string]any{"runner": "miosa", "fallback_runner": "none"})
	want(t, r, http.StatusOK)
	r.json(t, &h)
	if h.Runner != agents.RunnerMiosa || h.FallbackRunner != agents.FallbackNone || h.HarnessPreset != nil {
		t.Fatalf("edited %+v", h)
	}
	// The roster row carries the runner.
	r = e.do(http.MethodGet, api+"/agents", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items []agents.AgentSummary `json:"items"`
	}
	r.json(t, &list)
	found := false
	for _, it := range list.Items {
		if it.ID == h.ID {
			found = it.Runner == agents.RunnerMiosa
		}
	}
	if !found {
		t.Fatal("the roster row has no runner")
	}
	// Runs and costs read the runner: a harness run costs nothing, never $0.00.
	e.exec(`INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status, runner, cost_cents, started_at, finished_at)
		VALUES ($1, $2, 'dispatch', 'done', 'native', 12.5, now() - interval '3 seconds', now()),
		       ($1, $2, 'dispatch', 'done', 'harness', NULL, now() - interval '9 seconds', now()),
		       ($1, $2, 'dispatch', 'done', 'native', NULL, now(), now())`, tn.ws, a.ID)
	r = e.do(http.MethodGet, api+"/agents/runs?runner=harness", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var runs agents.RunList
	r.json(t, &runs)
	if len(runs.Items) != 1 || runs.Items[0].Runner != agents.RunnerHarness || runs.Items[0].CostCents != nil || val(runs.Items[0].DurationMs) < 8000 {
		t.Fatalf("runs %+v", runs.Items)
	}
	r = e.do(http.MethodGet, api+"/agents/costs?window=7d", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var costs agents.Costs
	r.json(t, &costs)
	byRunner := map[string]agents.CostRow{}
	for _, c := range costs.Items {
		if c.AgentID == a.ID {
			byRunner[c.Runner] = c
		}
	}
	if n := byRunner["native"]; n.Runs != 2 || val(n.CostCents) != 12.5 || n.Unpriced != 1 {
		t.Fatalf("native cost %+v", n)
	}
	if h := byRunner["harness"]; h.Runs != 1 || h.CostCents != nil || h.Unpriced != 0 {
		t.Fatalf("harness cost %+v", h)
	}
	wantErr(t, e.do(http.MethodGet, api+"/agents/costs?window=1y", &tn.member, tn.ws, nil), http.StatusBadRequest, "invalid_window")
}

// ---- A-28: Needs you ----

// TestNeedsYouUnion: approvals agents asked for, Build plans, harness waits
// and the review count, in that order.
func TestNeedsYouUnion(t *testing.T) {
	e := newEnv(t)
	tn, b, ha, _ := e.harnessEnv("needs-you-union")
	a := e.agent(tn, "Sender", "Worker", "Sends.")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_send"})
	th := e.direct(tn, tn.owner, a.ID, "")
	_, ap := e.pendingApprovalBy(tn, tn.owner, th.ID, "agents_test_send", "hi")
	// A harness run that may be waiting.
	spec, done, _ := e.startRun(tn, ha, harnessTarget)
	_, sid := b.lastLaunch()
	e.waitFor("watching", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.watchers[sid]) > 0 })
	b.emit(sid, "waiting", nil)
	// A pending deliverable.
	e.exec(`WITH r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) VALUES ($1, $2, 'task', 'done') RETURNING id)
		INSERT INTO fos_deliverables (workspace_id, run_id, agent_id, title, summary) SELECT $1, id, $2, 'Report', 'Done' FROM r`, tn.ws, a.ID)

	var got agents.NeedsYou
	e.waitFor("rows", func() bool {
		r := e.do(http.MethodGet, api+"/agents/needs-you", &tn.owner, tn.ws, nil)
		want(t, r, http.StatusOK)
		r.json(t, &got)
		return len(got.Items) == 3
	})
	kinds := []string{got.Items[0].Kind, got.Items[1].Kind, got.Items[2].Kind}
	if kinds[0] != "approval" || kinds[1] != "harness_wait" || kinds[2] != "review" {
		t.Fatalf("kinds %v", kinds)
	}
	if got.Items[0].ID != ap.String() || val(got.Items[0].AgentID) != a.ID || !got.Items[0].CanDecide {
		t.Fatalf("approval row %+v", got.Items[0])
	}
	if got.Items[1].ID != spec.RunID.String() || got.Items[1].Summary != "Claude may be waiting in its terminal" {
		t.Fatalf("harness row %+v", got.Items[1])
	}
	if got.Items[2].Count != 1 || got.Items[2].Summary != "1 deliverable waiting for review" {
		t.Fatalf("review row %+v", got.Items[2])
	}
	// The harness goes back to work: its row leaves.
	b.emit(sid, "started", nil)
	e.waitFor("harness row gone", func() bool {
		r := e.do(http.MethodGet, api+"/agents/needs-you", &tn.owner, tn.ws, nil)
		r.json(t, &got)
		return len(got.Items) == 2
	})
	zero := 0
	b.emit(sid, "exited", &zero)
	waitResult(t, done)
}

// TestNeedsYouCanDecide: a viewer below the needed role sees the row
// read-only (can_decide false).
func TestNeedsYouCanDecide(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("needs-you-role")
	a := e.agent(tn, "Sender", "Worker", "Sends.")
	// A send-class approval the agent asked for, on no thread (every member sees it).
	req, err := e.d.Approvals.Request(platform.AgentScope(scope(tn.ws, tn.manager, platform.RoleManager), a.ID.String()), platform.ApprovalRequest{
		Kind: agents.DefaultApprovalKind(platform.ClassSend), Summary: "Sender wants to send the update", Payload: map[string]any{"tool": "agents_test_send"},
	})
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	ap := req.ID
	row := func(u fostest.User) agents.NeedsYouItem {
		r := e.do(http.MethodGet, api+"/agents/needs-you", &u, tn.ws, nil)
		want(t, r, http.StatusOK)
		var got agents.NeedsYou
		r.json(t, &got)
		for _, it := range got.Items {
			if it.ID == ap.String() {
				return it
			}
		}
		t.Fatalf("%s doesn't see the approval: %+v", u.ID, got.Items)
		return agents.NeedsYouItem{}
	}
	if it := row(tn.member); it.CanDecide || it.MinRole != "manager" {
		t.Fatalf("member row %+v", it)
	}
	if it := row(tn.manager); !it.CanDecide {
		t.Fatalf("manager row %+v", it)
	}
}
