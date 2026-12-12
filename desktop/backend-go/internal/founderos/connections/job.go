package connections

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// JobType is the background check on upstream's job queue (§6).
const JobType = "fos-connections-check"

// jobParallel is how many checks run at once per workspace.
const jobParallel = 4

// CheckInterval is FOS_CONNECTIONS_CHECK_INTERVAL (seconds, default 600).
func CheckInterval(getenv func(string) string) time.Duration {
	if v, err := strconv.Atoi(getenv("FOS_CONNECTIONS_CHECK_INTERVAL")); err == nil && v >= 60 {
		return time.Duration(v) * time.Second
	}
	return 10 * time.Minute
}

// cronFor turns the interval into the scheduler's cron (whole minutes).
func cronFor(d time.Duration) string {
	m := int(d / time.Minute)
	switch {
	case m <= 1:
		return "* * * * *"
	case m < 60:
		return fmt.Sprintf("*/%d * * * *", m)
	default:
		return "0 * * * *"
	}
}

// JobSummary is what one job run did.
type JobSummary struct {
	Workspaces int `json:"workspaces"`
	Checked    int `json:"checked"`
	Changed    int `json:"changed"`
	Errors     int `json:"errors"`
}

// CheckWorkspace checks every entry of the scoped workspace that has a
// credential and no check in the last maxAge (OAuth: per connected member),
// 4 at a time, each with the check timeout. state_changed is written only
// on transitions (check does that).
func (s *Service) CheckWorkspace(ctx context.Context, maxAge time.Duration) (JobSummary, error) {
	sum := JobSummary{Workspaces: 1}
	sn, err := s.load(ctx)
	if err != nil {
		return sum, err
	}
	type job struct {
		e    *Entry
		user string
	}
	var todo []job
	for i := range catalogue {
		e := &catalogue[i]
		switch e.Kind {
		case KindCatalogue:
			continue
		case KindOAuth:
			for _, u := range sn.members[e.Provider] {
				if r := s.resolve(ctx, sn, e, u); s.needsRecheck(sn, r, maxAge) {
					todo = append(todo, job{e, u})
				}
			}
		default:
			if r := s.resolve(ctx, sn, e, ""); s.needsRecheck(sn, r, maxAge) {
				todo = append(todo, job{e, ""})
			}
		}
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, jobParallel)
	for _, j := range todo {
		wg.Add(1)
		sem <- struct{}{}
		go func(j job) {
			defer wg.Done()
			defer func() { <-sem }()
			out, err := s.check(ctx, j.e, j.user)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case errors.Is(err, errBusy):
			case err != nil:
				sum.Errors++
				s.d.Log.Warn("fos connections check", "slug", j.e.Slug, "err", err)
			default:
				if out.Checked {
					sum.Checked++
				}
				if out.Before.State != out.After.State {
					sum.Changed++
				}
			}
		}(j)
	}
	wg.Wait()
	return sum, nil
}

// CheckAll loops every workspace under its own job scope (there is no
// cross-workspace bypass).
func (s *Service) CheckAll(ctx context.Context, db *pgxpool.Pool) (JobSummary, error) {
	var sum JobSummary
	if db == nil {
		return sum, platform.NotConfigured("The database", "")
	}
	ids, err := platform.WorkspaceIDsFiltered(ctx, db, platform.SkipDemo) // checks call providers (W12 §3.5)
	if err != nil {
		return sum, err
	}
	for _, ws := range ids {
		one, err := s.CheckWorkspace(platform.JobScope(ctx, ws, JobType), RecheckJob)
		sum.Workspaces++
		sum.Checked += one.Checked
		sum.Changed += one.Changed
		sum.Errors += one.Errors
		if err != nil {
			sum.Errors++
			s.d.Log.Warn("fos connections check: workspace", "workspace", ws, "err", err)
		}
	}
	return sum, nil
}

// Handler is the job for upstream's queue; a payload with workspace_id
// checks that one workspace.
func (s *Service) Handler() func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
	return func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
		if v, ok := payload["workspace_id"].(string); ok && v != "" {
			ws, err := uuid.Parse(v)
			if err != nil {
				return nil, fmt.Errorf("%s: bad workspace_id %q", JobType, v)
			}
			return s.CheckWorkspace(platform.JobScope(ctx, ws, JobType), RecheckJob)
		}
		return s.CheckAll(ctx, s.d.DB)
	}
}

// EnsureSchedule puts the check job on upstream's scheduler once, every
// FOS_CONNECTIONS_CHECK_INTERVAL.
func EnsureSchedule(ctx context.Context, db *pgxpool.Pool, getenv func(string) string) error {
	if db == nil {
		return nil
	}
	_, err := db.Exec(ctx, `
		INSERT INTO scheduled_jobs (job_type, payload, cron_expression, timezone, next_run_at, name, description)
		SELECT $1::varchar, '{}'::jsonb, $2::varchar, 'UTC', now() + interval '1 minute', 'FounderOS connection checks',
		       'Re-checks every connection with a key so Live never outlasts its last success (M10 §6).'
		WHERE NOT EXISTS (SELECT 1 FROM scheduled_jobs WHERE job_type = $1::varchar)`, JobType, cronFor(CheckInterval(getenv)))
	return err
}
