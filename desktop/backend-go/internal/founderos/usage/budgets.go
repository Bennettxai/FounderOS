package usage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Budgets (§5.3). Admin and up edit; managers read; a member reads only
// budgets on themselves.

func (s *Service) status(ctx context.Context, tx pgx.Tx, b budgetRow, now time.Time) (BudgetStatus, error) {
	from, _ := MonthBounds(now, workspaceTZ(ctx, tx))
	id := ""
	if b.ScopeID != nil {
		id = *b.ScopeID
	}
	_, to := MonthBounds(now, workspaceTZ(ctx, tx))
	spent, err := spentIn(ctx, tx, b.ScopeKind, id, from, to)
	if err != nil {
		return BudgetStatus{}, err
	}
	held, err := heldIn(ctx, tx, b.ScopeKind, id, now)
	if err != nil {
		return BudgetStatus{}, err
	}
	b.Name = scopeName(ctx, tx, b.ScopeKind, id)
	st := BudgetStatus{ID: b.ID, ScopeKind: b.ScopeKind, ScopeID: b.ScopeID, Label: upperFirst(b.Label()), CapCents: b.CapCents,
		AlertPct: b.AlertPct, HardStop: b.HardStop, PeriodStart: from.Format("2006-01-02"), Spent: spent, HeldCents: held, Level: LevelOK}
	if spent.Cents != nil && b.CapCents > 0 {
		pct := round4(*spent.Cents / float64(b.CapCents) * 100)
		st.Pct = &pct
		switch {
		case *spent.Cents >= float64(b.CapCents):
			st.Level = LevelOver
		case pct >= float64(b.AlertPct):
			st.Level = LevelAlert
		}
	}
	var last *time.Time
	if err := tx.QueryRow(ctx, `SELECT max(fired_at) FROM fos_budget_alerts WHERE budget_id = $1`, b.ID).Scan(&last); err != nil {
		return BudgetStatus{}, err
	}
	st.LastAlertAt = last
	if b.ScopeKind == "computer" && id != "" {
		var kind, size *string
		if err := tx.QueryRow(ctx, `SELECT kind, size FROM fos_computers WHERE id::text = $1`, id).Scan(&kind, &size); err == nil && kind != nil && size != nil {
			key := fmt.Sprintf("compute:%s:%s:hour", *kind, *size)
			var c Calibration
			if err := tx.QueryRow(ctx, `SELECT key, ratio::float8, samples FROM fos_spend_estimates WHERE key = $1`, key).Scan(&c.Key, &c.Ratio, &c.Samples); err == nil && c.Samples >= platform.CalibrationMinSamples {
				st.Calibration = &c
			}
		}
	}
	return st, nil
}

// ListBudgets returns every budget with its month usage (a member's call
// lists only person budgets on themselves).
func (s *Service) ListBudgets(ctx context.Context) ([]BudgetStatus, error) {
	sc, _ := platform.ScopeFrom(ctx)
	out := []BudgetStatus{}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		where, args := "", []any{}
		if sc.Actor == platform.ActorUser && !sc.Role.AtLeast(platform.RoleManager) {
			where, args = `WHERE scope_kind = 'person' AND scope_id = $1`, []any{sc.UserID}
		}
		bs, err := queryBudgets(ctx, tx, where, args...)
		if err != nil {
			return err
		}
		now := s.now()
		for _, b := range bs {
			st, err := s.status(ctx, tx, b, now)
			if err != nil {
				return err
			}
			out = append(out, st)
		}
		return nil
	})
	return out, err
}

func validKind(k string) bool {
	for _, x := range ScopeKinds {
		if x == k {
			return true
		}
	}
	return false
}

// target checks that a budget's scope exists in this workspace (404 if not).
func target(ctx context.Context, tx pgx.Tx, kind, id string) error {
	switch kind {
	case "module":
		if !platform.KnownModule(id) {
			return platform.NotFound()
		}
	case "kind":
		if !platform.UsageKind(id).Valid() {
			return platform.NotFound()
		}
	case "computer":
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_computers WHERE id::text = $1 AND deleted_at IS NULL`, id).Scan(&n); err != nil || n == 0 {
			return platform.NotFound()
		}
	case "person":
		sc, _ := platform.ScopeFrom(ctx)
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`, sc.WorkspaceID, id).Scan(&n); err != nil || n == 0 {
			return platform.NotFound()
		}
	case "agent":
		var has bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); err != nil || !has {
			return platform.NotFound()
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_agents WHERE id::text = $1`, id).Scan(&n); err != nil || n == 0 {
			return platform.NotFound()
		}
	}
	return nil
}

func validate(capC *int64, alert *int) error {
	if capC != nil && *capC < 100 {
		return platform.BadRequest("invalid_cap", "A monthly cap is at least $1.00 (100 cents).")
	}
	if alert != nil && (*alert < 1 || *alert > 99) {
		return platform.BadRequest("invalid_alert_pct", "The alert level is 1 to 99 percent.")
	}
	return nil
}

func (s *Service) changed(ctx context.Context, tx pgx.Tx, id uuid.UUID, summary string) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "budget.changed",
		SubjectKind: "budget", SubjectID: id.String(), Summary: summary, Data: map[string]any{"budget_id": id}})
	return err
}

// CreateBudget adds a monthly budget.
func (s *Service) CreateBudget(ctx context.Context, in BudgetInput) (BudgetStatus, error) {
	if !validKind(in.ScopeKind) {
		return BudgetStatus{}, platform.BadRequest("invalid_scope_kind", "scope_kind is workspace, module, agent, computer, person or kind.")
	}
	if in.ScopeKind == "workspace" {
		in.ScopeID = nil
	} else if in.ScopeID == nil || strings.TrimSpace(*in.ScopeID) == "" {
		return BudgetStatus{}, platform.BadRequest("invalid_scope_id", "This budget needs a scope_id.")
	}
	alert, hard := 80, true
	if in.AlertPct != nil {
		alert = *in.AlertPct
	}
	if in.HardStop != nil {
		hard = *in.HardStop
	}
	if err := validate(&in.CapCents, &alert); err != nil {
		return BudgetStatus{}, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out BudgetStatus
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if in.ScopeID != nil {
			if err := target(ctx, tx, in.ScopeKind, *in.ScopeID); err != nil {
				return err
			}
		}
		var b budgetRow
		err := tx.QueryRow(ctx, `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop, created_at`,
			sc.WorkspaceID, in.ScopeKind, in.ScopeID, in.CapCents, alert, hard, sc.UserID).
			Scan(&b.ID, &b.ScopeKind, &b.ScopeID, &b.CapCents, &b.AlertPct, &b.HardStop, &b.CreatedAt)
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return platform.Conflict("budget_exists", "There's already a budget on this scope. Edit that one instead.")
		}
		if err != nil {
			return err
		}
		if out, err = s.status(ctx, tx, b, s.now()); err != nil {
			return err
		}
		return s.changed(ctx, tx, b.ID, "Set the "+strings.ToLower(out.Label[:1])+out.Label[1:]+" to "+platform.Money(float64(b.CapCents))+" a month.")
	})
	return out, err
}

// UpdateBudget changes a budget's cap, alert level or hard stop.
func (s *Service) UpdateBudget(ctx context.Context, id uuid.UUID, in BudgetPatch) (BudgetStatus, error) {
	if err := validate(in.CapCents, in.AlertPct); err != nil {
		return BudgetStatus{}, err
	}
	var out BudgetStatus
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var b budgetRow
		err := tx.QueryRow(ctx, `UPDATE fos_budgets SET cap_cents = coalesce($2, cap_cents), alert_pct = coalesce($3, alert_pct),
			hard_stop = coalesce($4, hard_stop) WHERE id = $1 RETURNING id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop, created_at`,
			id, in.CapCents, in.AlertPct, in.HardStop).Scan(&b.ID, &b.ScopeKind, &b.ScopeID, &b.CapCents, &b.AlertPct, &b.HardStop, &b.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		if out, err = s.status(ctx, tx, b, s.now()); err != nil {
			return err
		}
		return s.changed(ctx, tx, b.ID, "Changed the "+out.Label+".")
	})
	return out, err
}

// DeleteBudget removes a budget.
func (s *Service) DeleteBudget(ctx context.Context, id uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM fos_budgets WHERE id = $1`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return platform.NotFound()
		}
		return s.changed(ctx, tx, id, "Removed a budget.")
	})
}
