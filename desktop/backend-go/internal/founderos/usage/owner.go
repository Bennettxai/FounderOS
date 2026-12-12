package usage

import (
	"context"
	"encoding/csv"
	"io"
	"sort"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The owner view (M11-B09, §5.6, M01 Home reads it), the CSV export, the
// rollup repair and snapshot retention (M11-B11).

// OwnerRow is a top spender.
type OwnerRow struct {
	ID      *string `json:"id"`
	Label   string  `json:"label"`
	Deleted bool    `json:"deleted"`
	Money
}

// OwnerMonth is the month so far against last month to the same day.
type OwnerMonth struct {
	Start           time.Time `json:"start"`
	End             time.Time `json:"end"`
	TZ              string    `json:"tz"`
	Spent           Money     `json:"spent"`
	LastMonthToDate Money     `json:"last_month_to_date"`
}

// OwnerTop is the top three of each dimension this month.
type OwnerTop struct {
	Agents    []OwnerRow `json:"agents"`
	Computers []OwnerRow `json:"computers"`
	People    []OwnerRow `json:"people"`
	Modules   []OwnerRow `json:"modules"`
}

// OwnerCredits is the credits part.
type OwnerCredits struct {
	State          string     `json:"state"`
	BalanceCredits *float64   `json:"balance_credits"`
	HoursLeft      *float64   `json:"hours_left"`
	ExpiresAt      *time.Time `json:"expires_at"`
}

// OwnerBilling is the plan part (null below admin).
type OwnerBilling struct {
	State            string     `json:"state"`
	Plan             *string    `json:"plan"`
	Status           string     `json:"status"`
	CurrentPeriodEnd *time.Time `json:"current_period_end"`
}

// Owner is GET /owner.
type Owner struct {
	Month   OwnerMonth     `json:"month"`
	Top     OwnerTop       `json:"top"`
	Budgets []BudgetStatus `json:"budgets"`
	Credits OwnerCredits   `json:"credits"`
	Billing *OwnerBilling  `json:"billing"`
}

// Owner is the one route Home's owner view reads: month spend, top
// spenders, budgets at risk, credits and (admin and up) the plan.
func (s *Service) Owner(ctx context.Context) (Owner, error) {
	sc, _ := platform.ScopeFrom(ctx)
	out := Owner{Top: OwnerTop{Agents: []OwnerRow{}, Computers: []OwnerRow{}, People: []OwnerRow{}, Modules: []OwnerRow{}}, Budgets: []BudgetStatus{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		loc := workspaceTZ(ctx, tx)
		now := s.now()
		from, to := MonthBounds(now, loc)
		out.Month = OwnerMonth{Start: from, End: to, TZ: loc.String()}
		// The month so far is up to now; the window still closes on whole
		// hours or reads raw events at the edge, so totals equal events.
		tot, err := aggregate(ctx, tx, from, to, loc, "", "", nil)
		if err != nil {
			return err
		}
		out.Month.Spent = tot[0].money()
		lastFrom := from.AddDate(0, -1, 0)
		lastTo := lastFrom.Add(now.Sub(from))
		if lastTo.After(from) {
			lastTo = from
		}
		prev, err := aggregate(ctx, tx, lastFrom, lastTo, loc, "", "", nil)
		if err != nil {
			return err
		}
		out.Month.LastMonthToDate = prev[0].money()
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		for _, x := range []struct {
			dim string
			dst *[]OwnerRow
		}{{"agent", &out.Top.Agents}, {"computer", &out.Top.Computers}, {"person", &out.Top.People}, {"module", &out.Top.Modules}} {
			rows, err := aggregate(ctx, tx, from, to, loc, x.dim, "", nil)
			if err != nil {
				return err
			}
			sort.SliceStable(rows, func(i, j int) bool {
				if rows[i].known != rows[j].known {
					return rows[i].known > rows[j].known
				}
				return rows[i].unknownN > rows[j].unknownN
			})
			for _, a := range rows {
				if a.key == nil || len(*x.dst) == 3 {
					continue
				}
				label, del := l.label(x.dim, a.key)
				*x.dst = append(*x.dst, OwnerRow{ID: a.key, Label: label, Deleted: del, Money: a.money()})
			}
		}
		return nil
	})
	if err != nil {
		return out, err
	}
	bs, err := s.ListBudgets(ctx)
	if err != nil {
		return out, err
	}
	for _, b := range bs {
		if b.Level != LevelOK {
			out.Budgets = append(out.Budgets, b)
		}
	}
	cr, err := s.Credits(ctx)
	if err != nil {
		return out, err
	}
	out.Credits = OwnerCredits{State: cr.State, BalanceCredits: cr.BalanceCredits, HoursLeft: cr.HoursLeft, ExpiresAt: cr.ExpiresAt}
	if sc.Actor != platform.ActorUser || sc.Role.AtLeast(platform.RoleAdmin) {
		b, err := s.Billing(ctx)
		if err != nil {
			return out, err
		}
		out.Billing = &OwnerBilling{State: b.State, Plan: b.Plan, Status: b.Status, CurrentPeriodEnd: b.CurrentPeriodEnd}
	}
	return out, nil
}

// ---- GET /export ----

// ExportHeader is the CSV's first line.
var ExportHeader = []string{"id", "at", "kind", "quantity", "unit", "cost_cents", "credits", "agent_id", "computer_id", "module",
	"user_id", "job_id", "provider", "provider_ref", "model", "tokens_in", "tokens_out", "tokens_cached"}

// Export writes the period's events as CSV, one line per event, oldest
// first. An unknown cost is an empty cell, never 0.
func (s *Service) Export(ctx context.Context, p Period, w io.Writer) error {
	cw := csv.NewWriter(w)
	if err := cw.Write(ExportHeader); err != nil {
		return err
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+eventCols+` FROM fos_usage_events WHERE at >= $1 AND at < $2 ORDER BY at, id`, p.Start, p.End)
		if err != nil {
			return err
		}
		defer rows.Close()
		str := func(v *string) string {
			if v == nil {
				return ""
			}
			return *v
		}
		fl := func(v *float64) string {
			if v == nil {
				return ""
			}
			return strconv.FormatFloat(*v, 'f', -1, 64)
		}
		in := func(v *int64) string {
			if v == nil {
				return ""
			}
			return strconv.FormatInt(*v, 10)
		}
		for rows.Next() {
			e, err := scanEvent(rows)
			if err != nil {
				return err
			}
			q := e.Quantity
			if err := cw.Write([]string{e.ID, e.At.UTC().Format(time.RFC3339Nano), e.Kind, fl(&q), e.Unit, fl(e.CostCents), fl(e.Credits),
				str(e.AgentID), str(e.ComputerID), str(e.Module), str(e.UserID), str(e.JobID), str(e.Provider), str(e.ProviderRef),
				str(e.Model), in(e.TokensIn), in(e.TokensOut), in(e.TokensCached)}); err != nil {
				return err
			}
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	cw.Flush()
	return cw.Error()
}

// ---- rollup repair and retention (daily jobs) ----

// rollupInsert rebuilds rollup rows from events with the trigger's own key.
const rollupInsert = `INSERT INTO fos_usage_rollups (workspace_id, hour, kind, module, agent_id, computer_id, user_id, provider, model,
		unit, dim_key, known_cents, unknown_count, event_count, quantity, credits, tokens_in, tokens_out, tokens_cached)
	SELECT workspace_id, date_trunc('hour', at, 'UTC'), kind, module, agent_id, computer_id, user_id, provider, model, unit,
		md5(concat_ws('|', kind, unit, coalesce(module, ''), coalesce(agent_id::text, ''), coalesce(computer_id::text, ''),
			coalesce(user_id, ''), coalesce(provider, ''), coalesce(model, ''))),
		coalesce(sum(cost_cents), 0), count(*) FILTER (WHERE cost_cents IS NULL), count(*), coalesce(sum(quantity), 0),
		sum(credits), sum(tokens_in), sum(tokens_out), sum(tokens_cached)
	FROM fos_usage_events WHERE at >= $1 AND at < $2
	GROUP BY workspace_id, date_trunc('hour', at, 'UTC'), kind, module, agent_id, computer_id, user_id, provider, model, unit`

// RepairDay recomputes one UTC day's rollups from the events and returns
// how many hour rows had drifted.
func (s *Service) RepairDay(ctx context.Context, day time.Time) (int, error) {
	from := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 1)
	drift := 0
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `WITH want AS (
				SELECT date_trunc('hour', at, 'UTC') AS hour,
					md5(concat_ws('|', kind, unit, coalesce(module, ''), coalesce(agent_id::text, ''), coalesce(computer_id::text, ''),
						coalesce(user_id, ''), coalesce(provider, ''), coalesce(model, ''))) AS dim_key,
					coalesce(sum(cost_cents), 0) AS known, count(*) AS n, count(*) FILTER (WHERE cost_cents IS NULL) AS u,
					coalesce(sum(quantity), 0) AS q
				FROM fos_usage_events WHERE at >= $1 AND at < $2 GROUP BY 1, 2),
			have AS (SELECT hour, dim_key, known_cents AS known, event_count AS n, unknown_count AS u, quantity AS q
				FROM fos_usage_rollups WHERE hour >= $1 AND hour < $2)
			SELECT count(*) FROM want FULL JOIN have USING (hour, dim_key)
			WHERE want.known IS DISTINCT FROM have.known OR want.n IS DISTINCT FROM have.n
			   OR want.u IS DISTINCT FROM have.u OR want.q IS DISTINCT FROM have.q`, from, to).Scan(&drift); err != nil {
			return err
		}
		if drift == 0 {
			return nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM fos_usage_rollups WHERE hour >= $1 AND hour < $2`, from, to); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, rollupInsert, from, to)
		return err
	})
	if err == nil && drift > 0 {
		sc, _ := platform.ScopeFrom(ctx)
		s.d.Log.Warn("usage: rollup drift repaired", "workspace", sc.WorkspaceID, "day", from.Format("2006-01-02"), "rows", drift)
	}
	return drift, err
}

// RepairOnce is fos-usage-rollup-repair (daily 03:00 UTC): yesterday, in
// every workspace.
func (s *Service) RepairOnce(ctx context.Context) {
	day := s.now().UTC().AddDate(0, 0, -1)
	s.eachWorkspace(ctx, "fos-usage-rollup-repair", func(ctx context.Context) error {
		_, err := s.RepairDay(ctx, day)
		return err
	})
}

// SnapshotRetention is how long credit snapshots are kept.
const SnapshotRetention = 90 * 24 * time.Hour

// RetentionOnce is fos-usage-retention (daily).
func (s *Service) RetentionOnce(ctx context.Context) {
	cutoff := s.now().Add(-SnapshotRetention)
	s.eachWorkspace(ctx, "fos-usage-retention", func(ctx context.Context) error {
		return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM fos_credit_snapshots WHERE polled_at < $1`, cutoff)
			return err
		})
	})
}

// untilNext is the wait until the next hh:00 UTC.
func untilNext(now time.Time, hour int) time.Duration {
	n := now.UTC()
	next := time.Date(n.Year(), n.Month(), n.Day(), hour, 0, 0, 0, time.UTC)
	if !next.After(n) {
		next = next.AddDate(0, 0, 1)
	}
	return next.Sub(n)
}
