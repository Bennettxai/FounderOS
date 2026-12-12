package studio

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const jobSelect = `SELECT j.id, j.ref, j.kind, j.status, j.hold, j.edit_id, e.name AS edit_name, j.clip_id, j.style_id,
	j.style_version, j.idea_id, j.parent_job_id, j.worker_id, j.taken_by_worker_id, j.position, j.ask, j.payload, j.skills,
	j.requested_by_kind, j.requested_by_id, j.thread_id, j.approval_id, j.reservation_id, j.cancel_requested,
	j.status_line, j.reason, j.claimed_at, j.finished_at, j.created_at
	FROM fos_studio_jobs j LEFT JOIN fos_studio_edits e ON e.id = j.edit_id`

func getJob(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Job, error) {
	return one[Job](ctx, tx, jobSelect+` WHERE j.id = $1`, id)
}

func lockJob(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Job, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_jobs WHERE id = $1 FOR UPDATE`, id); err != nil {
		return Job{}, err
	}
	return getJob(ctx, tx, id)
}

// queuedJobs is the queue in claim order: footage indexing always sits
// behind edit work (§6.1).
func queuedJobs(ctx context.Context, tx pgx.Tx) ([]Job, error) {
	return all[Job](ctx, tx, jobSelect+` WHERE j.status = 'queued' ORDER BY (j.kind = 'footage_index'), j.position`)
}

func jobsWhere(ctx context.Context, tx pgx.Tx, where string, args ...any) ([]Job, error) {
	return all[Job](ctx, tx, jobSelect+` WHERE `+where, args...)
}

type newJob struct {
	Kind         string
	Status       string
	EditID       *uuid.UUID
	ClipID       *uuid.UUID
	StyleID      *uuid.UUID
	StyleVersion *int
	IdeaID       *uuid.UUID
	ParentID     *uuid.UUID
	WorkerID     *uuid.UUID
	Ask          *string
	Payload      JobPayload
	Skills       []SkillPin
	ReqKind      string
	ReqID        string
	ThreadID     *uuid.UUID
	ApprovalID   *uuid.UUID
	Reservation  *uuid.UUID
}

func insertJob(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newJob) (uuid.UUID, error) {
	if n.Payload.ShootIDs == nil {
		n.Payload.ShootIDs = []uuid.UUID{}
	}
	if n.Payload.NoteIDs == nil {
		n.Payload.NoteIDs = []uuid.UUID{}
	}
	if n.Payload.Shots == nil {
		n.Payload.Shots = []ShotPin{}
	}
	if n.Skills == nil {
		n.Skills = []SkillPin{}
	}
	if n.ReqKind == "" {
		n.ReqKind = "user"
	}
	if n.Status == "" {
		n.Status = "queued"
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_jobs (workspace_id, kind, status, edit_id, clip_id, style_id, style_version,
		idea_id, parent_job_id, worker_id, ask, payload, skills, requested_by_kind, requested_by_id, thread_id, approval_id, reservation_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, nullif($15, ''), $16, $17, $18) RETURNING id`,
		ws, n.Kind, n.Status, n.EditID, n.ClipID, n.StyleID, n.StyleVersion, n.IdeaID, n.ParentID, n.WorkerID, n.Ask,
		jsonOf(n.Payload), jsonOf(n.Skills), n.ReqKind, n.ReqID, n.ThreadID, n.ApprovalID, n.Reservation).Scan(&id)
	return id, mapPgErr(err)
}

func claimJobRow(ctx context.Context, tx pgx.Tx, id, worker uuid.UUID, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET status = 'running', taken_by_worker_id = $2, claimed_at = $3 WHERE id = $1`, id, worker, now)
	return err
}

func finishJobRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, reason *string, usage any, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET status = $2, reason = coalesce($3, reason), usage = coalesce($4, usage),
		finished_at = $5, hold = NULL WHERE id = $1`, id, status, reason, usage, now)
	return mapPgErr(err)
}

func requeueJobRow(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET status = 'queued', taken_by_worker_id = NULL, claimed_at = NULL,
		status_line = 'Back in the queue: the worker went quiet' WHERE id = $1`, id)
	return err
}

func setJobFields(ctx context.Context, tx pgx.Tx, id uuid.UUID, statusLine *string, cancel *bool, hold *string, clearHold bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET status_line = CASE WHEN $2::text IS NULL THEN status_line WHEN $2 = '' THEN NULL ELSE left($2, 200) END,
		cancel_requested = coalesce($3, cancel_requested),
		hold = CASE WHEN $5 THEN NULL ELSE coalesce($4, hold) END WHERE id = $1`, id, statusLine, cancel, hold, clearHold)
	return err
}

func setJobWorker(ctx context.Context, tx pgx.Tx, id uuid.UUID, worker *uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET worker_id = $2 WHERE id = $1`, id, worker)
	return err
}

func setJobPosition(ctx context.Context, tx pgx.Tx, id uuid.UUID, pos int64) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET position = $2 WHERE id = $1`, id, pos)
	return err
}

func setJobApproval(ctx context.Context, tx pgx.Tx, id uuid.UUID, approval *uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET approval_id = $2 WHERE id = $1`, id, approval)
	return err
}

// workspaceIdle reports whether nothing is queued or running (a new queue
// session starts when work arrives at an idle queue, §6.5).
func runningCount(ctx context.Context, tx pgx.Tx) (int, error) {
	return scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_jobs WHERE status = 'running'`)
}

// skillManifest is the synced skills mirror (slug -> version).
func skillManifest(ctx context.Context, tx pgx.Tx) (map[string]string, error) {
	rows, err := tx.Query(ctx, `SELECT slug, version FROM fos_studio_skills WHERE removed_at IS NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[string]string{}
	for rows.Next() {
		var slug, v string
		if err := rows.Scan(&slug, &v); err != nil {
			return nil, err
		}
		m[slug] = v
	}
	return m, rows.Err()
}

// sourcesPending counts a style's training sources still uploading.
func sourcesPending(ctx context.Context, tx pgx.Tx, style uuid.UUID) (int, error) {
	return scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_style_sources WHERE style_id = $1 AND state IN ('waiting', 'uploading')
		AND kind = 'upload'`, style)
}

func styleName(ctx context.Context, tx pgx.Tx, id uuid.UUID) string {
	n, _ := scalar[string](ctx, tx, `SELECT name FROM fos_studio_styles WHERE id = $1`, id)
	return n
}

// ownerIsMember reports whether the job's owner is a workspace member
// (claim rule 8: a member's job never runs on a Mac).
func userRole(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) string {
	r, _ := scalar[string](ctx, tx, `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`, ws, user)
	return r
}

// ---- runs ----

const runSelect = `SELECT id, job_id, edit_id, worker_id, origin, kind, label, format, phase, phase_index, phase_count, unit,
	done::float8 AS done, total::float8 AS total, message, steps, samples, coalesce(segments, '[]'::jsonb) AS segments, question, answer,
	answered_by, answered_at, outcome, error, started_at, updated_at, finished_at FROM fos_studio_runs`

func getRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Run, error) {
	return one[Run](ctx, tx, runSelect+` WHERE id = $1`, id)
}

func lockRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Run, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_runs WHERE id = $1 FOR UPDATE`, id); err != nil {
		return Run{}, err
	}
	return getRun(ctx, tx, id)
}

func openRunForJob(ctx context.Context, tx pgx.Tx, job uuid.UUID) (Run, bool, error) {
	return maybe[Run](ctx, tx, runSelect+` WHERE job_id = $1 AND outcome IS NULL ORDER BY started_at DESC`, job)
}

func latestRunForJob(ctx context.Context, tx pgx.Tx, job uuid.UUID) (Run, bool, error) {
	return maybe[Run](ctx, tx, runSelect+` WHERE job_id = $1 ORDER BY started_at DESC`, job)
}

func insertRun(ctx context.Context, tx pgx.Tx, ws uuid.UUID, job, edit, worker *uuid.UUID, origin, kind, label string, format *string, now time.Time) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_runs (workspace_id, job_id, edit_id, worker_id, origin, kind, label, format, phase, started_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, left($6, 40), left($7, 160), $8, 'Starting', $9, $9) RETURNING id`,
		ws, job, edit, worker, origin, kind, label, format, now).Scan(&id)
	return id, err
}

func saveRunProgress(ctx context.Context, tx pgx.Tx, r Run, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_runs SET phase = $2, phase_index = $3, phase_count = $4, unit = $5, done = $6, total = $7,
		message = $8, steps = $9, samples = $10, segments = $11, question = $12, answer = $13, updated_at = $14 WHERE id = $1`,
		r.ID, r.Phase, r.PhaseIndex, r.PhaseCount, r.Unit, r.Done, r.Total, r.Message, jsonOf(r.Steps), jsonOf(r.Samples),
		segmentsJSON(r.Segments), r.Question, r.Answer, now)
	return mapPgErr(err)
}

func segmentsJSON(s []Segment) []byte {
	if s == nil {
		return nil
	}
	clean := make([]Segment, len(s))
	for i, x := range s {
		clean[i] = Segment{PosterKey: x.PosterKey, Frames: x.Frames}
	}
	return jsonOf(clean)
}

func finishRunRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, outcome string, errMsg *string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_runs SET outcome = $2, error = left($3, 500), finished_at = $4, updated_at = $4,
		steps = CASE WHEN jsonb_array_length(steps) > 0 AND (steps->-1->>'finished_at') IS NULL
			THEN jsonb_set(steps, ARRAY[(jsonb_array_length(steps) - 1)::text, 'finished_at'], to_jsonb($4::timestamptz)) ELSE steps END
		WHERE id = $1 AND outcome IS NULL`, id, outcome, errMsg, now)
	return err
}

func answerRunRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, answer, by string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_runs SET answer = $2, answered_by = $3, answered_at = $4, updated_at = $4 WHERE id = $1`, id, answer, by, now)
	return err
}

func deleteRunRow(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_studio_runs WHERE id = $1`, id)
	return err
}
