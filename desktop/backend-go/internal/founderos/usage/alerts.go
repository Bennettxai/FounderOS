package usage

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Alerts (§6.3): after each Record and on a 5 min sweep, a budget at or over
// cap x alert_pct fires `alert` once per period, and at or over the cap fires
// `cap` once per period (unique on fos_budget_alerts). Delivery goes to
// owners and admins, plus the person on a person budget, plus the agent's
// owner on an agent budget; each also writes an activity row (budget.alert
// on SSE).

type firing struct {
	budget  budgetRow
	level   string
	spent   float64
	period  time.Time
	label   string
	scopeID string
}

// CheckAlerts runs the alert check for the workspace in ctx.
func (s *Service) CheckAlerts(ctx context.Context) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return platform.ErrNoScope
	}
	var fire []firing
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		bs, err := queryBudgets(ctx, tx, "")
		if err != nil {
			return err
		}
		now := s.now()
		from, to := MonthBounds(now, workspaceTZ(ctx, tx))
		for _, b := range bs {
			id := ""
			if b.ScopeID != nil {
				id = *b.ScopeID
			}
			m, err := spentIn(ctx, tx, b.ScopeKind, id, from, to)
			if err != nil {
				return err
			}
			capC := float64(b.CapCents)
			b.Name = scopeName(ctx, tx, b.ScopeKind, id)
			var levels []string
			if capC > 0 && m.KnownCents >= capC*float64(b.AlertPct)/100 {
				levels = append(levels, "alert")
			}
			if capC > 0 && m.KnownCents >= capC {
				levels = append(levels, "cap")
			}
			for _, lv := range levels {
				tag, err := tx.Exec(ctx, `INSERT INTO fos_budget_alerts (workspace_id, budget_id, period_start, level, spent_cents, cap_cents, fired_at)
					VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (budget_id, period_start, level) DO NOTHING`,
					sc.WorkspaceID, b.ID, from.Format("2006-01-02"), lv, m.KnownCents, b.CapCents, now)
				if err != nil {
					return err
				}
				if tag.RowsAffected() == 1 {
					fire = append(fire, firing{budget: b, level: lv, spent: m.KnownCents, period: from, label: upperFirst(b.Label()), scopeID: id})
				}
			}
		}
		for _, f := range fire {
			typ := "budget.alert"
			summary := fmt.Sprintf("%s: %s of %s used this month.", f.label, platform.Money(f.spent), platform.Money(float64(f.budget.CapCents)))
			if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: typ, SubjectKind: "budget",
				SubjectID: f.budget.ID.String(), Summary: summary,
				Data: map[string]any{"budget_id": f.budget.ID, "level": f.level, "spent_cents": f.spent, "cap_cents": f.budget.CapCents}}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil || len(fire) == 0 {
		return err
	}
	for _, f := range fire {
		to, err := s.recipients(ctx, f.budget.ScopeKind, f.scopeID)
		if err != nil {
			return err
		}
		typ, title := NotifyAlert, f.label+" is at its alert level"
		if f.level == "cap" {
			typ, title = NotifyCap, f.label+" reached its cap"
		}
		body := fmt.Sprintf("%s of %s used this month.", platform.Money(f.spent), platform.Money(float64(f.budget.CapCents)))
		if f.level == "cap" && f.budget.HardStop {
			body += " Paid actions in this scope are refused until next month or a higher cap."
		}
		s.mu.Lock()
		n := s.notifier
		s.mu.Unlock()
		ids, err := n.Notify(ctx, sc.WorkspaceID, to, typ, title, body, "/usage/budgets?id="+f.budget.ID.String())
		if err != nil {
			s.d.Log.Warn("usage: budget notification", "budget", f.budget.ID, "err", err)
		}
		if len(ids) > 0 {
			_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE fos_budget_alerts SET notification_ids = $4 WHERE budget_id = $1 AND period_start = $2 AND level = $3`,
					f.budget.ID, f.period.Format("2006-01-02"), f.level, ids)
				return err
			})
		}
	}
	return nil
}

// recipients is owners and admins, plus the person or the agent's owner.
func (s *Service) recipients(ctx context.Context, kind, id string) ([]string, error) {
	sc, _ := platform.ScopeFrom(ctx)
	seen := map[string]bool{}
	var out []string
	add := func(u string) {
		if u != "" && !seen[u] {
			seen[u] = true
			out = append(out, u)
		}
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND status = 'active'
			AND lower(role) IN ('owner', 'admin') ORDER BY user_id`, sc.WorkspaceID)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, u := range ids {
			add(u)
		}
		switch kind {
		case "person":
			add(id)
		case "agent":
			var has bool
			if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); err == nil && has {
				var owner *string
				if err := tx.QueryRow(ctx, `SELECT owner_user_id::text FROM fos_agents WHERE id::text = $1`, id).Scan(&owner); err == nil && owner != nil {
					add(*owner)
				}
			}
		}
		return nil
	})
	return out, err
}

// SweepAlerts is fos-usage-alerts: CheckAlerts in every workspace.
func (s *Service) SweepAlerts(ctx context.Context) {
	s.eachWorkspace(ctx, "fos-usage-alerts", s.CheckAlerts)
}

// ExpireOnce is fos-usage-reservations-expire: holds past their 24 h expiry
// become expired, in every workspace (the platform sweeper does the same
// each minute; this is the M11 job of record).
func (s *Service) ExpireOnce(ctx context.Context) {
	s.eachWorkspace(ctx, "fos-usage-reservations-expire", func(ctx context.Context) error {
		_, err := s.d.Spend.ExpireHolds(ctx)
		return err
	})
}

func (s *Service) workspaces(ctx context.Context) ([]uuid.UUID, error) {
	s.mu.Lock()
	only := s.jobWS
	s.mu.Unlock()
	if only != nil {
		return only, nil
	}
	if s.d.DB == nil {
		return nil, nil
	}
	rows, err := s.d.DB.Query(ctx, `SELECT id FROM workspaces ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

func (s *Service) eachWorkspace(ctx context.Context, job string, fn func(ctx context.Context) error) {
	ids, err := s.workspaces(ctx)
	if err == nil {
		ids, err = s.d.ForJob(ctx, job, ids) // skip jobs never touch a demo workspace (W12 §3.5)
	}
	if err != nil {
		s.d.Log.Warn("usage "+job+": list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if err := fn(platform.JobScope(ctx, ws, job)); err != nil {
			s.d.Log.Warn("usage "+job, "workspace", ws, "err", err)
		}
	}
}

// Start runs the ledger jobs until ctx ends: the MIOSA pull every 15 min,
// alerts every 5 min, reservation expiry every 10 min.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	every := func(d time.Duration, fn func(context.Context)) {
		go func() {
			t := time.NewTicker(d)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					fn(ctx)
				}
			}
		}()
	}
	every(15*time.Minute, func(ctx context.Context) { _ = s.PullOnce(ctx) })
	every(5*time.Minute, s.SweepAlerts)
	every(10*time.Minute, s.ExpireOnce)
	// P6 (§6.8): billing every 6 h, retention daily, rollup repair at 03:00 UTC.
	every(6*time.Hour, s.SweepBilling)
	every(24*time.Hour, s.RetentionOnce)
	go func() {
		t := time.NewTimer(untilNext(s.now(), 3))
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.RepairOnce(ctx)
				t.Reset(untilNext(s.now(), 3))
			}
		}
	}()
}
