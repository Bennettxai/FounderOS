package notify

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Notices from the event stream (W14-27): a chat reply for the person who
// started the thread, unless they have it open, and an edit ready for
// review for its owner and handoff. The notifier taps the platform event
// hub (Hub.Tap), so it hears each event once, on the instance that wrote
// it, after the commit.

// onEvent runs on the publisher's goroutine; the work runs in the
// background.
func (s *Service) onEvent(ctx context.Context, ev platform.Event) {
	var fn func(context.Context, platform.Event)
	switch {
	case ev.Topic == platform.TopicAgents && (ev.Type == "run.done" || ev.Type == "run.failed"):
		fn = s.runFinished
	case ev.Topic == platform.TopicStudio && ev.Type == "edit.review_ready":
		fn = s.reviewReady
	default:
		return
	}
	bg := platform.OutsideTx(ctx)
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		fn(bg, ev)
	}()
}

// runFinished notifies the person whose message started the run (in a
// direct thread, its owner) that the agent answered. A run in a private
// direct thread is visible only in that person's scope (migrations 181,
// 182), so the run is read in the scope the runtime wrote the event under:
// the agent acting for that person.
func (s *Service) runFinished(ctx context.Context, ev platform.Event) {
	if ev.SubjectID == nil {
		return
	}
	run, err := uuid.Parse(*ev.SubjectID)
	if err != nil {
		return
	}
	qctx := platform.JobScope(ctx, ev.WorkspaceID, "notify.chat")
	if sc, ok := platform.ScopeFrom(ctx); ok && sc.WorkspaceID == ev.WorkspaceID && sc.UserID != "" {
		qctx = ctx
	}
	var thread *uuid.UUID
	var agentID uuid.UUID
	var starter, agent, summary, status string
	err = s.d.Tx(qctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT r.thread_id, coalesce(t.owner_user_id, nullif(current_setting('app.user_id', true), ''), ''),
				a.id, a.name, r.summary, r.status
			FROM fos_agent_runs r JOIN fos_agents a ON a.id = r.agent_id JOIN fos_threads t ON t.id = r.thread_id
			WHERE r.id = $1 AND r.trigger = 'chat'`, run).Scan(&thread, &starter, &agentID, &agent, &summary, &status)
	})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			s.d.Log.Warn("notify: read the finished run", "run", run, "err", err)
		}
		return
	}
	if thread == nil || starter == "" {
		return
	}
	jctx := platform.JobScope(ctx, ev.WorkspaceID, "notify.chat")
	if platform.ViewingThread(*thread, starter) {
		return // watching the reply arrive
	}
	if !s.isMember(jctx, starter) {
		return
	}
	title := agent + " replied"
	body := oneLine(summary, 140)
	if status == "failed" {
		title = agent + "'s run failed"
		if body == "" {
			body = "Open the chat to see what happened."
		}
	}
	if body == "" {
		body = "Open the chat to read it."
	}
	href := "/chat?thread=" + thread.String()
	// The agent's id goes in the metadata, so the inbox can show its avatar.
	if _, err := s.NotifyAs(jctx, ev.WorkspaceID, []string{starter}, TypeChatReply, title, body, href, Sender{AgentID: &agentID}); err != nil {
		s.d.Log.Warn("notify: chat reply", "run", run, "err", err)
	}
}

// reviewReady notifies the edit's owner and handoff (W09-62's event).
func (s *Service) reviewReady(ctx context.Context, ev platform.Event) {
	var data struct {
		EditID        string `json:"edit_id"`
		Version       int    `json:"version"`
		OwnerUserID   string `json:"owner_user_id"`
		HandoffUserID string `json:"handoff_user_id"`
	}
	if err := json.Unmarshal(ev.Data, &data); err != nil {
		return
	}
	edit, err := uuid.Parse(data.EditID)
	if err != nil {
		return
	}
	jctx := platform.JobScope(ctx, ev.WorkspaceID, "notify.studio")
	var to []string
	for _, u := range []string{data.HandoffUserID, data.OwnerUserID} {
		if u == "" || contains(to, u) || !s.isMember(jctx, u) {
			continue
		}
		to = append(to, u)
	}
	if len(to) == 0 {
		return
	}
	var name string
	_ = s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT name FROM fos_studio_edits WHERE id = $1`, edit).Scan(&name)
	})
	if name == "" {
		name = "An edit"
	}
	body := name + " is waiting for your review."
	if data.Version > 0 {
		body = name + " v" + itoa(data.Version) + " is waiting for your review."
	}
	if _, err := s.Notify(jctx, ev.WorkspaceID, to, TypeReviewReady, "Ready for review", body, "/studio/videos/"+edit.String()); err != nil {
		s.d.Log.Warn("notify: review ready", "edit", edit, "err", err)
	}
}

// isMember reports an active member of ctx's workspace.
func (s *Service) isMember(ctx context.Context, user string) bool {
	var n int
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		return tx.QueryRow(ctx, `SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`,
			sc.WorkspaceID, user).Scan(&n)
	})
	return err == nil && n > 0
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

func oneLine(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) <= n {
		return s
	}
	cut := s[:n]
	if i := strings.LastIndex(cut, " "); i > n/2 {
		cut = cut[:i]
	}
	return cut + "..."
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
