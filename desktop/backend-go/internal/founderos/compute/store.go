package compute

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Every query here runs inside platform.WithWorkspaceTx (RLS as fos_app).

const computerCols = `id, workspace_id, kind, role, name, provider_id, provider_name, provider_prev_ids, superseded_by,
	template, size, region, cpu_count, memory_mb, disk_gb, status, provider_status, status_reason, status_at,
	assigned_kind, assigned_id, cost_cents_per_hour::float8, paused_cents_per_hour::float8, rate_source, rate_at,
	ttl_expires_at, always_on, idle_stop_min, auto_off_since, idle_since, last_seen_at, caps, bundle_version,
	self_check, running_job_id, platform, hostname, tags, created_by_kind, created_by, created_at, deleted_at`

func scanComputer(row pgx.Row) (*Computer, error) {
	var c Computer
	var cpu, mem, disk *int
	var selfCheck []byte
	var createdKind string
	var createdBy *string
	if err := row.Scan(&c.ID, &c.WorkspaceID, &c.Kind, &c.Role, &c.Name, &c.ProviderID, &c.ProviderName, &c.ProviderPrevIDs,
		&c.SupersededBy, &c.Template, &c.Size, &c.Region, &cpu, &mem, &disk, &c.Status, &c.ProviderStatus,
		&c.StatusReason, &c.StatusAt, &c.AssignedKind, &c.AssignedID, &c.CostCents, &c.PausedCents, &c.RateSource,
		&c.RateAt, &c.TTLExpiresAt, &c.AlwaysOn, &c.IdleStopMin, &c.AutoOffSince, &c.IdleSince, &c.LastSeenAt, &c.Caps,
		&c.BundleVersion, &selfCheck, &c.RunningJobID, &c.Platform, &c.Hostname, &c.Tags, &createdKind, &createdBy,
		&c.CreatedAt, &c.DeletedAt); err != nil {
		return nil, err
	}
	if cpu != nil || mem != nil || disk != nil {
		r := Resources{}
		if cpu != nil {
			r.CPUCount = *cpu
		}
		if mem != nil {
			r.MemoryMB = *mem
		}
		if disk != nil {
			r.DiskGB = *disk
		}
		c.Resources = &r
	} else if c.Kind == KindSandbox && c.Size != nil {
		if r, ok := Sizes[*c.Size]; ok {
			c.Resources = &r
		}
	}
	if len(selfCheck) > 0 {
		var sc SelfCheck
		if json.Unmarshal(selfCheck, &sc) == nil {
			if sc.Failing == nil {
				sc.Failing = []string{}
			}
			c.SelfCheck = &sc
		}
	}
	c.CreatedBy = ActorRef{Kind: createdKind, ID: createdBy}
	if c.Caps == nil {
		c.Caps = []string{}
	}
	if c.Tags == nil {
		c.Tags = []string{}
	}
	return &c, nil
}

func getComputer(ctx context.Context, tx pgx.Tx, id uuid.UUID, forUpdate bool) (*Computer, error) {
	q := `SELECT ` + computerCols + ` FROM fos_computers WHERE id = $1`
	if forUpdate {
		q += ` FOR UPDATE`
	}
	c, err := scanComputer(tx.QueryRow(ctx, q, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, platform.NotFound()
	}
	return c, err
}

func listComputers(ctx context.Context, tx pgx.Tx, f Filter) ([]Computer, *string, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	if limit > platform.MaxLimit {
		limit = platform.MaxLimit
	}
	where := []string{"TRUE"}
	args := []any{}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, fmt.Sprintf(cond, len(args)))
	}
	if !f.IncludeGone && f.Status != StatusGone {
		where = append(where, "deleted_at IS NULL")
	}
	// Usage reporters (CR11) take no work and are managed on Usage's Sources
	// sheet, so Compute lists them only when they're asked for by role.
	if f.Role != RoleUsageReporter {
		where = append(where, "role <> 'usage_reporter'")
	}
	if f.Kind != "" {
		add("kind = $%d", string(f.Kind))
	}
	if f.Status != "" {
		add("status = $%d", string(f.Status))
	}
	if f.Role != "" {
		add("role = $%d", string(f.Role))
	}
	if f.AssignedKind != "" {
		add("assigned_kind = $%d", string(f.AssignedKind))
	}
	if f.AssignedID != "" {
		add("assigned_id = $%d", f.AssignedID)
	}
	if f.Tag != "" {
		add("$%d = ANY(tags)", f.Tag)
	}
	if f.Cursor != "" {
		var cur struct {
			At time.Time `json:"t"`
			ID string    `json:"i"`
		}
		if err := platform.DecodeCursor(f.Cursor, &cur); err != nil {
			return nil, nil, platform.BadRequest("invalid_cursor", "The cursor isn't valid.")
		}
		args = append(args, cur.At, cur.ID)
		where = append(where, fmt.Sprintf("(created_at, id::text) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	rows, err := tx.Query(ctx, `SELECT `+computerCols+` FROM fos_computers WHERE `+strings.Join(where, " AND ")+
		fmt.Sprintf(` ORDER BY created_at DESC, id::text DESC LIMIT $%d`, len(args)), args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var out []Computer
	for rows.Next() {
		c, err := scanComputer(rows)
		if err != nil {
			return nil, nil, err
		}
		out = append(out, *c)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > limit {
		last := out[limit-1]
		s := platform.EncodeCursor(map[string]any{"t": last.CreatedAt, "i": last.ID.String()})
		next = &s
		out = out[:limit]
	}
	return out, next, nil
}

// allComputers returns every live row (jobs and the summary).
func allComputers(ctx context.Context, tx pgx.Tx) ([]Computer, error) {
	// Every machine that takes work or costs money: usage reporters (CR11)
	// do neither, so the picker, the summary and the sweeps never see them.
	rows, err := tx.Query(ctx, `SELECT `+computerCols+` FROM fos_computers WHERE deleted_at IS NULL AND role <> 'usage_reporter' ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Computer
	for rows.Next() {
		c, err := scanComputer(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

type newComputer struct {
	Kind         Kind
	Role         Role
	Name         string
	ProviderID   *string
	ProviderName *string
	Template     *string
	Size         *string
	Status       Status
	ProviderStat *string
	AssignedKind AssignKind
	AssignedID   *string
	TTLExpiresAt *time.Time
	IdleStopMin  int
	AlwaysOn     bool
	AutoOffSince *time.Time
	Platform     *string
	CreatedKind  string
	CreatedBy    string
	Metadata     map[string]string
}

func insertComputer(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newComputer, now time.Time) (*Computer, error) {
	if n.Role == "" {
		n.Role = RoleGeneral
	}
	if n.AssignedKind == "" {
		n.AssignedKind = AssignNone
	}
	if n.IdleStopMin == 0 {
		n.IdleStopMin = 30
		if n.Role == RoleStudioWorker {
			n.IdleStopMin = 15
		}
	}
	if n.CreatedKind == "" {
		n.CreatedKind = "user"
	}
	c, err := scanComputer(tx.QueryRow(ctx, `
		INSERT INTO fos_computers (workspace_id, kind, role, name, provider_id, provider_name, template, size, status,
			provider_status, status_at, assigned_kind, assigned_id, ttl_expires_at, idle_stop_min, always_on,
			auto_off_since, idle_since, platform, created_by_kind, created_by, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $11, $18, $19, $20, $11, $11)
		RETURNING `+computerCols,
		ws, n.Kind, n.Role, n.Name, n.ProviderID, n.ProviderName, n.Template, n.Size, n.Status, n.ProviderStat, now,
		n.AssignedKind, n.AssignedID, n.TTLExpiresAt, n.IdleStopMin, n.AlwaysOn, n.AutoOffSince, n.Platform,
		n.CreatedKind, nullable(n.CreatedBy)))
	if err != nil {
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return nil, platform.Conflict("already_registered", "That machine is already in the registry.")
		}
		return nil, err
	}
	return c, nil
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// setStatus moves c to status and writes the status log when it changed.
// It returns whether the status changed.
func setStatus(ctx context.Context, tx pgx.Tx, c *Computer, to Status, provider *string, why *string, source string, now time.Time) (bool, error) {
	if c.Status == to && eqPtr(c.ProviderStatus, provider) {
		return false, nil
	}
	changed := c.Status != to
	if _, err := tx.Exec(ctx, `
		UPDATE fos_computers SET status = $2, provider_status = $3, status_reason = $4,
			status_at = CASE WHEN status <> $2 THEN $5 ELSE status_at END
		WHERE id = $1`, c.ID, to, provider, why, now); err != nil {
		return false, err
	}
	if changed {
		if _, err := tx.Exec(ctx, `
			INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, from_status, to_status, provider_status, reason, source)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, c.WorkspaceID, c.ID, now, c.Status, to, provider, why, source); err != nil {
			return false, err
		}
		c.StatusAt = now
	}
	c.Status, c.ProviderStatus, c.StatusReason = to, provider, why
	return changed, nil
}

func eqPtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// ---- tokens ----

func insertToken(ctx context.Context, tx pgx.Tx, ws, computer uuid.UUID, hash [32]byte, hint, by string, now time.Time) error {
	if _, err := tx.Exec(ctx, `UPDATE fos_worker_tokens SET revoked_at = $2, revoked_reason = 'rotated'
		WHERE computer_id = $1 AND revoked_at IS NULL`, computer, now); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_worker_tokens (workspace_id, computer_id, token_hash, hint, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, ws, computer, hash[:], hint, nullable(by), now)
	return err
}

func revokeTokens(ctx context.Context, tx pgx.Tx, computer uuid.UUID, why string, now time.Time) (int64, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_worker_tokens SET revoked_at = $2, revoked_reason = $3
		WHERE computer_id = $1 AND revoked_at IS NULL`, computer, now, why)
	return tag.RowsAffected(), err
}

type tokenRow struct {
	ID         uuid.UUID
	ComputerID uuid.UUID
	RevokedAt  *time.Time
}

func tokenByHash(ctx context.Context, tx pgx.Tx, hash [32]byte) (*tokenRow, error) {
	var t tokenRow
	err := tx.QueryRow(ctx, `SELECT id, computer_id, revoked_at FROM fos_worker_tokens WHERE token_hash = $1`, hash[:]).
		Scan(&t.ID, &t.ComputerID, &t.RevokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &t, err
}

func liveToken(ctx context.Context, tx pgx.Tx, computer uuid.UUID) (*TokenInfo, error) {
	var t TokenInfo
	err := tx.QueryRow(ctx, `SELECT hint, created_at, last_used_at FROM fos_worker_tokens
		WHERE computer_id = $1 AND revoked_at IS NULL`, computer).Scan(&t.Hint, &t.CreatedAt, &t.LastUsedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &t, err
}

// ---- actions ----

type actionRow struct {
	ID         uuid.UUID
	ComputerID *uuid.UUID
	State      string
	ErrorCode  *string
	ErrorMsg   *string
}

// insertAction claims an action row. With an idempotency key already used
// for this action, it returns the earlier row and replayed = true.
func insertAction(ctx context.Context, tx pgx.Tx, ws uuid.UUID, computer *uuid.UUID, a Action, params any, actor Actor,
	stmt string, key string, estimate *float64, now time.Time) (row actionRow, replayed bool, err error) {
	p, _ := json.Marshal(params)
	kind := string(actor.Kind)
	if kind == string(platform.ActorMachine) {
		kind = "system"
	}
	var est *int
	if estimate != nil {
		v := int(*estimate + 0.5)
		est = &v
	}
	err = tx.QueryRow(ctx, `
		INSERT INTO fos_compute_actions (workspace_id, computer_id, action, params, actor_kind, actor_id,
			confirmed_statement, idempotency_key, estimate_cents, state, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', $10)
		ON CONFLICT (workspace_id, action, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
		RETURNING id, computer_id, state, error_code, error_message`,
		ws, computer, a, p, kind, nullable(actor.ID), nullable(stmt), nullable(key), est, now).
		Scan(&row.ID, &row.ComputerID, &row.State, &row.ErrorCode, &row.ErrorMsg)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `SELECT id, computer_id, state, error_code, error_message FROM fos_compute_actions
			WHERE action = $1 AND idempotency_key = $2`, a, key).
			Scan(&row.ID, &row.ComputerID, &row.State, &row.ErrorCode, &row.ErrorMsg)
		return row, true, err
	}
	return row, false, err
}

func markAction(ctx context.Context, tx pgx.Tx, id uuid.UUID, state string, reservation *uuid.UUID, code, msg, reqID string, now time.Time) error {
	_, err := tx.Exec(ctx, `
		UPDATE fos_compute_actions SET state = $2,
			reservation_id = coalesce($3, reservation_id),
			error_code = $4, error_message = $5, provider_request_id = coalesce($6, provider_request_id),
			sent_at = CASE WHEN $2 = 'sent' THEN $7 ELSE sent_at END,
			finished_at = CASE WHEN $2 IN ('done', 'failed') THEN $7 ELSE finished_at END
		WHERE id = $1`, id, state, reservation, nullable(code), nullable(msg), nullable(reqID), now)
	return err
}

// heldFor lists open spend holds on a computer.
func heldFor(ctx context.Context, tx pgx.Tx, computer uuid.UUID) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM fos_spend_reservations
		WHERE state = 'held' AND scope->>'computer_id' = $1`, computer.String())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

func countMachines(ctx context.Context, tx pgx.Tx) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_computers WHERE kind = 'own_machine' AND deleted_at IS NULL AND status <> 'gone'`).Scan(&n)
	return n, err
}
