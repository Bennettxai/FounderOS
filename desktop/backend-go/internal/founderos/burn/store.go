package burn

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// DayRow is one per-day row to fold. Input, Output and CacheWrite are all
// nil for an imported day total, else Burn is their sum.
type DayRow struct {
	Plan       string
	Day        Day
	Model      string
	Lane       string
	Input      *int64
	Output     *int64
	CacheWrite *int64
	CacheRead  *int64
	Burn       int64
}

// Detailed builds a row from token parts.
func Detailed(plan string, day Day, model, lane string, t parse.Tokens) DayRow {
	in, out, cw, cr := t.Input, t.Output, t.CacheWrite, t.CacheRead
	return DayRow{Plan: plan, Day: day, Model: model, Lane: lane, Input: &in, Output: &out, CacheWrite: &cw, CacheRead: &cr, Burn: t.Burn()}
}

// MachineKey names a machine row.
type MachineKey struct {
	Source    string
	Name      string
	MachineID *uuid.UUID // the worker machine, for pushes
}

// Store is the only writer of fos_burn_daily (W04 §5 write rules): Fold, Import
// and Generate. Every call runs in the caller's workspace scope (RLS).
type Store struct {
	d *platform.Deps
}

func validLane(l string) bool {
	for _, x := range parse.Lanes {
		if x == l {
			return true
		}
	}
	return false
}

func validPlan(p string) bool { return p == PlanClaude || p == PlanCodex }

// cleanRow checks a row against the table's rules; false skips it.
func cleanRow(r *DayRow) bool {
	if !validPlan(r.Plan) {
		return false
	}
	if _, ok := ParseDay(r.Day); !ok {
		return false
	}
	if r.Lane == "" {
		r.Lane = parse.LaneUnknown
	}
	if !validLane(r.Lane) {
		return false
	}
	if r.Model != "" {
		r.Model = parse.Model(r.Model)
	}
	parts := []*int64{r.Input, r.Output, r.CacheWrite, r.CacheRead}
	for _, p := range parts {
		if p != nil && (*p < 0 || *p > MaxCount) {
			return false
		}
	}
	nils := 0
	for _, p := range parts[:3] {
		if p == nil {
			nils++
		}
	}
	switch nils {
	case 0:
		r.Burn = *r.Input + *r.Output + *r.CacheWrite
	case 3:
	default:
		return false
	}
	return r.Burn >= 0 && r.Burn <= 3*MaxCount
}

// machine finds or creates a machine row and records what it read.
func (s *Store) machine(ctx context.Context, tx pgx.Tx, k MachineKey, src *SourceFlags, readAt time.Time, lastErr *string) (uuid.UUID, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var flags []byte
	if src != nil {
		flags, _ = json.Marshal(src)
	} else {
		flags = []byte(`{"claude": false, "codex": false}`)
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_burn_machines (workspace_id, name, source, machine_id, sources, last_read_at, last_error)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (workspace_id, source, name) DO UPDATE SET
			machine_id = coalesce(EXCLUDED.machine_id, fos_burn_machines.machine_id),
			sources = CASE WHEN $8 THEN EXCLUDED.sources ELSE fos_burn_machines.sources END,
			last_read_at = greatest(fos_burn_machines.last_read_at, EXCLUDED.last_read_at),
			last_error = EXCLUDED.last_error
		RETURNING id`,
		sc.WorkspaceID, k.Name, k.Source, k.MachineID, flags, readAt, lastErr, src != nil).Scan(&id)
	return id, err
}

// Fold upserts rows for one machine with GREATEST per column (W04 §3.1):
// Claude Code deletes transcripts after about 30 days, so a later pass can
// only see less, and the max keeps what was seen. Burn is the sum of the
// kept parts, so the row's check always holds. Rows that break the table's
// rules are skipped and counted.
func (s *Store) Fold(ctx context.Context, k MachineKey, src *SourceFlags, rows []DayRow, readAt time.Time) (stored, skipped int, err error) {
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		stored, skipped = 0, 0
		ref, err := s.machine(ctx, tx, k, src, readAt, nil)
		if err != nil {
			return err
		}
		return s.foldRows(ctx, tx, ref, rows, readAt, &stored, &skipped)
	})
	return stored, skipped, err
}

func (s *Store) foldRows(ctx context.Context, tx pgx.Tx, ref uuid.UUID, rows []DayRow, readAt time.Time, stored, skipped *int) error {
	sc, _ := platform.ScopeFrom(ctx)
	var minDay Day
	b := &pgx.Batch{}
	for _, r := range rows {
		r := r
		if !cleanRow(&r) {
			*skipped++
			continue
		}
		if minDay == "" || r.Day < minDay {
			minDay = r.Day
		}
		b.Queue(`
			INSERT INTO fos_burn_daily AS d (workspace_id, machine_ref, plan, day, model, lane,
				input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, burn, first_read_at, last_read_at)
			VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12, $12)
			ON CONFLICT (workspace_id, machine_ref, plan, day, model, lane) DO UPDATE SET
				input_tokens = greatest(d.input_tokens, EXCLUDED.input_tokens),
				output_tokens = greatest(d.output_tokens, EXCLUDED.output_tokens),
				cache_write_tokens = greatest(d.cache_write_tokens, EXCLUDED.cache_write_tokens),
				cache_read_tokens = greatest(d.cache_read_tokens, EXCLUDED.cache_read_tokens),
				burn = CASE
					WHEN d.input_tokens IS NULL AND EXCLUDED.input_tokens IS NULL THEN greatest(d.burn, EXCLUDED.burn)
					ELSE greatest(d.input_tokens, EXCLUDED.input_tokens) + greatest(d.output_tokens, EXCLUDED.output_tokens)
						+ greatest(d.cache_write_tokens, EXCLUDED.cache_write_tokens)
				END,
				last_read_at = greatest(d.last_read_at, EXCLUDED.last_read_at)`,
			sc.WorkspaceID, ref, r.Plan, r.Day, r.Model, r.Lane, r.Input, r.Output, r.CacheWrite, r.CacheRead, r.Burn, readAt)
		*stored++
	}
	if b.Len() > 0 {
		if err := tx.SendBatch(ctx, b).Close(); err != nil {
			return err
		}
	}
	if minDay != "" {
		if _, err := tx.Exec(ctx, `UPDATE fos_burn_machines SET covered_from = least(coalesce(covered_from, $2::date), $2::date) WHERE id = $1`, ref, minDay); err != nil {
			return err
		}
	}
	return nil
}

// Cover records that a machine's sources reach back to day, even with no
// burn on it (a source folder that exists but is quiet still records days).
func (s *Store) Cover(ctx context.Context, k MachineKey, day Day) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_burn_machines SET covered_from = least(coalesce(covered_from, $3::date), $3::date)
			WHERE source = $1 AND name = $2`, k.Source, k.Name, day)
		return err
	})
}

// MarkError records a machine's last read error (no paths, at most 300).
func (s *Store) MarkError(ctx context.Context, k MachineKey, src *SourceFlags, readAt time.Time, msg string) error {
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := s.machine(ctx, tx, k, src, readAt, &msg)
		return err
	})
}

// SetLimits replaces a machine's official windows for plan. A window that
// has already reset is dropped.
func (s *Store) SetLimits(ctx context.Context, k MachineKey, plan string, ws []parse.Window, now time.Time) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		var ref uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM fos_burn_machines WHERE source = $1 AND name = $2`, k.Source, k.Name).Scan(&ref); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		for _, w := range ws {
			if w.Window != "session" && w.Window != "weekly" || w.WindowMinutes <= 0 {
				continue
			}
			if w.ResetsAt != nil && !w.ResetsAt.After(now) {
				continue
			}
			pct := w.UsedPct
			if pct < 0 {
				pct = 0
			}
			if pct > 100 {
				pct = 100
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO fos_burn_limits (workspace_id, machine_ref, plan, "window", used_pct, window_minutes, resets_at, read_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
				ON CONFLICT (workspace_id, machine_ref, plan, "window") DO UPDATE SET
					used_pct = EXCLUDED.used_pct, window_minutes = EXCLUDED.window_minutes,
					resets_at = EXCLUDED.resets_at, read_at = EXCLUDED.read_at
				WHERE fos_burn_limits.read_at <= EXCLUDED.read_at`,
				sc.WorkspaceID, ref, plan, w.Window, pct, w.WindowMinutes, w.ResetsAt, now); err != nil {
				return err
			}
		}
		return nil
	})
}

// ---- reads ----

type machineRow struct {
	MachineInfo
	machineID *uuid.UUID
}

func loadMachines(ctx context.Context, tx pgx.Tx, now time.Time) ([]machineRow, error) {
	rows, err := tx.Query(ctx, `SELECT id, name, source, machine_id, sources, covered_from::text, last_read_at, last_error
		FROM fos_burn_machines ORDER BY source, name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []machineRow
	for rows.Next() {
		var m machineRow
		var flags []byte
		if err := rows.Scan(&m.ID, &m.Name, &m.Source, &m.machineID, &flags, &m.CoveredFrom, &m.LastReadAt, &m.LastError); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(flags, &m.Sources)
		m.Stale = m.Source == SourcePush && (m.LastReadAt == nil || now.Sub(*m.LastReadAt) > StaleAfter)
		out = append(out, m)
	}
	return out, rows.Err()
}

// rawRow is a stored row with its machine.
type rawRow struct {
	ref     uuid.UUID
	machine string
	source  string
	Row
	detail bool
}

func loadRows(ctx context.Context, tx pgx.Tx, from, to Day) ([]rawRow, error) {
	rows, err := tx.Query(ctx, `
		SELECT d.machine_ref, m.name, m.source, d.plan, d.day::text, d.model, d.lane,
			d.input_tokens, d.output_tokens, d.cache_write_tokens, d.cache_read_tokens, d.burn
		FROM fos_burn_daily d JOIN fos_burn_machines m ON m.id = d.machine_ref
		WHERE d.day BETWEEN $1::date AND $2::date
		ORDER BY d.day DESC, m.name, d.plan, d.model, d.lane`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawRow
	for rows.Next() {
		var r rawRow
		if err := rows.Scan(&r.ref, &r.machine, &r.source, &r.Plan, &r.Day, &r.Model, &r.Lane, &r.Input, &r.Output, &r.CacheWrite, &r.CacheRead, &r.Burn); err != nil {
			return nil, err
		}
		r.Row.Machine, r.Row.Source = r.machine, r.source
		r.detail = r.Input != nil
		out = append(out, r)
	}
	return out, rows.Err()
}

// loadDayTotals is the year's rows folded per machine, plan, day and kind
// (detail rows or imported totals), which dedupe reads.
func loadDayTotals(ctx context.Context, tx pgx.Tx, from, to Day) ([]rawRow, error) {
	rows, err := tx.Query(ctx, `
		SELECT d.machine_ref, m.name, m.source, d.plan, d.day::text, (d.input_tokens IS NOT NULL) AS detail, sum(d.burn)::bigint
		FROM fos_burn_daily d JOIN fos_burn_machines m ON m.id = d.machine_ref
		WHERE d.day BETWEEN $1::date AND $2::date
		GROUP BY 1, 2, 3, 4, 5, 6`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rawRow
	for rows.Next() {
		var r rawRow
		if err := rows.Scan(&r.ref, &r.machine, &r.source, &r.Plan, &r.Day, &r.detail, &r.Burn); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

var sourceRank = map[string]int{SourceLocal: 3, SourcePush: 2, SourceImport: 1}

// dedupe keeps one machine's reading of each machine-name, plan and day: the
// same Mac can be read locally, imported from its GladOS history and (by
// mistake) push, and a day is never counted twice. Within one stored machine
// a day's imported total and its detail rows are the same tokens, so the
// larger of the two is kept; across machines with one name, the largest
// reading wins (TestImportKeepsMaxAgainstLocal).
func dedupe(rows []rawRow) []rawRow {
	type refKey struct {
		ref       uuid.UUID
		plan, day string
	}
	type refAgg struct {
		detail, total int64
		name, source  string
	}
	per := map[refKey]*refAgg{}
	for _, r := range rows {
		k := refKey{r.ref, r.Plan, r.Day}
		a := per[k]
		if a == nil {
			a = &refAgg{name: r.machine, source: r.source}
			per[k] = a
		}
		if r.detail {
			a.detail += r.Burn
		} else {
			a.total += r.Burn
		}
	}
	type nameKey struct{ name, plan, day string }
	type pick struct {
		ref    uuid.UUID
		val    int64
		detail bool
		rank   int
	}
	best := map[nameKey]pick{}
	for k, a := range per {
		val, detail := a.detail, true
		if a.total > a.detail {
			val, detail = a.total, false
		}
		nk := nameKey{strings.ToLower(a.name), k.plan, k.day}
		p, ok := best[nk]
		cand := pick{ref: k.ref, val: val, detail: detail, rank: sourceRank[a.source]}
		if !ok || cand.val > p.val || (cand.val == p.val && cand.rank > p.rank) {
			best[nk] = cand
		}
	}
	keep := map[refKey]bool{}
	for nk, p := range best {
		keep[refKey{p.ref, nk.plan, nk.day}] = p.detail
	}
	out := make([]rawRow, 0, len(rows))
	for _, r := range rows {
		d, ok := keep[refKey{r.ref, r.Plan, r.Day}]
		if ok && d == r.detail {
			out = append(out, r)
		}
	}
	return out
}

func loadLimits(ctx context.Context, tx pgx.Tx, now time.Time) ([]Limit, error) {
	rows, err := tx.Query(ctx, `
		SELECT m.name, l.plan, l."window", l.used_pct::float8, l.window_minutes, l.resets_at
		FROM fos_burn_limits l JOIN fos_burn_machines m ON m.id = l.machine_ref
		WHERE l.resets_at IS NULL OR l.resets_at > $1
		ORDER BY m.name, l.plan, l."window"`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Limit{}
	for rows.Next() {
		var l Limit
		if err := rows.Scan(&l.Machine, &l.Plan, &l.Window, &l.UsedPct, &l.WindowMinutes, &l.ResetsAt); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// workspaceLoc is the workspace's timezone (M12; UTC until set).
func workspaceLoc(ctx context.Context, tx pgx.Tx) *time.Location {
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

// IsDemo reports whether ws is a demo workspace: W01's immutable
// fos_workspace_flags (migration 223, CR6), read inside the caller's
// transaction. Callers treat an error as a refusal.
func IsDemo(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (bool, error) {
	var demo bool
	err := tx.QueryRow(ctx, `SELECT coalesce(bool_or(is_demo), false) FROM fos_workspace_flags WHERE workspace_id = $1`, ws).Scan(&demo)
	return demo, err
}

func sortedPlans(set map[string]bool) []string {
	out := []string{}
	for _, p := range Plans {
		if set[p] {
			out = append(out, p)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}
