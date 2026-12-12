package agents

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05's jobs on upstream's queue (bootstrap's worker loop registers them
// through founderos.RegisterJobs):
//
//   - fos.agent_schedule: one agent schedule (schedules.go);
//   - fos-thread-commit: every 5 minutes, the chat memory of every thread
//     with memory on, idle 30 minutes or more, and 2 or more messages since
//     its last commit (§6.4). With OE not set up it is skipped, never queued
//     as if it worked.

// CommitJobType is the chat memory job.
const CommitJobType = "fos-thread-commit"

// CommitCron runs it every 5 minutes.
const CommitCron = "*/5 * * * *"

// CommitIdleFor is how long a thread rests before its memory is committed.
var CommitIdleFor = 30 * time.Minute

// CommitMinMessages is the fewest new messages worth a commit.
const CommitMinMessages = 2

// CommitSummary is one CommitIdle pass.
type CommitSummary struct {
	Workspaces int `json:"workspaces"`
	Threads    int `json:"threads"`
	Committed  int `json:"committed"`
	Skipped    int `json:"skipped"`
	Errors     int `json:"errors"`
}

// EnsureJobs puts the commit job on upstream's scheduler (once).
func EnsureJobs(ctx context.Context, db *pgxpool.Pool) error {
	if db == nil {
		return nil
	}
	_, err := db.Exec(ctx, `
		INSERT INTO scheduled_jobs (job_type, payload, cron_expression, timezone, next_run_at, name, description)
		SELECT $1::varchar, '{}'::jsonb, $2::varchar, 'UTC', now() + interval '5 minutes', 'FounderOS chat memory',
		       'Saves idle chat threads to the brain (M05 §6.4).'
		WHERE NOT EXISTS (SELECT 1 FROM scheduled_jobs WHERE job_type = $1::varchar)`, CommitJobType, CommitCron)
	return err
}

// CommitHandler is the fos-thread-commit job: one workspace when the payload
// names it, else every workspace.
func (s *Service) CommitHandler() func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
	return func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
		if v, ok := payload["workspace_id"].(string); ok && v != "" {
			ws, err := uuid.Parse(v)
			if err != nil {
				return nil, fmt.Errorf("%s: bad workspace_id %q", CommitJobType, v)
			}
			return s.CommitIdle(ctx, []uuid.UUID{ws})
		}
		ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
		if err != nil {
			return nil, err
		}
		return s.CommitIdle(ctx, ids)
	}
}

// CommitIdle commits every idle thread in the given workspaces. Direct
// threads are private, so each workspace is read once per person (and
// once with no person for the team thread).
func (s *Service) CommitIdle(ctx context.Context, workspaces []uuid.UUID) (CommitSummary, error) {
	var sum CommitSummary
	if s.d.DB == nil {
		return sum, platform.NotConfigured("The database", "")
	}
	cutoff := s.now().Add(-CommitIdleFor)
	for _, ws := range workspaces {
		sum.Workspaces++
		users, err := workspaceUsers(ctx, s.d.DB, ws)
		if err != nil {
			return sum, err
		}
		done := map[uuid.UUID]bool{}
		for _, u := range append([]string{""}, users...) {
			sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: CommitJobType, UserID: u})
			var ids []uuid.UUID
			if err := s.d.Tx(sc, func(ctx context.Context, tx pgx.Tx) error {
				var err error
				ids, err = idleThreads(ctx, tx, cutoff, CommitMinMessages)
				return err
			}); err != nil {
				return sum, err
			}
			for _, id := range ids {
				if done[id] {
					continue
				}
				done[id] = true
				sum.Threads++
				t, err := s.GetThread(sc, id)
				if err != nil {
					sum.Errors++
					continue
				}
				res, err := s.commit(sc, t, CommitMinMessages)
				var pe *platform.Error
				switch {
				case err != nil && errors.As(err, &pe) && pe.Code == "not_configured":
					sum.Skipped++
				case err != nil:
					sum.Errors++
					s.d.Log.Warn("agents: memory commit", "thread", id, "err", err)
				case res.Skipped:
					sum.Skipped++
				default:
					sum.Committed++
				}
			}
		}
	}
	return sum, nil
}
