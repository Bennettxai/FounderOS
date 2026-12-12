package usage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/rhl/businessos-backend/internal/database/sqlc"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Notifier delivers an alert to people. The default writes upstream
// notification rows (the bell lists them); tests swap it.
type Notifier interface {
	Notify(ctx context.Context, ws uuid.UUID, userIDs []string, typ, title, body, link string) ([]string, error)
}

// Service is usage.Service (§5.7).
type Service struct {
	d   *platform.Deps
	now func() time.Time

	mu         sync.Mutex
	notifier   Notifier
	lastSignal map[uuid.UUID]time.Time
	pending    map[uuid.UUID]map[string]bool
	jobWS      []uuid.UUID

	lastRefresh map[uuid.UUID]time.Time // POST /credits/refresh, once a minute
	billing     *billing                // M11-B10 (AttachBilling)
}

type depKey struct{}

// Attach builds the service, plugs it into the spend gate as the budget
// source and calibrator, and gives M06 its budget sentence.
func Attach(d *platform.Deps) *Service {
	s := &Service{d: d, now: func() time.Time { return d.Now() }, lastSignal: map[uuid.UUID]time.Time{}, pending: map[uuid.UUID]map[string]bool{}}
	s.notifier = &dispatchNotifier{table: tableNotifier{d: d}}
	d.Provide(depKey{}, s)
	d.Spend.SetBudgetSource(s)
	d.Spend.SetCalibrator(keyedCalibrator{})
	if c := compute.From(d); c != nil {
		c.SetBudgetLiner(func(d *platform.Deps) compute.BudgetLiner {
			if u := From(d); u != nil {
				return u
			}
			return nil
		})
		c.SetNotifier(computeNotify(d))
	}
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// SetNotifier swaps the alert delivery (tests).
func (s *Service) SetNotifier(n Notifier) {
	s.mu.Lock()
	s.notifier = n
	s.mu.Unlock()
}

// ---- the one writer (§6.2) ----

// ErrDuplicate is a provider_ref already in the ledger (the pull dedupes on it).
var ErrDuplicate = errors.New("usage: provider_ref already recorded")

// Record is the one writer for fos_usage_events. Costs come only from the
// provider's own number or llm/prices.go; nil stays nil ("Not reported").
// Attribution from the computer's assignment and the hourly rollup happen
// in the same transaction (triggers fos_usage_events_attribute and
// fos_usage_rollup_ins). Afterwards it signals usage.recorded (at most one
// per 2 s per workspace) and checks the budgets' alert levels.
func (s *Service) Record(ctx context.Context, e platform.UsageEvent) (uuid.UUID, error) {
	id, err := s.d.Spend.Record(ctx, e)
	if err != nil {
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return uuid.Nil, ErrDuplicate
		}
		return uuid.Nil, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	platform.AfterCommit(ctx, func() {
		// A fresh context: the recording transaction has committed.
		fresh := platform.WithScope(context.Background(), sc)
		s.signal(fresh, sc.WorkspaceID, string(e.Kind))
		if err := s.CheckAlerts(fresh); err != nil {
			s.d.Log.Warn("usage: alert check", "workspace", sc.WorkspaceID, "err", err)
		}
	})
	return id, nil
}

// signal sends usage.recorded, coalescing kinds within 2 s per workspace.
func (s *Service) signal(ctx context.Context, ws uuid.UUID, kind string) {
	s.mu.Lock()
	if s.pending[ws] == nil {
		s.pending[ws] = map[string]bool{}
	}
	s.pending[ws][kind] = true
	if t, ok := s.lastSignal[ws]; ok && s.now().Sub(t) < 2*time.Second {
		s.mu.Unlock()
		return
	}
	kinds := make([]string, 0, len(s.pending[ws]))
	for k := range s.pending[ws] {
		kinds = append(kinds, k)
	}
	delete(s.pending, ws)
	s.lastSignal[ws] = s.now()
	s.mu.Unlock()
	data, _ := json.Marshal(map[string]any{"kinds": kinds, "at": s.now()})
	s.d.Events.Publish(ctx, platform.Event{Topic: platform.TopicUsage, Type: "usage.recorded", At: s.now(), Data: data, WorkspaceID: ws})
}

// ---- month bounds in the workspace timezone (§6.1) ----

func workspaceTZ(ctx context.Context, tx pgx.Tx) *time.Location {
	var tz *string
	var has bool
	if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_workspace_profile') IS NOT NULL`).Scan(&has); err != nil || !has {
		return time.UTC
	}
	if err := tx.QueryRow(ctx, `SELECT timezone FROM fos_workspace_profile LIMIT 1`).Scan(&tz); err != nil || tz == nil || *tz == "" {
		return time.UTC
	}
	loc, err := time.LoadLocation(*tz)
	if err != nil {
		return time.UTC
	}
	return loc
}

// MonthBounds is the calendar month holding now, in loc, as instants.
func MonthBounds(now time.Time, loc *time.Location) (time.Time, time.Time) {
	l := now.In(loc)
	start := time.Date(l.Year(), l.Month(), 1, 0, 0, 0, 0, loc)
	return start, start.AddDate(0, 1, 0)
}

func ceilHour(t time.Time) time.Time {
	h := t.UTC().Truncate(time.Hour)
	if h.Before(t) {
		h = h.Add(time.Hour)
	}
	return h
}

// scopeSQL is the condition matching a budget's scope on the ledger.
const scopeSQL = `($1 = 'workspace'
	OR ($1 = 'module' AND module = $2)
	OR ($1 = 'agent' AND agent_id::text = $2)
	OR ($1 = 'computer' AND computer_id::text = $2)
	OR ($1 = 'person' AND user_id = $2)
	OR ($1 = 'kind' AND kind = $2))`

// spentIn sums known cents, known and unknown counts and credits for a
// scope over [from, to): whole UTC hours from the rollups, and the edge hours
// a non-whole-hour timezone cuts from the raw events.
func spentIn(ctx context.Context, tx pgx.Tx, kind, id string, from, to time.Time) (Money, error) {
	hFrom, hTo := ceilHour(from), to.UTC().Truncate(time.Hour)
	var known, credits float64
	var knownN, unknown int
	var hasCredits bool
	if hTo.After(hFrom) {
		var k, c float64
		var kn, u int
		var hc bool
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(known_cents), 0)::float8, coalesce(sum(event_count - unknown_count), 0)::int,
			coalesce(sum(unknown_count), 0)::int, coalesce(sum(credits), 0)::float8, coalesce(bool_or(credits IS NOT NULL), false)
			FROM fos_usage_rollups WHERE hour >= $3 AND hour < $4 AND `+scopeSQL, kind, id, hFrom, hTo).Scan(&k, &kn, &u, &c, &hc); err != nil {
			return Money{}, err
		}
		known, knownN, unknown, credits, hasCredits = known+k, knownN+kn, unknown+u, credits+c, hasCredits || hc
	} else {
		hFrom, hTo = to, to
	}
	for _, edge := range [][2]time.Time{{from, minT(hFrom, to)}, {maxT(hTo, from), to}} {
		if !edge[1].After(edge[0]) {
			continue
		}
		var k, c float64
		var kn, u int
		var hc bool
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(cost_cents), 0)::float8, count(cost_cents)::int,
			count(*) FILTER (WHERE cost_cents IS NULL)::int, coalesce(sum(credits), 0)::float8, coalesce(bool_or(credits IS NOT NULL), false)
			FROM fos_usage_events WHERE at >= $3 AND at < $4 AND `+scopeSQL, kind, id, edge[0], edge[1]).Scan(&k, &kn, &u, &c, &hc); err != nil {
			return Money{}, err
		}
		known, knownN, unknown, credits, hasCredits = known+k, knownN+kn, unknown+u, credits+c, hasCredits || hc
	}
	var cr *float64
	if hasCredits {
		cr = &credits
	}
	return money(round4(known), knownN, unknown, cr), nil
}

func minT(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func maxT(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func round4(v float64) float64 { return math.Round(v*10000) / 10000 }

func heldIn(ctx context.Context, tx pgx.Tx, kind, id string, now time.Time) (float64, error) {
	var held float64
	err := tx.QueryRow(ctx, `SELECT coalesce(sum(estimate_cents), 0)::float8 FROM fos_spend_reservations
		WHERE state = 'held' AND (expires_at IS NULL OR expires_at > $3) AND (
			$1 = 'workspace'
			OR ($1 = 'module' AND scope->>'module' = $2)
			OR ($1 = 'agent' AND scope->>'agent_id' = $2)
			OR ($1 = 'computer' AND scope->>'computer_id' = $2)
			OR ($1 = 'person' AND scope->>'user_id' = $2)
			OR ($1 = 'kind' AND kind = $2))`, kind, id, now).Scan(&held)
	return held, err
}

// ---- the budget source (§6.1) ----

type budgetRow struct {
	platform.Budget
	CreatedAt time.Time
}

func matchBudgets(ctx context.Context, tx pgx.Tx, sc platform.SpendScope) ([]budgetRow, error) {
	agent, computer := "", ""
	if sc.AgentID != nil {
		agent = sc.AgentID.String()
	}
	if sc.ComputerID != nil {
		computer = sc.ComputerID.String()
	}
	return queryBudgets(ctx, tx, `WHERE period = 'month' AND (
			scope_kind = 'workspace'
			OR (scope_kind = 'module' AND scope_id = nullif($1, ''))
			OR (scope_kind = 'agent' AND scope_id = nullif($2, ''))
			OR (scope_kind = 'computer' AND scope_id = nullif($3, ''))
			OR (scope_kind = 'person' AND scope_id = nullif($4, ''))
			OR (scope_kind = 'kind' AND scope_id = $5))`, sc.Module, agent, computer, sc.UserID, string(sc.Kind))
}

func queryBudgets(ctx context.Context, tx pgx.Tx, where string, args ...any) ([]budgetRow, error) {
	rows, err := tx.Query(ctx, `SELECT id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop, created_at FROM fos_budgets `+where+
		` ORDER BY array_position(ARRAY['workspace','module','kind','agent','computer','person'], scope_kind), created_at, id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []budgetRow
	for rows.Next() {
		var b budgetRow
		if err := rows.Scan(&b.ID, &b.ScopeKind, &b.ScopeID, &b.CapCents, &b.AlertPct, &b.HardStop, &b.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// fill adds month usage, holds and the scope's name to each budget.
func (s *Service) fill(ctx context.Context, tx pgx.Tx, bs []budgetRow, now time.Time) error {
	from, to := MonthBounds(now, workspaceTZ(ctx, tx))
	for i := range bs {
		id := ""
		if bs[i].ScopeID != nil {
			id = *bs[i].ScopeID
		}
		m, err := spentIn(ctx, tx, bs[i].ScopeKind, id, from, to)
		if err != nil {
			return err
		}
		held, err := heldIn(ctx, tx, bs[i].ScopeKind, id, now)
		if err != nil {
			return err
		}
		bs[i].SpentCents, bs[i].HeldCents, bs[i].Unknown = m.KnownCents, held, m.UnknownCount
		bs[i].Name = scopeName(ctx, tx, bs[i].ScopeKind, id)
	}
	return nil
}

// scopeName resolves a budget target's display name at read (§6.2).
func scopeName(ctx context.Context, tx pgx.Tx, kind, id string) string {
	var name *string
	switch kind {
	case "computer":
		if err := tx.QueryRow(ctx, `SELECT name FROM fos_computers WHERE id::text = $1 AND deleted_at IS NULL`, id).Scan(&name); err != nil {
			return "Deleted computer"
		}
	case "agent":
		var has bool
		if tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); !has {
			return ""
		}
		if err := tx.QueryRow(ctx, `SELECT name FROM fos_agents WHERE id::text = $1`, id).Scan(&name); err != nil {
			return "Deleted agent"
		}
	case "person":
		if err := tx.QueryRow(ctx, `SELECT coalesce(nullif(name, ''), email) FROM "user" WHERE id = $1`, id).Scan(&name); err != nil {
			return ""
		}
	}
	if name == nil {
		return ""
	}
	return *name
}

// Match implements platform.BudgetSource: every matching budget with its
// month-to-date known cents (rollups, workspace timezone), its live holds,
// the unknown count and the scope's name for the 409 sentence.
func (s *Service) Match(ctx context.Context, tx pgx.Tx, sc platform.SpendScope, now time.Time) ([]platform.Budget, error) {
	bs, err := matchBudgets(ctx, tx, sc)
	if err != nil {
		return nil, err
	}
	if err := s.fill(ctx, tx, bs, now); err != nil {
		return nil, err
	}
	out := make([]platform.Budget, len(bs))
	for i := range bs {
		out[i] = bs[i].Budget
	}
	return out, nil
}

// keyedCalibrator turns off the per-kind ratio: estimates calibrate per key
// (fos_spend_estimates, §6.4) through Estimate, so a kind ratio on top would
// count twice.
type keyedCalibrator struct{}

func (keyedCalibrator) Ratio(context.Context, pgx.Tx, platform.UsageKind) (float64, int, error) {
	return 1, 0, nil
}

// Decide is rule 5 for an agent's spend: inline while the agent's month,
// with this estimate, stays under its budget's alert level; approval
// otherwise, and always when the agent has no budget or a soft cap is passed.
// A hard stop is Refused.
func (s *Service) Decide(ctx context.Context, sc platform.SpendScope, estimateCents *float64) (Decision, error) {
	var out Decision
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		bs, err := matchBudgets(ctx, tx, sc)
		if err != nil {
			return err
		}
		if err := s.fill(ctx, tx, bs, s.now()); err != nil {
			return err
		}
		est := 0.0
		if estimateCents != nil {
			est = *estimateCents
		}
		var agentBudget *budgetRow
		for i := range bs {
			b := &bs[i]
			capC := float64(b.CapCents)
			switch {
			case b.HardStop && estimateCents == nil && b.Used() >= capC,
				b.HardStop && estimateCents != nil && b.Used()+est > capC:
				out = Decision{Refused: true, Reason: fmt.Sprintf("This would pass the %s: %s of %s used this month.", b.Label(), platform.Money(b.Used()), platform.Money(capC))}
				return nil
			case !b.HardStop && b.Used()+est > capC:
				out = Decision{Reason: fmt.Sprintf("This passes the %s (%s). It isn't a hard stop.", b.Label(), platform.Money(capC))}
				return nil
			}
			if b.ScopeKind == "agent" {
				agentBudget = b
			}
		}
		if sc.AgentID == nil || agentBudget == nil {
			out = Decision{Reason: "This agent has no budget, so every spend asks first."}
			return nil
		}
		if estimateCents == nil {
			out = Decision{Reason: "Its cost isn't known ahead, so it asks first."}
			return nil
		}
		limit := float64(agentBudget.CapCents) * float64(agentBudget.AlertPct) / 100
		if agentBudget.Used()+est <= limit {
			out = Decision{AutoApprove: true, Reason: fmt.Sprintf("Inside the %s's auto-approve level (%s).", agentBudget.Label(), platform.Money(limit))}
		} else {
			out = Decision{Reason: fmt.Sprintf("This takes the %s past its auto-approve level (%s), so it asks first.", agentBudget.Label(), platform.Money(limit))}
		}
		return nil
	})
	return out, err
}

// BudgetLine is the 412 budget sentence (M06 §3.7): the matching budget at
// or over its alert level, "Studio budget: $48.20 of $50.00 used this month."
func (s *Service) BudgetLine(ctx context.Context, sc platform.SpendScope) (string, bool) {
	var line string
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		bs, err := matchBudgets(ctx, tx, sc)
		if err != nil {
			return err
		}
		if err := s.fill(ctx, tx, bs, s.now()); err != nil {
			return err
		}
		best := -1.0
		for _, b := range bs {
			capC := float64(b.CapCents)
			if capC <= 0 || b.SpentCents < capC*float64(b.AlertPct)/100 {
				continue
			}
			if pct := b.SpentCents / capC; pct > best {
				best = pct
				line = fmt.Sprintf("%s: %s of %s used this month.", upperFirst(b.Label()), platform.Money(b.SpentCents), platform.Money(capC))
			}
		}
		return nil
	})
	return line, err == nil && line != ""
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	if strings.HasPrefix(s, "LLM") {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// ---- calibrated estimates (§6.4) ----

// Estimate returns base x the key's ratio once it has 5 samples, else base.
func (s *Service) Estimate(ctx context.Context, key string, baseCents float64) (float64, error) {
	var out = baseCents
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var ratio float64
		var n int
		err := tx.QueryRow(ctx, `SELECT ratio::float8, samples FROM fos_spend_estimates WHERE key = $1`, key).Scan(&ratio, &n)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if n >= platform.CalibrationMinSamples && ratio > 0 {
			out = round4(baseCents * ratio)
		}
		return nil
	})
	return out, err
}

// Calibrate folds one actual over estimate into the key's EMA (alpha 0.3).
func (s *Service) Calibrate(ctx context.Context, key string, estimateCents, actualCents float64) error {
	if estimateCents <= 0 || actualCents < 0 {
		return nil
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		_, err := tx.Exec(ctx, `INSERT INTO fos_spend_estimates AS e (workspace_id, key, samples, ratio, last_estimate_cents, last_actual_cents, updated_at)
			VALUES ($1, $2, 1, round((0.3 * ($4::numeric / $3::numeric) + 0.7)::numeric, 4), $3, $4, $5)
			ON CONFLICT (workspace_id, key) DO UPDATE SET samples = e.samples + 1,
				ratio = round((0.3 * ($4::numeric / $3::numeric) + 0.7 * e.ratio)::numeric, 4),
				last_estimate_cents = $3, last_actual_cents = $4, updated_at = $5`, sc.WorkspaceID, key, estimateCents, actualCents, s.now())
		return err
	})
}

// Reserve is Spend.Reserve with a calibration key: the base estimate is
// calibrated first, and the reservation keeps the key and the base, so its
// Settle feeds the key's ratio (trigger fos_spend_calibrate).
func (s *Service) Reserve(ctx context.Context, req platform.SpendRequest, key string) (*platform.Reservation, error) {
	var base *float64
	if req.EstimateCents != nil && key != "" {
		b := *req.EstimateCents
		base = &b
		v, err := s.Estimate(ctx, key, b)
		if err != nil {
			return nil, err
		}
		req.EstimateCents = &v
	}
	r, err := s.d.Spend.Reserve(ctx, req)
	if err != nil || key == "" {
		return r, err
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_spend_reservations SET key = $2,
			scope = CASE WHEN $3::numeric IS NULL THEN scope ELSE scope || jsonb_build_object('key_base_cents', $3::numeric) END
			WHERE id = $1`, r.ID, key, base)
		return err
	})
	return r, err
}

// MonthSpend is the month-to-date Money of a budget-style scope (M01, the
// M05 agent sheet, the M06 header).
func (s *Service) MonthSpend(ctx context.Context, scopeKind, scopeID string) (Money, error) {
	var out Money
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		from, to := MonthBounds(s.now(), workspaceTZ(ctx, tx))
		var err error
		out, err = spentIn(ctx, tx, scopeKind, scopeID, from, to)
		return err
	})
	return out, err
}

// ---- notifications ----

type tableNotifier struct{ d *platform.Deps }

// Notify writes one upstream notification row per person (the bell reads
// them). Quiet hours and email go through upstream's dispatcher once it is
// handed to FounderOS; until then delivery is in-app only.
func (n tableNotifier) Notify(ctx context.Context, ws uuid.UUID, userIDs []string, typ, title, body, link string) ([]string, error) {
	if n.d.DB == nil {
		return nil, nil
	}
	q := sqlc.New(n.d.DB)
	meta, _ := json.Marshal(map[string]any{"href": link, "source": "founderos"})
	prio := "high"
	var ids []string
	for _, u := range userIDs {
		b := body
		row, err := q.CreateNotification(ctx, sqlc.CreateNotificationParams{UserID: u, WorkspaceID: pgtype.UUID{Bytes: ws, Valid: true},
			Type: typ, Title: title, Body: &b, Priority: &prio, Metadata: meta})
		if err != nil {
			return ids, err
		}
		ids = append(ids, uuid.UUID(row.ID.Bytes).String())
	}
	return ids, nil
}
