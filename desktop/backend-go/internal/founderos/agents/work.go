package agents

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Work (§6.7): tasks, runs started outside a chat (a task, a manual run, a
// schedule, a dispatch, a broadcast), and what happens when one finishes
// (the task's state, the dispatch's status, the deliverable).

// ---- spend holds for work runs ----

var (
	holdMu sync.Mutex
	holds  = map[uuid.UUID]*platform.Reservation{}
)

// hold keeps a run's spend reservation until the run ends (llm.Run meters
// the real calls; the hold is released, never settled twice).
func (s *Service) hold(run uuid.UUID, r *platform.Reservation) {
	if r == nil {
		return
	}
	holdMu.Lock()
	holds[run] = r
	holdMu.Unlock()
}

func (s *Service) releaseHold(run uuid.UUID) {
	holdMu.Lock()
	r := holds[run]
	delete(holds, run)
	holdMu.Unlock()
	if r != nil {
		_ = s.d.Spend.Release(context.Background(), r)
	}
}

// turnEstimate is the base estimate of one agent turn: the prompt at about
// 4 characters a token plus the output cap, priced from llm/prices.go. The
// stub costs 0; an unpriced model is unknown (nil, "Cost not given").
func (s *Service) turnEstimate(ctx context.Context, a Agent, promptChars int) *float64 {
	l := llm.From(s.d)
	if l == nil || l.StubFor(ctx) {
		zero := 0.0
		return &zero
	}
	model := ""
	if a.ModelOverride != nil {
		model = *a.ModelOverride
	} else {
		model = l.Models()[modelRole(a.ModelRole)]
	}
	chars := promptChars + len(a.Charter) + len(a.Instructions) + 8000
	c, ok := llm.CostCents(model, llm.Usage{In: int64(chars/4 + 1), Out: int64(llm.DefaultMaxTokens)})
	if !ok {
		return nil
	}
	return &c
}

// reserveTurn holds one turn's estimate for an agent (412 confirm_required,
// 409 budget_exceeded with the gate's plain sentence).
func (s *Service) reserveTurn(ctx context.Context, a Agent, promptChars int, confirmed bool, what string) (*platform.Reservation, error) {
	est := s.turnEstimate(ctx, a, promptChars)
	stmt := fmt.Sprintf("%s costs money in model calls.", what)
	if est != nil {
		stmt = fmt.Sprintf("%s costs up to about %s in model calls.", what, platform.Money(*est))
	}
	sc, _ := platform.ScopeFrom(ctx)
	aid := a.ID
	live := false
	if l := llm.From(s.d); l != nil && !l.StubFor(ctx) {
		live = true
	}
	return s.d.Spend.Reserve(ctx, platform.SpendRequest{
		Scope:         platform.SpendScope{Kind: platform.UsageLLM, Module: Module, AgentID: &aid, UserID: sc.UserID},
		EstimateCents: est, Statement: stmt, Confirmed: confirmed, Live: live, TTL: 2 * time.Hour,
	})
}

// ---- starting a work run ----

type workRun struct {
	agent                               Agent
	kind                                string // trigger
	prompt                              string // the turn's instruction (runJob.Extra)
	thread, triggerMsg, parent          *uuid.UUID
	task, schedule, broadcast, dispatch *uuid.UUID
	reason                              *string
	visibility                          *string
	note                                string
	// held: the caller enqueues the run itself (broadcast's pool of 4).
	held bool
}

// startWorkRun inserts the run (queued) in tx and, unless held, enqueues it
// after commit. It returns the job the run will execute.
func (s *Service) startWorkRun(ctx context.Context, tx pgx.Tx, w workRun) (Run, runJob, error) {
	sc, _ := platform.ScopeFrom(ctx)
	by := sc.UserID
	if by == "" {
		_, by = sc.ActorRef()
	}
	run, err := insertWorkRun(ctx, tx, sc.WorkspaceID, newWorkRun{
		agent: w.agent.ID, thread: w.thread, trigger: w.triggerMsg, parent: w.parent, task: w.task, schedule: w.schedule,
		broadcast: w.broadcast, dispatch: w.dispatch, kind: w.kind, status: RunQueued, routedReason: w.reason,
		by: nullable(by), visibility: w.visibility,
	})
	if err != nil {
		return Run{}, runJob{}, err
	}
	job := runJob{RunID: run.ID, WorkspaceID: sc.WorkspaceID, AgentID: run.AgentID, ThreadID: run.ThreadID, UserID: sc.UserID,
		Role: sc.Role, Note: w.note, Extra: w.prompt}
	if w.visibility != nil {
		job.UserID = *w.visibility
	}
	if !w.held {
		platform.AfterCommit(ctx, func() { s.enqueueJob(job) })
	}
	return run, job, nil
}

func runHref(agent, run uuid.UUID) string {
	return fmt.Sprintf("/agents?agent=%s&sheet_tab=runs&run=%s", agent, run)
}

// ---- tasks ----

func (s *Service) validTask(t *Task, in TaskInput, create bool) error {
	if in.Title != nil || create {
		v := strings.TrimSpace(deref(in.Title))
		if v == "" {
			return platform.BadRequest("invalid_title", "A task needs a title.")
		}
		if utf8.RuneCountInString(v) > 200 {
			return platform.BadRequest("invalid_title", "Keep the title under 200 characters.")
		}
		t.Title = v
	}
	if in.Detail != nil {
		if utf8.RuneCountInString(*in.Detail) > 4000 {
			return platform.BadRequest("invalid_detail", "Keep the detail under 4,000 characters.")
		}
		t.Detail = strings.TrimSpace(*in.Detail)
	}
	if in.Status != nil {
		if !taskStatuses[*in.Status] {
			return platform.BadRequest("invalid_status", "status must be open, doing, blocked or done.")
		}
		t.Status = *in.Status
	}
	if in.Priority != nil {
		if !priorities[*in.Priority] {
			return platform.BadRequest("invalid_priority", "priority must be low, normal or high.")
		}
		t.Priority = *in.Priority
	}
	if in.Horizon != nil || in.clear["horizon"] {
		if in.Horizon != nil && *in.Horizon != "" && !horizons[*in.Horizon] {
			return platform.BadRequest("invalid_horizon", "horizon must be week, month or quarter.")
		}
		if in.Horizon == nil || *in.Horizon == "" {
			t.Horizon = nil
		} else {
			v := *in.Horizon
			t.Horizon = &v
		}
	}
	if in.DueAt != nil || in.clear["due_at"] {
		t.DueAt = in.DueAt
	}
	return nil
}

// CreateTask is POST /agents/tasks: a member's own task, or (manager) an agent's.
func (s *Service) CreateTask(ctx context.Context, in TaskInput) (Task, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Task{}, platform.ErrNoScope
	}
	t := Task{Status: TaskOpen, Priority: "normal", Source: "manual", CreatedBy: sc.UserID}
	if sc.Actor == platform.ActorAgent {
		t.Source = "tool"
	}
	if t.CreatedBy == "" {
		_, t.CreatedBy = sc.ActorRef()
	}
	switch kind := deref(in.OwnerKind); {
	case kind == OwnerMe || (kind == "" && in.AgentID == nil):
		if in.AgentID != nil {
			return Task{}, platform.BadRequest("invalid_owner", "A task of yours has no agent; use owner_kind agent to give it to one.")
		}
		if sc.UserID == "" {
			return Task{}, platform.BadRequest("invalid_owner", "A task for a person needs a person.")
		}
		u := sc.UserID
		t.OwnerKind, t.AssigneeUserID = OwnerMe, &u
	case kind == OwnerAgent || (kind == "" && in.AgentID != nil):
		if in.AgentID == nil {
			return Task{}, platform.BadRequest("invalid_agent", "An agent task needs agent_id.")
		}
		if sc.Actor == platform.ActorUser && !sc.Role.AtLeast(platform.RoleManager) {
			return Task{}, platform.Forbidden("role_required", "Giving an agent a task needs the manager role or higher.")
		}
		id := *in.AgentID
		t.OwnerKind, t.AgentID = OwnerAgent, &id
	default:
		return Task{}, platform.BadRequest("invalid_owner", "owner_kind must be agent or me.")
	}
	if err := s.validTask(&t, in, true); err != nil {
		return Task{}, err
	}
	var out Task
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if t.AgentID != nil {
			a, err := getAgent(ctx, tx, *t.AgentID)
			if errors.Is(err, pgx.ErrNoRows) {
				return platform.BadRequest("unknown_agent", "That agent doesn't exist in this workspace.")
			} else if err != nil {
				return err
			}
			if a.State == StateArchived {
				return platform.Conflict("agent_archived", fmt.Sprintf("%s is archived.", a.Name))
			}
		}
		id, err := insertTask(ctx, tx, sc.WorkspaceID, t)
		if err != nil {
			return err
		}
		if out, err = getTask(ctx, tx, id); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "task.created", SubjectKind: "agent_task",
			SubjectID: id.String(), Summary: "Task added: " + clip(out.Title, 160), Data: map[string]any{"agent_id": out.AgentID}})
		return err
	})
	return out, err
}

// UpdateTask is PATCH /agents/tasks/:id: its creator or a manager.
func (s *Service) UpdateTask(ctx context.Context, id uuid.UUID, in TaskInput) (Task, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var out Task
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getTask(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		mine := cur.CreatedBy == sc.UserID || deref(cur.AssigneeUserID) == sc.UserID
		if sc.Actor == platform.ActorUser && !mine && !sc.Role.AtLeast(platform.RoleManager) {
			return platform.Forbidden("role_required", "Only the person who made this task, or a manager, can change it.")
		}
		next := cur
		if in.AgentID != nil && !sameUUID(in.AgentID, cur.AgentID) {
			if cur.OwnerKind != OwnerAgent {
				return platform.BadRequest("invalid_owner", "A task of yours has no agent.")
			}
			if sc.Actor == platform.ActorUser && !sc.Role.AtLeast(platform.RoleManager) {
				return platform.Forbidden("role_required", "Moving a task to another agent needs the manager role or higher.")
			}
			if _, err := getAgent(ctx, tx, *in.AgentID); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return platform.BadRequest("unknown_agent", "That agent doesn't exist in this workspace.")
				}
				return err
			}
			v := *in.AgentID
			next.AgentID = &v
		}
		if err := s.validTask(&next, in, false); err != nil {
			return err
		}
		if err := updateTask(ctx, tx, next, next.Status != cur.Status); err != nil {
			return err
		}
		if out, err = getTask(ctx, tx, id); err != nil {
			return err
		}
		typ := "task.updated"
		if next.Status != cur.Status {
			typ = "task." + next.Status
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: typ, SubjectKind: "agent_task",
			SubjectID: id.String(), Summary: "Task changed: " + clip(out.Title, 160), Data: map[string]any{"agent_id": out.AgentID, "status": out.Status}})
		return err
	})
	return out, err
}

// ListTasks is GET /agents/tasks.
func (s *Service) ListTasks(ctx context.Context, f TaskFilter, p platform.Page) ([]Task, *string, error) {
	var after struct {
		At time.Time `json:"a"`
		ID uuid.UUID `json:"i"`
	}
	var at *time.Time
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
		at = &after.At
	}
	var out []Task
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listTasks(ctx, tx, f, at, after.ID, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		c := platform.EncodeCursor(map[string]any{"a": last.CreatedAt, "i": last.ID})
		next = &c
	}
	if out == nil {
		out = []Task{}
	}
	return out, next, nil
}

func taskPrompt(t Task) string {
	b := "Task: " + t.Title
	if t.Detail != "" {
		b += "\n" + t.Detail
	}
	if t.DueAt != nil {
		b += "\nDue: " + t.DueAt.UTC().Format(time.RFC3339)
	}
	return b + "\nDo the task, then reply with what you did in a sentence or two."
}

// RunTask is POST /agents/tasks/:id/run (and POST /agents/:id/run with a task).
func (s *Service) RunTask(ctx context.Context, id uuid.UUID, confirm bool, onlyAgent *uuid.UUID) (RunReceipt, error) {
	var t Task
	var a Agent
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if t, err = getTask(ctx, tx, id); err != nil {
			return notFound(err)
		}
		if t.AgentID == nil {
			return platform.Conflict("no_agent", "This task is yours, so no agent runs it.")
		}
		if onlyAgent != nil && *onlyAgent != *t.AgentID {
			return platform.BadRequest("task_not_this_agent", "That task belongs to another agent.")
		}
		a, err = getAgent(ctx, tx, *t.AgentID)
		return err
	}); err != nil {
		return RunReceipt{}, err
	}
	if t.Status == TaskDone {
		return RunReceipt{}, platform.Conflict("task_done", "This task is done. Reopen it to run it again.")
	}
	return s.runWork(ctx, a, workRun{kind: TriggerTask, prompt: taskPrompt(t), task: &t.ID}, confirm, len(t.Title)+len(t.Detail))
}

// RunAgent is POST /agents/:id/run: a manual run with a prompt, or a task's run.
func (s *Service) RunAgent(ctx context.Context, id uuid.UUID, in RunInput) (RunReceipt, error) {
	var a Agent
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		a, err = getAgent(ctx, tx, id)
		return notFound(err)
	}); err != nil {
		return RunReceipt{}, err
	}
	if in.TaskID != nil {
		return s.RunTask(ctx, *in.TaskID, in.Confirm, &id)
	}
	prompt := strings.TrimSpace(deref(in.Prompt))
	if prompt == "" {
		return RunReceipt{}, platform.BadRequest("empty_prompt", "Say what the agent should do.")
	}
	if utf8.RuneCountInString(prompt) > MaxUserContent {
		return RunReceipt{}, platform.BadRequest("prompt_too_long", "Keep the prompt under 32,000 characters.")
	}
	return s.runWork(ctx, a, workRun{kind: TriggerManual, prompt: prompt}, in.Confirm, len(prompt))
}

// runWork checks the agent and the model, holds the spend, then starts the run.
func (s *Service) runWork(ctx context.Context, a Agent, w workRun, confirm bool, chars int) (RunReceipt, error) {
	if a.State != StateActive {
		return RunReceipt{}, platform.Conflict("agent_paused", fmt.Sprintf("%s is %s, so it can't run.", a.Name, a.State))
	}
	if err := s.requireModel(ctx); err != nil {
		return RunReceipt{}, err
	}
	r, err := s.reserveTurn(ctx, a, chars, confirm, "Running "+a.Name)
	if err != nil {
		return RunReceipt{}, err
	}
	w.agent = a
	var run Run
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if run, _, err = s.startWorkRun(ctx, tx, w); err != nil {
			return err
		}
		if w.task != nil {
			if err := setTaskRun(ctx, tx, *w.task, run.ID, TaskDoing); err != nil {
				return err
			}
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "run.queued", SubjectKind: "agent_run",
			SubjectID: run.ID.String(), Summary: fmt.Sprintf("%s was asked to run (%s).", a.Name, w.kind),
			Data: map[string]any{"agent_id": a.ID, "trigger": w.kind}})
		return err
	})
	if err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), r)
		return RunReceipt{}, err
	}
	s.hold(run.ID, r)
	rid := run.ID
	return RunReceipt{RunID: run.ID, Receipt: Receipt{ID: run.ID, Text: "Sent to " + a.Name, Href: runHref(a.ID, run.ID),
		Status: DispatchAccepted, TargetKind: TargetAgent, TargetID: a.ID, RunID: &rid, TaskID: w.task}}, nil
}

// ---- runs ----

// AgentRuns is GET /agents/:id/runs (newest first; private runs only for their owner).
func (s *Service) AgentRuns(ctx context.Context, id uuid.UUID, p platform.Page) ([]Run, *string, error) {
	var after struct {
		At time.Time `json:"a"`
		ID uuid.UUID `json:"i"`
	}
	var at *time.Time
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
		at = &after.At
	}
	var out []Run
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getAgent(ctx, tx, id); err != nil {
			return notFound(err)
		}
		var err error
		out, err = listAgentRuns(ctx, tx, id, at, after.ID, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		c := platform.EncodeCursor(map[string]any{"a": last.CreatedAt, "i": last.ID})
		next = &c
	}
	if out == nil {
		out = []Run{}
	}
	return out, next, nil
}

// RunDetail is GET /agents/runs/:run_id.
func (s *Service) RunDetail(ctx context.Context, id uuid.UUID) (RunDetail, error) {
	var out RunDetail
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRun(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		links, err := getRunLinks(ctx, tx, id)
		if err != nil {
			return err
		}
		steps, err := listSteps(ctx, tx, id)
		if err != nil {
			return err
		}
		if steps == nil {
			steps = []Step{}
		}
		out = RunDetail{Run: r, TaskID: links.task, ScheduleID: links.schedule, Steps: steps}
		if r.StartedAt != nil && r.FinishedAt != nil {
			ms := r.FinishedAt.Sub(*r.StartedAt).Milliseconds()
			out.DurationMS = &ms
		}
		return nil
	})
	return out, err
}

// ---- after a run ----

// afterRun settles what a finished run started: its task, schedule,
// dispatch and broadcast rows, and its deliverable (§6.7: a run that ends ok
// with a non-empty summary from a task, schedule or dispatch).
func (s *Service) afterRun(ctx context.Context, run Run) {
	ctx = context.WithoutCancel(ctx)
	var links runLinks
	var title string
	var err error
	if err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if links, err = getRunLinks(ctx, tx, run.ID); err != nil {
			return err
		}
		ok := run.OK != nil && *run.OK
		final := run.Status == RunDone || run.Status == RunFailed || run.Status == RunCancelled
		if links.task != nil && final {
			st := ""
			switch {
			case run.Status == RunDone && ok:
				st = TaskDone
			case run.Status == RunFailed:
				st = TaskBlocked
			}
			if err := setTaskRun(ctx, tx, *links.task, run.ID, st); err != nil {
				return err
			}
			if t, err := getTask(ctx, tx, *links.task); err == nil {
				title = t.Title
			}
		}
		if links.dispatch != nil && final {
			st := DispatchDone
			if !ok || run.Status != RunDone {
				st = DispatchFailed
			}
			if err := setDispatchStatus(ctx, tx, *links.dispatch, st, run.Summary); err != nil {
				return err
			}
		}
		if links.broadcast != nil && run.Status == RunDone && ok {
			if err := bumpBroadcastReplies(ctx, tx, *links.broadcast); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		s.d.Log.Warn("agents: after run", "run", run.ID, "err", err)
		return
	}
	if run.Status != RunDone || run.OK == nil || !*run.OK || strings.TrimSpace(run.Summary) == "" {
		return
	}
	if run.Trigger != TriggerTask && run.Trigger != TriggerSchedule && run.Trigger != TriggerDispatch {
		return
	}
	if title == "" {
		title = firstLine(run.Summary, 200)
	}
	if err := s.deliver(ctx, run, links.task, title); err != nil {
		s.d.Log.Warn("agents: deliverable", "run", run.ID, "err", err)
	}
}

func firstLine(s string, n int) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return clip(strings.TrimSpace(s), n)
}

// deliver writes the deliverable and its review approval (kind
// agents.deliverable, class write, a reason required to reject).
func (s *Service) deliver(ctx context.Context, run Run, task *uuid.UUID, title string) error {
	sc, _ := platform.ScopeFrom(ctx)
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, run.AgentID)
		if err != nil {
			return err
		}
		links := []Link{{Label: "Run", Href: runHref(run.AgentID, run.ID)}}
		id, created, err := insertDeliverable(ctx, tx, sc.WorkspaceID, run, task, clip(title, 200), clip(run.Summary, 2000), links)
		if err != nil || !created {
			return err
		}
		ap, err := s.d.Approvals.Request(platform.AgentScope(ctx, run.AgentID.String()), platform.ApprovalRequest{
			Kind: DeliverableKind, SubjectKind: "deliverable", SubjectID: id.String(),
			Summary: fmt.Sprintf("%s delivered: %s", a.Name, clip(title, 160)),
			Payload: map[string]any{"deliverable_id": id, "run_id": run.ID, "agent_id": a.ID, "agent_name": a.Name,
				"title": clip(title, 200), "summary": clip(run.Summary, 2000), "links": links},
			Href: "/agents?tab=review",
		})
		if err != nil {
			return err
		}
		if err := setDeliverableApproval(ctx, tx, id, ap.ID); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "deliverable.created", SubjectKind: "deliverable",
			SubjectID: id.String(), Summary: fmt.Sprintf("%s has work to review: %s", a.Name, clip(title, 160)),
			Data: map[string]any{"agent_id": a.ID, "run_id": run.ID}})
		return err
	})
}

// registerDeliverableKind adds agents.deliverable (approve accepts the work;
// reject needs a reason, §6.7).
func (s *Service) registerDeliverableKind() {
	if _, ok := s.d.Approvals.Kind(DeliverableKind); ok {
		return
	}
	_ = s.d.Approvals.RegisterKind(platform.ApprovalKind{
		Name: DeliverableKind, Class: platform.ClassWrite, ReasonRequired: true, DecideRole: platform.RoleMember,
		Execute: func(ctx context.Context, ap platform.Approval) (any, error) { return s.acceptDeliverable(ctx, ap) },
	})
}

func (s *Service) acceptDeliverable(ctx context.Context, ap platform.Approval) (any, error) {
	sc, _ := platform.ScopeFrom(ctx)
	id, err := uuid.Parse(deref(ap.SubjectID))
	if err != nil {
		return nil, fmt.Errorf("deliverable approval without a deliverable: %w", err)
	}
	by := sc.UserID
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		moved, err := decideDeliverable(ctx, tx, id, DeliverableApproved, nullable(by), nil, s.now())
		if err != nil || !moved {
			return err
		}
		d, err := getDeliverable(ctx, tx, id)
		if err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "deliverable.approved", SubjectKind: "deliverable",
			SubjectID: id.String(), Summary: "Approved: " + clip(d.Title, 160), Data: map[string]any{"agent_id": d.Agent.ID}})
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"deliverable_id": id, "status": DeliverableApproved}, nil
}

// syncDeliverables settles pending deliverables whose approval was decided
// elsewhere (rejected, expired or cancelled from Home or the queue).
func (s *Service) syncDeliverables(ctx context.Context) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		list, err := pendingDeliverableDecisions(ctx, tx)
		if err != nil {
			return err
		}
		for _, x := range list {
			st := DeliverableRejected
			reason := x.Reason
			switch platform.ApprovalStatus(x.Status) {
			case platform.ApprovalApproved:
				st = DeliverableApproved
				reason = nil
			case platform.ApprovalExpired:
				r := "Expired before anyone reviewed it."
				reason = &r
			case platform.ApprovalCancelled:
				r := "The review was withdrawn."
				reason = &r
			}
			at := s.now()
			if x.DecidedAt != nil {
				at = *x.DecidedAt
			}
			moved, err := decideDeliverable(ctx, tx, x.ID, st, x.By, reason, at)
			if err != nil {
				return err
			}
			if moved {
				d, err := getDeliverable(ctx, tx, x.ID)
				if err != nil {
					return err
				}
				word := "Approved: "
				if st == DeliverableRejected {
					word = "Rejected: "
				}
				if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "deliverable." + st, SubjectKind: "deliverable",
					SubjectID: x.ID.String(), Summary: word + clip(d.Title, 160), Data: map[string]any{"agent_id": d.Agent.ID},
					ActorKind: platform.ActorSystem, ActorID: "agents.deliverables"}); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// Deliverables is GET /agents/deliverables (the last 30 days).
func (s *Service) Deliverables(ctx context.Context, status string, limit int) ([]Deliverable, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	switch status {
	case "", DeliverablePending, DeliverableApproved, DeliverableRejected, "all":
	default:
		return nil, platform.BadRequest("invalid_status", "status must be pending, approved, rejected or all.")
	}
	if status == "" {
		status = DeliverablePending
	}
	if err := s.syncDeliverables(ctx); err != nil {
		return nil, err
	}
	var out []Deliverable
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listDeliverables(ctx, tx, status, s.now().Add(-30*24*time.Hour), limit)
		return err
	})
	if out == nil {
		out = []Deliverable{}
	}
	return out, err
}
