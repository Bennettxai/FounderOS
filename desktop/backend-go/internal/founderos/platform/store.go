package platform

// All platform SQL (SPEC §6.1: no SQL outside store files). Everything that
// touches fos_* tables runs inside WithWorkspaceTx, as fos_app, under RLS.
// The two pool-level reads (membership, through fos_member_role, and the
// workspace id list) run before a workspace scope exists.

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---- membership (RequireWorkspace) ----

type membership struct {
	exists   bool // the workspace exists
	isOwner  bool
	isMember bool
	active   bool
	role     string
	roleName string
}

// lookupMembership runs before any workspace scope exists. fos_app sees only
// the current workspace's member rows (migration 220), so it asks the
// SECURITY DEFINER fos_member_role for this one (workspace, user) pair.
func lookupMembership(ctx context.Context, db *pgxpool.Pool, ws uuid.UUID, userID string) (membership, error) {
	var m membership
	var role, roleName, status *string
	var isOwner *bool
	err := db.QueryRow(ctx, `SELECT is_owner, is_member, role, role_name, status FROM fos_member_role($1, $2)`,
		ws, userID).Scan(&isOwner, &m.isMember, &role, &roleName, &status)
	m.isOwner = isOwner != nil && *isOwner
	if errors.Is(err, pgx.ErrNoRows) {
		return m, nil
	}
	if err != nil {
		return m, err
	}
	m.exists = true
	m.active = m.isMember && (status == nil || *status == "active")
	if role != nil {
		m.role = *role
	}
	if roleName != nil {
		m.roleName = *roleName
	}
	return m, nil
}

// workspaceIDs lists every workspace id, for jobs that loop over workspaces.
func workspaceIDs(ctx context.Context, db *pgxpool.Pool) ([]uuid.UUID, error) {
	rows, err := db.Query(ctx, `SELECT id FROM workspaces ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// ---- activity ----

func insertActivity(ctx context.Context, tx pgx.Tx, ws uuid.UUID, e Entry, data []byte) (ActivityRow, error) {
	r := ActivityRow{workspace: ws, ActorKind: e.ActorKind, Topic: e.Topic, Type: e.Type, Summary: e.Summary, Data: data}
	r.ActorID, r.SubjectKind, r.SubjectID = nullable(e.ActorID), nullable(e.SubjectKind), nullable(e.SubjectID)
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_activity (workspace_id, actor_kind, actor_id, topic, type, subject_kind, subject_id, summary, data)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING id, at`,
		ws, e.ActorKind, r.ActorID, e.Topic, e.Type, r.SubjectKind, r.SubjectID, e.Summary, data).Scan(&r.ID, &r.At)
	return r, err
}

// activitySince returns rows with id > after, oldest first, at most limit.
func activitySince(ctx context.Context, tx pgx.Tx, ws uuid.UUID, after int64, limit int) ([]ActivityRow, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, at, actor_kind, actor_id, topic, type, subject_kind, subject_id, summary, data
		FROM fos_activity WHERE id > $1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ActivityRow
	for rows.Next() {
		r := ActivityRow{workspace: ws}
		if err := rows.Scan(&r.ID, &r.At, &r.ActorKind, &r.ActorID, &r.Topic, &r.Type,
			&r.SubjectKind, &r.SubjectID, &r.Summary, &r.Data); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ---- idempotency ----

type idemRecord struct {
	requestHash string
	status      int
	contentType string
	body        []byte
}

// claimIdempotency inserts an in-flight row, or returns the existing record.
func claimIdempotency(ctx context.Context, tx pgx.Tx, ws uuid.UUID, key, route, hash string, ttl time.Duration) (claimed bool, rec idemRecord, err error) {
	if _, err = tx.Exec(ctx, `
		DELETE FROM fos_idempotency
		WHERE key = $1 AND route = $2 AND created_at < now() - make_interval(secs => $3)`,
		key, route, ttl.Seconds()); err != nil {
		return false, rec, err
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO fos_idempotency (workspace_id, key, route, request_hash)
		VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, key, route) DO NOTHING`, ws, key, route, hash)
	if err != nil {
		return false, rec, err
	}
	if tag.RowsAffected() == 1 {
		return true, rec, nil
	}
	var ct *string
	err = tx.QueryRow(ctx, `
		SELECT request_hash, response_status, response_type, response_body
		FROM fos_idempotency WHERE key = $1 AND route = $2`, key, route).
		Scan(&rec.requestHash, &rec.status, &ct, &rec.body)
	if ct != nil {
		rec.contentType = *ct
	}
	return false, rec, err
}

func saveIdempotency(ctx context.Context, tx pgx.Tx, key, route string, status int, contentType string, body []byte) error {
	_, err := tx.Exec(ctx, `
		UPDATE fos_idempotency SET response_status = $3, response_type = $4, response_body = $5
		WHERE key = $1 AND route = $2`, key, route, status, contentType, body)
	return err
}

func dropIdempotency(ctx context.Context, tx pgx.Tx, key, route string) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_idempotency WHERE key = $1 AND route = $2`, key, route)
	return err
}

func sweepIdempotency(ctx context.Context, tx pgx.Tx, ttl time.Duration) (int64, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_idempotency WHERE created_at < now() - make_interval(secs => $1)`, ttl.Seconds())
	return tag.RowsAffected(), err
}

// ---- approvals ----

const approvalCols = `id, workspace_id, kind, action_class, subject_kind, subject_id, summary, statement,
	payload, estimate_cents::float8, requested_by_kind, requested_by_id, thread_id, min_role, href,
	status, decided_by, decided_at, reason, created_at, expires_at, exec_started_at, executed_at,
	exec_result, exec_error`

func scanApproval(row pgx.Row) (Approval, error) {
	var a Approval
	err := row.Scan(&a.ID, &a.WorkspaceID, &a.Kind, &a.ActionClass, &a.SubjectKind, &a.SubjectID, &a.Summary,
		&a.Statement, &a.Payload, &a.EstimateCents, &a.RequestedBy.Kind, &a.RequestedBy.ID, &a.ThreadID,
		&a.MinRole, &a.Href, &a.Status, &a.DecidedBy, &a.DecidedAt, &a.Reason, &a.CreatedAt, &a.ExpiresAt,
		&a.execStartedAt, &a.ExecutedAt, &a.Result, &a.ExecError)
	return a, err
}

func insertApproval(ctx context.Context, tx pgx.Tx, n newApproval) (Approval, error) {
	s, _ := ScopeFrom(ctx)
	status := ApprovalPending
	var decidedAt *time.Time
	if n.decidedBy != "" {
		status = ApprovalApproved
		decidedAt = &n.createdAt
	}
	return scanApproval(tx.QueryRow(ctx, `
		INSERT INTO fos_approvals (workspace_id, kind, action_class, subject_kind, subject_id, summary, statement,
			payload, estimate_cents, requested_by_kind, requested_by_id, thread_id, min_role, href,
			status, decided_by, decided_at, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
		RETURNING `+approvalCols,
		s.WorkspaceID, n.kind, n.class, nullable(n.subjectKind), nullable(n.subjectID), n.summary,
		nullable(n.statement), n.payload, n.estimate, n.byKind, nullable(n.byID), n.threadID, n.minRole,
		nullable(n.href), status, nullable(n.decidedBy), decidedAt, n.createdAt, n.expiresAt))
}

// threadVisibleSQL hides an approval tied to a thread the viewer can't see.
// A member's direct thread is private (M05's RLS on fos_threads), so its
// approvals answer 404 to everyone else, like the thread's messages do.
const threadVisibleSQL = `(thread_id IS NULL OR EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = fos_approvals.thread_id))`

func lockApproval(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `SELECT `+approvalCols+` FROM fos_approvals WHERE id = $1 AND `+threadVisibleSQL+` FOR UPDATE`, id))
}

func getApproval(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `SELECT `+approvalCols+` FROM fos_approvals WHERE id = $1 AND `+threadVisibleSQL, id))
}

func setApprovalStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, st ApprovalStatus, by string, at time.Time, reason string) (Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `
		UPDATE fos_approvals SET status = $2, decided_by = $3, decided_at = $4, reason = $5
		WHERE id = $1 AND status = 'pending'
		RETURNING `+approvalCols, id, st, nullable(by), at, nullable(reason)))
}

// claimApprovalExecution takes the in-flight lock on an approved, not yet run
// approval. A stale lock (older than ttl, e.g. a crashed process) is retaken.
func claimApprovalExecution(ctx context.Context, tx pgx.Tx, id uuid.UUID, now time.Time, ttl time.Duration) (Approval, bool, error) {
	a, err := scanApproval(tx.QueryRow(ctx, `
		UPDATE fos_approvals SET exec_started_at = $2
		WHERE id = $1 AND status = 'approved' AND executed_at IS NULL
		  AND (exec_started_at IS NULL OR exec_started_at < $3)
		RETURNING `+approvalCols, id, now, now.Add(-ttl)))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, false, nil
	}
	return a, err == nil, err
}

func finishApprovalExecution(ctx context.Context, tx pgx.Tx, id uuid.UUID, now time.Time, result []byte) (Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `
		UPDATE fos_approvals SET executed_at = $2, exec_result = $3, exec_error = NULL, exec_started_at = NULL
		WHERE id = $1 AND executed_at IS NULL
		RETURNING `+approvalCols, id, now, result))
}

func failApprovalExecution(ctx context.Context, tx pgx.Tx, id uuid.UUID, msg string) (Approval, error) {
	return scanApproval(tx.QueryRow(ctx, `
		UPDATE fos_approvals SET exec_error = $2, exec_started_at = NULL
		WHERE id = $1 AND executed_at IS NULL
		RETURNING `+approvalCols, id, truncate(msg, 2000)))
}

func expireDueApprovals(ctx context.Context, tx pgx.Tx, now time.Time) ([]Approval, error) {
	rows, err := tx.Query(ctx, `
		UPDATE fos_approvals SET status = 'expired', decided_at = expires_at
		WHERE status = 'pending' AND expires_at <= $1
		RETURNING `+approvalCols, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Approval
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// roleRankSQL ranks min_role the same way Role does.
const roleRankSQL = `CASE min_role WHEN 'owner' THEN 4 WHEN 'admin' THEN 3 WHEN 'manager' THEN 2 ELSE 1 END`

// visibleSQL: what the viewer can decide, plus their own requests.
const visibleSQL = `(` + roleRankSQL + ` <= $1 OR (requested_by_kind = 'user' AND requested_by_id = $2))`

func listApprovals(ctx context.Context, tx pgx.Tx, f ApprovalFilter, s Scope, cur timeIDCursor, limit int) ([]Approval, error) {
	q := `SELECT ` + approvalCols + ` FROM fos_approvals WHERE ` + visibleSQL + ` AND ` + threadVisibleSQL
	args := []any{int(s.Role), s.UserID}
	add := func(cond string, v any) {
		args = append(args, v)
		q += " AND " + replaceArg(cond, len(args))
	}
	if f.Status != "all" {
		add("status = $?", f.Status)
	}
	if f.Kind != "" {
		add("kind = $?", f.Kind)
	}
	if f.ThreadID != nil {
		add("thread_id = $?", *f.ThreadID)
	}
	if f.SubjectKind != "" {
		add("subject_kind = $?", f.SubjectKind)
	}
	if f.SubjectID != "" {
		add("subject_id = $?", f.SubjectID)
	}
	if !cur.At.IsZero() {
		args = append(args, cur.At, cur.ID)
		q += " AND (created_at, id::text) < (" + replaceArg("$?", len(args)-1) + ", " + replaceArg("$?", len(args)) + ")"
	}
	args = append(args, limit)
	q += " ORDER BY created_at DESC, id::text DESC LIMIT " + replaceArg("$?", len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Approval
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func countPendingApprovals(ctx context.Context, tx pgx.Tx, s Scope) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_approvals WHERE status = 'pending' AND `+visibleSQL+` AND `+threadVisibleSQL,
		int(s.Role), s.UserID).Scan(&n)
	return n, err
}

// ---- helpers ----

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func replaceArg(cond string, n int) string {
	out := make([]byte, 0, len(cond)+3)
	for i := 0; i < len(cond); i++ {
		if cond[i] == '$' && i+1 < len(cond) && cond[i+1] == '?' {
			out = append(out, '$')
			out = append(out, strconv.Itoa(n)...)
			i++
			continue
		}
		out = append(out, cond[i])
	}
	return string(out)
}
