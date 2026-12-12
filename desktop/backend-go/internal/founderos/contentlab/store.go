package contentlab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Every function here runs inside platform.WithWorkspaceTx (RLS, §6.2).

func monthStart(t time.Time) time.Time {
	t = t.UTC()
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
}

// installCapCents is LAB_LINE_<LINE>_CAP_USD when set (dots become underscores).
func installCapCents(getenv func(string) string, line string, def float64) int {
	key := "LAB_LINE_" + strings.ToUpper(strings.NewReplacer(".", "_").Replace(line)) + "_CAP_USD"
	if v := strings.TrimSpace(getenv(key)); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 {
			return int(f * 100)
		}
	}
	return int(def * 100)
}

// ensureLines materialises the code defaults on first read (§4.1: never a seed).
func ensureLines(ctx context.Context, tx pgx.Tx, getenv func(string) string) error {
	sc, _ := platform.ScopeFrom(ctx)
	for _, l := range LineDefaults {
		if _, err := tx.Exec(ctx, `INSERT INTO fos_lab_lines (workspace_id, line, provider_kind, cap_cents, enabled)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT (workspace_id, line) DO NOTHING`,
			sc.WorkspaceID, l.Line, l.Kind, installCapCents(getenv, l.Line, l.USD), l.USD > 0); err != nil {
			return fmt.Errorf("lab lines: %w", err)
		}
	}
	return nil
}

func lineUse(ctx context.Context, tx pgx.Tx, line string, now time.Time) (used, reserved int, err error) {
	err = tx.QueryRow(ctx, `
		SELECT coalesce(sum(CASE WHEN state IN ('done', 'failed', 'stopped') THEN coalesce(settled_cents, CASE WHEN cost_unknown THEN estimate_cents ELSE 0 END) END), 0)::int,
		       coalesce(sum(CASE WHEN state IN ('queued', 'running') THEN estimate_cents END), 0)::int
		FROM fos_lab_runs WHERE line = $1 AND started_at >= $2`, line, monthStart(now)).Scan(&used, &reserved)
	return
}

func scanLine(row pgx.Row) (Line, error) {
	var l Line
	err := row.Scan(&l.Line, &l.ProviderKind, &l.CapCents, &l.Enabled, &l.ThinAtPct, &l.UpdatedAt)
	return l, err
}

func decorate(l *Line) {
	total := l.UsedCents + l.ReservedCts
	l.Capped = l.Enabled && total >= l.CapCents
	l.Thinned = l.Enabled && !l.Capped && l.CapCents > 0 && total*100 >= l.CapCents*l.ThinAtPct
	switch {
	case !l.Enabled:
		l.Text = "Off"
	case l.Capped:
		l.Text = fmt.Sprintf("Capped: %s of %s used this month.", platform.Money(float64(total)), platform.Money(float64(l.CapCents)))
	case l.Thinned:
		l.Text = fmt.Sprintf("Thinned at %d%%: %s of %s used this month.", l.ThinAtPct, platform.Money(float64(total)), platform.Money(float64(l.CapCents)))
	default:
		l.Text = fmt.Sprintf("%s of %s used this month.", platform.Money(float64(total)), platform.Money(float64(l.CapCents)))
	}
}

func listLines(ctx context.Context, tx pgx.Tx, now time.Time) ([]Line, error) {
	rows, err := tx.Query(ctx, `SELECT line, provider_kind, cap_cents, enabled, thin_at_pct, updated_at FROM fos_lab_lines ORDER BY line`)
	if err != nil {
		return nil, err
	}
	var out []Line
	for rows.Next() {
		l, err := scanLine(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if out[i].UsedCents, out[i].ReservedCts, err = lineUse(ctx, tx, out[i].Line, now); err != nil {
			return nil, err
		}
		decorate(&out[i])
	}
	return out, nil
}

func getLine(ctx context.Context, tx pgx.Tx, line string, now time.Time) (Line, error) {
	l, err := scanLine(tx.QueryRow(ctx, `SELECT line, provider_kind, cap_cents, enabled, thin_at_pct, updated_at FROM fos_lab_lines WHERE line = $1`, line))
	if errors.Is(err, pgx.ErrNoRows) {
		return Line{}, platform.NotFound()
	}
	if err != nil {
		return Line{}, err
	}
	if l.UsedCents, l.ReservedCts, err = lineUse(ctx, tx, line, now); err != nil {
		return Line{}, err
	}
	decorate(&l)
	return l, nil
}

const runCols = `id, cintel_run_id, line, kind, scheduled, reservation_id, approval_id, estimate_cents, settled_cents, cost_unknown, state, refused_reason, requested_by_kind, progress, started_at, finished_at, error`

func scanRun(row pgx.Row) (Run, error) {
	var r Run
	var prog []byte
	err := row.Scan(&r.ID, &r.CintelRunID, &r.Line, &r.Kind, &r.Scheduled, &r.ReservationID, &r.ApprovalID, &r.EstimateCents, &r.SettledCents, &r.CostUnknown, &r.State, &r.RefusedReason, &r.RequestedBy, &prog, &r.StartedAt, &r.FinishedAt, &r.Error)
	r.Progress = prog
	return r, err
}

func getRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Run, error) {
	r, err := scanRun(tx.QueryRow(ctx, `SELECT `+runCols+` FROM fos_lab_runs WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Run{}, platform.NotFound()
	}
	return r, err
}

func runByIdem(ctx context.Context, tx pgx.Tx, key string) (Run, bool, error) {
	r, err := scanRun(tx.QueryRow(ctx, `SELECT `+runCols+` FROM fos_lab_runs WHERE idempotency_key = $1`, key))
	if errors.Is(err, pgx.ErrNoRows) {
		return Run{}, false, nil
	}
	return r, err == nil, err
}

type newRun struct {
	Line, Kind, State string
	Scope             map[string]any
	Scheduled         bool
	Reservation       *uuid.UUID
	Approval          *uuid.UUID
	EstimateCents     int
	Refused           *string
	ByKind, ByID      string
	Idem              *string
}

func insertRun(ctx context.Context, tx pgx.Tx, n newRun) (Run, error) {
	sc, _ := platform.ScopeFrom(ctx)
	scope, _ := json.Marshal(n.Scope)
	if n.Scope == nil {
		scope = []byte("{}")
	}
	return scanRun(tx.QueryRow(ctx, `INSERT INTO fos_lab_runs (workspace_id, line, kind, scope, scheduled, reservation_id, approval_id, estimate_cents, state, refused_reason, requested_by_kind, requested_by_id, idempotency_key)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING `+runCols,
		sc.WorkspaceID, n.Line, n.Kind, scope, n.Scheduled, n.Reservation, n.Approval, n.EstimateCents, n.State, n.Refused, n.ByKind, nullable(n.ByID), n.Idem))
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func listRuns(ctx context.Context, tx pgx.Tx, state string, limit int) ([]Run, error) {
	rows, err := tx.Query(ctx, `SELECT `+runCols+` FROM fos_lab_runs WHERE ($1 = '' OR state = $1) ORDER BY started_at DESC LIMIT $2`, state, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Run
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func runByCintel(ctx context.Context, tx pgx.Tx, cintelRun uuid.UUID) (uuid.UUID, bool, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT id FROM fos_lab_runs WHERE cintel_run_id = $1`, cintelRun).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	return id, err == nil, err
}

func usageCursor(ctx context.Context, tx pgx.Tx) (int64, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var cur int64
	err := tx.QueryRow(ctx, `INSERT INTO fos_lab_sync (workspace_id) VALUES ($1) ON CONFLICT (workspace_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id RETURNING usage_cursor`, sc.WorkspaceID).Scan(&cur)
	return cur, err
}
