package studio

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const sourceSelect = `SELECT s.id, s.kind, s.name, s.drive_folder_id, s.state, s.last_scan_at, s.error, s.created_at,
	(SELECT count(*) FROM fos_studio_clips c WHERE c.source_id = s.id AND c.media = 'video' AND coalesce(c.dump_state, '') <> 'gone') AS files,
	(SELECT count(*) FROM fos_studio_clips c WHERE c.source_id = s.id AND c.media = 'photo' AND coalesce(c.dump_state, '') <> 'gone') AS photos
	FROM fos_studio_sources s`

func getSource(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Source, error) {
	return one[Source](ctx, tx, sourceSelect+` WHERE s.id = $1`, id)
}

func listSources(ctx context.Context, tx pgx.Tx) ([]Source, error) {
	return all[Source](ctx, tx, sourceSelect+` ORDER BY s.kind, s.name`)
}

const shootSelect = `SELECT s.id, s.title, s.shot_on::text AS shot_on, s.source_id, s.poster_key, s.camera, s.graded, s.ignored,
	s.assignee_user_id, s.pillar, s.brief, s.dump_plan_id, s.created_at, s.updated_at,
	(SELECT count(*) FROM fos_studio_clips c WHERE c.shoot_id = s.id) AS clip_count,
	(SELECT count(*) FROM fos_studio_edit_shoots es WHERE es.shoot_id = s.id) AS edit_count
	FROM fos_studio_shoots s`

func insertShoot(ctx context.Context, tx pgx.Tx, ws uuid.UUID, title string, shotOn *string, source *uuid.UUID, camera *string, graded *bool, plan *uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_shoots (workspace_id, title, shot_on, source_id, camera, graded, dump_plan_id)
		VALUES ($1, left($2, 160), $3::date, $4, left($5, 60), $6, $7) RETURNING id`, ws, title, shotOn, source, camera, graded, plan).Scan(&id)
	return id, mapPgErr(err)
}

func patchShootRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p ShootPatch) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_shoots SET title = coalesce($2, title), graded = coalesce($3, graded),
		pillar = coalesce($4, pillar), brief = coalesce($5, brief), ignored = coalesce($6, ignored) WHERE id = $1`,
		id, p.Title, p.Graded, p.Pillar, p.Brief, p.Ignored)
	return err
}

// driveClip is what a scan compares against.
type driveClip struct {
	ID          uuid.UUID  `json:"id"`
	DriveFileID string     `json:"drive_file_id"`
	SizeBytes   int64      `json:"size_bytes"`
	MD5         *string    `json:"md5"`
	DumpState   *string    `json:"dump_state"`
	StableAt    *time.Time `json:"stable_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	IndexState  string     `json:"index_state"`
	Media       string     `json:"media"`
}

func driveClips(ctx context.Context, tx pgx.Tx, source uuid.UUID) ([]driveClip, error) {
	return all[driveClip](ctx, tx, `SELECT id, drive_file_id, size_bytes, md5, dump_state, stable_at, updated_at, index_state, media
		FROM fos_studio_clips WHERE source_id = $1 AND drive_file_id IS NOT NULL`, source)
}

const shotSelect = `SELECT id, clip_id, t_in_ms, t_out_ms, keyframe_keys, thumb_key, caption, time_of_day, setting, energy, people_count,
	activity, shot_type, quality, orientation, tags, tag_sources, suggested, transcript, tagged_at FROM fos_studio_shots`

func shotsForClip(ctx context.Context, tx pgx.Tx, clip uuid.UUID) ([]Shot, error) {
	return all[Shot](ctx, tx, shotSelect+` WHERE clip_id = $1 ORDER BY t_in_ms`, clip)
}

func planByID(ctx context.Context, tx pgx.Tx, id uuid.UUID) (DumpPlan, error) {
	return one[DumpPlan](ctx, tx, `SELECT id, source_id, status, body, applied_at, undo_until, error, reason, created_by, created_at FROM fos_studio_dump_plans WHERE id = $1`, id)
}

func savePlanBody(ctx context.Context, tx pgx.Tx, id uuid.UUID, b DumpBody) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_dump_plans SET body = $2 WHERE id = $1`, id, jsonOf(b))
	return mapPgErr(err)
}

func setPlanStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, applied, undo *time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_dump_plans SET status = $2, applied_at = coalesce($3, applied_at), undo_until = coalesce($4, undo_until) WHERE id = $1`, id, status, applied, undo)
	return err
}

func setClipsDump(ctx context.Context, tx pgx.Tx, ids []uuid.UUID, state string, shoot *uuid.UUID, setShoot bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET dump_state = $2, shoot_id = CASE WHEN $4 THEN $3 ELSE shoot_id END WHERE id = ANY($1)`, ids, state, shoot, setShoot)
	return err
}
