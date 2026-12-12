package agents

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Limits (§4, §5.3).
const (
	MaxUserContent   = 32000
	MaxScreenSummary = 4000
	MessagesPage     = 50
)

// TeamThread returns the workspace team thread, created on first read.
func (s *Service) TeamThread(ctx context.Context) (Thread, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Thread{}, platform.ErrNoScope
	}
	var t Thread
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		t, err = teamThread(ctx, tx, sc.WorkspaceID, sc.UserID)
		return err
	})
	return t, err
}

// OpenDirect is POST /threads: the caller's direct thread with an agent
// (one per agent and context_key), existing or new.
func (s *Service) OpenDirect(ctx context.Context, agentID uuid.UUID, contextKey *string) (Thread, bool, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Thread{}, false, platform.ErrNoScope
	}
	if sc.UserID == "" {
		return Thread{}, false, platform.Forbidden("user_required", "Only a person has direct threads.")
	}
	if contextKey != nil {
		k := strings.TrimSpace(*contextKey)
		if k == "" {
			contextKey = nil
		} else if utf8.RuneCountInString(k) > 120 {
			return Thread{}, false, platform.BadRequest("invalid_context_key", "context_key is at most 120 characters.")
		} else {
			contextKey = &k
		}
	}
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	var t Thread
	var created bool
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, agentID)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.BadRequest("unknown_agent", "That agent doesn't exist in this workspace.")
		}
		if err != nil {
			return err
		}
		if a.State == StateArchived {
			return platform.Conflict("agent_archived", fmt.Sprintf("%s is archived.", a.Name))
		}
		t, created, err = insertDirect(ctx, tx, sc.WorkspaceID, sc.UserID, agentID, contextKey, a.Name)
		return err
	})
	return t, created, err
}

// ListThreads is GET /threads: team first, then newest.
func (s *Service) ListThreads(ctx context.Context, kind string, agentID *uuid.UUID, contextKey *string) ([]Thread, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var out []Thread
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if kind == "" || kind == KindTeam {
			if _, err := teamThread(ctx, tx, sc.WorkspaceID, sc.UserID); err != nil {
				return err
			}
		}
		var err error
		out, err = listThreads(ctx, tx, threadFilter{kind: kind, agentID: agentID, contextKey: contextKey})
		return err
	})
	return out, err
}

// GetThread is one visible thread (404 for another member's direct thread).
func (s *Service) GetThread(ctx context.Context, id uuid.UUID) (Thread, error) {
	var t Thread
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		t, err = getThread(ctx, tx, id)
		return notFound(err)
	})
	return t, err
}

// Messages is GET /threads/:id/messages: oldest first, 50 back from before_seq.
// It also settles any approval decided elsewhere (Home, expiry) first.
func (s *Service) Messages(ctx context.Context, id uuid.UUID, beforeSeq int64, limit int) ([]Message, *string, error) {
	if limit <= 0 || limit > 200 {
		limit = MessagesPage
	}
	if _, err := s.GetThread(ctx, id); err != nil {
		return nil, nil, err
	}
	s.reconcileThread(ctx, id)
	var out []Message
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listMessages(ctx, tx, id, beforeSeq, limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > limit {
		out = out[1:]
		c := fmt.Sprint(out[0].Seq)
		next = &c
	}
	if out == nil {
		out = []Message{}
	}
	return out, next, nil
}

// PostInput is POST /threads/:id/messages.
type PostInput struct {
	Content       string         `json:"content"`
	ScreenContext *ScreenContext `json:"screen_context"`
	Attachments   []string       `json:"attachments"`
	// Confirm answers a 412 from /broadcast or /dispatch (the person saw the cost).
	Confirm bool `json:"confirm"`
}

// capScreen applies the 4,000-char summary cap and basic hygiene.
func capScreen(c *ScreenContext) *ScreenContext {
	if c == nil {
		return nil
	}
	out := ScreenContext{Route: clip(strings.TrimSpace(c.Route), 300), Title: clip(strings.TrimSpace(c.Title), 200), Summary: clip(c.Summary, MaxScreenSummary)}
	for i, id := range c.SelectedIDs {
		if i >= 50 {
			break
		}
		out.SelectedIDs = append(out.SelectedIDs, clip(id, 120))
	}
	if out.SelectedIDs == nil {
		out.SelectedIDs = []string{}
	}
	return &out
}

// slashCommand is the explicit /word at the start (no intent detection).
func slashCommand(text string) string {
	if !strings.HasPrefix(text, "/") {
		return ""
	}
	w, _, _ := strings.Cut(text[1:], " ")
	return strings.ToLower(w)
}

func (s *Service) requireModel(ctx context.Context) error {
	if s.modelConfigured(ctx) {
		return nil
	}
	return &platform.Error{Status: 503, Code: "not_configured", Message: "Agent chat needs a model key.", Setup: "/connections#llm"}
}

// PostMessage stores the user message at receipt (team members see it at
// once; a failed run never deletes it), routes it and queues the turn.
func (s *Service) PostMessage(ctx context.Context, id uuid.UUID, in PostInput) (PostResult, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return PostResult{}, platform.ErrNoScope
	}
	t, err := s.GetThread(ctx, id)
	if err != nil {
		return PostResult{}, err
	}
	content := strings.TrimSpace(in.Content)
	switch {
	case content == "":
		return PostResult{}, platform.BadRequest("empty_message", "Type a message first.")
	case utf8.RuneCountInString(content) > MaxUserContent:
		return PostResult{}, platform.BadRequest("message_too_long", "Keep a message under 32,000 characters.")
	}
	if t.ArchivedAt != nil {
		return PostResult{}, platform.Conflict("thread_archived", "This thread is archived.")
	}
	// Explicit /dispatch and /broadcast only; an unknown /word is a message.
	if out, ok, err := s.command(ctx, t, content, in.Confirm); ok {
		return out, err
	}
	if err := s.requireModel(ctx); err != nil {
		return PostResult{}, err
	}
	attach, err := s.attachmentParts(ctx, in.Attachments)
	if err != nil {
		return PostResult{}, err
	}
	screen := capScreen(in.ScreenContext)
	rt, err := s.pickRoute(ctx, t, content, screen)
	if err != nil {
		return PostResult{}, err
	}
	var msg Message
	var run Run
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := lockThread(ctx, tx, id); err != nil {
			return notFound(err)
		}
		author := sc.UserID
		var err error
		n := newMessage{role: RoleUser, content: content, status: MsgSent, author: &author, screen: screen}
		if len(attach) > 0 {
			n.parts = attach
		}
		msg, err = insertMessage(ctx, tx, sc.WorkspaceID, id, n)
		if err != nil {
			return err
		}
		run, err = s.newChatRun(ctx, tx, t, msg.ID, rt, TriggerChat, nil)
		if err != nil {
			return err
		}
		return s.threadActivity(ctx, tx, t, "message.created")
	})
	if err != nil {
		return PostResult{}, err
	}
	s.streams.get(id).emit(EvMessageCreated, msg, msg.Seq)
	s.enqueue(ctx, run, rt.Note)
	rid := run.ID
	return PostResult{Message: msg, RunID: &rid, Stream: "/api/v1/fos/threads/" + id.String() + "/stream"}, nil
}

// pickRoute is direct (the thread's agent) or the Conductor's pick.
func (s *Service) pickRoute(ctx context.Context, t Thread, content string, screen *ScreenContext) (route, error) {
	if err := s.EnsureBuiltins(ctx); err != nil {
		return route{}, err
	}
	var agents []Agent
	var conductor Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if agents, err = activeAgents(ctx, tx); err != nil {
			return err
		}
		if t.Kind == KindDirect {
			a, err := getAgent(ctx, tx, *t.agentID)
			if err != nil {
				return notFound(err)
			}
			conductor = a
			return nil
		}
		conductor, err = getAgentByBuiltin(ctx, tx, ConductorKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.Conflict("conductor_missing", "The Conductor isn't set up in this workspace yet.")
		}
		return err
	})
	if err != nil {
		return route{}, err
	}
	if t.Kind == KindDirect {
		if conductor.State != StateActive {
			return route{}, platform.Conflict("agent_paused", fmt.Sprintf("%s is %s, so it can't answer.", conductor.Name, conductor.State))
		}
		return route{Agent: conductor, Reason: ReasonDirect, Text: content}, nil
	}
	if conductor.State != StateActive {
		// A paused Conductor still routes mentions; otherwise nobody answers.
		agents = append(agents, conductor)
	}
	title := ""
	if screen != nil {
		title = screen.Title
	}
	rt := s.routeTeam(ctx, content, agents, conductor, title)
	if rt.Agent.State != StateActive {
		return route{}, platform.Conflict("agent_paused", fmt.Sprintf("%s is %s, so it can't answer.", rt.Agent.Name, rt.Agent.State))
	}
	return rt, nil
}

// newChatRun queues a run for a user message (chat or retry).
func (s *Service) newChatRun(ctx context.Context, tx pgx.Tx, t Thread, msgID uuid.UUID, rt route, trigger string, parent *uuid.UUID) (Run, error) {
	sc, _ := platform.ScopeFrom(ctx)
	by := sc.UserID
	var vis *string
	if t.Kind == KindDirect {
		vis = t.OwnerUserID
	}
	reason := rt.Reason
	tid := t.ID
	return insertRun(ctx, tx, sc.WorkspaceID, newRun{
		agent: rt.Agent.ID, thread: &tid, trigger: &msgID, parent: parent, kind: trigger, status: RunQueued,
		routedReason: &reason, by: nullable(by), visibility: vis,
	})
}

// threadActivity writes the §6.5 threads event (ids only: a direct thread's
// content never goes on the workspace stream).
func (s *Service) threadActivity(ctx context.Context, tx pgx.Tx, t Thread, typ string) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
		Topic: platform.TopicThreads, Type: "thread." + strings.TrimPrefix(typ, "thread."), SubjectKind: "thread",
		SubjectID: t.ID.String(), Summary: "A chat thread changed.", Data: map[string]any{"kind": t.Kind},
	})
	return err
}

// Retry is POST /threads/:id/messages/:mid/retry: a new run on the author's
// message after a failed or stopped reply.
func (s *Service) Retry(ctx context.Context, threadID, msgID uuid.UUID) (uuid.UUID, error) {
	sc, _ := platform.ScopeFrom(ctx)
	t, err := s.GetThread(ctx, threadID)
	if err != nil {
		return uuid.Nil, err
	}
	var msg Message
	var prev []Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if msg, err = getMessage(ctx, tx, threadID, msgID); err != nil {
			return notFound(err)
		}
		prev, err = runsForMessage(ctx, tx, msgID)
		return err
	}); err != nil {
		return uuid.Nil, err
	}
	if msg.Role != RoleUser || deref(msg.AuthorUserID) != sc.UserID {
		return uuid.Nil, platform.Forbidden("author_only", "Only the person who sent a message can retry it.")
	}
	for _, r := range prev {
		if r.Status == RunQueued || r.Status == RunRunning {
			return uuid.Nil, platform.Conflict("run_in_flight", "A reply to this message is still running.")
		}
	}
	if err := s.requireModel(ctx); err != nil {
		return uuid.Nil, err
	}
	var rt route
	if len(prev) > 0 && t.Kind == KindTeam {
		last := prev[len(prev)-1]
		var a Agent
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			a, err = getAgent(ctx, tx, last.AgentID)
			return err
		}); err != nil {
			return uuid.Nil, err
		}
		if a.State != StateActive {
			return uuid.Nil, platform.Conflict("agent_paused", fmt.Sprintf("%s is %s, so it can't answer.", a.Name, a.State))
		}
		rt = route{Agent: a, Reason: deref(last.routedReason)}
		if rt.Reason == "" {
			rt.Reason = ReasonFallback
		}
	} else if rt, err = s.pickRoute(ctx, t, msg.Content, msg.ScreenContext); err != nil {
		return uuid.Nil, err
	}
	var run Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = s.newChatRun(ctx, tx, t, msgID, rt, TriggerChat, nil)
		return err
	}); err != nil {
		return uuid.Nil, err
	}
	s.enqueue(ctx, run, "")
	return run.ID, nil
}

// EditLast is PATCH /threads/:id/messages/:mid (R13): the author edits their
// own last message. The replies it superseded are hidden, a reply in flight
// is stopped, and the turn runs again on the new text.
func (s *Service) EditLast(ctx context.Context, threadID, msgID uuid.UUID, content string) (PostResult, error) {
	sc, _ := platform.ScopeFrom(ctx)
	t, err := s.GetThread(ctx, threadID)
	if err != nil {
		return PostResult{}, err
	}
	content = strings.TrimSpace(content)
	var msg, last Message
	var prev []Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if msg, err = getMessage(ctx, tx, threadID, msgID); err != nil {
			return notFound(err)
		}
		if last, err = lastUserMessage(ctx, tx, threadID); err != nil {
			return notFound(err)
		}
		prev, err = runsForMessage(ctx, tx, msgID)
		return err
	}); err != nil {
		return PostResult{}, err
	}
	switch {
	case msg.Role != RoleUser || deref(msg.AuthorUserID) != sc.UserID:
		return PostResult{}, platform.Forbidden("author_only", "Only the person who sent a message can edit it.")
	case last.ID != msg.ID:
		return PostResult{}, platform.Conflict("not_last_message", "Only your last message can be edited, and only while it's the latest one.")
	case content == "":
		return PostResult{}, platform.BadRequest("empty_message", "Type a message first.")
	case utf8.RuneCountInString(content) > MaxUserContent:
		return PostResult{}, platform.BadRequest("message_too_long", "Keep a message under 32,000 characters.")
	}
	switch slashCommand(content) {
	case "dispatch", "broadcast":
		return PostResult{}, platform.BadRequest("command_not_editable", fmt.Sprintf("Send /%s as a new message; an edit can't run it.", slashCommand(content)))
	}
	if err := s.requireModel(ctx); err != nil {
		return PostResult{}, err
	}
	for _, r := range prev {
		if r.Status == RunQueued || r.Status == RunRunning {
			if _, err := s.Cancel(ctx, threadID, r.ID, true); err != nil {
				return PostResult{}, err
			}
		}
	}
	s.waitLane(laneKey(&threadID, uuid.Nil), prev)
	rt, err := s.pickRoute(ctx, t, content, msg.ScreenContext)
	if err != nil {
		return PostResult{}, err
	}
	var run Run
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := lockThread(ctx, tx, threadID); err != nil {
			return notFound(err)
		}
		var err error
		if msg, err = editMessage(ctx, tx, msgID, content, s.now()); err != nil {
			return err
		}
		if _, err := hideRepliesAfter(ctx, tx, threadID, msg.Seq, s.now()); err != nil {
			return err
		}
		if run, err = s.newChatRun(ctx, tx, t, msgID, rt, TriggerChat, nil); err != nil {
			return err
		}
		return s.threadActivity(ctx, tx, t, "message.edited")
	})
	if err != nil {
		return PostResult{}, err
	}
	s.streams.get(threadID).emit(EvMessageCreated, msg, 0)
	s.enqueue(ctx, run, rt.Note)
	rid := run.ID
	return PostResult{Message: msg, RunID: &rid, Stream: "/api/v1/fos/threads/" + threadID.String() + "/stream"}, nil
}

// ThreadPatch is PATCH /threads/:id.
type ThreadPatch struct {
	Title         *string `json:"title"`
	MemoryEnabled *bool   `json:"memory_enabled"`
	Archived      *bool   `json:"archived"`
}

// UpdateThread is PATCH /threads/:id: a direct thread's owner, or a manager
// for the team thread.
func (s *Service) UpdateThread(ctx context.Context, id uuid.UUID, p ThreadPatch) (Thread, error) {
	sc, _ := platform.ScopeFrom(ctx)
	t, err := s.GetThread(ctx, id)
	if err != nil {
		return Thread{}, err
	}
	if t.Kind == KindTeam {
		if !sc.Role.AtLeast(platform.RoleManager) {
			return Thread{}, platform.Forbidden("role_required", "Changing the team thread needs the manager role or higher.")
		}
		if p.Archived != nil && *p.Archived {
			return Thread{}, platform.Conflict("team_thread", "The team thread can't be archived.")
		}
	}
	if p.Title != nil {
		v := strings.TrimSpace(*p.Title)
		if utf8.RuneCountInString(v) > 200 {
			return Thread{}, platform.BadRequest("invalid_title", "Keep the title under 200 characters.")
		}
		p.Title = &v
	}
	if p.Archived != nil && *p.Archived && t.MemoryEnabled {
		s.commitBestEffort(ctx, id)
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := updateThread(ctx, tx, id, p.Title, p.MemoryEnabled, p.Archived); err != nil {
			return err
		}
		if err := s.threadActivity(ctx, tx, t, "updated"); err != nil {
			return err
		}
		var err error
		t, err = getThread(ctx, tx, id)
		return err
	})
	return t, err
}

// DeleteThread is DELETE /threads/:id (R13): a soft delete of the owner's
// direct thread. Memory is committed first when it's on.
func (s *Service) DeleteThread(ctx context.Context, id uuid.UUID) error {
	t, err := s.GetThread(ctx, id)
	if err != nil {
		return err
	}
	if t.Kind == KindTeam {
		return platform.Conflict("team_thread", "The team thread can't be deleted.")
	}
	if t.MemoryEnabled {
		s.commitBestEffort(ctx, id)
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := softDeleteThread(ctx, tx, id, s.now()); err != nil {
			return err
		}
		return s.threadActivity(ctx, tx, t, "deleted")
	})
}

// AppendSystemMessage posts a system line or a receipt into a thread (R4):
// Studio's run progress, a module's receipt of a change. The caller's scope
// must see the thread (msg.ForUserID for a job posting into a direct thread).
func (s *Service) AppendSystemMessage(ctx context.Context, threadID uuid.UUID, msg SystemMessage) (Message, error) {
	role := msg.Role
	if role == "" {
		role = RoleSystem
	}
	if role != RoleSystem && role != RoleReceipt {
		return Message{}, platform.BadRequest("invalid_role", "A module can post a system message or a receipt.")
	}
	content := strings.TrimSpace(msg.Content)
	if content == "" {
		return Message{}, platform.BadRequest("empty_message", "A system message needs text.")
	}
	if msg.ForUserID != "" {
		sc, ok := platform.ScopeFrom(ctx)
		if !ok {
			return Message{}, platform.ErrNoScope
		}
		if sc.Actor != platform.ActorUser {
			sc.UserID = msg.ForUserID
			ctx = platform.WithScope(ctx, sc)
		}
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Message{}, platform.ErrNoScope
	}
	var out Message
	var t Thread
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if t, err = lockThread(ctx, tx, threadID); err != nil {
			return notFound(err)
		}
		parts := make([]map[string]any, 0, len(msg.Parts))
		for _, p := range msg.Parts {
			if _, ok := p["type"].(string); !ok {
				return platform.BadRequest("invalid_part", "Every part needs a type.")
			}
			parts = append(parts, p)
		}
		out, err = insertMessage(ctx, tx, sc.WorkspaceID, threadID, newMessage{
			role: role, content: clip(content, 20000), agentID: msg.AgentID, runID: msg.RunID, parts: parts,
		})
		if err != nil {
			return err
		}
		return s.threadActivity(ctx, tx, t, "message.created")
	})
	if err != nil {
		return Message{}, err
	}
	st := s.streams.get(threadID)
	st.emit(EvMessageCreated, out, out.Seq)
	if role == RoleReceipt {
		st.emit(EvReceipt, map[string]any{"message_id": out.ID, "text": out.Content, "parts": out.Parts}, 0)
	}
	return out, nil
}

// Context is GET /threads/context (§5.6): the dock header's honest states.
func (s *Service) Context(ctx context.Context) (ThreadContext, error) {
	out := ThreadContext{Model: ModelState{State: string(platform.StateNotSetUp)}, ConductorState: "missing", MemoryState: "not_configured"}
	setup := "/connections#llm"
	if l := llm.From(s.d); l != nil && l.ProviderFor(ctx) != "" {
		p := l.ProviderFor(ctx)
		model := l.Models()[llm.RoleAgent]
		out.Model.Provider, out.Model.Model, out.Model.Fake = &p, &model, l.ShowsFake(ctx)
		out.Model.State = string(platform.StateKeySaved)
	} else {
		out.Model.Setup = &setup
	}
	for _, h := range s.d.Services.Check(ctx, false) {
		switch h.Service {
		case "llm":
			if out.Model.Provider != nil {
				out.Model.State = string(h.State)
				if h.Fake {
					out.Model.Fake = true
				}
			}
		case "oe":
			switch {
			case h.State == platform.StateNotSetUp:
				out.MemoryState = "not_configured"
			case h.State == platform.StateError:
				out.MemoryState = "error"
			case h.Fake:
				out.MemoryState = "fake"
			default:
				out.MemoryState = "ready"
			}
		}
	}
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if a, err := getAgentByBuiltin(ctx, tx, ConductorKey); err == nil {
			out.ConductorState = a.State
		}
		return nil
	})
	return out, nil
}

// messagesSince is a reconnect's catch-up: the persisted messages after seq.
func (s *Service) messagesSince(ctx context.Context, thread uuid.UUID, seq int64) ([]Message, error) {
	var out []Message
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = messagesAfter(ctx, tx, thread, seq, 500)
		return err
	})
	return out, err
}
