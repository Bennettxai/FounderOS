package studio

import (
	"context"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const uploadSelect = `SELECT id, purpose, name, size_bytes, content_type, chunk_bytes, parts_total, parts_done, state,
	storage_key, sha256, created_by_kind, created_by_id, expires_at, created_at, size_open FROM fos_studio_uploads`

func insertUpload(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID, purpose, name string, size int64, ct string, parts int, key, kind, by string, exp time.Time) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_uploads (id, workspace_id, purpose, name, size_bytes, content_type, chunk_bytes,
		parts_total, storage_key, created_by_kind, created_by_id, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		id, ws, purpose, name, size, ct, ChunkBytes, parts, key, kind, by, exp)
	return mapPgErr(err)
}

// insertOpenUpload opens an upload whose size is settled on complete: up to
// maxParts parts of ChunkBytes, the last one shorter.
func insertOpenUpload(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID, purpose, name, ct string, maxParts int, key, kind, by string, exp time.Time) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_uploads (id, workspace_id, purpose, name, size_bytes, content_type, chunk_bytes,
		parts_total, storage_key, created_by_kind, created_by_id, expires_at, size_open) VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8, $9, $10, $11, true)`,
		id, ws, purpose, name, ct, ChunkBytes, maxParts, key, kind, by, exp)
	return mapPgErr(err)
}

type partRow struct {
	N    int `json:"n"`
	Size int `json:"size"`
}

func uploadParts(ctx context.Context, tx pgx.Tx, id uuid.UUID) ([]partRow, error) {
	return all[partRow](ctx, tx, `SELECT n, size FROM fos_studio_upload_parts WHERE upload_id = $1 ORDER BY n`, id)
}

// settleUploadSize fixes an open-ended upload's size and part count.
func settleUploadSize(ctx context.Context, tx pgx.Tx, id uuid.UUID, size int64, parts int) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_uploads SET size_bytes = $2, parts_total = $3, size_open = false WHERE id = $1`, id, size, parts)
	return mapPgErr(err)
}

func getUpload(ctx context.Context, tx pgx.Tx, id uuid.UUID) (uploadRow, error) {
	return one[uploadRow](ctx, tx, uploadSelect+` WHERE id = $1`, id)
}

func lockUpload(ctx context.Context, tx pgx.Tx, id uuid.UUID) (uploadRow, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_uploads WHERE id = $1 FOR UPDATE`, id); err != nil {
		return uploadRow{}, err
	}
	return getUpload(ctx, tx, id)
}

func putUploadPart(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID, n, size int, etag string) error {
	if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_upload_parts (workspace_id, upload_id, n, size, etag) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (upload_id, n) DO UPDATE SET size = EXCLUDED.size, etag = EXCLUDED.etag, created_at = now()`, ws, id, n, size, etag); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE fos_studio_uploads SET parts_done = (SELECT count(*) FROM fos_studio_upload_parts WHERE upload_id = $1) WHERE id = $1`, id)
	return err
}

func completeUploadRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, sha string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_uploads SET state = 'complete', sha256 = $2 WHERE id = $1`, id, sha)
	return err
}

func setUploadState(ctx context.Context, tx pgx.Tx, id uuid.UUID, state string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_uploads SET state = $2 WHERE id = $1`, id, state)
	return err
}

func expireUploadRows(ctx context.Context, tx pgx.Tx, now time.Time) ([]uploadRow, error) {
	rows, err := all[uploadRow](ctx, tx, uploadSelect+` WHERE state = 'open' AND expires_at <= $1`, now)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `UPDATE fos_studio_uploads SET state = 'aborted' WHERE state = 'open' AND expires_at <= $1`, now)
	return rows, err
}

// ---- versions ----

const versionSelect = `SELECT edit_id, number, video_key, poster_key, preview_key, duration_s::float8 AS duration_s,
	segments, job_id, seen_at, created_at FROM fos_studio_versions`

func insertVersion(ctx context.Context, tx pgx.Tx, ws, edit uuid.UUID, n int, video string, poster, preview *string, dur float64, segs []byte, job *uuid.UUID) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, poster_key, preview_key, duration_s, segments, job_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, ws, edit, n, video, poster, preview, dur, segs, job)
	return mapPgErr(err)
}

func listVersions(ctx context.Context, tx pgx.Tx, edit uuid.UUID) ([]Version, error) {
	return all[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 ORDER BY number`, edit)
}

func (s *Service) signVersion(v *Version) {
	v.VideoURL = s.sign(&v.VideoKey)
	v.PosterURL = s.sign(v.PosterKey)
	v.PreviewURL = s.sign(v.PreviewKey)
	v.VideoKey, v.PosterKey, v.PreviewKey = "", nil, nil
	if len(v.Segments) == 0 {
		v.Segments = []byte("[]")
	}
}

func (s *Service) version(ctx context.Context, tx pgx.Tx, edit uuid.UUID, n int) (Version, error) {
	v, err := one[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, edit, n)
	if err == nil {
		s.signVersion(&v)
	}
	return v, err
}

func (s *Service) versions(ctx context.Context, tx pgx.Tx, edit uuid.UUID) ([]Version, error) {
	vs, err := listVersions(ctx, tx, edit)
	for i := range vs {
		s.signVersion(&vs[i])
	}
	return vs, err
}

func markSeen(ctx context.Context, tx pgx.Tx, edit uuid.UUID, n *int, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_versions SET seen_at = coalesce(seen_at, $3)
		WHERE edit_id = $1 AND number = coalesce($2, (SELECT max(number) FROM fos_studio_versions WHERE edit_id = $1))`, edit, n, now)
	return err
}

// ---- clips (shared with footage) ----

type newClip struct {
	SourceID    uuid.UUID
	ShootID     *uuid.UUID
	Media       string
	Origin      string
	DriveFileID *string
	StorageKey  *string
	Filename    string
	Path        string
	Size        int64
	MD5         *string
	SHA256      *string
	Mime        *string
	CapturedAt  *time.Time
	DumpState   *string
	Now         time.Time
}

func insertClip(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newClip) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, media, origin, drive_file_id, storage_key,
		filename, path, size_bytes, md5, sha256, mime, captured_at, captured_time, dump_state, first_seen_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, left($8, 255), left($9, 600), $10, $11, $12, $13, $14,
			CASE WHEN $14::timestamptz IS NULL THEN NULL ELSE 'guessed' END, $15, $16) RETURNING id`,
		ws, n.SourceID, n.ShootID, n.Media, n.Origin, n.DriveFileID, n.StorageKey, n.Filename, n.Path, n.Size, n.MD5, n.SHA256,
		n.Mime, n.CapturedAt, n.DumpState, n.Now).Scan(&id)
	return id, mapPgErr(err)
}

var driveFileRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

const clipSelect = `SELECT id, source_id, shoot_id, media, origin, drive_file_id, storage_key, filename, path, size_bytes, md5, sha256,
	mime, duration_ms, width, height, fps::float8 AS fps, vcodec, has_audio, camera, captured_at, captured_time, stable_at, dump_state,
	index_state, index_error, ignored, position, first_seen_at, created_at FROM fos_studio_clips`

// clipKey is the media key for a clip: its stored object, or the Drive
// resolver key <ws>/drive/<file id>/<name> (§6.14).
func clipKey(ws uuid.UUID, c Clip) *string {
	if c.StorageKey != nil {
		return c.StorageKey
	}
	if c.DriveFileID != nil && driveFileRe.MatchString(*c.DriveFileID) {
		k := ws.String() + "/drive/" + *c.DriveFileID + "/" + safeName(c.Filename)
		return &k
	}
	return nil
}

func (s *Service) getClip(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Clip, error) {
	c, err := one[Clip](ctx, tx, clipSelect+` WHERE id = $1`, id)
	if err == nil {
		s.signClip(ctx, &c)
	}
	return c, err
}

func (s *Service) signClip(ctx context.Context, c *Clip) {
	sc, _ := ScopeWS(ctx)
	c.URL = s.sign(clipKey(sc, *c))
	c.StorageKey = nil
}

func ensureUploadSource(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `WITH ins AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Uploads')
		ON CONFLICT DO NOTHING RETURNING id) SELECT id FROM ins UNION ALL SELECT id FROM fos_studio_sources WHERE kind = 'upload' LIMIT 1`, ws).Scan(&id)
	return id, err
}
