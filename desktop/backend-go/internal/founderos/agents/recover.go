package agents

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// InterruptedMessage is what a thread shows for a run a restart cut off.
const InterruptedMessage = "This run stopped when FounderOS restarted. Send it again to retry."

// Start runs M05's boot work: runs a previous process left queued or running
// can never finish (their lanes were in memory), so they are marked
// interrupted, honestly, before anything else runs.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	before := time.Now()
	if err := EnsureJobs(ctx, s.d.UpstreamDB()); err != nil { // upstream's scheduler, on upstream's login
		s.d.Log.Warn("agents: could not schedule "+CommitJobType, "err", err)
	}
	go func() {
		n, err := s.RecoverInterrupted(ctx, before)
		if err != nil {
			s.d.Log.Warn("agents: interrupted runs", "err", err)
		}
		if n > 0 {
			s.d.Log.Info("agents: marked runs interrupted after a restart", "runs", n)
		}
	}()
}

// RecoverInterrupted marks every run created before `before` and still
// queued or running as interrupted, posts InterruptedMessage into its
// thread, and cancels its pending approvals (and their tool rows). It loops
// over workspaces with a job scope each, and over each workspace's people,
// because a direct thread's runs are visible only to their owner.
func (s *Service) RecoverInterrupted(ctx context.Context, before time.Time) (int, error) {
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		return 0, err
	}
	total := 0
	for _, ws := range ids {
		users, err := workspaceUsers(ctx, s.d.DB, ws)
		if err != nil {
			return total, err
		}
		for _, u := range append([]string{""}, users...) {
			sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "agents.restart", UserID: u})
			n, err := s.interruptVisible(sc, before)
			total += n
			if err != nil {
				return total, fmt.Errorf("workspace %s: %w", ws, err)
			}
		}
	}
	return total, nil
}

func (s *Service) interruptVisible(ctx context.Context, before time.Time) (int, error) {
	var runs []Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		runs, err = cutOffRuns(ctx, tx, before)
		return err
	}); err != nil {
		return 0, err
	}
	n := 0
	for _, r := range runs {
		ok, err := s.interruptOne(ctx, r)
		if err != nil {
			return n, err
		}
		if ok {
			n++
		}
	}
	return n, nil
}

func (s *Service) interruptOne(ctx context.Context, r Run) (bool, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var msg Message
	var steps []Step
	moved := false
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if moved, err = interruptRun(ctx, tx, r.ID, s.now(), InterruptedMessage); err != nil || !moved {
			return err
		}
		if steps, err = pendingStepsOfRun(ctx, tx, r.ID); err != nil {
			return err
		}
		if r.ThreadID != nil {
			t, err := lockThread(ctx, tx, *r.ThreadID)
			if err != nil {
				return notFound(err)
			}
			aid, rid := r.AgentID, r.ID
			if msg, err = insertMessage(ctx, tx, sc.WorkspaceID, t.ID, newMessage{role: RoleSystem, content: InterruptedMessage, agentID: &aid, runID: &rid}); err != nil {
				return err
			}
			if err := s.threadActivity(ctx, tx, t, "message.created"); err != nil {
				return err
			}
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicAgents, Type: "run.interrupted", SubjectKind: "agent_run", SubjectID: r.ID.String(),
			Summary: "A run stopped when FounderOS restarted.", Data: map[string]any{"agent_id": r.AgentID, "trigger": r.Trigger},
		})
		return err
	})
	if err != nil || !moved {
		return false, err
	}
	for _, st := range steps {
		if _, err := s.d.Approvals.Withdraw(ctx, *st.ApprovalID, "The run that asked stopped when FounderOS restarted."); err != nil {
			return true, err
		}
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			ok, err := moveStep(ctx, tx, st.ID, StepPendingApproval, StepCancelled, "Cancelled: FounderOS restarted", nil, false, s.now())
			if err != nil || !ok || st.MessageID == nil {
				return err
			}
			_, err = s.patchToolMessage(ctx, tx, *st.MessageID, StepCancelled, "Cancelled: FounderOS restarted", nil, string(platform.ApprovalCancelled), nil)
			return err
		}); err != nil {
			return true, err
		}
		s.watch.forget(*st.ApprovalID)
	}
	if r.ThreadID != nil {
		stream := s.streams.get(*r.ThreadID)
		stream.emit(EvMessageCreated, msg, msg.Seq)
		stream.emit(EvRunDone, map[string]any{"run_id": r.ID, "status": RunInterrupted, "steps": r.Steps, "usage": Usage{}}, 0)
	}
	return true, nil
}
