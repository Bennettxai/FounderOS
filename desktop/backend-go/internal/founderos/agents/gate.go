package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The gate by class (§7.1):
//
//	read     runs inline
//	write    inline when the grant has auto_approve, else an approval
//	spend    Estimate, then Spend.Reserve: inline when auto-approved and under
//	         the agent's budget (its soft limit is the auto-approve budget;
//	         with no budget every spend call asks), else an approval
//	send     always an approval
//	destroy  always an approval, stating the Loss
//
// A gated call writes its step as pending_approval, queues the fos_approvals
// row with the exact args and estimate, emits approval.required and answers
// the model {"status":"awaiting_approval","approval_id":...}; the turn ends
// waiting_approval after the model's final text. On approve the platform
// runs executeApproval exactly once and a resume run reports the result.

// gate is llm.Request.Gate for one turn.
func (t *turn) gate(ctx context.Context, call llm.Block, lt llm.Tool) (bool, string, error) {
	t.stepNo++
	// W01-SEC-09e: secret-looking values never reach the gate, the step, the
	// approval or the tool.
	call.Input, _ = RedactArgs(call.Input)
	c := call
	t.current = &c
	tool, ok := t.tools[call.Name]
	if !ok {
		return false, fmt.Sprintf("There is no tool named %q for this agent.", call.Name), nil
	}
	tc := t.toolCtx(ctx)
	class, err := tool.classOf(tc, call.Input)
	if err != nil {
		t.toolRow(ctx, tool, class, call, StepError, "The tool couldn't decide its class: "+err.Error(), nil, nil, nil)
		return false, err.Error(), nil
	}
	t.emit(EvToolCall, map[string]any{"run_id": t.run.ID, "step": t.stepNo, "tool": tool.Name, "class": class, "args_summary": argsSummary(redact(call.Input, tool.secrets))}, 0)
	grant := t.grants[tool.Name]
	switch class {
	case platform.ClassRead:
		return true, "", nil
	case platform.ClassWrite:
		// W01-SEC-09a, 09c: a never-auto tool, or an egress tool in a
		// tainted turn, asks even on an auto-approve grant.
		if !NeedsApproval(tool, string(class), grant.AutoApprove, t.isTainted()) {
			return true, "", nil
		}
		return t.ask(ctx, tool, class, call, nil, "")
	case platform.ClassSpend:
		est, err := tool.Estimate(tc, call.Input)
		if err != nil {
			msg := "The cost couldn't be estimated: " + err.Error()
			t.toolRow(ctx, tool, class, call, StepError, msg, nil, nil, nil)
			return false, msg, nil
		}
		if autoApproveAllowed(class) && !NeedsApproval(tool, string(class), grant.AutoApprove, t.isTainted()) {
			r, why, err := t.s.reserveAuto(ctx, t.agent.ID, tool, est)
			if err != nil {
				msg := platform.AsError(err).Message
				t.toolRow(ctx, tool, class, call, StepError, msg, nil, nil, nil)
				return false, msg, nil
			}
			if r != nil {
				t.mu.Lock()
				t.resv[call.ToolUseID] = r
				t.mu.Unlock()
				return true, "", nil
			}
			_ = why
		}
		return t.ask(ctx, tool, class, call, &est, "")
	case platform.ClassSend:
		return t.ask(ctx, tool, class, call, nil, "")
	case platform.ClassDestroy:
		loss, err := tool.Loss(tc, call.Input)
		if err != nil || strings.TrimSpace(loss) == "" {
			msg := "The tool didn't say what would be lost, so it can't ask."
			if err != nil {
				msg = "The loss couldn't be stated: " + err.Error()
			}
			t.toolRow(ctx, tool, class, call, StepError, msg, nil, nil, nil)
			return false, msg, nil
		}
		return t.ask(ctx, tool, class, call, nil, loss)
	}
	return false, "Unknown action class.", nil
}

// reserveAuto holds an auto-approved spend call against the agent's budget.
// A nil reservation with no error means "ask instead" (no budget, or over
// the soft limit).
func (s *Service) reserveAuto(ctx context.Context, agent uuid.UUID, tool Tool, est Estimate) (*platform.Reservation, string, error) {
	var has bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		has, err = agentHasBudget(ctx, tx, agent)
		return err
	}); err != nil {
		return nil, "", err
	}
	if !has {
		return nil, "no_budget", nil
	}
	kind := est.Kind
	if kind == "" {
		kind = platform.UsageOther
	}
	sc, _ := platform.ScopeFrom(ctx)
	r, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{
		Scope:         platform.SpendScope{Kind: kind, Module: tool.Module, AgentID: &agent, UserID: sc.UserID},
		EstimateCents: est.Cents, Statement: est.Statement, Live: est.Live,
	})
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Status == 412 {
			return nil, "over_auto_budget", nil
		}
		return nil, "", err
	}
	return r, "", nil
}

// ask queues the approval for a gated call and answers the model.
func (t *turn) ask(ctx context.Context, tool Tool, class platform.ActionClass, call llm.Block, est *Estimate, loss string) (bool, string, error) {
	tc := t.toolCtx(ctx)
	summary := fmt.Sprintf("%s wants to run %s", t.agent.Name, tool.Name)
	if a := argsSummary(redact(call.Input, tool.secrets)); a != "" {
		summary += " (" + a + ")"
	}
	payload := map[string]any{
		"tool": tool.Name, "class": class, "args": json.RawMessage(call.Input), "agent_id": t.agent.ID,
		"agent_name": t.agent.Name, "run_id": t.run.ID,
	}
	// W01-SEC-09b: what leaves FounderOS if this runs, in full; 09a: why it
	// asks even when the grant auto-approves.
	if ev := egressValues(tool, call.Input); len(ev) > 0 {
		payload["egress"] = ev
	}
	if t.isTainted() && tool.HasEgress() {
		payload["tainted"] = true
	}
	if t.thread.ID != uuid.Nil {
		payload["thread_id"] = t.thread.ID
	}
	if tool.Proposal != nil {
		p, err := tool.Proposal(tc, call.Input)
		if err != nil {
			msg := "The approval card couldn't be made: " + err.Error()
			t.toolRow(ctx, tool, class, call, StepError, msg, nil, nil, nil)
			return false, msg, nil
		}
		if p.Summary != "" {
			summary = p.Summary
		}
		for k, v := range p.Extra {
			if _, reserved := payload[k]; !reserved {
				payload[k] = v
			}
		}
	}
	// The row's summary goes on the workspace activity stream; a direct
	// thread is private, so its card keeps the detail in the payload only.
	if t.thread.Kind == KindDirect {
		payload["summary_detail"] = summary
		summary = fmt.Sprintf("%s asks for approval in a private chat", t.agent.Name)
	}
	statement := loss
	var cents *float64
	if est != nil {
		cents = est.Cents
		if statement == "" {
			statement = est.Statement
		}
	}
	var threadID *uuid.UUID
	href := ""
	if t.thread.ID != uuid.Nil {
		id := t.thread.ID
		threadID = &id
		href = "/chat?thread=" + id.String()
	}
	stepID := uuid.New()
	payload["step_id"] = stepID
	ap, err := t.s.d.Approvals.Request(ctx, platform.ApprovalRequest{
		Kind: tool.kind(class), SubjectKind: "agent_run_step", SubjectID: stepID.String(), Summary: summary,
		Statement: clip(statement, 1000), Payload: payload, EstimateCents: cents, ThreadID: threadID, Href: href,
	})
	if err != nil {
		msg := "The approval couldn't be queued: " + platform.AsError(err).Message
		t.toolRow(ctx, tool, class, call, StepError, msg, nil, nil, nil)
		return false, msg, nil
	}
	card := approvalCard(ap, tool, class)
	t.toolRow(ctx, tool, class, call, StepPendingApproval, "Waiting for approval", nil, &ap.ID, card, stepID)
	t.mu.Lock()
	t.pending++
	t.mu.Unlock()
	t.emit(EvApprovalRequired, map[string]any{"run_id": t.run.ID, "step": t.stepNo, "approval": card}, 0)
	t.s.watch.track(t.job.WorkspaceID, ap.ID, t.job.UserID)
	b, _ := json.Marshal(map[string]any{"status": "awaiting_approval", "approval_id": ap.ID})
	return false, string(b), nil
}

// approvalCard is the approval as the chat shows it: the exact payload
// (secrets redacted), the estimate ("Cost not given" when null), the loss.
func approvalCard(ap platform.Approval, tool Tool, class platform.ActionClass) map[string]any {
	var payload map[string]any
	_ = json.Unmarshal(ap.Payload, &payload)
	if args, ok := payload["args"]; ok {
		b, _ := json.Marshal(args)
		var red map[string]any
		_ = json.Unmarshal(redact(b, tool.secrets), &red)
		payload["args"] = red
	}
	summary := ap.Summary
	if d, ok := payload["summary_detail"].(string); ok && d != "" {
		summary = d
	}
	return map[string]any{
		"id": ap.ID, "kind": ap.Kind, "class": class, "summary": summary, "payload": payload,
		"estimate_cents": ap.EstimateCents, "statement": ap.Statement, "expires_at": ap.ExpiresAt,
		"status": ap.Status, "reason": ap.Reason, "reason_required": ap.ReasonRequired,
	}
}

// runTool is the llm.ToolFunc for every granted tool: it runs inside the
// run's workspace transaction, writes the tool row and the step, and gives
// the model the data (a tool error becomes a row with the real message).
func (t *turn) runTool(ctx context.Context, input json.RawMessage) (string, error) {
	call := t.current
	if call == nil {
		return "", errors.New("no tool call in flight")
	}
	input, _ = RedactArgs(input) // W01-SEC-09e
	tool := t.tools[call.Name]
	class, _ := tool.classOf(t.toolCtx(ctx), input)
	res, err := t.s.callTool(ctx, tool, t.toolCtx(ctx), input)
	t.mu.Lock()
	r := t.resv[call.ToolUseID]
	delete(t.resv, call.ToolUseID)
	t.mu.Unlock()
	if r != nil {
		if err != nil {
			_ = t.s.d.Spend.Release(context.WithoutCancel(ctx), r)
		} else {
			var usage *uuid.UUID
			if len(res.Usage) > 0 {
				usage = &res.Usage[0].UsageEventID
			}
			_ = t.s.d.Spend.Settle(context.WithoutCancel(ctx), r, r.BaseCents, usage)
		}
	}
	if err != nil {
		msg := clip(err.Error(), 2000)
		t.toolRow(ctx, tool, class, *call, StepError, msg, nil, nil, nil)
		return "", errors.New(msg)
	}
	if tool.Untrusted {
		t.taint() // W01-SEC-09a: outside text is now in this turn
	}
	data, truncated := resultJSON(res)
	t.toolRow(ctx, tool, class, *call, StepOK, res.Summary, &resultRow{data: data, truncated: truncated, links: res.Links, card: cardOf(res)}, nil, nil)
	if res.Data == nil {
		return res.Summary, nil
	}
	return string(data), nil
}

// callTool runs a tool inside a workspace transaction (§7.1).
func (s *Service) callTool(ctx context.Context, tool Tool, tc ToolCtx, input json.RawMessage) (res ToolResult, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%s failed: %v", tool.Name, r)
		}
	}()
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tc.Ctx = ctx
		var e error
		res, e = tool.Run(tc, input)
		return e
	})
	if err == nil && res.Summary == "" {
		res.Summary = summarize(res.Data)
	}
	return res, err
}

type resultRow struct {
	data      json.RawMessage
	truncated bool
	links     []Link
	card      json.RawMessage // Data.card: a module's card, kept on the tool row so it renders after a reload
}

// MaxCardBytes caps a card kept in a tool row's parts; a larger one is
// left out (the row keeps its summary, and the model still read the data).
const MaxCardBytes = 64 << 10

// cardOf is the result's Data.card (a module's own card for its renderer),
// as JSON, or nil when there is none or it is too large to keep.
func cardOf(res ToolResult) json.RawMessage {
	if res.Data == nil {
		return nil
	}
	b, err := json.Marshal(res.Data)
	if err != nil {
		return nil
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(b, &obj) != nil {
		return nil
	}
	c, ok := obj["card"]
	if !ok || len(c) == 0 || string(c) == "null" || len(c) > MaxCardBytes {
		return nil
	}
	return c
}

func resultJSON(res ToolResult) (json.RawMessage, bool) {
	v := res.Data
	if v == nil {
		v = map[string]any{"summary": res.Summary}
	}
	b, err := json.Marshal(v)
	if err != nil {
		b, _ = json.Marshal(map[string]any{"summary": res.Summary})
	}
	if len(b) > maxResultBytes {
		cut, _ := json.Marshal(map[string]any{"truncated": true, "text": string(b[:maxResultBytes-256])})
		return cut, true
	}
	return b, false
}

// toolRow writes one tool message and its step, and emits tool.result.
func (t *turn) toolRow(ctx context.Context, tool Tool, class platform.ActionClass, call llm.Block, status, summary string, res *resultRow, approval *uuid.UUID, card map[string]any, stepID ...uuid.UUID) {
	bg := context.WithoutCancel(ctx)
	args := redact(call.Input, tool.secrets)
	links := []Link{}
	var data json.RawMessage
	truncated := false
	if res != nil {
		data, truncated = res.data, res.truncated
		if res.links != nil {
			links = res.links
		}
	}
	part := map[string]any{"type": "tool", "run_id": t.run.ID, "step": t.stepNo, "tool": tool.Name, "class": class,
		"args": json.RawMessage(args), "args_summary": argsSummary(args), "status": status, "summary": clip(summary, 500), "links": links}
	if res != nil && len(res.card) > 0 {
		part["card"] = res.card
	}
	parts := []map[string]any{part}
	if card != nil {
		part["approval_id"] = card["id"]
		parts = append(parts, map[string]any{"type": "approval", "approval": card})
	}
	name, cls := tool.Name, string(class)
	useID := call.ToolUseID
	var row Message
	err := t.s.d.Tx(bg, func(ctx context.Context, tx pgx.Tx) error {
		var msgID *uuid.UUID
		if t.thread.ID != uuid.Nil {
			if _, err := lockThread(ctx, tx, t.thread.ID); err != nil {
				return err
			}
			aid, rid := t.agent.ID, t.run.ID
			m, err := insertMessage(ctx, tx, t.job.WorkspaceID, t.thread.ID, newMessage{role: RoleTool, content: clip(summary, 2000),
				agentID: &aid, runID: &rid, parts: parts})
			if err != nil {
				return err
			}
			msgID = &m.ID
			row = m
		}
		now := t.s.now()
		var fin *time.Time
		if status != StepPendingApproval {
			fin = &now
		}
		n := newStep{run: t.run.ID, kind: "tool", status: status, summary: summary, tool: &name, toolUseID: &useID, class: &cls,
			args: args, result: data, truncated: truncated, approval: approval, message: msgID, started: now, finished: fin}
		if len(stepID) > 0 {
			n.id = stepID[0]
		}
		_, err := insertStep(ctx, tx, t.job.WorkspaceID, n)
		return err
	})
	if err != nil {
		t.s.d.Log.Error("agents: tool row", "run", t.run.ID, "tool", tool.Name, "err", err)
	}
	if status != StepPendingApproval {
		t.emit(EvToolResult, map[string]any{"run_id": t.run.ID, "step": t.stepNo, "tool": tool.Name, "status": status, "summary": clip(summary, 500), "links": links}, 0)
	}
	if row.ID != uuid.Nil {
		t.emit(EvMessageCreated, row, row.Seq)
	}
}

// ---- approvals: run once on approve, then resume; reject and expire rows ----

type approvalPayload struct {
	Tool      string          `json:"tool"`
	Class     string          `json:"class"`
	Args      json.RawMessage `json:"args"`
	AgentID   uuid.UUID       `json:"agent_id"`
	AgentName string          `json:"agent_name"`
	RunID     uuid.UUID       `json:"run_id"`
	ThreadID  *uuid.UUID      `json:"thread_id"`
	StepID    uuid.UUID       `json:"step_id"`
}

// executeApproval is the kind executor: the platform calls it at most once
// per approval (in-flight lock, write-once executed_at). It runs the tool
// with the exact approved args, writes the tool row and starts the resume run.
func (s *Service) executeApproval(ctx context.Context, ap platform.Approval) (any, error) {
	var p approvalPayload
	if err := json.Unmarshal(ap.Payload, &p); err != nil {
		return nil, fmt.Errorf("approval payload: %w", err)
	}
	tool, ok := LookupTool(s.d, p.Tool)
	if !ok {
		return nil, fmt.Errorf("the tool %s is no longer available", p.Tool)
	}
	p.Args, _ = RedactArgs(p.Args) // W01-SEC-09e, also for rows queued before it
	sc, _ := platform.ScopeFrom(ctx)
	var step Step
	var run Run
	var thread Thread
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if step, err = stepByApproval(ctx, tx, ap.ID); err != nil {
			return err
		}
		if run, err = getRun(ctx, tx, step.RunID); err != nil {
			return err
		}
		if run.ThreadID != nil {
			if thread, err = getThread(ctx, tx, *run.ThreadID); err != nil {
				return err
			}
		}
		moved, err := moveStep(ctx, tx, step.ID, StepPendingApproval, StepApproved, "Approved, running", nil, false, s.now())
		if err != nil {
			return err
		}
		if !moved {
			return fmt.Errorf("this call is no longer waiting for approval (it is %s)", step.Status)
		}
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errors.New("only the person whose chat asked can approve this call")
	}
	if err != nil {
		return nil, err
	}
	actx := platform.AgentScope(ctx, p.AgentID.String())
	tc := ToolCtx{Ctx: actx, WorkspaceID: sc.WorkspaceID.String(), AgentID: p.AgentID.String(), RunID: run.ID.String(), UserID: sc.UserID, Deps: s.d}
	if thread.ID != uuid.Nil {
		tc.ThreadID = thread.ID.String()
	}
	var resv *platform.Reservation
	class := platform.ActionClass(p.Class)
	if class == platform.ClassSpend && tool.Estimate != nil {
		if est, err := tool.Estimate(tc, p.Args); err == nil {
			kind := est.Kind
			if kind == "" {
				kind = platform.UsageOther
			}
			r, err := s.d.Spend.Reserve(actx, platform.SpendRequest{
				Scope:         platform.SpendScope{Kind: kind, Module: tool.Module, AgentID: &p.AgentID, UserID: sc.UserID},
				EstimateCents: est.Cents, Statement: est.Statement, Confirmed: true, Live: est.Live,
			})
			if err != nil {
				s.finishApprovedStep(ctx, step, run, thread, tool, StepError, platform.AsError(err).Message, nil, ap)
				return nil, err
			}
			resv = r
		}
	}
	res, runErr := s.callTool(actx, tool, tc, p.Args)
	if resv != nil {
		if runErr != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
		} else {
			var usage *uuid.UUID
			if len(res.Usage) > 0 {
				usage = &res.Usage[0].UsageEventID
			}
			_ = s.d.Spend.Settle(context.WithoutCancel(ctx), resv, resv.BaseCents, usage)
		}
	}
	if runErr != nil {
		s.finishApprovedStep(ctx, step, run, thread, tool, StepError, clip(runErr.Error(), 2000), nil, ap)
		return nil, runErr
	}
	data, truncated := resultJSON(res)
	s.finishApprovedStep(ctx, step, run, thread, tool, StepOK, res.Summary, &resultRow{data: data, truncated: truncated, links: res.Links, card: cardOf(res)}, ap)
	return map[string]any{"summary": res.Summary, "links": res.Links}, nil
}

// finishApprovedStep records an approved call's outcome and resumes the turn.
func (s *Service) finishApprovedStep(ctx context.Context, step Step, run Run, thread Thread, tool Tool, status, summary string, res *resultRow, ap platform.Approval) {
	bg := context.WithoutCancel(ctx)
	var data, card json.RawMessage
	truncated := false
	links := []Link{}
	if res != nil {
		data, truncated, card = res.data, res.truncated, res.card
		if res.links != nil {
			links = res.links
		}
	}
	var msg Message
	_ = s.d.Tx(bg, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := moveStep(ctx, tx, step.ID, StepApproved, status, summary, data, truncated, s.now()); err != nil {
			return err
		}
		if step.MessageID != nil {
			m, err := s.patchToolMessage(ctx, tx, *step.MessageID, status, summary, links, string(platform.ApprovalApproved), nil, card)
			if err != nil {
				return err
			}
			msg = m
		}
		return settleWaitingRun(ctx, tx, run.ID)
	})
	if thread.ID != uuid.Nil {
		st := s.streams.get(thread.ID)
		st.emit(EvApprovalDecided, map[string]any{"approval_id": ap.ID, "status": platform.ApprovalApproved}, 0)
		st.emit(EvToolResult, map[string]any{"run_id": run.ID, "step": step.Seq, "tool": tool.Name, "status": status, "summary": clip(summary, 500), "links": links}, 0)
		if msg.ID != uuid.Nil {
			st.emit(EvMessageCreated, msg, 0)
		}
	}
	extra := fmt.Sprintf("[approval] The call to %s was approved and ran. It returned: %s\nTell the person what happened.", tool.Name, clip(summary, 2000))
	if status == StepError {
		extra = fmt.Sprintf("[approval] The call to %s was approved but failed: %s\nTell the person; don't claim it worked.", tool.Name, clip(summary, 2000))
	}
	s.resume(ctx, run, extra)
	s.watch.forget(ap.ID)
}

// patchToolMessage updates a tool row's tool and approval parts.
func (s *Service) patchToolMessage(ctx context.Context, tx pgx.Tx, id uuid.UUID, status, summary string, links []Link, apStatus string, reason *string, card ...json.RawMessage) (Message, error) {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT parts FROM fos_messages WHERE id = $1`, id).Scan(&raw); err != nil {
		return Message{}, err
	}
	var parts []map[string]any
	_ = json.Unmarshal(raw, &parts)
	for _, p := range parts {
		switch p["type"] {
		case "tool":
			p["status"], p["summary"] = status, clip(summary, 500)
			if links != nil {
				p["links"] = links
			}
			if len(card) > 0 && len(card[0]) > 0 {
				p["card"] = card[0]
			}
		case "approval":
			if a, ok := p["approval"].(map[string]any); ok {
				a["status"] = apStatus
				if reason != nil {
					a["reason"] = *reason
				}
			}
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE fos_messages SET content = $2 WHERE id = $1`, id, clip(summary, 2000)); err != nil {
		return Message{}, err
	}
	return setMessageParts(ctx, tx, id, parts)
}

// resume starts the resume run (parent_run_id) that reports the outcome.
func (s *Service) resume(ctx context.Context, parent Run, extra string) {
	sc, _ := platform.ScopeFrom(ctx)
	user := sc.UserID
	if parent.visibility != nil {
		user = *parent.visibility
	}
	var run Run
	err := s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		pid := parent.ID
		run, err = insertRun(ctx, tx, sc.WorkspaceID, newRun{agent: parent.AgentID, thread: parent.ThreadID, trigger: parent.TriggerMessageID,
			parent: &pid, kind: TriggerResume, status: RunQueued, routedReason: parent.routedReason, by: nullable(user), visibility: parent.visibility})
		return err
	})
	if err != nil {
		s.d.Log.Error("agents: resume run", "parent", parent.ID, "err", err)
		return
	}
	s.enqueueJob(runJob{RunID: run.ID, WorkspaceID: sc.WorkspaceID, AgentID: run.AgentID, ThreadID: run.ThreadID, UserID: user, Role: sc.Role, Extra: extra})
}

// reconcile settles one step whose approval was rejected, expired or
// cancelled (from any door: the chat, Home, the expiry sweep). It is
// idempotent: only the call that moves the step writes the row.
func (s *Service) reconcile(ctx context.Context, approvalID uuid.UUID) {
	ap, err := s.d.Approvals.Get(ctx, approvalID)
	if err != nil || ap.Status == platform.ApprovalPending || ap.Status == platform.ApprovalApproved {
		return
	}
	var step Step
	var run Run
	var thread Thread
	var msg Message
	to := map[platform.ApprovalStatus]string{platform.ApprovalRejected: StepRejected, platform.ApprovalExpired: StepExpired, platform.ApprovalCancelled: StepCancelled}[ap.Status]
	summary := map[string]string{StepRejected: "Rejected", StepExpired: "Expired", StepCancelled: "Cancelled"}[to]
	if ap.Status == platform.ApprovalRejected && ap.Reason != nil && strings.TrimSpace(*ap.Reason) != "" {
		summary = "Rejected: " + strings.TrimSpace(*ap.Reason)
	}
	moved := false
	err = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if step, err = stepByApproval(ctx, tx, approvalID); err != nil {
			return err
		}
		if run, err = getRun(ctx, tx, step.RunID); err != nil {
			return err
		}
		if run.ThreadID != nil {
			if thread, err = getThread(ctx, tx, *run.ThreadID); err != nil {
				return err
			}
		}
		if moved, err = moveStep(ctx, tx, step.ID, StepPendingApproval, to, summary, nil, false, s.now()); err != nil || !moved {
			return err
		}
		if step.MessageID != nil {
			if msg, err = s.patchToolMessage(ctx, tx, *step.MessageID, to, summary, nil, string(ap.Status), ap.Reason); err != nil {
				return err
			}
		}
		return settleWaitingRun(ctx, tx, run.ID)
	})
	if err != nil || !moved {
		return
	}
	s.watch.forget(approvalID)
	if thread.ID != uuid.Nil {
		st := s.streams.get(thread.ID)
		st.emit(EvApprovalDecided, map[string]any{"approval_id": approvalID, "status": ap.Status, "reason": ap.Reason}, 0)
		st.emit(EvToolResult, map[string]any{"run_id": run.ID, "step": step.Seq, "tool": deref(step.ToolName), "status": to, "summary": summary, "links": []Link{}}, 0)
		if msg.ID != uuid.Nil {
			st.emit(EvMessageCreated, msg, 0)
		}
	}
	if ap.Status == platform.ApprovalRejected {
		s.resume(ctx, run, fmt.Sprintf("[approval] The call to %s was rejected: %s\nTell the person; it did not run.",
			deref(step.ToolName), strings.TrimPrefix(summary, "Rejected: ")))
	}
}

// reconcileThread settles every decided approval in a thread (a backstop
// for decisions this process didn't see: another server, a restart).
func (s *Service) reconcileThread(ctx context.Context, thread uuid.UUID) {
	var steps []Step
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		steps, err = pendingStepsInThread(ctx, tx, thread)
		return err
	}); err != nil {
		return
	}
	for _, st := range steps {
		s.reconcile(ctx, *st.ApprovalID)
	}
}

// approvalWatch follows the workspace event stream while chat approvals are
// pending, so a reject or an expiry from any door settles the tool row and
// resumes the turn at once.
type approvalWatch struct {
	s       *Service
	mu      sync.Mutex
	pending map[uuid.UUID]map[uuid.UUID]string // workspace -> approval -> user the turn acts for
	running map[uuid.UUID]bool
}

func newApprovalWatch(s *Service) *approvalWatch {
	return &approvalWatch{s: s, pending: map[uuid.UUID]map[uuid.UUID]string{}, running: map[uuid.UUID]bool{}}
}

func (w *approvalWatch) track(ws, approval uuid.UUID, user string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.pending[ws] == nil {
		w.pending[ws] = map[uuid.UUID]string{}
	}
	w.pending[ws][approval] = user
	if w.running[ws] {
		return
	}
	w.running[ws] = true
	sub := w.s.d.Events.Subscribe(ws)
	go w.loop(ws, sub)
}

func (w *approvalWatch) forget(approval uuid.UUID) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, m := range w.pending {
		delete(m, approval)
	}
}

func (w *approvalWatch) loop(ws uuid.UUID, sub *platform.Subscription) {
	defer sub.Close()
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case ev, ok := <-sub.C:
			if !ok {
				// Fell behind: settle what we know, then follow again.
				w.sweep(ws)
				sub = w.s.d.Events.Subscribe(ws)
				continue
			}
			if ev.Topic != platform.TopicApprovals || ev.SubjectID == nil {
				continue
			}
			switch ev.Type {
			case "approval.rejected", "approval.expired", "approval.cancelled":
			default:
				continue
			}
			id, err := uuid.Parse(*ev.SubjectID)
			if err != nil {
				continue
			}
			w.mu.Lock()
			user, ok := w.pending[ws][id]
			w.mu.Unlock()
			if ok {
				ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "agents.approvals", UserID: user})
				w.s.reconcile(ctx, id)
			}
		case <-tick.C:
		}
		w.mu.Lock()
		if len(w.pending[ws]) == 0 {
			delete(w.pending, ws)
			w.running[ws] = false
			w.mu.Unlock()
			return
		}
		w.mu.Unlock()
	}
}

func (w *approvalWatch) sweep(ws uuid.UUID) {
	w.mu.Lock()
	ids := map[uuid.UUID]string{}
	for k, v := range w.pending[ws] {
		ids[k] = v
	}
	w.mu.Unlock()
	for id, user := range ids {
		ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "agents.approvals", UserID: user})
		w.s.reconcile(ctx, id)
	}
}
