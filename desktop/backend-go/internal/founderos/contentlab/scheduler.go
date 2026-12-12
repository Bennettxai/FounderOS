package contentlab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"net/http"
	"net/url"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Job types on upstream's background queue (X16 pattern).
const (
	SchedulerJob = "fos-lab-scheduler"   // every 15 min: money jobs Go starts (§6.5)
	UsageSyncJob = "fos-lab-usage-sync"  // every 60 s and on run.finished (§6.8)
	HealthJob    = "fos-lab-health-poll" // every 60 s (§6.9)
)

// Tick runs the scheduler for one workspace (scope from JobScope): it asks
// the fork which money jobs are due and starts each through the §6.6 gate
// with scheduled=true. A refused one is recorded, never confirmed.
func (s *Service) Tick(ctx context.Context) ([]Run, error) {
	if on, err := s.d.ModuleEnabled(ctx, Module); err != nil || !on {
		return nil, err
	}
	if _, _, err := s.target(ctx); err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Status == http.StatusServiceUnavailable {
			return nil, nil
		}
		return nil, err
	}
	var due struct {
		Items []struct {
			Job  string `json:"job"`
			Line string `json:"line"`
			Kind string `json:"kind"`
		} `json:"items"`
	}
	if err := s.json(ctx, http.MethodGet, "/internal/v1/schedule/due", url.Values{"now": {s.now().Format(time.RFC3339)}}, nil, &due); err != nil {
		return nil, err
	}
	var out []Run
	for _, it := range due.Items {
		r, err := s.StartRun(ctx, RunBody{Line: it.Line, Kind: it.Kind}, "sched:"+it.Job+":"+s.now().Truncate(15*time.Minute).Format(time.RFC3339), true)
		if err != nil {
			s.d.Log.Warn("contentlab: scheduled run", "job", it.Job, "err", err)
			continue
		}
		out = append(out, r)
	}
	return out, nil
}

// ActiveRuns moves every queued or running run on (the poller in Start).
func (s *Service) ActiveRuns(ctx context.Context) error {
	var ids []uuid.UUID
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM fos_lab_runs WHERE state IN ('queued', 'running') AND cintel_run_id IS NOT NULL`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id uuid.UUID
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := s.Progress(ctx, id); err != nil {
			s.d.Log.Warn("contentlab: run poll", "run", id, "err", err)
		}
	}
	return nil
}

// eachWorkspace loops over workspaces with a job scope each (no bypass path).
func (s *Service) eachWorkspace(ctx context.Context, job string, fn func(ctx context.Context) error) {
	if s.d.DB == nil {
		return
	}
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.d.Log.Warn("contentlab: list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if err := fn(platform.JobScope(ctx, ws, job)); err != nil {
			s.d.Log.Warn("contentlab: "+job, "workspace", ws, "err", err)
		}
	}
}

// Start runs the background loops: usage pull and run poll every 60 s,
// health every 60 s, the scheduler every 15 min (when the fork is set up).
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil || s.configured(ctx) != nil {
		return
	}
	go func() {
		minute := time.NewTicker(time.Minute)
		quarter := time.NewTicker(15 * time.Minute)
		defer minute.Stop()
		defer quarter.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-minute.C:
				s.eachWorkspace(ctx, HealthJob, s.PollHealth)
				s.eachWorkspace(ctx, UsageSyncJob, func(ctx context.Context) error {
					if err := s.ActiveRuns(ctx); err != nil {
						return err
					}
					_, err := s.SyncUsage(ctx)
					return err
				})
			case <-quarter.C:
				s.eachWorkspace(ctx, SchedulerJob, func(ctx context.Context) error { _, err := s.Tick(ctx); return err })
			}
		}
	}()
}

// streamEvent is one run stream event (§5.3).
type streamEvent struct {
	ID   string
	Type string
	Data any
}

// StreamStep reads the run once and returns the events after `after`
// (sequence numbers in the id, so Last-Event-ID resumes): queued, started,
// progress (one per change), and the finish.
func (s *Service) StreamStep(ctx context.Context, id uuid.UUID, seen map[string]bool) ([]streamEvent, bool, error) {
	p, err := s.Progress(ctx, id)
	if err != nil {
		return nil, true, err
	}
	var evs []streamEvent
	add := func(key, typ string, data any) {
		if !seen[key] {
			seen[key] = true
			evs = append(evs, streamEvent{ID: id.String() + ":" + key, Type: typ, Data: data})
		}
	}
	base := map[string]any{"run_id": p.RunID, "line": p.Line, "kind": p.Kind, "estimate_cents": p.EstimateCents}
	add("1-queued", "run.queued", base)
	if p.State != "queued" {
		add("2-started", "run.started", base)
	}
	if p.State == "running" || p.State == "done" {
		b, _ := json.Marshal(p.Rows)
		h := fnv.New32a()
		_, _ = h.Write(b)
		add(fmt.Sprintf("3-progress-%08x", h.Sum32()), "run.progress", map[string]any{"run_id": p.RunID, "rows": p.Rows, "cost_so_far_cents": p.CostSoFarCents})
	}
	terminal := p.State == "done" || p.State == "failed" || p.State == "stopped" || p.State == "refused"
	if terminal {
		typ := map[string]string{"done": "run.finished", "failed": "run.failed", "stopped": "run.stopped", "refused": "run.refused"}[p.State]
		add("9-"+p.State, typ, map[string]any{"run_id": p.RunID, "settled_cents": p.SettledCents, "cost_unknown": p.CostUnknown, "error": p.Error})
	}
	return evs, terminal, nil
}
