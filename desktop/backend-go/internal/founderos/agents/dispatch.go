package agents

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Dispatch and receipts (§6.6). "A receipt always means a change": a
// dispatch is written, with exactly one receipt, only once the work was
// accepted. A refused dispatch returns the real error (502 carries the
// provider's message) and writes nothing.
//
//   - To an agent: a task (owner_kind agent) and a dispatch run on it;
//     "Sent to {agent} as a task", linking to the run in the agent sheet.
//   - To a computer: R3 applies. A command on a running computer is write
//     (the person's own send is the approval, and the compute budget is
//     checked); one that needs waking is spend, and dispatch never wakes a
//     machine, so it answers 409 not_live with M06's sentence. M06's Exec
//     runs it (cloud computers only; wrong_kind for Macs, output capped at
//     1 MB); "Running on {computer}", linking to the computer page.

// DispatchTimeoutSec bounds a computer dispatch's command.
var DispatchTimeoutSec = 60

// Dispatch is POST /agents/dispatch.
func (s *Service) Dispatch(ctx context.Context, in DispatchInput) (Receipt, error) {
	r, _, err := s.dispatch(ctx, in, "")
	return r, err
}

// dispatch does the work; posted is the /dispatch message's text when it
// came from a thread (stored with the receipt, never on a refusal).
func (s *Service) dispatch(ctx context.Context, in DispatchInput, posted string) (Receipt, *Message, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Receipt{}, nil, platform.ErrNoScope
	}
	req := strings.TrimSpace(in.Request)
	switch {
	case req == "":
		return Receipt{}, nil, platform.BadRequest("empty_request", "Say what to hand off.")
	case utf8.RuneCountInString(req) > 4000:
		return Receipt{}, nil, platform.BadRequest("request_too_long", "Keep a dispatch under 4,000 characters.")
	}
	var thread *Thread
	if in.ThreadID != nil {
		t, err := s.GetThread(ctx, *in.ThreadID)
		if err != nil {
			return Receipt{}, nil, err
		}
		if t.ArchivedAt != nil {
			return Receipt{}, nil, platform.Conflict("thread_archived", "This thread is archived.")
		}
		thread = &t
	}
	switch in.Target.Kind {
	case TargetAgent:
		return s.dispatchAgent(ctx, sc, in, req, thread, posted)
	case TargetComputer:
		return s.dispatchComputer(ctx, sc, in, req, thread, posted)
	}
	return Receipt{}, nil, platform.BadRequest("invalid_target", "target.kind must be agent or computer.")
}

func (s *Service) dispatchAgent(ctx context.Context, sc platform.Scope, in DispatchInput, req string, thread *Thread, posted string) (Receipt, *Message, error) {
	var a Agent
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		a, err = getAgent(ctx, tx, in.Target.ID)
		return notFound(err)
	}); err != nil {
		return Receipt{}, nil, err
	}
	if a.State != StateActive {
		return Receipt{}, nil, platform.Conflict("agent_paused", fmt.Sprintf("%s is %s, so it can't take work.", a.Name, a.State))
	}
	if err := s.requireModel(ctx); err != nil {
		return Receipt{}, nil, err
	}
	resv, err := s.reserveTurn(ctx, a, len(req), in.Confirm, "Dispatching to "+a.Name)
	if err != nil {
		return Receipt{}, nil, err
	}
	var vis *string
	if thread != nil && thread.Kind == KindDirect {
		vis = thread.OwnerUserID
	}
	text := "Sent to " + a.Name + " as a task"
	var out Receipt
	var userMsg, receiptMsg Message
	var run Run
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if thread != nil {
			if _, err := lockThread(ctx, tx, thread.ID); err != nil {
				return notFound(err)
			}
		}
		var msgID *uuid.UUID
		if thread != nil && posted != "" {
			author := sc.UserID
			m, err := insertMessage(ctx, tx, sc.WorkspaceID, thread.ID, newMessage{role: RoleUser, content: posted, status: MsgDone, author: &author})
			if err != nil {
				return err
			}
			userMsg, msgID = m, &m.ID
		}
		aid := a.ID
		taskID, err := insertTask(ctx, tx, sc.WorkspaceID, Task{AgentID: &aid, OwnerKind: OwnerAgent, Title: firstLine(req, 200), Detail: req,
			Status: TaskDoing, Priority: "normal", Source: "dispatch", CreatedBy: actorName(sc)})
		if err != nil {
			return err
		}
		var tid *uuid.UUID
		if thread != nil {
			id := thread.ID
			tid = &id
		}
		did, err := insertDispatch(ctx, tx, sc.WorkspaceID, newDispatch{thread: tid, message: msgID, kind: TargetAgent, target: a.ID, targetName: a.Name,
			request: req, task: &taskID, status: DispatchRunning, text: text, href: "/agents?agent=" + a.ID.String(), by: actorName(sc), visibility: vis})
		if err != nil {
			return err
		}
		reason := ReasonDispatch
		run, _, err = s.startWorkRun(ctx, tx, workRun{agent: a, kind: TriggerDispatch, task: &taskID, dispatch: &did, reason: &reason,
			visibility: vis, prompt: "Dispatched to you as a task:\n" + req + "\nDo it, then reply with what you did in a sentence or two."})
		if err != nil {
			return err
		}
		if err := setTaskRun(ctx, tx, taskID, run.ID, TaskDoing); err != nil {
			return err
		}
		href := runHref(a.ID, run.ID)
		var rmid *uuid.UUID
		if thread != nil {
			m, err := s.receiptRow(ctx, tx, sc, thread.ID, did, text, href, DispatchRunning, &a.ID, &run.ID)
			if err != nil {
				return err
			}
			receiptMsg, rmid = m, &m.ID
		}
		if err := setDispatchRefs(ctx, tx, did, &taskID, &run.ID, rmid, href); err != nil {
			return err
		}
		if thread != nil {
			if err := s.threadActivity(ctx, tx, *thread, "message.created"); err != nil {
				return err
			}
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "dispatch.accepted", SubjectKind: "dispatch",
			SubjectID: did.String(), Summary: text + ".", Data: map[string]any{"agent_id": a.ID, "run_id": run.ID, "task_id": taskID}}); err != nil {
			return err
		}
		out, err = getReceipt(ctx, tx, did)
		return err
	})
	if err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
		return Receipt{}, nil, err
	}
	s.hold(run.ID, resv)
	s.emitReceipt(thread, userMsg, receiptMsg, out)
	var um *Message
	if userMsg.ID != uuid.Nil {
		um = &userMsg
	}
	return out, um, nil
}

func (s *Service) dispatchComputer(ctx context.Context, sc platform.Scope, in DispatchInput, req string, thread *Thread, posted string) (Receipt, *Message, error) {
	cb := s.compute()
	if cb == nil {
		return Receipt{}, nil, platform.NotConfigured("FounderOS Compute", "/connections#miosa")
	}
	c, err := cb.Computer(ctx, in.Target.ID)
	if err != nil {
		return Receipt{}, nil, err
	}
	if !c.Cloud {
		return Receipt{}, nil, platform.Conflict("wrong_kind", "Macs take work through the worker, so a dispatch can't run on one.")
	}
	if !c.Running {
		return Receipt{}, nil, platform.Conflict("not_live", fmt.Sprintf("%s is %s. Wake it from Compute first; waking it is a spend.", c.Name, c.Status))
	}
	cid := c.ID
	resv, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{
		Scope:     platform.SpendScope{Kind: platform.UsageCompute, Module: Module, ComputerID: &cid, UserID: sc.UserID},
		Statement: fmt.Sprintf("Running a command on %s uses its compute time.", c.Name), Confirmed: in.Confirm,
	})
	if err != nil {
		return Receipt{}, nil, err
	}
	defer func() { _ = s.d.Spend.Release(context.WithoutCancel(ctx), resv) }()
	res, err := cb.Exec(ctx, sc, c.ID, req, DispatchTimeoutSec)
	if err != nil {
		return Receipt{}, nil, err
	}
	status := DispatchDone
	if res.ExitCode != 0 {
		status = DispatchFailed
	}
	result := fmt.Sprintf("exit %d", res.ExitCode)
	if line := firstLine(res.Stdout, 300); line != "" {
		result += ": " + line
	} else if line := firstLine(res.Stderr, 300); line != "" {
		result += ": " + line
	}
	if res.Truncated {
		result += " (output truncated)"
	}
	var vis *string
	if thread != nil && thread.Kind == KindDirect {
		vis = thread.OwnerUserID
	}
	text := "Running on " + c.Name
	href := "/compute/" + c.ID.String()
	ref := c.ID.String()
	var out Receipt
	var userMsg, receiptMsg Message
	err = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		var tid, msgID *uuid.UUID
		if thread != nil {
			if _, err := lockThread(ctx, tx, thread.ID); err != nil {
				return notFound(err)
			}
			id := thread.ID
			tid = &id
			if posted != "" {
				author := sc.UserID
				m, err := insertMessage(ctx, tx, sc.WorkspaceID, thread.ID, newMessage{role: RoleUser, content: posted, status: MsgDone, author: &author})
				if err != nil {
					return err
				}
				userMsg, msgID = m, &m.ID
			}
		}
		did, err := insertDispatch(ctx, tx, sc.WorkspaceID, newDispatch{thread: tid, message: msgID, kind: TargetComputer, target: c.ID, targetName: c.Name,
			request: req, computeRef: &ref, status: status, result: result, text: text, href: href, by: actorName(sc), visibility: vis})
		if err != nil {
			return err
		}
		if thread != nil {
			m, err := s.receiptRow(ctx, tx, sc, thread.ID, did, text, href, status, nil, nil)
			if err != nil {
				return err
			}
			receiptMsg = m
			if err := setDispatchRefs(ctx, tx, did, nil, nil, &m.ID, ""); err != nil {
				return err
			}
			if err := s.threadActivity(ctx, tx, *thread, "message.created"); err != nil {
				return err
			}
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "dispatch.accepted", SubjectKind: "dispatch",
			SubjectID: did.String(), Summary: fmt.Sprintf("%s (%s).", text, result), Data: map[string]any{"computer_id": c.ID, "exit_code": res.ExitCode}}); err != nil {
			return err
		}
		out, err = getReceipt(ctx, tx, did)
		return err
	})
	if err != nil {
		return Receipt{}, nil, err
	}
	s.emitReceipt(thread, userMsg, receiptMsg, out)
	var um *Message
	if userMsg.ID != uuid.Nil {
		um = &userMsg
	}
	return out, um, nil
}

// receiptRow writes the dispatch's one receipt message into its thread.
func (s *Service) receiptRow(ctx context.Context, tx pgx.Tx, sc platform.Scope, thread, dispatch uuid.UUID, text, href, status string, agent, run *uuid.UUID) (Message, error) {
	part := map[string]any{"type": "receipt", "dispatch_id": dispatch, "text": text, "href": href, "status": status, "ok": status != DispatchFailed}
	return insertMessage(ctx, tx, sc.WorkspaceID, thread, newMessage{role: RoleReceipt, content: text, agentID: agent, runID: run,
		parts: []map[string]any{part}, routeReason: ptr(ReasonDispatch)})
}

func (s *Service) emitReceipt(thread *Thread, userMsg, receiptMsg Message, r Receipt) {
	if thread == nil {
		return
	}
	st := s.streams.get(thread.ID)
	if userMsg.ID != uuid.Nil {
		st.emit(EvMessageCreated, userMsg, userMsg.Seq)
	}
	if receiptMsg.ID != uuid.Nil {
		st.emit(EvMessageCreated, receiptMsg, receiptMsg.Seq)
		st.emit(EvReceipt, map[string]any{"message_id": receiptMsg.ID, "text": r.Text, "href": r.Href, "dispatch_id": r.ID}, 0)
	}
}

func actorName(sc platform.Scope) string {
	if sc.UserID != "" {
		return sc.UserID
	}
	_, id := sc.ActorRef()
	if id == "" {
		return "system"
	}
	return id
}

// ---- the /dispatch and /broadcast commands (explicit prefixes only) ----

var (
	dispatchAgentRe    = regexp.MustCompile(`^/dispatch\s+@(\S+)\s+([\s\S]+)$`)
	dispatchComputerRe = regexp.MustCompile(`^/dispatch\s+computer:("[^"]+"|\S+)\s+([\s\S]+)$`)
	broadcastRe        = regexp.MustCompile(`^/broadcast\s+([\s\S]+)$`)
)

// command runs /dispatch or /broadcast typed in a thread. ok is false when
// the text isn't one of them (it is a normal message then).
func (s *Service) command(ctx context.Context, t Thread, content string, confirm bool) (PostResult, bool, error) {
	switch slashCommand(content) {
	case "broadcast":
		if t.Kind != KindTeam {
			return PostResult{}, true, platform.BadRequest("command_team_only", "/broadcast works in the team thread.")
		}
		m := broadcastRe.FindStringSubmatch(content)
		if m == nil {
			return PostResult{}, true, platform.BadRequest("bad_command", "Write /broadcast and then the message.")
		}
		_, msg, err := s.broadcast(ctx, BroadcastInput{Message: strings.TrimSpace(m[1]), Confirm: confirm})
		if err != nil {
			return PostResult{}, true, err
		}
		return PostResult{Message: msg, Stream: "/api/v1/fos/threads/" + t.ID.String() + "/stream"}, true, nil
	case "dispatch":
		in := DispatchInput{ThreadID: &t.ID, Confirm: confirm}
		if m := dispatchComputerRe.FindStringSubmatch(content); m != nil {
			cb := s.compute()
			if cb == nil {
				return PostResult{}, true, platform.NotConfigured("FounderOS Compute", "/connections#miosa")
			}
			c, err := cb.FindByName(ctx, strings.Trim(m[1], `"`))
			if err != nil {
				var pe *platform.Error
				if errors.As(err, &pe) && pe.Status == 404 {
					return PostResult{}, true, platform.BadRequest("unknown_computer", fmt.Sprintf("There is no computer called %s.", strings.Trim(m[1], `"`)))
				}
				return PostResult{}, true, err
			}
			in.Target.Kind, in.Target.ID, in.Request = TargetComputer, c.ID, m[2]
		} else if m := dispatchAgentRe.FindStringSubmatch(content); m != nil {
			a, err := s.agentByToken(ctx, m[1])
			if err != nil {
				return PostResult{}, true, err
			}
			in.Target.Kind, in.Target.ID, in.Request = TargetAgent, a.ID, m[2]
		} else {
			return PostResult{}, true, platform.BadRequest("bad_command", "Write /dispatch @agent <request> or /dispatch computer:<name> <request>.")
		}
		r, msg, err := s.dispatch(ctx, in, content)
		if err != nil {
			return PostResult{}, true, err
		}
		out := PostResult{RunID: r.RunID, Stream: "/api/v1/fos/threads/" + t.ID.String() + "/stream"}
		if msg != nil {
			out.Message = *msg
		}
		return out, true, nil
	}
	return PostResult{}, false, nil
}

// agentByToken matches an @token like routing does: id, slug or name-slug.
func (s *Service) agentByToken(ctx context.Context, token string) (Agent, error) {
	tok := strings.ToLower(strings.TrimSpace(token))
	var out Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		list, err := listAgents(ctx, tx, AgentFilter{}, "", 0)
		if err != nil {
			return err
		}
		for _, a := range list {
			if a.ID.String() == tok || a.Slug == tok || Slugify(a.Name) == tok {
				out = a
				return nil
			}
		}
		return platform.BadRequest("unknown_agent", fmt.Sprintf("There is no agent called @%s.", token))
	})
	return out, err
}
