package agents

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The Agents page's Runs and Costs tabs (A §3.11, A-26).
//
//   - GET /agents/runs: every run, newest first, with where it ran (the
//     runner chip: FounderOS, This Mac, Cloud), status, attempts, fallback,
//     cost and duration. Cost is null for a harness run (own subscription)
//     and for a run with no price; never 0 for want of a number.
//   - GET /agents/costs?window=7d|30d: spend per agent split by runner, from
//     the runs' metered cost (M05 writes cost_cents from fos_usage_events).
//     cost_cents is null when no run in the group has a price.

// RunRow is one Runs-tab row.
type RunRow struct {
	ID           uuid.UUID  `json:"id"`
	AgentID      uuid.UUID  `json:"agent_id"`
	Trigger      string     `json:"trigger"`
	Status       string     `json:"status"`
	Runner       string     `json:"runner"` // native | harness | miosa
	Attempt      int        `json:"attempt"`
	Attempts     int        `json:"attempts"` // cloud attempt rows
	FallbackFrom *string    `json:"fallback_from"`
	CostCents    *float64   `json:"cost_cents"`
	Summary      string     `json:"summary"`
	ErrorMessage *string    `json:"error_message"`
	CreatedAt    time.Time  `json:"created_at"`
	StartedAt    *time.Time `json:"started_at"`
	FinishedAt   *time.Time `json:"finished_at"`
	DurationMs   *int64     `json:"duration_ms"`
}

// RunList is GET /agents/runs.
type RunList struct {
	Items      []RunRow `json:"items"`
	NextCursor *string  `json:"next_cursor"`
}

type runCursor struct {
	At time.Time `json:"at"`
	ID string    `json:"id"`
}

// ListRuns lists the workspace's runs the viewer can see (direct-thread
// runs stay private to their owner through the run's own policy).
func (s *Service) ListRuns(ctx context.Context, runner string, p platform.Page) (RunList, error) {
	out := RunList{Items: []RunRow{}}
	if runner != "" && !ValidRunner(runner) {
		return out, platform.BadRequest("invalid_runner", "runner must be native, harness or miosa.")
	}
	var cur runCursor
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &cur); err != nil {
			return out, err
		}
	}
	if p.Limit <= 0 || p.Limit > 200 {
		p.Limit = 50
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT r.id, r.agent_id, r.trigger, r.status, r.runner, r.attempt,
				(SELECT count(*) FROM fos_runner_attempts a WHERE a.run_id = r.id), r.fallback_from,
				CASE WHEN r.runner = 'harness' THEN NULL ELSE r.cost_cents END, r.summary, r.error_message,
				r.created_at, r.started_at, r.finished_at
			FROM fos_agent_runs r
			WHERE ($1 = '' OR r.runner = $1)
				AND ($2::timestamptz IS NULL OR (r.created_at, r.id::text) < ($2, $3))
			ORDER BY r.created_at DESC, r.id::text DESC LIMIT $4`,
			runner, nullTime(cur.At), cur.ID, p.Limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r RunRow
			if err := rows.Scan(&r.ID, &r.AgentID, &r.Trigger, &r.Status, &r.Runner, &r.Attempt, &r.Attempts, &r.FallbackFrom,
				&r.CostCents, &r.Summary, &r.ErrorMessage, &r.CreatedAt, &r.StartedAt, &r.FinishedAt); err != nil {
				return err
			}
			if r.StartedAt != nil && r.FinishedAt != nil {
				ms := r.FinishedAt.Sub(*r.StartedAt).Milliseconds()
				r.DurationMs = &ms
			}
			out.Items = append(out.Items, r)
		}
		return rows.Err()
	})
	if err != nil {
		return out, err
	}
	if len(out.Items) > p.Limit {
		out.Items = out.Items[:p.Limit]
		last := out.Items[len(out.Items)-1]
		c := platform.EncodeCursor(runCursor{At: last.CreatedAt, ID: last.ID.String()})
		out.NextCursor = &c
	}
	return out, nil
}

func nullTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

// CostRow is spend per agent and runner over a window.
type CostRow struct {
	AgentID   uuid.UUID `json:"agent_id"`
	Runner    string    `json:"runner"`
	CostCents *float64  `json:"cost_cents"`
	Runs      int       `json:"runs"`
	Unpriced  int       `json:"unpriced"` // runs with no price (cost reads "at least")
}

// Costs is GET /agents/costs.
type Costs struct {
	Window string    `json:"window"`
	Items  []CostRow `json:"items"`
}

// AgentCosts sums the window's runs per agent and runner.
func (s *Service) AgentCosts(ctx context.Context, window string) (Costs, error) {
	var since time.Duration
	switch window {
	case "", "7d":
		window, since = "7d", 7*24*time.Hour
	case "30d":
		since = 30 * 24 * time.Hour
	default:
		return Costs{}, platform.BadRequest("invalid_window", "window must be 7d or 30d.")
	}
	out := Costs{Window: window, Items: []CostRow{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT agent_id, runner,
				CASE WHEN runner = 'harness' THEN NULL ELSE sum(cost_cents) END,
				count(*), count(*) FILTER (WHERE cost_cents IS NULL AND runner <> 'harness')
			FROM fos_agent_runs WHERE created_at >= $1 AND status IN ('done', 'failed', 'cancelled')
			GROUP BY agent_id, runner ORDER BY agent_id, runner`, s.now().Add(-since))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c CostRow
			if err := rows.Scan(&c.AgentID, &c.Runner, &c.CostCents, &c.Runs, &c.Unpriced); err != nil {
				return err
			}
			out.Items = append(out.Items, c)
		}
		return rows.Err()
	})
	return out, err
}
