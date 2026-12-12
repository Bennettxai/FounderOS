package platform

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
)

// The spend gate and the metering writer (SPEC §6.12, X12; M11 §6.1 rules).
//
// Every money action calls Spend.Reserve before it runs, then Settle with the
// actual cost or Release when nothing was spent. Reserve answers, in order:
//
//  1. the install guard (FOS_LIVE_SPEND_OK, FOS_LIVE_SPEND_CAP_USD) for live
//     spend: 409 live_spend_off or 409 live_spend_cap;
//  2. hard-stop budgets: 409 budget_exceeded when this would pass the cap;
//  3. a confirm: 412 confirm_required when the action always confirms
//     (RequireConfirm, a person's money action) or a soft budget would be
//     passed, unless the caller says it is Confirmed;
//  4. otherwise a held reservation.
//
// Estimates calibrate per kind: Reserve multiplies the base estimate by the
// EMA of actual over estimate once 5 settled samples exist (GladOS Lab
// pattern). M11 replaces the default budget source and calibrator with its
// rollup-backed ones through SetBudgetSource and SetCalibrator.

// UsageKind is a fos_usage_events kind.
type UsageKind string

const (
	UsageLLM     UsageKind = "llm"
	UsageCompute UsageKind = "compute"
	UsageApify   UsageKind = "apify"
	UsageSTT     UsageKind = "stt"
	UsageStorage UsageKind = "storage"
	UsageOE      UsageKind = "oe"
	UsageOther   UsageKind = "other"
)

// Valid reports whether k is one of the §6.12 kinds.
func (k UsageKind) Valid() bool {
	switch k {
	case UsageLLM, UsageCompute, UsageApify, UsageSTT, UsageStorage, UsageOE, UsageOther:
		return true
	}
	return false
}

// SpendScope is who and what a cost belongs to. It is stored as the
// reservation's scope jsonb and decides which budgets match.
type SpendScope struct {
	Kind       UsageKind  `json:"kind"`
	Module     string     `json:"module,omitempty"`
	AgentID    *uuid.UUID `json:"agent_id,omitempty"`
	ComputerID *uuid.UUID `json:"computer_id,omitempty"`
	UserID     string     `json:"user_id,omitempty"`
	JobID      string     `json:"job_id,omitempty"`
}

// SpendRequest is one Reserve call.
type SpendRequest struct {
	Scope SpendScope
	// EstimateCents is the base estimate; nil means the cost isn't known ahead.
	EstimateCents *float64
	// Statement is the plain cost sentence a confirm shows ("Starting the
	// computer costs about $0.40 an hour.").
	Statement string
	// RequireConfirm makes the action always answer 412 until Confirmed (a
	// person's money action in the UI, M11 §6.1 rule 6).
	RequireConfirm bool
	// Confirmed is set when the person (or an approval) already confirmed.
	Confirmed bool
	// Live marks spend on a real paid service (not a fake): the install guard applies.
	Live bool
	// TTL is how long the hold lasts before it expires (default 24 h).
	TTL time.Duration
}

// Reservation is a held amount.
type Reservation struct {
	ID            uuid.UUID  `json:"id"`
	WorkspaceID   uuid.UUID  `json:"workspace_id"`
	Scope         SpendScope `json:"scope"`
	BaseCents     *float64   `json:"base_cents"`     // the caller's estimate
	EstimateCents float64    `json:"estimate_cents"` // calibrated; 0 when unknown
	Unknown       bool       `json:"unknown"`
	Ratio         float64    `json:"ratio"` // the calibration applied (1 below 5 samples)
	Live          bool       `json:"live"`
	ExpiresAt     time.Time  `json:"expires_at"`
}

// Budget is one fos_budgets row that matched a scope, with its month usage.
type Budget struct {
	ID         uuid.UUID `json:"id"`
	ScopeKind  string    `json:"scope_kind"`
	ScopeID    *string   `json:"scope_id"`
	CapCents   int64     `json:"cap_cents"`
	AlertPct   int       `json:"alert_pct"`
	HardStop   bool      `json:"hard_stop"`
	SpentCents float64   `json:"spent_cents"`   // known cents this month
	HeldCents  float64   `json:"held_cents"`    // live holds in scope
	Unknown    int       `json:"unknown_count"` // events or holds with no cost
	// Name is the scope's display name (an agent, computer or person) when
	// the budget source knows it; Label then says "budget for <Name>".
	Name string `json:"name,omitempty"`
}

// Used is spent plus held.
func (b Budget) Used() float64 { return b.SpentCents + b.HeldCents }

// Label is the M11 §6.1 budget label.
func (b Budget) Label() string {
	id := ""
	if b.ScopeID != nil {
		id = *b.ScopeID
	}
	switch b.ScopeKind {
	case "workspace":
		return "workspace budget"
	case "module":
		return moduleTitle(id) + " budget"
	case "agent", "computer", "person":
		if b.Name != "" {
			return "budget for " + b.Name
		}
		return "budget for this " + map[string]string{"agent": "agent", "computer": "computer", "person": "person"}[b.ScopeKind]
	case "kind":
		if id == string(UsageLLM) {
			return "LLM budget"
		}
		return id + " budget"
	}
	return "budget"
}

// BudgetSource finds the budgets matching a scope with their month usage.
// The default reads fos_budgets and fos_usage_events; M11 plugs in rollups.
type BudgetSource interface {
	// Match returns the budgets matching s with their usage for the month
	// that contains now.
	Match(ctx context.Context, tx pgx.Tx, s SpendScope, now time.Time) ([]Budget, error)
}

// Calibrator turns a base estimate into a calibrated one and learns from
// settled actuals. The default derives the EMA from settled reservations.
type Calibrator interface {
	Ratio(ctx context.Context, tx pgx.Tx, kind UsageKind) (ratio float64, samples int, err error)
}

// CalibrationMinSamples is when a ratio starts to apply (GladOS: n = 5).
const CalibrationMinSamples = 5

// CalibrationAlpha is the EMA weight of the newest sample.
const CalibrationAlpha = 0.3

// DefaultHoldTTL is how long a held reservation lives (M11 §6.1 rule 9).
const DefaultHoldTTL = 24 * time.Hour

// Spend is the platform spend gate and metering writer.
type Spend struct {
	db  Beginner
	now func() time.Time
	act *Activity

	mu      sync.Mutex
	budgets BudgetSource
	calib   Calibrator

	liveOK      bool
	liveCap     float64 // cents
	liveMu      sync.Mutex
	liveHeld    map[uuid.UUID]float64
	liveSettled float64
}

// NewSpend builds the gate. liveCapUSD is FOS_LIVE_SPEND_CAP_USD.
func NewSpend(db Beginner, act *Activity, now func() time.Time, liveOK bool, liveCapUSD float64) *Spend {
	if now == nil {
		now = time.Now
	}
	return &Spend{
		db: db, now: now, act: act,
		budgets: tableBudgets{}, calib: reservationCalibrator{},
		liveOK: liveOK, liveCap: math.Round(liveCapUSD * 100), liveHeld: map[uuid.UUID]float64{},
	}
}

// SetBudgetSource swaps the budget source (M11).
func (s *Spend) SetBudgetSource(b BudgetSource) {
	s.mu.Lock()
	s.budgets = b
	s.mu.Unlock()
}

// SetCalibrator swaps the calibrator (M11).
func (s *Spend) SetCalibrator(c Calibrator) {
	s.mu.Lock()
	s.calib = c
	s.mu.Unlock()
}

func (s *Spend) parts() (BudgetSource, Calibrator) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.budgets, s.calib
}

// LiveAllowed reports the install guard: whether live spend is on, the cap
// in cents, and the live spend counted so far by this process.
func (s *Spend) LiveAllowed() (ok bool, capCents, usedCents float64) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	return s.liveOK && s.liveCap > 0, s.liveCap, s.liveUsedLocked()
}

func (s *Spend) liveUsedLocked() float64 {
	t := s.liveSettled
	for _, v := range s.liveHeld {
		t += v
	}
	return t
}

// monthStart is the start of the calendar month in UTC (M12 adds the
// workspace timezone; UTC until set).
func monthStart(t time.Time) time.Time {
	t = t.UTC()
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
}

// Reserve runs the gate and holds the calibrated estimate.
func (s *Spend) Reserve(ctx context.Context, req SpendRequest) (*Reservation, error) {
	if !req.Scope.Kind.Valid() {
		return nil, fmt.Errorf("spend: bad kind %q", req.Scope.Kind)
	}
	if req.EstimateCents != nil && (*req.EstimateCents < 0 || math.IsNaN(*req.EstimateCents)) {
		return nil, fmt.Errorf("spend: negative estimate")
	}
	sc, ok := ScopeFrom(ctx)
	if !ok {
		return nil, ErrNoScope
	}
	if req.Scope.UserID == "" && sc.Actor == ActorUser {
		req.Scope.UserID = sc.UserID
	}
	ttl := req.TTL
	if ttl <= 0 {
		ttl = DefaultHoldTTL
	}
	src, calib := s.parts()
	var res *Reservation
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		// One reservation decision at a time per workspace, so two concurrent
		// holds can't both squeeze under a cap.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('fos_spend'), hashtext($1))`, sc.WorkspaceID.String()); err != nil {
			return fmt.Errorf("spend lock: %w", err)
		}
		r := &Reservation{WorkspaceID: sc.WorkspaceID, Scope: req.Scope, BaseCents: req.EstimateCents, Ratio: 1, Live: req.Live}
		if req.EstimateCents == nil {
			r.Unknown = true
		} else {
			ratio, samples, err := calib.Ratio(ctx, tx, req.Scope.Kind)
			if err != nil {
				return fmt.Errorf("spend calibration: %w", err)
			}
			if samples >= CalibrationMinSamples && ratio > 0 {
				r.Ratio = ratio
			}
			r.EstimateCents = roundCents(*req.EstimateCents * r.Ratio)
		}

		// 1. Install guard, before everything else (M11 §6.1 rule 8).
		if req.Live {
			if err := s.liveCheck(r.EstimateCents, r.Unknown); err != nil {
				return err
			}
		}

		// 2 and 3. Budgets.
		now := s.now()
		budgets, err := src.Match(ctx, tx, req.Scope, now)
		if err != nil {
			return fmt.Errorf("spend budgets: %w", err)
		}
		var confirmLines []string
		needConfirm := req.RequireConfirm
		for _, b := range budgets {
			cap := float64(b.CapCents)
			projected := b.Used() + r.EstimateCents
			switch {
			case b.HardStop && r.Unknown && b.Used() >= cap:
				return budgetExceeded(b, r).WithDetail(spendDetail(b, r))
			case b.HardStop && !r.Unknown && projected > cap:
				return budgetExceeded(b, r).WithDetail(spendDetail(b, r))
			case !b.HardStop && projected > cap:
				needConfirm = true
				confirmLines = append(confirmLines, fmt.Sprintf("This passes the %s (%s). It isn't a hard stop.", b.Label(), money(cap)))
			case b.AlertPct > 0 && projected >= cap*float64(b.AlertPct)/100:
				confirmLines = append(confirmLines, fmt.Sprintf("That takes the %s to %s of %s this month.", b.Label(), money(projected), money(cap)))
			}
		}
		if needConfirm && !req.Confirmed {
			stmt := strings.TrimSpace(req.Statement)
			if stmt == "" {
				if r.Unknown {
					stmt = "This costs money."
				} else {
					stmt = fmt.Sprintf("This costs about %s.", money(r.EstimateCents))
				}
			}
			parts := append([]string{stmt}, confirmLines...)
			if r.Unknown {
				parts = append(parts, "Its cost isn't known ahead, so the cap is checked after it runs.")
			}
			detail := map[string]any{"estimate_cents": nullableCents(r), "kind": req.Scope.Kind}
			if len(budgets) > 0 {
				detail["budgets"] = budgets
			}
			return ConfirmRequired(strings.Join(parts, " ")).WithDetail(detail)
		}

		scopeJSON, err := json.Marshal(storedScope{SpendScope: req.Scope, BaseCents: req.EstimateCents})
		if err != nil {
			return err
		}
		r.ExpiresAt = now.Add(ttl)
		createdBy := ""
		if k, id := sc.ActorRef(); id != "" {
			createdBy = string(k) + ":" + id
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO fos_spend_reservations (workspace_id, scope, kind, estimate_cents, state, created_by, created_at, expires_at)
			VALUES ($1, $2, $3, $4, 'held', $5, $6, $7) RETURNING id`,
			sc.WorkspaceID, scopeJSON, string(req.Scope.Kind), r.EstimateCents, nullable(createdBy), now, r.ExpiresAt).Scan(&r.ID); err != nil {
			return fmt.Errorf("spend hold: %w", err)
		}
		res = r
		return nil
	})
	if err != nil {
		return nil, err
	}
	if res.Live {
		s.liveMu.Lock()
		s.liveHeld[res.ID] = res.EstimateCents
		s.liveMu.Unlock()
	}
	return res, nil
}

func (s *Spend) liveCheck(estimate float64, unknown bool) error {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	if !s.liveOK || s.liveCap <= 0 {
		return Conflict("live_spend_off", "Live spend is off for this install, so only fakes run. Set FOS_LIVE_SPEND_OK=1 and FOS_LIVE_SPEND_CAP_USD to allow it.")
	}
	used := s.liveUsedLocked()
	if (unknown && used >= s.liveCap) || (!unknown && used+estimate > s.liveCap) {
		return Conflict("live_spend_cap", fmt.Sprintf("This would pass the install's live spend cap: %s of %s used.", money(used), money(s.liveCap))).
			WithDetail(map[string]any{"cap_cents": s.liveCap, "used_cents": used})
	}
	return nil
}

func budgetExceeded(b Budget, r *Reservation) *Error {
	return Conflict("budget_exceeded", fmt.Sprintf("This would pass the %s: %s of %s used this month.", b.Label(), money(b.Used()), money(float64(b.CapCents))))
}

func spendDetail(b Budget, r *Reservation) map[string]any {
	return map[string]any{"budget": b, "estimate_cents": nullableCents(r)}
}

func nullableCents(r *Reservation) *float64 {
	if r.Unknown {
		return nil
	}
	v := r.EstimateCents
	return &v
}

// ErrReservationClosed means Settle or Release ran on a reservation that was
// already settled, released or expired.
var ErrReservationClosed = errors.New("spend: reservation is not held")

// Settle closes a hold with the actual cost. A nil actual (the provider
// didn't say) releases the hold instead: the ledger row carries the unknown
// cost, never a guess. A known actual feeds calibration.
func (s *Spend) Settle(ctx context.Context, r *Reservation, actualCents *float64, usageEventID *uuid.UUID) error {
	if r == nil {
		return nil
	}
	if actualCents == nil {
		if err := s.close(ctx, r, "released", nil, usageEventID); err != nil {
			return err
		}
		// Unknown live cost: keep the estimate counted against the install cap.
		s.liveMu.Lock()
		if v, ok := s.liveHeld[r.ID]; ok {
			delete(s.liveHeld, r.ID)
			s.liveSettled += v
		}
		s.liveMu.Unlock()
		return nil
	}
	if *actualCents < 0 {
		return fmt.Errorf("spend: negative actual")
	}
	a := roundCents(*actualCents)
	if err := s.close(ctx, r, "settled", &a, usageEventID); err != nil {
		return err
	}
	s.liveMu.Lock()
	if _, ok := s.liveHeld[r.ID]; ok {
		delete(s.liveHeld, r.ID)
		s.liveSettled += a
	}
	s.liveMu.Unlock()
	return nil
}

// Release drops a hold when nothing was spent.
func (s *Spend) Release(ctx context.Context, r *Reservation) error {
	if r == nil {
		return nil
	}
	if err := s.close(ctx, r, "released", nil, nil); err != nil {
		return err
	}
	s.liveMu.Lock()
	delete(s.liveHeld, r.ID)
	s.liveMu.Unlock()
	return nil
}

func (s *Spend) close(ctx context.Context, r *Reservation, state string, settled *float64, usageID *uuid.UUID) error {
	return WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE fos_spend_reservations
			SET state = $2, settled_cents = $3, usage_event_id = coalesce($4, usage_event_id), settled_at = $5
			WHERE id = $1 AND state = 'held'`, r.ID, state, settled, usageID, s.now())
		if err != nil {
			return fmt.Errorf("spend %s: %w", state, err)
		}
		if tag.RowsAffected() == 0 {
			return ErrReservationClosed
		}
		return nil
	})
}

// ExpireHolds marks held reservations past their expiry as expired (run by
// the platform sweeper per workspace).
func (s *Spend) ExpireHolds(ctx context.Context) (int64, error) {
	var n int64
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			UPDATE fos_spend_reservations SET state = 'expired'
			WHERE state = 'held' AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING id`, s.now())
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		n = int64(len(ids))
		s.liveMu.Lock()
		for _, id := range ids {
			if v, ok := s.liveHeld[id]; ok {
				delete(s.liveHeld, id)
				s.liveSettled += v // an expired live hold stays counted
			}
		}
		s.liveMu.Unlock()
		return nil
	})
	return n, err
}

// UsageEvent is one fos_usage_events row. Unknown costs stay nil.
type UsageEvent struct {
	At           time.Time
	Kind         UsageKind
	Quantity     float64
	Unit         string
	CostCents    *float64
	Credits      *float64
	AgentID      *uuid.UUID
	ComputerID   *uuid.UUID
	Module       string
	UserID       string
	JobID        string
	Reservation  *uuid.UUID
	Provider     string
	ProviderRef  string
	Model        string
	TokensIn     *int64
	TokensOut    *int64
	TokensCached *int64
}

// Record appends one usage row (the §6.12 ledger; M11's usage.Record wraps it).
func (s *Spend) Record(ctx context.Context, e UsageEvent) (uuid.UUID, error) {
	if !e.Kind.Valid() {
		return uuid.Nil, fmt.Errorf("usage: bad kind %q", e.Kind)
	}
	if e.Unit == "" {
		return uuid.Nil, fmt.Errorf("usage: unit required")
	}
	if e.At.IsZero() {
		e.At = s.now()
	}
	sc, ok := ScopeFrom(ctx)
	if !ok {
		return uuid.Nil, ErrNoScope
	}
	if e.UserID == "" && sc.Actor == ActorUser {
		e.UserID = sc.UserID
	}
	if e.CostCents != nil {
		v := roundCents(*e.CostCents)
		e.CostCents = &v
	}
	var id uuid.UUID
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			INSERT INTO fos_usage_events (workspace_id, at, kind, quantity, unit, cost_cents, credits,
				agent_id, computer_id, module, user_id, job_id, reservation_id, provider, provider_ref,
				model, tokens_in, tokens_out, tokens_cached)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
			RETURNING id`,
			sc.WorkspaceID, e.At, string(e.Kind), e.Quantity, e.Unit, e.CostCents, e.Credits,
			e.AgentID, e.ComputerID, nullable(e.Module), nullable(e.UserID), nullable(e.JobID), e.Reservation,
			nullable(e.Provider), nullable(e.ProviderRef), nullable(e.Model), e.TokensIn, e.TokensOut, e.TokensCached,
		).Scan(&id)
	})
	return id, err
}

// ---- default budget source: fos_budgets plus the raw ledger ----

type tableBudgets struct{}

// storedScope is the reservation's scope jsonb: the scope plus the base
// estimate, so calibration compares actuals with uncalibrated estimates.
type storedScope struct {
	SpendScope
	BaseCents *float64 `json:"base_cents,omitempty"`
}

func (tableBudgets) Match(ctx context.Context, tx pgx.Tx, s SpendScope, now time.Time) ([]Budget, error) {
	from := monthStart(now)
	agent, computer := "", ""
	if s.AgentID != nil {
		agent = s.AgentID.String()
	}
	if s.ComputerID != nil {
		computer = s.ComputerID.String()
	}
	rows, err := tx.Query(ctx, `
		SELECT id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop FROM fos_budgets
		WHERE period = 'month' AND (
			scope_kind = 'workspace'
			OR (scope_kind = 'module' AND scope_id = nullif($1, ''))
			OR (scope_kind = 'agent' AND scope_id = nullif($2, ''))
			OR (scope_kind = 'computer' AND scope_id = nullif($3, ''))
			OR (scope_kind = 'person' AND scope_id = nullif($4, ''))
			OR (scope_kind = 'kind' AND scope_id = $5))
		ORDER BY scope_kind, id`, s.Module, agent, computer, s.UserID, string(s.Kind))
	if err != nil {
		return nil, err
	}
	var out []Budget
	for rows.Next() {
		var b Budget
		if err := rows.Scan(&b.ID, &b.ScopeKind, &b.ScopeID, &b.CapCents, &b.AlertPct, &b.HardStop); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, b)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		id := ""
		if out[i].ScopeID != nil {
			id = *out[i].ScopeID
		}
		var unknownEvents, unknownHolds int
		if err := tx.QueryRow(ctx, `
			SELECT coalesce(sum(cost_cents), 0)::float8, count(*) FILTER (WHERE cost_cents IS NULL)::int
			FROM fos_usage_events
			WHERE at >= $1 AND (
				$2 = 'workspace'
				OR ($2 = 'module' AND module = $3)
				OR ($2 = 'agent' AND agent_id::text = $3)
				OR ($2 = 'computer' AND computer_id::text = $3)
				OR ($2 = 'person' AND user_id = $3)
				OR ($2 = 'kind' AND kind = $3))`, from, out[i].ScopeKind, id).Scan(&out[i].SpentCents, &unknownEvents); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `
			SELECT coalesce(sum(estimate_cents), 0)::float8, 0
			FROM fos_spend_reservations
			WHERE state = 'held' AND (expires_at IS NULL OR expires_at > $3) AND (
				$1 = 'workspace'
				OR ($1 = 'module' AND scope->>'module' = $2)
				OR ($1 = 'agent' AND scope->>'agent_id' = $2)
				OR ($1 = 'computer' AND scope->>'computer_id' = $2)
				OR ($1 = 'person' AND scope->>'user_id' = $2)
				OR ($1 = 'kind' AND kind = $2))`, out[i].ScopeKind, id, now).Scan(&out[i].HeldCents, &unknownHolds); err != nil {
			return nil, err
		}
		out[i].Unknown = unknownEvents + unknownHolds
	}
	return out, nil
}

// ---- default calibrator: EMA over settled reservations of the kind ----

type reservationCalibrator struct{}

func (reservationCalibrator) Ratio(ctx context.Context, tx pgx.Tx, kind UsageKind) (float64, int, error) {
	rows, err := tx.Query(ctx, `
		SELECT base::float8, settled_cents::float8 FROM (
			SELECT coalesce((scope->>'base_cents')::numeric, estimate_cents) AS base, settled_cents, settled_at
			FROM fos_spend_reservations
			WHERE state = 'settled' AND kind = $1 AND settled_cents IS NOT NULL
			ORDER BY settled_at DESC NULLS LAST LIMIT 50) t
		WHERE base > 0
		ORDER BY settled_at ASC NULLS FIRST`, string(kind))
	if err != nil {
		return 1, 0, err
	}
	defer rows.Close()
	ratio, n := 1.0, 0
	for rows.Next() {
		var est, act float64
		if err := rows.Scan(&est, &act); err != nil {
			return 1, 0, err
		}
		ratio = EMA(ratio, act/est)
		n++
	}
	return ratio, n, rows.Err()
}

// EMA folds one actual-over-estimate sample into the running ratio.
func EMA(prev, sample float64) float64 {
	return CalibrationAlpha*sample + (1-CalibrationAlpha)*prev
}

func roundCents(v float64) float64 { return math.Round(v*10000) / 10000 }

// money formats cents as dollars: 4820 -> "$48.20", 0.31 -> "$0.0031".
func money(cents float64) string {
	d := cents / 100
	if d != 0 && math.Abs(d) < 0.01 {
		return fmt.Sprintf("$%.4f", d)
	}
	return fmt.Sprintf("$%.2f", d)
}

// Money formats cents as dollars for statements other modules write.
func Money(cents float64) string { return money(cents) }

var moduleTitles = map[string]string{
	"home": "Home", "studio": "Studio", "contentlab": "Content Lab", "funnel": "Funnel",
	"agents": "Agents", "compute": "Compute", "brain": "Brain", "skills": "Skills",
	"blueprint": "Blueprint", "connections": "Connections", "usage": "Usage", "settings": "Settings",
}

func moduleTitle(m string) string {
	if t, ok := moduleTitles[m]; ok {
		return t
	}
	if m == "" {
		return "Module"
	}
	return m
}
