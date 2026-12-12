package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// P5 SQL (SPEC §6.1: SQL lives in the store files). Every function takes the
// WithWorkspaceTx transaction, so RLS and the private-row policies apply.

// ---- runs with a task, schedule, broadcast or dispatch ----

type newWorkRun struct {
	agent                               uuid.UUID
	thread, trigger, parent             *uuid.UUID
	task, schedule, broadcast, dispatch *uuid.UUID
	kind, status                        string
	routedReason, by, visibility        *string
}

func insertWorkRun(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newWorkRun) (Run, error) {
	return scanRun(tx.QueryRow(ctx, `
		INSERT INTO fos_agent_runs (workspace_id, agent_id, thread_id, trigger_message_id, parent_run_id, trigger, status,
			routed_reason, created_by, visibility_user_id, task_id, schedule_id, broadcast_id, dispatch_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING `+runCols,
		ws, n.agent, n.thread, n.trigger, n.parent, n.kind, n.status, n.routedReason, n.by, n.visibility,
		n.task, n.schedule, n.broadcast, n.dispatch))
}

// runLinks are a run's work references (182 columns not in Run).
type runLinks struct {
	task, schedule, broadcast, dispatch *uuid.UUID
}

func getRunLinks(ctx context.Context, tx pgx.Tx, id uuid.UUID) (runLinks, error) {
	var l runLinks
	err := tx.QueryRow(ctx, `SELECT task_id, schedule_id, broadcast_id, dispatch_id FROM fos_agent_runs WHERE id = $1`, id).
		Scan(&l.task, &l.schedule, &l.broadcast, &l.dispatch)
	return l, err
}

func listAgentRuns(ctx context.Context, tx pgx.Tx, agent uuid.UUID, before *time.Time, beforeID uuid.UUID, limit int) ([]Run, error) {
	q := `SELECT ` + runCols + ` FROM fos_agent_runs WHERE agent_id = $1`
	args := []any{agent}
	if before != nil {
		args = append(args, *before, beforeID)
		q += ` AND (created_at, id) < ($2, $3)`
	}
	args = append(args, limit)
	q += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args))
	rows, err := tx.Query(ctx, q, args...)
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

// ---- tasks ----

const taskCols = `t.id, t.agent_id, t.owner_kind, t.assignee_user_id, t.title, t.detail, t.status, t.priority, t.horizon,
	t.due_at, t.status_at, t.last_run_id, t.source, t.created_by, t.created_at, t.updated_at,
	ag.id, ag.slug, ag.name, ag.state, ag.builtin_key,
	lr.id, lr.status, lr.trigger, lr.ok, lr.summary, lr.started_at, lr.finished_at`

const taskFrom = ` FROM fos_agent_tasks t LEFT JOIN fos_agents ag ON ag.id = t.agent_id LEFT JOIN fos_agent_runs lr ON lr.id = t.last_run_id`

func scanTask(row pgx.Row) (Task, error) {
	var t Task
	var aid *uuid.UUID
	var slug, name, state, key *string
	var rid *uuid.UUID
	var rst, rtrig, rsum *string
	var rok *bool
	var rstart, rfin *time.Time
	err := row.Scan(&t.ID, &t.AgentID, &t.OwnerKind, &t.AssigneeUserID, &t.Title, &t.Detail, &t.Status, &t.Priority, &t.Horizon,
		&t.DueAt, &t.StatusAt, &t.LastRunID, &t.Source, &t.CreatedBy, &t.CreatedAt, &t.UpdatedAt,
		&aid, &slug, &name, &state, &key, &rid, &rst, &rtrig, &rok, &rsum, &rstart, &rfin)
	if aid != nil {
		t.Agent = &AgentRef{ID: *aid, Slug: deref(slug), Name: deref(name), State: deref(state), BuiltinKey: key}
	}
	if rid != nil {
		t.LastRun = &RunSummary{ID: *rid, Status: deref(rst), Trigger: deref(rtrig), OK: rok, Summary: deref(rsum), StartedAt: rstart, FinishedAt: rfin}
	}
	return t, err
}

func getTask(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Task, error) {
	return scanTask(tx.QueryRow(ctx, `SELECT `+taskCols+taskFrom+` WHERE t.id = $1`, id))
}

func listTasks(ctx context.Context, tx pgx.Tx, f TaskFilter, after *time.Time, afterID uuid.UUID, limit int) ([]Task, error) {
	q := `SELECT ` + taskCols + taskFrom + ` WHERE true`
	var args []any
	add := func(cond string, v ...any) {
		n := len(args)
		args = append(args, v...)
		idx := make([]any, len(v))
		for i := range v {
			idx[i] = n + i + 1
		}
		q += " AND " + fmt.Sprintf(cond, idx...)
	}
	if f.AgentID != nil {
		add("t.agent_id = $%d", *f.AgentID)
	}
	if f.Status != "" {
		if f.Status == "active" {
			q += " AND t.status <> 'done'"
		} else {
			add("t.status = $%d", f.Status)
		}
	}
	if f.OwnerKind != "" {
		add("t.owner_kind = $%d", f.OwnerKind)
	}
	if after != nil {
		add("(t.created_at, t.id) < ($%d, $%d)", *after, afterID)
	}
	args = append(args, limit)
	q += fmt.Sprintf(" ORDER BY t.created_at DESC, t.id DESC LIMIT $%d", len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func insertTask(ctx context.Context, tx pgx.Tx, ws uuid.UUID, t Task) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_agent_tasks (workspace_id, agent_id, owner_kind, assignee_user_id, title, detail, status, priority, horizon,
			due_at, source, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
		ws, t.AgentID, t.OwnerKind, t.AssigneeUserID, t.Title, t.Detail, t.Status, t.Priority, t.Horizon, t.DueAt, t.Source, t.CreatedBy).Scan(&id)
	return id, err
}

func updateTask(ctx context.Context, tx pgx.Tx, t Task, statusChanged bool) error {
	_, err := tx.Exec(ctx, `
		UPDATE fos_agent_tasks SET agent_id = $2, owner_kind = $3, assignee_user_id = $4, title = $5, detail = $6, status = $7,
			priority = $8, horizon = $9, due_at = $10, status_at = CASE WHEN $11 THEN now() ELSE status_at END
		WHERE id = $1`,
		t.ID, t.AgentID, t.OwnerKind, t.AssigneeUserID, t.Title, t.Detail, t.Status, t.Priority, t.Horizon, t.DueAt, statusChanged)
	return err
}

func setTaskRun(ctx context.Context, tx pgx.Tx, id, run uuid.UUID, status string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_agent_tasks SET last_run_id = $2,
		status = CASE WHEN $3 = '' THEN status ELSE $3 END,
		status_at = CASE WHEN $3 = '' OR $3 = status THEN status_at ELSE now() END WHERE id = $1`, id, run, status)
	return err
}

// ---- schedules ----

const scheduleCols = `s.id, s.agent_id, s.task_id, s.prompt, s.cron, s.timezone, s.enabled, s.scheduled_job_id, s.revision,
	s.last_run_at, s.last_run_id, s.next_run_at, s.created_by, s.created_at, s.updated_at,
	ag.id, ag.slug, ag.name, ag.state, ag.builtin_key`

const scheduleFrom = ` FROM fos_agent_schedules s JOIN fos_agents ag ON ag.id = s.agent_id`

func scanSchedule(row pgx.Row) (Schedule, error) {
	var s Schedule
	var a AgentRef
	err := row.Scan(&s.ID, &s.AgentID, &s.TaskID, &s.Prompt, &s.Cron, &s.Timezone, &s.Enabled, &s.scheduledJobID, &s.revision,
		&s.LastRunAt, &s.LastRunID, &s.NextRunAt, &s.CreatedBy, &s.CreatedAt, &s.UpdatedAt,
		&a.ID, &a.Slug, &a.Name, &a.State, &a.BuiltinKey)
	s.Agent = &a
	s.Mirrored = s.scheduledJobID != nil
	s.NextRuns = []time.Time{}
	return s, err
}

func getSchedule(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Schedule, error) {
	return scanSchedule(tx.QueryRow(ctx, `SELECT `+scheduleCols+scheduleFrom+` WHERE s.id = $1`, id))
}

func lockSchedule(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Schedule, error) {
	return scanSchedule(tx.QueryRow(ctx, `SELECT `+scheduleCols+scheduleFrom+` WHERE s.id = $1 FOR UPDATE OF s`, id))
}

func listSchedules(ctx context.Context, tx pgx.Tx, agent *uuid.UUID) ([]Schedule, error) {
	q := `SELECT ` + scheduleCols + scheduleFrom
	var args []any
	if agent != nil {
		q += ` WHERE s.agent_id = $1`
		args = append(args, *agent)
	}
	q += ` ORDER BY s.created_at DESC, s.id DESC LIMIT 500`
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Schedule
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func insertSchedule(ctx context.Context, tx pgx.Tx, ws uuid.UUID, s Schedule) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_agent_schedules (workspace_id, agent_id, task_id, prompt, cron, timezone, enabled, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
		ws, s.AgentID, s.TaskID, s.Prompt, s.Cron, s.Timezone, s.Enabled, s.CreatedBy).Scan(&id)
	return id, err
}

// updateSchedule saves s; a change to what runs or when bumps the revision,
// so an upstream row queued from the old one is refused.
func updateSchedule(ctx context.Context, tx pgx.Tx, s Schedule, bump bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_agent_schedules SET task_id = $2, prompt = $3, cron = $4, timezone = $5, enabled = $6,
		revision = revision + CASE WHEN $7 THEN 1 ELSE 0 END WHERE id = $1`,
		s.ID, s.TaskID, s.Prompt, s.Cron, s.Timezone, s.Enabled, bump)
	return err
}

func mirrorSchedule(ctx context.Context, tx pgx.Tx, id uuid.UUID, next time.Time) (uuid.UUID, error) {
	var job uuid.UUID
	err := tx.QueryRow(ctx, `SELECT fos_agent_schedule_mirror($1, $2)`, id, next).Scan(&job)
	return job, err
}

func unmirrorSchedule(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `SELECT fos_agent_schedule_unmirror($1)`, id)
	return err
}

func setScheduleRun(ctx context.Context, tx pgx.Tx, id, run uuid.UUID, at time.Time, next *time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_agent_schedules SET last_run_at = $2, last_run_id = $3, next_run_at = coalesce($4, next_run_at) WHERE id = $1`,
		id, at, run, next)
	return err
}

// schedulerLag is how far upstream's scheduler is behind (nil: nothing due).
func schedulerLag(ctx context.Context, tx pgx.Tx) (*int, error) {
	var lag *int
	err := tx.QueryRow(ctx, `SELECT fos_job_scheduler_lag()`).Scan(&lag)
	return lag, err
}

// ---- deliverables ----

const deliverableCols = `d.id, d.run_id, d.task_id, d.title, d.summary, d.links, d.approval_id, d.status, d.reason, d.decided_at, d.created_at,
	ag.id, ag.slug, ag.name, ag.state, ag.builtin_key`

const deliverableFrom = ` FROM fos_deliverables d JOIN fos_agents ag ON ag.id = d.agent_id`

func scanDeliverable(row pgx.Row) (Deliverable, error) {
	var d Deliverable
	var links []byte
	err := row.Scan(&d.ID, &d.RunID, &d.TaskID, &d.Title, &d.Summary, &links, &d.ApprovalID, &d.Status, &d.Reason, &d.DecidedAt, &d.CreatedAt,
		&d.Agent.ID, &d.Agent.Slug, &d.Agent.Name, &d.Agent.State, &d.Agent.BuiltinKey)
	d.Links = []Link{}
	if len(links) > 0 {
		_ = json.Unmarshal(links, &d.Links)
	}
	return d, err
}

func insertDeliverable(ctx context.Context, tx pgx.Tx, ws uuid.UUID, run Run, task *uuid.UUID, title, summary string, links []Link) (uuid.UUID, bool, error) {
	if links == nil {
		links = []Link{}
	}
	b, _ := json.Marshal(links)
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_deliverables (workspace_id, run_id, agent_id, task_id, title, summary, links)
		VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (run_id) DO NOTHING RETURNING id`,
		ws, run.ID, run.AgentID, task, title, summary, b).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	return id, err == nil, err
}

func setDeliverableApproval(ctx context.Context, tx pgx.Tx, id, approval uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_deliverables SET approval_id = $2 WHERE id = $1`, id, approval)
	return err
}

func getDeliverable(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Deliverable, error) {
	return scanDeliverable(tx.QueryRow(ctx, `SELECT `+deliverableCols+deliverableFrom+` WHERE d.id = $1`, id))
}

func listDeliverables(ctx context.Context, tx pgx.Tx, status string, since time.Time, limit int) ([]Deliverable, error) {
	q := `SELECT ` + deliverableCols + deliverableFrom + ` WHERE d.created_at >= $1`
	args := []any{since}
	if status != "" && status != "all" {
		args = append(args, status)
		q += ` AND d.status = $2`
	}
	args = append(args, limit)
	q += fmt.Sprintf(` ORDER BY d.created_at DESC, d.id DESC LIMIT $%d`, len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Deliverable
	for rows.Next() {
		d, err := scanDeliverable(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// pendingDeliverableDecisions are pending deliverables whose approval was
// decided (from any door), with that decision.
func pendingDeliverableDecisions(ctx context.Context, tx pgx.Tx) ([]struct {
	ID        uuid.UUID
	Status    string
	By        *string
	Reason    *string
	DecidedAt *time.Time
}, error) {
	rows, err := tx.Query(ctx, `SELECT d.id, a.status, a.decided_by, a.reason, a.decided_at FROM fos_deliverables d
		JOIN fos_approvals a ON a.id = d.approval_id WHERE d.status = 'pending' AND a.status <> 'pending'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []struct {
		ID        uuid.UUID
		Status    string
		By        *string
		Reason    *string
		DecidedAt *time.Time
	}
	for rows.Next() {
		var x struct {
			ID        uuid.UUID
			Status    string
			By        *string
			Reason    *string
			DecidedAt *time.Time
		}
		if err := rows.Scan(&x.ID, &x.Status, &x.By, &x.Reason, &x.DecidedAt); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// decideDeliverable moves a pending deliverable (false when already decided).
func decideDeliverable(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, by, reason *string, at time.Time) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_deliverables SET status = $2, decided_by = $3, reason = $4, decided_at = $5
		WHERE id = $1 AND status = 'pending'`, id, status, by, reason, at)
	return tag.RowsAffected() == 1, err
}

// ---- broadcasts ----

func insertBroadcast(ctx context.Context, tx pgx.Tx, ws, thread uuid.UUID, msg uuid.UUID, content, by string, agents int) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_broadcasts (workspace_id, thread_id, message_id, content, created_by, agent_count)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, ws, thread, msg, content, by, agents).Scan(&id)
	return id, err
}

func bumpBroadcastReplies(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_broadcasts SET reply_count = reply_count + 1 WHERE id = $1`, id)
	return err
}

func listBroadcasts(ctx context.Context, tx pgx.Tx, limit int) ([]Broadcast, error) {
	rows, err := tx.Query(ctx, `SELECT id, thread_id, message_id, content, created_by, agent_count, reply_count, created_at
		FROM fos_broadcasts ORDER BY created_at DESC, id DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Broadcast
	for rows.Next() {
		var b Broadcast
		if err := rows.Scan(&b.ID, &b.ThreadID, &b.MessageID, &b.Content, &b.CreatedBy, &b.AgentCount, &b.ReplyCount, &b.CreatedAt); err != nil {
			return nil, err
		}
		b.Replies = []BroadcastReply{}
		out = append(out, b)
	}
	return out, rows.Err()
}

func broadcastReplies(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID][]BroadcastReply, error) {
	out := map[uuid.UUID][]BroadcastReply{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `SELECT r.broadcast_id, r.id, r.agent_id, ag.name, r.status, r.reply_message_id, coalesce(left(m.content, 200), '')
		FROM fos_agent_runs r JOIN fos_agents ag ON ag.id = r.agent_id LEFT JOIN fos_messages m ON m.id = r.reply_message_id
		WHERE r.broadcast_id = ANY($1) ORDER BY ag.name`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var b uuid.UUID
		var x BroadcastReply
		if err := rows.Scan(&b, &x.RunID, &x.AgentID, &x.AgentName, &x.Status, &x.MessageID, &x.Preview); err != nil {
			return nil, err
		}
		out[b] = append(out[b], x)
	}
	return out, rows.Err()
}

// ---- dispatches ----

type newDispatch struct {
	thread, message                *uuid.UUID
	kind                           string
	target                         uuid.UUID
	targetName, request            string
	task, run                      *uuid.UUID
	computeRef                     *string
	status, result, text, href, by string
	visibility                     *string
}

func insertDispatch(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newDispatch) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_dispatches (workspace_id, thread_id, message_id, target_kind, target_id, target_name,
			request, task_id, run_id, compute_ref, status, result_summary, receipt_text, receipt_href, created_by, visibility_user_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
		ws, n.thread, n.message, n.kind, n.target, clip(n.targetName, 120), n.request, n.task, n.run, n.computeRef, n.status,
		clip(n.result, 2000), clip(n.text, 300), n.href, n.by, n.visibility).Scan(&id)
	return id, err
}

func setDispatchRefs(ctx context.Context, tx pgx.Tx, id uuid.UUID, task, run, receiptMsg *uuid.UUID, href string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_dispatches SET task_id = coalesce($2, task_id), run_id = coalesce($3, run_id),
		receipt_message_id = coalesce($4, receipt_message_id), receipt_href = CASE WHEN $5 = '' THEN receipt_href ELSE $5 END WHERE id = $1`,
		id, task, run, receiptMsg, href)
	return err
}

func setDispatchStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, status, result string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_dispatches SET status = $2, result_summary = CASE WHEN $3 = '' THEN result_summary ELSE $3 END WHERE id = $1`,
		id, status, clip(result, 2000))
	return err
}

func getReceipt(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Receipt, error) {
	var r Receipt
	err := tx.QueryRow(ctx, `SELECT id, receipt_text, receipt_href, status, target_kind, target_id, run_id, task_id, receipt_message_id, result_summary
		FROM fos_dispatches WHERE id = $1`, id).
		Scan(&r.ID, &r.Text, &r.Href, &r.Status, &r.TargetKind, &r.TargetID, &r.RunID, &r.TaskID, &r.MessageID, &r.Result)
	return r, err
}

// ---- activity, stats, works-with ----

// activityRows is the §6.7 union: runs, assistant and tool messages,
// broadcast replies and deliverable decisions, newest first (user turns
// excluded). RLS limits private threads and runs to their owner.
func activityRows(ctx context.Context, tx pgx.Tx, agent *uuid.UUID, before *time.Time, beforeID string, limit int) ([]ActivityItem, error) {
	q := `SELECT * FROM (
		SELECT 'run' AS kind, r.id::text AS id, r.agent_id, coalesce(r.finished_at, r.started_at, r.created_at) AS at,
			ag.name || ' ' || replace(r.status, '_', ' ') || ' (' || r.trigger || ')' ||
				CASE WHEN r.summary <> '' THEN ': ' || left(r.summary, 200) ELSE '' END AS summary,
			r.ok, r.id AS run_id, r.thread_id
		FROM fos_agent_runs r JOIN fos_agents ag ON ag.id = r.agent_id
		WHERE r.status NOT IN ('queued', 'running')
		UNION ALL
		SELECT CASE WHEN m.route_reason = 'broadcast' THEN 'broadcast' ELSE 'message' END, m.id::text, m.agent_id, m.created_at,
			CASE WHEN m.role = 'tool' THEN 'Tool: ' ELSE '' END || left(coalesce(nullif(m.content, ''), m.error_message, ''), 200),
			CASE WHEN m.status = 'failed' THEN false
			     WHEN m.role = 'tool' THEN CASE (m.parts -> 0 ->> 'status') WHEN 'ok' THEN true WHEN 'error' THEN false WHEN 'rejected' THEN false ELSE NULL END
			     WHEN m.status = 'done' THEN true ELSE NULL END,
			m.run_id, m.thread_id
		FROM fos_messages m JOIN fos_threads th ON th.id = m.thread_id
		WHERE m.role IN ('assistant', 'tool') AND m.hidden_at IS NULL AND th.deleted_at IS NULL AND m.status <> 'streaming'
		UNION ALL
		SELECT 'decision', d.id::text, d.agent_id, d.decided_at,
			CASE WHEN d.status = 'approved' THEN 'Approved: ' || d.title ELSE 'Rejected: ' || d.title ||
				CASE WHEN d.reason IS NOT NULL THEN ' (' || left(d.reason, 160) || ')' ELSE '' END END,
			d.status = 'approved', d.run_id, NULL::uuid
		FROM fos_deliverables d WHERE d.status <> 'pending' AND d.decided_at IS NOT NULL
	) u WHERE true`
	var args []any
	if agent != nil {
		args = append(args, *agent)
		q += fmt.Sprintf(" AND u.agent_id = $%d", len(args))
	}
	if before != nil {
		args = append(args, *before, beforeID)
		q += fmt.Sprintf(" AND (u.at, u.id) < ($%d, $%d)", len(args)-1, len(args))
	}
	args = append(args, limit)
	q += fmt.Sprintf(" ORDER BY u.at DESC, u.id DESC LIMIT $%d", len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ActivityItem
	for rows.Next() {
		var x ActivityItem
		if err := rows.Scan(&x.Kind, &x.ID, &x.AgentID, &x.At, &x.Summary, &x.OK, &x.RunID, &x.ThreadID); err != nil {
			return nil, err
		}
		x.Summary = strings.TrimSpace(x.Summary)
		out = append(out, x)
	}
	return out, rows.Err()
}

func countInt(ctx context.Context, tx pgx.Tx, q string, args ...any) (*int, error) {
	var n int
	if err := tx.QueryRow(ctx, q, args...).Scan(&n); err != nil {
		return nil, err
	}
	return &n, nil
}

// ---- people (fos_department_people, R10) ----

func listPeople(ctx context.Context, tx pgx.Tx, dept *uuid.UUID) ([]Person, error) {
	q := `SELECT p.id, p.department_id, p.user_id, u.name, u.email, p.title, p.created_at
		FROM fos_department_people p LEFT JOIN "user" u ON u.id::text = p.user_id`
	var args []any
	if dept != nil {
		q += ` WHERE p.department_id = $1`
		args = append(args, *dept)
	}
	q += ` ORDER BY p.created_at, p.id LIMIT 1000`
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Person{}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.DepartmentID, &p.UserID, &p.Name, &p.Email, &p.Title, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func isMember(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) (bool, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND user_id::text = $2`, ws, user).Scan(&n)
	return n > 0, err
}

func insertPerson(ctx context.Context, tx pgx.Tx, ws uuid.UUID, in PersonInput) (uuid.UUID, bool, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_department_people (workspace_id, department_id, user_id, title) VALUES ($1, $2, $3, $4)
		ON CONFLICT (department_id, user_id) DO NOTHING RETURNING id`, ws, in.DepartmentID, in.UserID, in.Title).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	return id, err == nil, err
}

func deletePerson(ctx context.Context, tx pgx.Tx, id uuid.UUID) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_department_people WHERE id = $1`, id)
	return tag.RowsAffected() == 1, err
}

// ---- dock width (M12 user settings) ----

func dockSetting(ctx context.Context, tx pgx.Tx) ([]byte, error) {
	var b []byte
	err := tx.QueryRow(ctx, `SELECT fos_my_setting('fos_dock_width')`).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return b, err
}

func putDockSetting(ctx context.Context, tx pgx.Tx, width int) error {
	_, err := tx.Exec(ctx, `SELECT fos_my_setting_put('fos_dock_width', to_jsonb($1::int))`, width)
	return err
}

// ---- thread commit job ----

// idleThreads are the visible threads with memory on, idle for at least
// idle, and at least min messages after the last commit.
func idleThreads(ctx context.Context, tx pgx.Tx, cutoff time.Time, min int) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT t.id FROM fos_threads t WHERE t.memory_enabled AND t.deleted_at IS NULL
		AND t.last_message_at IS NOT NULL AND t.last_message_at <= $1
		AND (SELECT count(*) FROM fos_messages m WHERE m.thread_id = t.id AND m.seq > t.last_committed_seq AND m.hidden_at IS NULL) >= $2
		ORDER BY t.last_message_at LIMIT 200`, cutoff, min)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// departmentName reads one department's name ("" when none).
func departmentName(ctx context.Context, tx pgx.Tx, id uuid.UUID) string {
	var n string
	_ = tx.QueryRow(ctx, `SELECT name FROM fos_departments WHERE id = $1`, id).Scan(&n)
	return n
}
