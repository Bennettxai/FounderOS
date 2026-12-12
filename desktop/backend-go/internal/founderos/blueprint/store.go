package blueprint

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---- prefs ----

func getPrefs(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) (Prefs, error) {
	p := DefaultPrefs()
	var level int16
	err := tx.QueryRow(ctx, `SELECT level, hidden_kinds, inspector_open, updated_at FROM fos_blueprint_prefs
		WHERE workspace_id = $1 AND user_id = $2`, ws, user).Scan(&level, &p.HiddenKinds, &p.InspectorOpen, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultPrefs(), nil
	}
	if err != nil {
		return Prefs{}, err
	}
	p.Level = int(level)
	if p.HiddenKinds == nil {
		p.HiddenKinds = []string{}
	}
	return p, nil
}

func putPrefs(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string, p Prefs) (Prefs, error) {
	var level int16
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_blueprint_prefs (workspace_id, user_id, level, hidden_kinds, inspector_open, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (workspace_id, user_id) DO UPDATE
		SET level = EXCLUDED.level, hidden_kinds = EXCLUDED.hidden_kinds, inspector_open = EXCLUDED.inspector_open, updated_at = now()
		RETURNING level, hidden_kinds, inspector_open, updated_at`,
		ws, user, p.Level, p.HiddenKinds, p.InspectorOpen).Scan(&level, &p.HiddenKinds, &p.InspectorOpen, &p.UpdatedAt)
	p.Level = int(level)
	return p, err
}

// ---- asks ----

type askRow struct {
	ws         uuid.UUID
	user       string
	question   string
	scopeID    *string
	scopeLabel string
	answer     string
	model      string
	usageEvent *uuid.UUID
}

func insertAsk(ctx context.Context, tx pgx.Tx, a askRow) (Ask, error) {
	out := Ask{Question: a.question, ScopeID: a.scopeID, ScopeLabel: a.scopeLabel, Answer: a.answer, Model: a.model}
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_blueprint_asks (workspace_id, user_id, question, scope_id, scope_label, answer, model, usage_event_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
		a.ws, a.user, a.question, a.scopeID, a.scopeLabel, a.answer, a.model, a.usageEvent).Scan(&out.ID, &out.CreatedAt)
	return out, err
}

func listAsks(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string, before *time.Time, beforeID *uuid.UUID, limit int) ([]Ask, error) {
	q := `SELECT id, question, scope_id, scope_label, answer, model, created_at FROM fos_blueprint_asks
		WHERE workspace_id = $1 AND user_id = $2`
	args := []any{ws, user}
	if before != nil && beforeID != nil {
		q += ` AND (created_at, id) < ($3, $4)`
		args = append(args, *before, *beforeID)
	}
	q += ` ORDER BY created_at DESC, id DESC LIMIT ` + strconv.Itoa(limit)
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Ask{}
	for rows.Next() {
		var a Ask
		if err := rows.Scan(&a.ID, &a.Question, &a.ScopeID, &a.ScopeLabel, &a.Answer, &a.Model, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ---- job daemons ----

// JobRun is one job type's last runs and schedule (fos_job_health).
type JobRun struct {
	Type         string
	LastOK       *time.Time
	LastFailed   *time.Time
	LastError    string
	Scheduled    bool
	Active       bool
	SchedLastRun *time.Time
	SchedNextRun *time.Time
}

// JobRuns reads the job daemons' health from upstream's shared queue
// through fos_job_health (install level: the queue spans workspaces).
func JobRuns(ctx context.Context, pool *pgxpool.Pool, types []string) (map[string]JobRun, error) {
	rows, err := pool.Query(ctx, `SELECT job_type, last_ok_at, last_failed_at, coalesce(last_error, ''), scheduled, active, sched_last_run, sched_next_run
		FROM fos_job_health($1)`, types)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]JobRun{}
	for rows.Next() {
		var r JobRun
		if err := rows.Scan(&r.Type, &r.LastOK, &r.LastFailed, &r.LastError, &r.Scheduled, &r.Active, &r.SchedLastRun, &r.SchedNextRun); err != nil {
			return nil, err
		}
		out[r.Type] = r
	}
	return out, rows.Err()
}
