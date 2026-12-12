package studio

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const editSelect = `SELECT e.id, e.kind, e.name, e.name_state, e.format, e.stage, e.progress::float8 AS progress, e.stage_changed_at,
	e.idea_id, e.style_id, e.due_on::text AS due_on, e.owner_user_id, e.handoff, e.handoff_user_id, e.handoff_at, e.set_aside,
	e.pillar, e.approved_version, e.approved_at, e.approved_by, e.created_by, e.created_at, e.updated_at,
	lv.number AS latest_version, lv.poster_key, lv.preview_key, lv.duration_s::float8 AS duration_s,
	(SELECT count(*) FROM fos_studio_notes n WHERE n.edit_id = e.id AND n.status IN ('open', 'sent', 'fixing', 'cant_do')) AS open_notes,
	(SELECT count(*) FROM fos_studio_jobs j WHERE j.edit_id = e.id AND j.status IN ('queued', 'running')) AS open_jobs,
	coalesce((SELECT array_agg(es.shoot_id::text ORDER BY es.position) FROM fos_studio_edit_shoots es WHERE es.edit_id = e.id), '{}') AS shoot_ids
	FROM fos_studio_edits e
	LEFT JOIN LATERAL (SELECT number, poster_key, preview_key, duration_s FROM fos_studio_versions v
		WHERE v.edit_id = e.id ORDER BY number DESC LIMIT 1) lv ON true`

func getEdit(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Edit, error) {
	e, err := one[Edit](ctx, tx, editSelect+` WHERE e.id = $1`, id)
	if err == nil {
		e.DisplayStage = displayStage(e)
	}
	return e, err
}

func lockEdit(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Edit, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_edits WHERE id = $1 FOR UPDATE`, id); err != nil {
		return Edit{}, err
	}
	return getEdit(ctx, tx, id)
}

func editsWhere(ctx context.Context, tx pgx.Tx, where string, args ...any) ([]Edit, error) {
	es, err := all[Edit](ctx, tx, editSelect+` WHERE `+where, args...)
	for i := range es {
		es[i].DisplayStage = displayStage(es[i])
	}
	return es, err
}

type newEdit struct {
	Kind, Name, Format, Owner string
	IdeaID, StyleID           *uuid.UUID
	Handoff                   string
	HandoffUser               *string
	Pillar                    *string
	CreatedBy                 *string
	Shoots                    []uuid.UUID
}

func insertEdit(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newEdit, now time.Time) (uuid.UUID, error) {
	if n.Kind == "" {
		n.Kind = "video"
	}
	if n.Handoff == "" {
		n.Handoff = "owner_only"
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_edits (workspace_id, kind, name, format, owner_user_id, idea_id, style_id, handoff,
		handoff_user_id, handoff_at, pillar, created_by, stage_changed_at)
		VALUES ($1, $2, left($3, 80), $4, $5, $6, $7, $8, $9, CASE WHEN $9::text IS NULL THEN NULL ELSE $12::timestamptz END, $10, $11, $12) RETURNING id`,
		ws, n.Kind, n.Name, n.Format, n.Owner, n.IdeaID, n.StyleID, n.Handoff, n.HandoffUser, n.Pillar, n.CreatedBy, now).Scan(&id)
	if err != nil {
		return id, mapPgErr(err)
	}
	for i, sh := range n.Shoots {
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id, position) VALUES ($1, $2, $3, $4)`, ws, id, sh, i); err != nil {
			return id, mapPgErr(err)
		}
	}
	return id, nil
}

func setStage(ctx context.Context, tx pgx.Tx, id uuid.UUID, stage string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_edits SET stage = $2, stage_changed_at = CASE WHEN stage = $2 THEN stage_changed_at ELSE $3 END,
		progress = CASE WHEN $2 = 'in_edit' THEN progress ELSE NULL END WHERE id = $1`, id, stage, now)
	return err
}

func approveEditRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, version int, by string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_edits SET stage = 'approved', stage_changed_at = $4, name_state = 'final',
		approved_version = $2, approved_at = $4, approved_by = $3 WHERE id = $1`, id, version, by, now)
	return err
}

func patchEditRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p EditPatch) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_edits SET name = coalesce(left($2, 80), name), pillar = CASE WHEN $3::text IS NULL THEN pillar
		WHEN $3 = '' THEN NULL ELSE $3 END, set_aside = coalesce($4, set_aside),
		due_on = CASE WHEN $5::text IS NULL THEN due_on WHEN $5 = '' THEN NULL ELSE $5::date END WHERE id = $1`,
		id, p.Name, p.Pillar, p.SetAside, p.DueOn)
	return err
}

func setEditProgress(ctx context.Context, tx pgx.Tx, id uuid.UUID, progress *float64, name *string) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_edits SET progress = coalesce($2, progress), name = coalesce(left($3, 80), name) WHERE id = $1`, id, progress, name)
	return err
}

func setHandoff(ctx context.Context, tx pgx.Tx, id uuid.UUID, handoff string, user *string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_edits SET handoff = $2, handoff_user_id = $3, handoff_at = $4 WHERE id = $1`, id, handoff, user, now)
	return err
}

func insertHandoff(ctx context.Context, tx pgx.Tx, ws uuid.UUID, edit, shoot *uuid.UUID, action, actor string, version *int, note *string) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_handoffs (workspace_id, edit_id, shoot_id, action, actor_user_id, version, note)
		VALUES ($1, $2, $3, $4, nullif($5, ''), $6, $7)`, ws, edit, shoot, action, actor, version, note)
	return err
}

func latestHandoff(ctx context.Context, tx pgx.Tx, edit uuid.UUID) (*Handoff, error) {
	h, ok, err := maybe[Handoff](ctx, tx, `SELECT * FROM fos_studio_handoffs WHERE edit_id = $1 ORDER BY id DESC`, edit)
	if err != nil || !ok {
		return nil, err
	}
	return &h, nil
}

// ---- notes ----

const noteSelect = `SELECT id, edit_id, version, at_ms, body, status, reason, job_id, lesson, scope, author_kind, author_user_id,
	resolved_by, resolved_at, created_at, updated_at FROM fos_studio_notes`

func getNote(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Note, error) {
	return one[Note](ctx, tx, noteSelect+` WHERE id = $1`, id)
}

func lockNote(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Note, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_notes WHERE id = $1 FOR UPDATE`, id); err != nil {
		return Note{}, err
	}
	return getNote(ctx, tx, id)
}

func notesFor(ctx context.Context, tx pgx.Tx, edit uuid.UUID) ([]Note, error) {
	return all[Note](ctx, tx, noteSelect+` WHERE edit_id = $1 ORDER BY at_ms NULLS FIRST, created_at`, edit)
}

func insertNote(ctx context.Context, tx pgx.Tx, ws, edit uuid.UUID, version int, at *int, body string, lesson, scope *string, authorKind, user string) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_notes (workspace_id, edit_id, version, at_ms, body, lesson, scope, author_kind, author_user_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, nullif($9, '')) RETURNING id`, ws, edit, version, at, body, lesson, scope, authorKind, user).Scan(&id)
	return id, mapPgErr(err)
}

func setNoteStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, reason *string, job *uuid.UUID, clearJob bool, by *string, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_notes SET status = $2, reason = CASE WHEN $2 = 'cant_do' THEN $3 ELSE reason END,
		job_id = CASE WHEN $5 THEN NULL ELSE coalesce($4, job_id) END,
		resolved_by = CASE WHEN $2 = 'resolved' THEN $6 WHEN $2 = 'open' THEN NULL ELSE resolved_by END,
		resolved_at = CASE WHEN $2 = 'resolved' THEN $7::timestamptz WHEN $2 = 'open' THEN NULL ELSE resolved_at END WHERE id = $1`,
		id, status, reason, job, clearJob, by, now)
	return mapPgErr(err)
}

func patchNoteRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p NotePatch) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_notes SET body = coalesce($2, body), at_ms = coalesce($3, at_ms),
		lesson = coalesce($4, lesson), scope = coalesce($5, scope) WHERE id = $1`, id, p.Body, p.AtMS, p.Lesson, p.Scope)
	return err
}

func deleteNoteRow(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_studio_notes WHERE id = $1`, id)
	return err
}

// ---- posts ----

const postSelect = `SELECT id, edit_id, platform, account, post_type, url, posted_on::text AS posted_on, views, views_at, cta, notes,
	source, zernio_post_id, created_by, created_at FROM fos_studio_posts`

func postsFor(ctx context.Context, tx pgx.Tx, edit uuid.UUID) ([]Post, error) {
	return all[Post](ctx, tx, postSelect+` WHERE edit_id = $1 ORDER BY posted_on, created_at`, edit)
}

func getPost(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Post, error) {
	return one[Post](ctx, tx, postSelect+` WHERE id = $1`, id)
}

func insertPost(ctx context.Context, tx pgx.Tx, ws, edit uuid.UUID, platform, account, postType string, url *string, on string, source string, zernio *string, by *string) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_posts (workspace_id, edit_id, platform, account, post_type, url, posted_on, source, zernio_post_id, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10) RETURNING id`, ws, edit, platform, account, postType, url, on, source, zernio, by).Scan(&id)
	return id, mapPgErr(err)
}

func patchPostRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p PostPatch, now time.Time) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_posts SET views = coalesce($2, views), views_at = CASE WHEN $2::bigint IS NULL THEN views_at ELSE $5 END,
		url = coalesce($3, url), cta = coalesce($4, cta) WHERE id = $1`, id, p.Views, p.URL, p.CTA, now)
	return err
}

func deletePostRow(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_studio_posts WHERE id = $1`, id)
	return err
}

// ---- files, chats ----

func clipsForEdit(ctx context.Context, tx pgx.Tx, edit uuid.UUID) ([]Clip, error) {
	return all[Clip](ctx, tx, clipSelect+` WHERE shoot_id IN (SELECT shoot_id FROM fos_studio_edit_shoots WHERE edit_id = $1) AND NOT ignored
		ORDER BY shoot_id, position, filename`, edit)
}

func chatsAbout(ctx context.Context, tx pgx.Tx, kind, id string, limit int) ([]ChatRef, error) {
	return all[ChatRef](ctx, tx, `SELECT r.thread_id, t.title, max(r.last_at) AS last_at, bool_or(r.as_subject) AS as_subject
		FROM fos_studio_thread_refs r JOIN fos_threads t ON t.id = r.thread_id
		WHERE r.ref_kind = $1 AND r.ref_id = $2 AND t.deleted_at IS NULL GROUP BY r.thread_id, t.title ORDER BY 3 DESC LIMIT $3`, kind, id, limit)
}
