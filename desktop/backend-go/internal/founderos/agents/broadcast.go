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
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Broadcast (§6.5): the message goes into the team thread, an estimate is
// held per target agent (412 with the total over the auto-approve budget),
// then every active, non-Conductor agent takes a turn on it, 4 at a time.
// Each reply is a team message with route_reason broadcast; gated tool calls
// ask for approval as usual.

// BroadcastConcurrency is how many agents answer a broadcast at once.
var BroadcastConcurrency = 4

// BroadcastInput is POST /agents/broadcast.
type BroadcastInput struct {
	Message string `json:"message"`
	Confirm bool   `json:"confirm"`
}

// Broadcast is POST /agents/broadcast (manager) and /broadcast in the team thread.
func (s *Service) Broadcast(ctx context.Context, in BroadcastInput) (BroadcastResult, error) {
	res, _, err := s.broadcast(ctx, in)
	return res, err
}

func (s *Service) broadcast(ctx context.Context, in BroadcastInput) (BroadcastResult, Message, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return BroadcastResult{}, Message{}, platform.ErrNoScope
	}
	if !sc.Role.AtLeast(platform.RoleManager) {
		return BroadcastResult{}, Message{}, platform.Forbidden("role_required", "Broadcasting needs the manager role or higher.")
	}
	content := strings.TrimSpace(in.Message)
	switch {
	case content == "":
		return BroadcastResult{}, Message{}, platform.BadRequest("empty_message", "Type the broadcast first.")
	case utf8.RuneCountInString(content) > MaxUserContent:
		return BroadcastResult{}, Message{}, platform.BadRequest("message_too_long", "Keep a broadcast under 32,000 characters.")
	}
	if err := s.requireModel(ctx); err != nil {
		return BroadcastResult{}, Message{}, err
	}
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	var targets []Agent
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		all, err := activeAgents(ctx, tx)
		for _, a := range all {
			if deref(a.BuiltinKey) != ConductorKey {
				targets = append(targets, a)
			}
		}
		return err
	}); err != nil {
		return BroadcastResult{}, Message{}, err
	}
	if len(targets) == 0 {
		return BroadcastResult{}, Message{}, platform.Conflict("no_agents", "There is no active agent to broadcast to yet.")
	}

	// One hold per target; any refusal releases them all.
	var resv []*platform.Reservation
	release := func() {
		for _, r := range resv {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), r)
		}
	}
	var total float64
	unknown := false
	for _, a := range targets {
		if est := s.turnEstimate(ctx, a, len(content)); est != nil {
			total += *est
		} else {
			unknown = true
		}
	}
	for _, a := range targets {
		r, err := s.reserveTurn(ctx, a, len(content), in.Confirm, fmt.Sprintf("A broadcast to %d agents", len(targets)))
		if err != nil {
			release()
			var pe *platform.Error
			if errors.As(err, &pe) && pe.Status == 412 {
				stmt := fmt.Sprintf("A broadcast to %d agents costs about %s in all.", len(targets), platform.Money(total))
				if unknown {
					stmt = fmt.Sprintf("A broadcast to %d agents costs money; some of it can't be estimated.", len(targets))
				}
				out := platform.ConfirmRequired(stmt + " " + pe.Message)
				out.Detail = map[string]any{"total_cents": nullableFloat(total, unknown), "agents": len(targets)}
				return BroadcastResult{}, Message{}, out
			}
			return BroadcastResult{}, Message{}, err
		}
		resv = append(resv, r)
	}

	var msg Message
	var bid uuid.UUID
	var team Thread
	jobs := make([]runJob, 0, len(targets))
	reason := ReasonBroadcast
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if team, err = teamThread(ctx, tx, sc.WorkspaceID, sc.UserID); err != nil {
			return err
		}
		if _, err := lockThread(ctx, tx, team.ID); err != nil {
			return err
		}
		author := sc.UserID
		if msg, err = insertMessage(ctx, tx, sc.WorkspaceID, team.ID, newMessage{role: RoleUser, content: content, status: MsgSent, author: &author,
			parts: []map[string]any{{"type": "broadcast", "agents": len(targets)}}}); err != nil {
			return err
		}
		if bid, err = insertBroadcast(ctx, tx, sc.WorkspaceID, team.ID, msg.ID, content, sc.UserID, len(targets)); err != nil {
			return err
		}
		for i, a := range targets {
			tid, mid, b := team.ID, msg.ID, bid
			run, job, err := s.startWorkRun(ctx, tx, workRun{agent: a, kind: TriggerBroadcast, thread: &tid, triggerMsg: &mid, broadcast: &b,
				reason: &reason, held: true, note: "Broadcast to every active agent"})
			if err != nil {
				return err
			}
			s.hold(run.ID, resv[i])
			jobs = append(jobs, job)
		}
		if err := s.threadActivity(ctx, tx, team, "message.created"); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "broadcast.sent", SubjectKind: "broadcast",
			SubjectID: bid.String(), Summary: fmt.Sprintf("A broadcast went to %d agents.", len(targets)), Data: map[string]any{"agents": len(targets)}})
		return err
	})
	if err != nil {
		release()
		return BroadcastResult{}, Message{}, err
	}
	s.streams.get(team.ID).emit(EvMessageCreated, msg, msg.Seq)
	s.fanOut(jobs)
	return BroadcastResult{BroadcastID: bid, MessageID: msg.ID, AgentCount: len(targets)}, msg, nil
}

func nullableFloat(v float64, unknown bool) *float64 {
	if unknown {
		return nil
	}
	return &v
}

// fanOut runs the jobs BroadcastConcurrency at a time (on its own goroutine:
// the broadcast answers 202 at once).
func (s *Service) fanOut(jobs []runJob) {
	s.runs.Add(1)
	go func() {
		defer s.runs.Done()
		n := BroadcastConcurrency
		if n < 1 {
			n = 1
		}
		sem := make(chan struct{}, n)
		var wg sync.WaitGroup
		for _, j := range jobs {
			sem <- struct{}{}
			wg.Add(1)
			go func(j runJob) {
				defer wg.Done()
				defer func() { <-sem }()
				s.runAndWait(j)
			}(j)
		}
		wg.Wait()
	}()
}

// runAndWait enqueues one job and blocks until it has finished.
func (s *Service) runAndWait(j runJob) {
	s.enqueueJob(j)
	ctlMu.Lock()
	c := ctls[j.RunID]
	ctlMu.Unlock()
	if c == nil {
		return
	}
	select {
	case <-c.done:
	case <-time.After(30 * time.Minute):
	}
}

// Broadcasts is GET /agents/broadcasts: the last 10 with their replies.
func (s *Service) Broadcasts(ctx context.Context) ([]Broadcast, error) {
	var out []Broadcast
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if out, err = listBroadcasts(ctx, tx, 10); err != nil {
			return err
		}
		ids := make([]uuid.UUID, 0, len(out))
		for _, b := range out {
			ids = append(ids, b.ID)
		}
		replies, err := broadcastReplies(ctx, tx, ids)
		if err != nil {
			return err
		}
		for i := range out {
			if r := replies[out[i].ID]; r != nil {
				out[i].Replies = r
			}
		}
		return nil
	})
	if out == nil {
		out = []Broadcast{}
	}
	return out, err
}
