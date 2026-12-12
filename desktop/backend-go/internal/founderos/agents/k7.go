package agents

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// K7 from Go (2.2 A §3.10, CONTRACTS K7, contracts/agents/events.json).
//
//   - Events go on the workspace stream, topic agents, through
//     platform.Hub.Publish: the SSE event name is the topic and the event's
//     type is the K7 type. Data is the K7 object itself (type and at
//     included), so it validates against events.json as sent.
//   - They are published after the transaction commits, never before: every
//     emit* call queues through platform.AfterCommit, which runs at once
//     outside a transaction.
//   - Each dispatch's events go out in order from one goroutine per
//     dispatch: proposed, then accepted or refused, then any updated, then
//     finished if it was accepted.
//   - agent.state goes out only when an agent's state changes, coalesced per
//     agent over 250 ms (last state wins). Nothing is emitted by a timer of
//     its own: a coalesce window only ever follows a real change.

// K7Topic is the stream topic every K7 event rides on.
const K7Topic = platform.TopicAgents

// K7 event types.
const (
	K7AgentState        = "agent.state"
	K7DispatchProposed  = "dispatch.proposed"
	K7DispatchAccepted  = "dispatch.accepted"
	K7DispatchUpdated   = "dispatch.updated"
	K7DispatchRefused   = "dispatch.refused"
	K7DispatchFinished  = "dispatch.finished"
	K7ApprovalRequested = "approval.requested"
	K7ApprovalResolved  = "approval.resolved"
)

// AgentStates (K7 AgentState).
const (
	AgentIdle     = "idle"
	AgentAsleep   = "asleep"
	AgentTalking  = "talking"
	AgentWorking  = "working"
	AgentNeedsYou = "needs_you"
	AgentError    = "error"
	AgentDone     = "done"
	AgentDisabled = "disabled"
)

// K7DispatchProposedEvent is dispatch.proposed (CP-A2).
type K7DispatchProposedEvent struct {
	Type       string         `json:"type"`
	At         int64          `json:"at"`
	DispatchID uuid.UUID      `json:"dispatch_id"`
	From       uuid.UUID      `json:"from"`
	To         uuid.UUID      `json:"to"`
	Task       string         `json:"task"`
	Target     DispatchTarget `json:"target"`
	PlanID     *uuid.UUID     `json:"plan_id,omitempty"`
	Step       *int           `json:"step,omitempty"`
	Runner     string         `json:"runner,omitempty"` // wire name: native, harness or cloud
}

// K7DispatchAcceptedEvent is dispatch.accepted.
type K7DispatchAcceptedEvent struct {
	Type       string    `json:"type"`
	At         int64     `json:"at"`
	DispatchID uuid.UUID `json:"dispatch_id"`
	ReceiptID  uuid.UUID `json:"receipt_id"`
	WindowID   uuid.UUID `json:"window_id"`
}

// K7DispatchUpdatedEvent is dispatch.updated (CP-A3).
type K7DispatchUpdatedEvent struct {
	Type       string    `json:"type"`
	At         int64     `json:"at"`
	DispatchID uuid.UUID `json:"dispatch_id"`
	Attempt    int       `json:"attempt"`
	Runner     string    `json:"runner"` // wire name
	Note       string    `json:"note"`
}

// K7DispatchRefusedEvent is dispatch.refused.
type K7DispatchRefusedEvent struct {
	Type       string    `json:"type"`
	At         int64     `json:"at"`
	DispatchID uuid.UUID `json:"dispatch_id"`
	Reason     string    `json:"reason"`
}

// K7DispatchFinishedEvent is dispatch.finished.
type K7DispatchFinishedEvent struct {
	Type       string     `json:"type"`
	At         int64      `json:"at"`
	DispatchID uuid.UUID  `json:"dispatch_id"`
	Outcome    string     `json:"outcome"`
	ReceiptID  *uuid.UUID `json:"receipt_id"`
}

// K7AgentStateEvent is agent.state (CR55: state_reason only with disabled).
type K7AgentStateEvent struct {
	Type        string     `json:"type"`
	At          int64      `json:"at"`
	AgentID     uuid.UUID  `json:"agent_id"`
	State       string     `json:"state"`
	StateReason string     `json:"state_reason,omitempty"`
	RunID       *uuid.UUID `json:"run_id,omitempty"`
}

// K7ApprovalEvent is approval.requested and approval.resolved (CP-A4).
type K7ApprovalEvent struct {
	Type       string     `json:"type"`
	At         int64      `json:"at"`
	ApprovalID uuid.UUID  `json:"approval_id"`
	AgentID    uuid.UUID  `json:"agent_id"`
	Summary    string     `json:"summary"`
	Decision   string     `json:"decision,omitempty"`
	Kind       string     `json:"kind,omitempty"`
	DispatchID *uuid.UUID `json:"dispatch_id,omitempty"`
	WindowID   *uuid.UUID `json:"window_id,omitempty"`
}

// k7Emitter keeps each dispatch's events in order.
type k7Emitter struct {
	s  *Service
	mu sync.Mutex
	q  map[uuid.UUID]*k7Queue

	smu    sync.Mutex
	states map[uuid.UUID]*agentStateSlot
}

type k7Queue struct {
	items   []platform.Event
	running bool
}

type agentStateSlot struct {
	ws      uuid.UUID
	last    string // the last state emitted ("" before the first)
	lastWhy string
	pending *K7AgentStateEvent
	timer   bool
}

// AgentStateCoalesce is the per-agent coalesce window (A §3.10).
var AgentStateCoalesce = 250 * time.Millisecond

func newK7(s *Service) *k7Emitter {
	return &k7Emitter{s: s, q: map[uuid.UUID]*k7Queue{}, states: map[uuid.UUID]*agentStateSlot{}}
}

func (e *k7Emitter) event(ws uuid.UUID, typ string, subject string, data any) platform.Event {
	b, _ := json.Marshal(data)
	sub := subject
	return platform.Event{Topic: K7Topic, Type: typ, SubjectID: &sub, At: e.s.now(), Data: b, WorkspaceID: ws}
}

// dispatch queues one event for its dispatch after the commit; the
// dispatch's goroutine publishes the queue in order.
func (e *k7Emitter) dispatch(ctx context.Context, ws, dispatchID uuid.UUID, typ string, data any) {
	ev := e.event(ws, typ, dispatchID.String(), data)
	platform.AfterCommit(ctx, func() { e.push(dispatchID, ev) })
}

func (e *k7Emitter) push(id uuid.UUID, ev platform.Event) {
	e.mu.Lock()
	q := e.q[id]
	if q == nil {
		q = &k7Queue{}
		e.q[id] = q
	}
	q.items = append(q.items, ev)
	start := !q.running
	q.running = true
	e.mu.Unlock()
	if start {
		e.s.runs.Add(1)
		go e.drain(id, q)
	}
}

func (e *k7Emitter) drain(id uuid.UUID, q *k7Queue) {
	defer e.s.runs.Done()
	for {
		e.mu.Lock()
		if len(q.items) == 0 {
			q.running = false
			delete(e.q, id)
			e.mu.Unlock()
			return
		}
		ev := q.items[0]
		q.items = q.items[1:]
		e.mu.Unlock()
		e.publish(ev)
	}
}

func (e *k7Emitter) publish(ev platform.Event) {
	if e.s.d.Events == nil {
		return
	}
	e.s.d.Events.Publish(context.Background(), ev)
}

// approval publishes approval.requested or approval.resolved after the commit.
func (e *k7Emitter) approval(ctx context.Context, ws uuid.UUID, ev K7ApprovalEvent) {
	ev.At = e.s.now().UnixMilli()
	out := e.event(ws, ev.Type, ev.ApprovalID.String(), ev)
	platform.AfterCommit(ctx, func() { e.publish(out) })
}

// ms is now as K7's integer milliseconds.
func (s *Service) ms() int64 { return s.now().UnixMilli() }

// ---- agent.state ----

// setAgentState records an agent's computed state. It is emitted only when
// it differs from the last one sent, once the agent's 250 ms window closes
// (last state wins). done is sent once and then counts as idle, so the next
// idle sends nothing (the client draws idle after 2 s on its own).
func (e *k7Emitter) setAgentState(ws, agent uuid.UUID, state, reason string, run *uuid.UUID) {
	e.smu.Lock()
	slot := e.states[agent]
	if slot == nil {
		slot = &agentStateSlot{ws: ws}
		e.states[agent] = slot
	}
	slot.pending = &K7AgentStateEvent{Type: K7AgentState, AgentID: agent, State: state, StateReason: reason, RunID: run}
	if slot.timer {
		e.smu.Unlock()
		return
	}
	slot.timer = true
	e.smu.Unlock()
	e.s.runs.Add(1)
	time.AfterFunc(AgentStateCoalesce, func() {
		defer e.s.runs.Done()
		e.flushAgent(agent)
	})
}

func (e *k7Emitter) flushAgent(agent uuid.UUID) {
	e.smu.Lock()
	slot := e.states[agent]
	if slot == nil {
		e.smu.Unlock()
		return
	}
	slot.timer = false
	p := slot.pending
	slot.pending = nil
	if p == nil || (p.State == slot.last && p.StateReason == slot.lastWhy) {
		e.smu.Unlock()
		return
	}
	slot.last, slot.lastWhy = p.State, p.StateReason
	if p.State == AgentDone {
		slot.last = AgentIdle
	}
	ws := slot.ws
	e.smu.Unlock()
	if p.State != AgentDisabled {
		p.StateReason = ""
	}
	p.At = e.s.ms()
	e.publish(e.event(ws, K7AgentState, agent.String(), p))
}

// lastAgentState is the state last sent for an agent ("" when none).
func (e *k7Emitter) lastAgentState(agent uuid.UUID) string {
	e.smu.Lock()
	defer e.smu.Unlock()
	if s := e.states[agent]; s != nil {
		return s.last
	}
	return ""
}

type k7Key struct{}

// k7 is the service's K7 emitter, made on first use.
func (s *Service) k7() *k7Emitter {
	if v, ok := s.d.Lookup(k7Key{}); ok {
		return v.(*k7Emitter)
	}
	svcMu.Lock()
	defer svcMu.Unlock()
	if v, ok := s.d.Lookup(k7Key{}); ok {
		return v.(*k7Emitter)
	}
	e := newK7(s)
	s.d.Provide(k7Key{}, e)
	return e
}

// ---- the §3.10 mapping ----

// AgentStateOf is an agent's K7 state from its rows (A §3.10):
// disabled (paused, archived or needs_setup, with state_reason) first, then
// needs_you (a pending approval it asked for), working (a dispatched run is
// running), talking (its thread is streaming), error (its last run failed),
// else idle. done is never derived: it's sent once when a run finishes ok.
func (s *Service) AgentStateOf(ctx context.Context, agent uuid.UUID) (state, reason string, run *uuid.UUID, err error) {
	var a Agent
	var grants []Grant
	var pending bool
	var liveID *uuid.UUID
	var liveTrigger *string
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if a, err = getAgent(ctx, tx, agent); err != nil {
			return err
		}
		if grants, err = listGrants(ctx, tx, agent); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_approvals WHERE status = 'pending'
			AND ((requested_by_kind = 'agent' AND requested_by_id = $1) OR payload->>'agent_id' = $1))`, agent.String()).Scan(&pending); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT id, trigger FROM fos_agent_runs WHERE agent_id = $1 AND status = 'running' ORDER BY started_at DESC LIMIT 1`, agent).
			Scan(&liveID, &liveTrigger)
		if errors.Is(err, pgx.ErrNoRows) {
			err = nil
		}
		return err
	})
	if err != nil {
		return "", "", nil, err
	}
	for i := range grants {
		if t, ok := LookupTool(s.d, grants[i].ToolName); ok {
			grants[i].Known = true
			if ok, _ := t.configured(ToolCtx{Ctx: ctx, Deps: s.d}); !ok {
				grants[i].Configured = false
			} else {
				grants[i].Configured = true
			}
		}
	}
	switch st := s.status(ctx, a, grants, false); st {
	case StatusPaused:
		return AgentDisabled, "paused", nil, nil
	case StatusArchived:
		return AgentDisabled, "archived", nil, nil
	case StatusNeedsSetup:
		return AgentDisabled, "needs_setup", nil, nil
	}
	switch {
	case pending:
		return AgentNeedsYou, "", nil, nil
	case liveID != nil && deref(liveTrigger) == TriggerDispatch:
		return AgentWorking, "", liveID, nil
	case liveID != nil:
		return AgentTalking, "", liveID, nil
	case a.LastRunOK != nil && !*a.LastRunOK:
		return AgentError, "", nil, nil
	}
	return AgentIdle, "", nil, nil
}

// refreshAgentState recomputes an agent's state and hands it to the
// coalescer (sent only if it changed).
func (s *Service) refreshAgentState(ctx context.Context, agent uuid.UUID, run *uuid.UUID) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	jctx := platform.JobScope(context.WithoutCancel(ctx), sc.WorkspaceID, "agents.state")
	state, reason, live, err := s.AgentStateOf(jctx, agent)
	if err != nil {
		return
	}
	if live == nil {
		live = run
	}
	s.k7().setAgentState(sc.WorkspaceID, agent, state, reason, live)
}

// runStarted is runtime.go's hook as a turn starts: a dispatched run is
// working, any other run's agent is talking (its thread streams).
func (s *Service) runStarted(ctx context.Context, t *turn) {
	run := t.run.ID
	state := AgentTalking
	if t.run.Trigger == TriggerDispatch {
		state = AgentWorking
	}
	s.k7().setAgentState(t.job.WorkspaceID, t.agent.ID, state, "", &run)
}

// runEnded is runtime.go's hook as a run's control ends (done, failed,
// cancelled, waiting on an approval): done once after ok, else the
// recomputed state.
func (s *Service) runEnded(j runJob) {
	ctx := platform.JobScope(context.Background(), j.WorkspaceID, "agents.state")
	var status string
	var ok *bool
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT status, ok FROM fos_agent_runs WHERE id = $1`, j.RunID).Scan(&status, &ok)
	})
	run := j.RunID
	if status == RunDone && ok != nil && *ok {
		s.k7().setAgentState(j.WorkspaceID, j.AgentID, AgentDone, "", &run)
		return
	}
	s.refreshAgentState(ctx, j.AgentID, &run)
}
