package studio

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// workerRow is a profile joined to its M06 machine.
type workerRow struct {
	Worker
	RunningJobID *uuid.UUID `json:"running_job_id"`
	ComputerRole string     `json:"computer_role"`
	DeletedAt    *time.Time `json:"deleted_at"`
	SuperBy      *uuid.UUID `json:"superseded_by"`
}

const workerSelect = `SELECT w.id, w.computer_id, w.kind, w.enabled, w.paused, w.takes_work, w.can_grade,
	c.caps,
	CASE WHEN c.self_check IS NULL THEN NULL ELSE jsonb_build_object(
		'ok', coalesce((c.self_check->>'ok')::boolean, false),
		'failing', coalesce(c.self_check->'failing', '[]'::jsonb),
		'version', c.bundle_version, 'at', c.last_seen_at) END AS self_check,
	c.bundle_version, w.ready_at, w.current_job_id, w.idle_stop_min, w.idle_since, w.auto_off_since, w.wake,
	w.setup_step, w.boot_log, w.preset_id, coalesce(w.size, c.size) AS size,
	(w.fake OR coalesce(c.bundle_version, '') LIKE 'fake-%') AS fake, w.created_at,
	c.name, c.status, c.last_seen_at, c.cost_cents_per_hour::float8 AS cents_per_hour, c.kind AS computer_kind,
	c.running_job_id, c.role AS computer_role, c.deleted_at, c.superseded_by, w.device
	FROM fos_studio_workers w JOIN fos_computers c ON c.id = w.computer_id`

func getWorker(ctx context.Context, tx pgx.Tx, id uuid.UUID) (workerRow, error) {
	return one[workerRow](ctx, tx, workerSelect+` WHERE w.id = $1`, id)
}

func getWorkerByComputer(ctx context.Context, tx pgx.Tx, computer uuid.UUID) (workerRow, error) {
	return one[workerRow](ctx, tx, workerSelect+` WHERE w.computer_id = $1`, computer)
}

func listWorkers(ctx context.Context, tx pgx.Tx) ([]workerRow, error) {
	return all[workerRow](ctx, tx, workerSelect+` WHERE c.deleted_at IS NULL ORDER BY w.kind DESC, c.name`)
}

func lockWorker(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_workers WHERE id = $1 FOR UPDATE`, id)
	return err
}

// computerForProfile reads the M06 machine a new profile points at.
type computerLite struct {
	ID        uuid.UUID  `json:"id"`
	Kind      string     `json:"kind"`
	Role      string     `json:"role"`
	Name      string     `json:"name"`
	Size      *string    `json:"size"`
	DeletedAt *time.Time `json:"deleted_at"`
}

func getComputerLite(ctx context.Context, tx pgx.Tx, id uuid.UUID) (computerLite, error) {
	return one[computerLite](ctx, tx, `SELECT id, kind, role, name, size, deleted_at FROM fos_computers WHERE id = $1`, id)
}

func insertWorker(ctx context.Context, tx pgx.Tx, ws, computer uuid.UUID, kind string, canGrade bool, idle int, size, preset *string, by *string) (uuid.UUID, error) {
	var id uuid.UUID
	// A MIOSA sandbox is pictured as cloud; a Mac waits for its owner to pick the model (W09-21).
	var device *string
	if kind == "cloud" {
		device = ptr("cloud")
	}
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_workers (workspace_id, computer_id, kind, can_grade, idle_stop_min, size, preset_id, created_by, device)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, ws, computer, kind, canGrade, idle, size, preset, by, device).Scan(&id)
	return id, mapPgErr(err)
}

// syncProfile copies M06's latest heartbeat into the profile (§4, 185):
// caps, self-check, bundle version, fake, and ready_at once the self-check
// passes.
func syncProfile(ctx context.Context, tx pgx.Tx, id uuid.UUID, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers w SET
		caps = c.caps,
		self_check = CASE WHEN c.self_check IS NULL THEN NULL ELSE jsonb_build_object(
			'ok', coalesce((c.self_check->>'ok')::boolean, false), 'failing', coalesce(c.self_check->'failing', '[]'::jsonb),
			'version', c.bundle_version, 'at', c.last_seen_at) END,
		bundle_version = left(c.bundle_version, 80),
		fake = w.fake OR coalesce(c.bundle_version, '') LIKE 'fake-%',
		ready_at = CASE WHEN w.ready_at IS NULL AND coalesce((c.self_check->>'ok')::boolean, false) AND c.last_seen_at IS NOT NULL
			THEN $2 ELSE w.ready_at END
		FROM fos_computers c WHERE c.id = w.computer_id AND w.id = $1
		AND (w.caps IS DISTINCT FROM c.caps OR w.bundle_version IS DISTINCT FROM left(c.bundle_version, 80)
			OR w.ready_at IS NULL OR (w.self_check->>'at') IS DISTINCT FROM to_jsonb(c.last_seen_at)#>>'{}')`, id, now)
	return err
}

func setWorkerJob(ctx context.Context, tx pgx.Tx, id uuid.UUID, job *uuid.UUID, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET current_job_id = $2,
		idle_since = CASE WHEN $2::uuid IS NULL THEN $3::timestamptz ELSE NULL END WHERE id = $1`, id, job, now)
	return err
}

func patchWorker(ctx context.Context, tx pgx.Tx, id uuid.UUID, p WorkerPatch) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_workers SET
		takes_work = coalesce($2, takes_work), enabled = coalesce($3, enabled),
		idle_stop_min = coalesce($4, idle_stop_min), can_grade = coalesce($5, can_grade),
		device = CASE WHEN $6::text IS NULL THEN device WHEN $6 = '' THEN NULL ELSE $6 END WHERE id = $1`,
		id, p.TakesWork, p.Enabled, p.IdleStopMin, p.CanGrade, p.Device)
	return err
}

func setWorkerPaused(ctx context.Context, tx pgx.Tx, id uuid.UUID, paused bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET paused = $2 WHERE id = $1`, id, paused)
	return err
}

func setWorkerComputer(ctx context.Context, tx pgx.Tx, id, computer uuid.UUID, size *string) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_workers SET computer_id = $2, size = coalesce($3, size) WHERE id = $1`, id, computer, size)
	return err
}

func setWorkerSetup(ctx context.Context, tx pgx.Tx, id uuid.UUID, step int, bootLog *string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET setup_step = greatest(setup_step, $2),
		boot_log = coalesce(right($3, 16384), boot_log) WHERE id = $1`, id, step, bootLog)
	return err
}

func setWorkerWake(ctx context.Context, tx pgx.Tx, id uuid.UUID, wake map[string]any, autoOff *time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET wake = $2, auto_off_since = coalesce($3, auto_off_since) WHERE id = $1`, id, jsonOf(wake), autoOff)
	return err
}

func clearAutoOff(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET auto_off_since = NULL WHERE id = $1`, id)
	return err
}

func deleteWorkerProfile(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_studio_workers WHERE id = $1`, id)
	return err
}

// ---- settings ----

func getSettingsRow(ctx context.Context, tx pgx.Tx) (Settings, bool, error) {
	return maybe[Settings](ctx, tx, `SELECT queue_paused, auto_wake, member_link_hosts, member_posts_per_hour, member_posts_per_day,
		default_platforms, timezone, export_drive_folder_id, index_footage, session_started_at, updated_by, updated_at
		FROM fos_studio_settings`)
}

// ensureSettings creates the row lazily on the first write.
func ensureSettings(ctx context.Context, tx pgx.Tx, ws uuid.UUID) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, ws)
	return err
}

func patchSettings(ctx context.Context, tx pgx.Tx, p SettingsPatch, by string, now time.Time) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_settings SET
		auto_wake = coalesce($1, auto_wake), member_link_hosts = coalesce($2, member_link_hosts),
		member_posts_per_hour = coalesce($3, member_posts_per_hour), member_posts_per_day = coalesce($4, member_posts_per_day),
		default_platforms = coalesce($5, default_platforms), timezone = coalesce($6, timezone),
		export_drive_folder_id = CASE WHEN $7::text IS NULL THEN export_drive_folder_id WHEN $7 = '' THEN NULL ELSE $7 END,
		index_footage = coalesce($8, index_footage), updated_by = $9, updated_at = $10`,
		p.AutoWake, nilIfEmpty(p.MemberLinkHosts), p.MemberPostsPerHour, p.MemberPostsPerDay, nilIfEmpty(p.DefaultPlatforms),
		p.Timezone, p.ExportDriveFolderID, p.IndexFootage, by, now)
	return err
}

func setQueuePaused(ctx context.Context, tx pgx.Tx, paused bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_settings SET queue_paused = $1`, paused)
	return err
}

func setSessionStart(ctx context.Context, tx pgx.Tx, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_settings SET session_started_at = $1`, at)
	return err
}

func nilIfEmpty(xs []string) []string {
	if len(xs) == 0 {
		return nil
	}
	return xs
}

// ---- presets ----

func listPresets(ctx context.Context, tx pgx.Tx) ([]Preset, error) {
	return all[Preset](ctx, tx, `SELECT id::text AS id, name, size, idle_stop_min, false AS builtin, created_at FROM fos_studio_worker_presets ORDER BY name`)
}

func getPreset(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Preset, error) {
	return one[Preset](ctx, tx, `SELECT id::text AS id, name, size, idle_stop_min, false AS builtin, created_at FROM fos_studio_worker_presets WHERE id = $1`, id)
}

func insertPreset(ctx context.Context, tx pgx.Tx, ws uuid.UUID, name, size string, idle int, by *string) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_worker_presets (workspace_id, name, size, idle_stop_min, created_by)
		VALUES ($1, $2, $3, $4, $5) RETURNING id`, ws, name, size, idle, by).Scan(&id)
	return id, mapPgErr(err)
}

func updatePreset(ctx context.Context, tx pgx.Tx, id uuid.UUID, p PresetInput) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_worker_presets SET name = coalesce($2, name), size = coalesce($3, size),
		idle_stop_min = coalesce($4, idle_stop_min) WHERE id = $1`, id, p.Name, p.Size, p.IdleStopMin)
	return err
}

func deletePreset(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_studio_worker_presets WHERE id = $1`, id)
	return err
}
