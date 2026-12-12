package agents

import (
	"context"
	"fmt"
	"strconv"
	"sync"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The harness runner (A §3.8, D45, A-21): a local harness session (Claude
// Code, Codex and the rest) that T launches on the owner's Mac, treated as
// an agent run the Conductor can dispatch to and watch.
//
//   - T launches and resumes harnesses; A only calls T's HarnessBridge
//     (built by T-54 over Electron main's loopback socket, CR68). Without a
//     connected Electron, Available answers operator_only.
//   - A new terminal_local: T launches the agent's preset with the task
//     through the preset's prompt transport (argument or stdin, T's job).
//     An existing one: its session must be a harness session waiting for
//     input, and A sends the task with Prompt.
//   - States: started is working; waiting for input is needs_you ("may be
//     waiting": T's detector can guess wrong, risk 2); exit 0 finishes ok,
//     any other code finishes error with the code; a stop finishes
//     cancelled.
//   - A never answers a harness's own permission prompt (Q-A5). A session
//     that may be showing one (T's needs_attention: a bell or a notify after
//     the last focus) never takes a Prompt; the person answers it in the
//     terminal.
//   - No cost: a harness runs on the owner's own subscription, so it writes
//     no usage row and its cost is absent ("On your own subscription").
//   - S's two checks (S H7, H8): a run carrying a guest's words is refused
//     (guest), and a tainted run needs a decided approval whatever grant
//     applies. T refuses a guest-rooted launch at its own boundary too
//     (T-35).

// HarnessLaunch is a launch through T's bridge.
type HarnessLaunch struct {
	TermWorkspaceID uuid.UUID
	PresetID        uuid.UUID
	Prompt          string
	RunID           uuid.UUID // the dispatch run that asked (T's Initiator)
	GuestText       bool
}

// HarnessState is one session state change from T's bridge.
type HarnessState struct {
	SessionID uuid.UUID
	State     string // started | waiting | exited
	Code      *int
}

// HarnessSession is what T knows about a session (fos_term_sessions).
type HarnessSession struct {
	Harness bool   // the session runs a preset (a harness), not a plain shell
	Status  string // T-36: idle, working, needs_attention, finished, exited
	Code    *int
}

// HarnessBridge is T's bridge as A uses it (A §3.8; T's terminals.Bridge
// implements Launch, Prompt, Watch and Stop; package founderos wires an
// adapter in at boot, so agents never imports terminals).
type HarnessBridge interface {
	Available(ctx context.Context) (bool, string)
	Launch(ctx context.Context, l HarnessLaunch) (uuid.UUID, error)
	Prompt(ctx context.Context, session uuid.UUID, text string) error
	Watch(ctx context.Context, session uuid.UUID) (<-chan HarnessState, func(), error)
	Stop(ctx context.Context, session uuid.UUID) error
	// Session reads a session's row (404 when it isn't in the workspace).
	Session(ctx context.Context, session uuid.UUID) (HarnessSession, error)
}

type harnessKey struct{}

var harnessMu sync.Mutex

// UseHarness wires T's bridge in (package founderos calls it at boot).
func UseHarness(d *platform.Deps, b HarnessBridge) {
	harnessMu.Lock()
	defer harnessMu.Unlock()
	d.Provide(harnessKey{}, b)
}

func harnessOf(d *platform.Deps) HarnessBridge {
	harnessMu.Lock()
	defer harnessMu.Unlock()
	if v, ok := d.Lookup(harnessKey{}); ok {
		b, _ := v.(HarnessBridge)
		return b
	}
	return nil
}

// Harness refusals.
var (
	ErrHarnessGuest = platform.Forbidden("guest", "A request that carries a guest's words never starts anything on this Mac.")
	ErrHarnessBusy  = platform.Conflict("kind_mismatch",
		"That terminal isn't waiting for input, so it can't take a task. Use a new terminal, or answer it there first.")
)

type harnessRunner struct{ s *Service }

func (r *harnessRunner) Kind() string { return RunnerHarness }

// Available is T's answer: operator_only without a connected Electron, in
// a demo workspace, or with no bridge wired at all.
func (r *harnessRunner) Available(ctx context.Context, sc platform.Scope) (bool, string) {
	b := harnessOf(r.s.d)
	if b == nil || sc.Demo {
		return false, ReasonOperatorOnly
	}
	ok, reason := b.Available(platform.WithScope(ctx, sc))
	if !ok && reason == "" {
		reason = ReasonOperatorOnly
	}
	return ok, reason
}

// Start launches the agent's preset in a new terminal, or prompts an
// existing harness session that is waiting for input.
func (r *harnessRunner) Start(ctx context.Context, spec RunSpec) (string, error) {
	if spec.GuestText {
		return "", ErrHarnessGuest
	}
	if spec.Tainted && !spec.Approved {
		return "", platform.ConfirmRequired("This run has read outside text, so starting a harness on this Mac needs your approval first.")
	}
	b := harnessOf(r.s.d)
	if b == nil {
		return "", platform.Forbidden(ReasonOperatorOnly, unavailableLine(RunnerHarness, ReasonOperatorOnly))
	}
	if spec.Target.Existing {
		sid, err := uuid.Parse(spec.Target.RefID)
		if err != nil {
			return "", platform.NotFound()
		}
		ses, err := b.Session(ctx, sid)
		if err != nil {
			return "", err
		}
		// Only a harness that finished its turn and sits quiet takes a task.
		// needs_attention may be the harness's own permission prompt, which
		// A never answers (Q-A5).
		if !ses.Harness || ses.Status != "finished" {
			return "", ErrHarnessBusy
		}
		if err := b.Prompt(ctx, sid, spec.Task); err != nil {
			return "", err
		}
		return sid.String(), nil
	}
	preset, err := uuid.Parse(spec.HarnessPreset)
	if err != nil {
		return "", platform.BadRequest("no_harness_preset", "This agent has no harness preset. Pick one in Hire agent, under This Mac.")
	}
	tw, err := uuid.Parse(fmt.Sprint(spec.Target.Params["term_workspace_id"]))
	if err != nil {
		return "", platform.BadRequest("no_term_workspace", "Say which terminal workspace the harness opens in.")
	}
	sid, err := b.Launch(ctx, HarnessLaunch{TermWorkspaceID: tw, PresetID: preset, Prompt: spec.Task, RunID: spec.RunID, GuestText: spec.GuestText})
	if err != nil {
		return "", err
	}
	return sid.String(), nil
}

// Watch maps T's states (§3.8). It reads the session row once after
// subscribing, so a state that changed before the subscription isn't lost.
func (r *harnessRunner) Watch(ctx context.Context, ref string, out chan<- RunEvent) {
	defer close(out)
	b := harnessOf(r.s.d)
	sid, err := uuid.Parse(ref)
	if b == nil || err != nil {
		out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: ReasonOperatorOnly, Text: unavailableLine(RunnerHarness, ReasonOperatorOnly)}
		return
	}
	ch, stop, err := b.Watch(ctx, sid)
	if err != nil {
		e := platform.AsError(err)
		out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: e.Code, Text: e.Message}
		return
	}
	defer stop()
	out <- RunEvent{Kind: RunEvRunning}
	if ses, err := b.Session(ctx, sid); err == nil && ses.Status == "exited" {
		out <- harnessExit(ses.Code)
		return
	}
	last := RunEvRunning
	for {
		select {
		case <-ctx.Done():
			return
		case st, ok := <-ch:
			if !ok {
				out <- RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: ReasonOperatorOnly,
					Text: "The FounderOS app on this Mac disconnected, so this run can't be followed."}
				return
			}
			switch st.State {
			case "started":
				if last != RunEvRunning {
					last = RunEvRunning
					out <- RunEvent{Kind: RunEvRunning}
				}
			case "waiting":
				if last != RunEvWaiting {
					last = RunEvWaiting
					out <- RunEvent{Kind: RunEvWaiting, Text: "May be waiting for you in its terminal."}
				}
			case "exited":
				out <- harnessExit(st.Code)
				return
			}
		}
	}
}

func harnessExit(code *int) RunEvent {
	if code != nil && *code == 0 {
		return RunEvent{Kind: RunEvExited, Outcome: OutcomeOK, Code: code, Text: "The harness finished (exit 0)."}
	}
	if code == nil {
		return RunEvent{Kind: RunEvExited, Outcome: OutcomeError, ErrCode: "exit_unknown", Text: "The harness ended without an exit code."}
	}
	return RunEvent{Kind: RunEvExited, Outcome: OutcomeError, Code: code, ErrCode: "exit_" + strconv.Itoa(*code),
		Text: fmt.Sprintf("The harness exited with code %d.", *code)}
}

// Cancel stops the session through T (a stop finishes cancelled).
func (r *harnessRunner) Cancel(ctx context.Context, ref string) error {
	b := harnessOf(r.s.d)
	sid, err := uuid.Parse(ref)
	if b == nil || err != nil {
		return platform.NotFound()
	}
	return b.Stop(ctx, sid)
}
