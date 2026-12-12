package settings

// Every Settings SQL statement (SPEC §6.1). Each runs inside
// platform.WithWorkspaceTx, as fos_app, under RLS. Upstream writes go through
// the SECURITY DEFINER functions of migration 170, which act only on the
// workspace in app.workspace_id or the user in app.user_id.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var errNoRows = pgx.ErrNoRows

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// ---- workspace and profile ----

type profileRow struct {
	Tagline, Description, Website *string
	Timezone                      string
	LogoKey                       *string
	BusinessProfile               []byte
	ProfileSource                 *string
	ProfileConfirmedAt            *time.Time
}

func workspaceInfo(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (name, slug, ownerID string, err error) {
	err = tx.QueryRow(ctx, `SELECT name, slug, owner_id FROM workspaces WHERE id = $1`, ws).Scan(&name, &slug, &ownerID)
	return
}

func getProfileRow(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (profileRow, bool, error) {
	var r profileRow
	err := tx.QueryRow(ctx, `
		SELECT tagline, description, website, timezone, logo_key, business_profile, profile_source, profile_confirmed_at
		FROM fos_workspace_profile WHERE workspace_id = $1`, ws).Scan(
		&r.Tagline, &r.Description, &r.Website, &r.Timezone, &r.LogoKey, &r.BusinessProfile, &r.ProfileSource, &r.ProfileConfirmedAt)
	if isNoRows(err) {
		return r, false, nil
	}
	return r, err == nil, err
}

// putProfileRow writes the whole profile row (insert or replace).
func putProfileRow(ctx context.Context, tx pgx.Tx, ws uuid.UUID, r profileRow, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_workspace_profile
			(workspace_id, tagline, description, website, timezone, logo_key, business_profile, profile_source, profile_confirmed_at, updated_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (workspace_id) DO UPDATE SET
			tagline = EXCLUDED.tagline, description = EXCLUDED.description, website = EXCLUDED.website,
			timezone = EXCLUDED.timezone, logo_key = EXCLUDED.logo_key, business_profile = EXCLUDED.business_profile,
			profile_source = EXCLUDED.profile_source, profile_confirmed_at = EXCLUDED.profile_confirmed_at,
			updated_by = EXCLUDED.updated_by`,
		ws, r.Tagline, r.Description, r.Website, r.Timezone, r.LogoKey, nullJSON(r.BusinessProfile), r.ProfileSource, r.ProfileConfirmedAt, by)
	return err
}

func renameWorkspace(ctx context.Context, tx pgx.Tx, name string) error {
	_, err := tx.Exec(ctx, `SELECT fos_ws_rename($1)`, name)
	return err
}

func nullJSON(b []byte) any {
	if len(b) == 0 {
		return nil
	}
	return b
}

// ---- members ----

type memberRow struct {
	UserID, Name, Email string
	Role, RoleName      *string
	Status              *string
	JoinedAt            *time.Time
	IsOwnerID           bool
}

const memberSelect = `
	SELECT wm.user_id, coalesce(u.name, ''), coalesce(u.email, ''), wm.role, wm.role_name, wm.status, wm.joined_at,
	       w.owner_id = wm.user_id
	FROM workspace_members wm
	JOIN workspaces w ON w.id = wm.workspace_id
	LEFT JOIN "user" u ON u.id = wm.user_id`

func scanMember(row pgx.Row) (memberRow, error) {
	var m memberRow
	err := row.Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.RoleName, &m.Status, &m.JoinedAt, &m.IsOwnerID)
	return m, err
}

func listMembers(ctx context.Context, tx pgx.Tx, ws uuid.UUID) ([]memberRow, error) {
	rows, err := tx.Query(ctx, memberSelect+` WHERE wm.workspace_id = $1 ORDER BY wm.joined_at NULLS LAST, wm.user_id`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []memberRow
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func getMember(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) (memberRow, error) {
	return scanMember(tx.QueryRow(ctx, memberSelect+` WHERE wm.workspace_id = $1 AND wm.user_id = $2`, ws, user))
}

func memberLastActive(ctx context.Context, tx pgx.Tx) (map[string]time.Time, error) {
	rows, err := tx.Query(ctx, `SELECT user_id, last_active_at FROM fos_member_last_active()`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]time.Time{}
	for rows.Next() {
		var u string
		var at *time.Time
		if err := rows.Scan(&u, &at); err != nil {
			return nil, err
		}
		if at != nil {
			out[u] = *at
		}
	}
	return out, rows.Err()
}

func setMemberRole(ctx context.Context, tx pgx.Tx, user, role string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT fos_member_set_role($1, $2)`, user, role).Scan(&n)
	return n, err
}

func removeMember(ctx context.Context, tx pgx.Tx, user string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT fos_member_remove($1)`, user).Scan(&n)
	return n, err
}

func setWorkspaceOwner(ctx context.Context, tx pgx.Tx, user string) error {
	_, err := tx.Exec(ctx, `SELECT fos_ws_set_owner($1)`, user)
	return err
}

func userNames(ctx context.Context, tx pgx.Tx, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `SELECT id, coalesce(nullif(name, ''), email) FROM "user" WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}

func userEmail(ctx context.Context, tx pgx.Tx, id string) (string, error) {
	var e string
	err := tx.QueryRow(ctx, `SELECT email FROM "user" WHERE id = $1`, id).Scan(&e)
	return e, err
}

type activityCursor struct {
	ID int64 `json:"i"`
}

func activityByActor(ctx context.Context, tx pgx.Tx, ws uuid.UUID, actor string, before int64, limit int) ([]ActivityRow, error) {
	q := `SELECT id, at, actor_kind, actor_id, topic, type, subject_kind, subject_id, coalesce(summary, '')
		FROM fos_activity WHERE workspace_id = $1 AND actor_kind = 'user' AND actor_id = $2`
	args := []any{ws, actor}
	if before > 0 {
		q += ` AND id < $3`
		args = append(args, before)
	}
	q += fmt.Sprintf(` ORDER BY id DESC LIMIT %d`, limit)
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ActivityRow
	for rows.Next() {
		var r ActivityRow
		if err := rows.Scan(&r.ID, &r.At, &r.ActorKind, &r.ActorID, &r.Topic, &r.Type, &r.SubjectKind, &r.SubjectID, &r.Summary); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ---- invites ----

type inviteRow struct {
	ID                   uuid.UUID
	Role                 string
	Email, Note          *string
	CreatedBy            string
	CreatedAt, ExpiresAt time.Time
	UsedAt, RevokedAt    *time.Time
	UsedBy, RevokedBy    *string
}

const inviteSelect = `SELECT id, role, email, note, created_by, created_at, expires_at, used_at, revoked_at, used_by, revoked_by FROM fos_invites`

func scanInvite(row pgx.Row) (inviteRow, error) {
	var r inviteRow
	err := row.Scan(&r.ID, &r.Role, &r.Email, &r.Note, &r.CreatedBy, &r.CreatedAt, &r.ExpiresAt, &r.UsedAt, &r.RevokedAt, &r.UsedBy, &r.RevokedBy)
	return r, err
}

func insertInvite(ctx context.Context, tx pgx.Tx, ws uuid.UUID, hash []byte, role string, email, note *string, by string, now, expires time.Time) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_invites (workspace_id, token_sha256, role, email, note, created_by, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
		ws, hash, role, email, note, by, now, expires).Scan(&id)
	return id, err
}

func listInvites(ctx context.Context, tx pgx.Tx, ws uuid.UUID, onlyBy string) ([]inviteRow, error) {
	q := inviteSelect + ` WHERE workspace_id = $1`
	args := []any{ws}
	if onlyBy != "" {
		q += ` AND created_by = $2`
		args = append(args, onlyBy)
	}
	rows, err := tx.Query(ctx, q+` ORDER BY created_at DESC LIMIT 200`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []inviteRow
	for rows.Next() {
		r, err := scanInvite(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func getInvite(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID) (inviteRow, error) {
	return scanInvite(tx.QueryRow(ctx, inviteSelect+` WHERE workspace_id = $1 AND id = $2`, ws, id))
}

func revokeInvite(ctx context.Context, tx pgx.Tx, id uuid.UUID, by string, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_invites SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL AND used_at IS NULL`, id, at, by)
	return err
}

// inviteByHash finds an invite by its token hash, locking it for redeem.
func inviteByHash(ctx context.Context, tx pgx.Tx, ws uuid.UUID, hash []byte, lock bool) (inviteRow, error) {
	q := inviteSelect + ` WHERE workspace_id = $1 AND token_sha256 = $2`
	if lock {
		q += ` FOR UPDATE`
	}
	return scanInvite(tx.QueryRow(ctx, q, ws, hash))
}

func markInviteUsed(ctx context.Context, tx pgx.Tx, id uuid.UUID, by string, at time.Time) (int64, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_invites SET used_at = $2, used_by = $3 WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL`, id, at, by)
	return tag.RowsAffected(), err
}

func joinWorkspace(ctx context.Context, tx pgx.Tx, role, invitedBy string) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT fos_member_join($1, $2)`, role, invitedBy).Scan(&ok)
	return ok, err
}

func isMember(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2)
		OR EXISTS (SELECT 1 FROM workspaces WHERE id = $1 AND owner_id = $2)`, ws, user).Scan(&ok)
	return ok, err
}

// ---- security ----

type sessionRow struct {
	ID                               string
	CreatedAt, LastActive, ExpiresAt *time.Time
	IP, UserAgent                    *string
}

func mySessions(ctx context.Context, tx pgx.Tx) ([]sessionRow, error) {
	rows, err := tx.Query(ctx, `SELECT id, created_at, last_active_at, expires_at, ip, user_agent FROM fos_my_sessions()`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []sessionRow
	for rows.Next() {
		var r sessionRow
		if err := rows.Scan(&r.ID, &r.CreatedAt, &r.LastActive, &r.ExpiresAt, &r.IP, &r.UserAgent); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func mySessionForTokens(ctx context.Context, tx pgx.Tx, tokens []string) (string, error) {
	if len(tokens) == 0 {
		return "", nil
	}
	var id *string
	if err := tx.QueryRow(ctx, `SELECT fos_my_session_for_tokens($1)`, tokens).Scan(&id); err != nil {
		return "", err
	}
	if id == nil {
		return "", nil
	}
	return *id, nil
}

// revokeMySessions deletes the scoped user's sessions: only onlyID when set,
// and never keepID when set.
func revokeMySessions(ctx context.Context, tx pgx.Tx, onlyID, keepID *string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT fos_my_sessions_revoke($1, $2)`, onlyID, keepID).Scan(&n)
	return n, err
}

func myPassword(ctx context.Context, tx pgx.Tx) (bool, *string, error) {
	var has bool
	var hash *string
	err := tx.QueryRow(ctx, `SELECT has_account, hash FROM fos_my_password()`).Scan(&has, &hash)
	return has, hash, err
}

func setMyPassword(ctx context.Context, tx pgx.Tx, hash string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT fos_my_password_set($1)`, hash).Scan(&n)
	return n, err
}

// ---- appearance ----

func mySetting(ctx context.Context, tx pgx.Tx, key string) ([]byte, error) {
	var b []byte
	err := tx.QueryRow(ctx, `SELECT fos_my_setting($1)`, key).Scan(&b)
	if isNoRows(err) {
		return nil, nil
	}
	return b, err
}

func putMySetting(ctx context.Context, tx pgx.Tx, key string, v []byte) error {
	_, err := tx.Exec(ctx, `SELECT fos_my_setting_put($1, $2::jsonb)`, key, string(v))
	return err
}

// ---- modules ----

func moduleSwitches(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (map[string]bool, error) {
	rows, err := tx.Query(ctx, `SELECT module, enabled FROM fos_modules WHERE workspace_id = $1`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var m string
		var on bool
		if err := rows.Scan(&m, &on); err != nil {
			return nil, err
		}
		out[m] = on
	}
	return out, rows.Err()
}

func putModule(ctx context.Context, tx pgx.Tx, ws uuid.UUID, module string, enabled bool, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_modules (workspace_id, module, enabled, updated_by) VALUES ($1, $2, $3, $4)
		ON CONFLICT (workspace_id, module) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by`,
		ws, module, enabled, by)
	return err
}

// ---- departments ----

const deptSelect = `SELECT id, name, slug, tagline, colour_token, position FROM fos_departments`

func scanDept(row pgx.Row) (Department, error) {
	var d Department
	err := row.Scan(&d.ID, &d.Name, &d.Slug, &d.Tagline, &d.ColourToken, &d.Position)
	return d, err
}

func listDepartments(ctx context.Context, tx pgx.Tx, ws uuid.UUID) ([]Department, error) {
	rows, err := tx.Query(ctx, deptSelect+` WHERE workspace_id = $1 ORDER BY position, created_at, id`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Department
	for rows.Next() {
		d, err := scanDept(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func getDepartment(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID) (Department, error) {
	return scanDept(tx.QueryRow(ctx, deptSelect+` WHERE workspace_id = $1 AND id = $2`, ws, id))
}

func departmentStats(ctx context.Context, tx pgx.Tx, ws uuid.UUID, slug string) (count, maxPos int, slugTaken bool, err error) {
	err = tx.QueryRow(ctx, `
		SELECT count(*), coalesce(max(position), -1), coalesce(bool_or(slug = $2), false)
		FROM fos_departments WHERE workspace_id = $1`, ws, slug).Scan(&count, &maxPos, &slugTaken)
	return
}

func insertDepartment(ctx context.Context, tx pgx.Tx, ws uuid.UUID, name, slug string, tagline, colour *string, pos int) (Department, error) {
	return scanDept(tx.QueryRow(ctx, `
		INSERT INTO fos_departments (workspace_id, name, slug, tagline, colour_token, position)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING id, name, slug, tagline, colour_token, position`, ws, name, slug, tagline, colour, pos))
}

func updateDepartment(ctx context.Context, tx pgx.Tx, ws uuid.UUID, d Department) (Department, error) {
	return scanDept(tx.QueryRow(ctx, `
		UPDATE fos_departments SET name = $3, tagline = $4, colour_token = $5
		WHERE workspace_id = $1 AND id = $2
		RETURNING id, name, slug, tagline, colour_token, position`, ws, d.ID, d.Name, d.Tagline, d.ColourToken))
}

func setDepartmentPositions(ctx context.Context, tx pgx.Tx, ws uuid.UUID, ids []uuid.UUID) error {
	_, err := tx.Exec(ctx, `
		UPDATE fos_departments d SET position = o.ord - 1
		FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, ord)
		WHERE d.workspace_id = $1 AND d.id = o.id`, ws, ids)
	return err
}

func deleteDepartment(ctx context.Context, tx pgx.Tx, ws, id uuid.UUID) (int64, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_departments WHERE workspace_id = $1 AND id = $2`, ws, id)
	return tag.RowsAffected(), err
}

// ---- models ----

type modelRow struct {
	Provider                   string
	Agent, Router, Deep, Cheap *string
}

func getModelRow(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (modelRow, error) {
	r := modelRow{Provider: "install"}
	err := tx.QueryRow(ctx, `SELECT provider, model_agent, model_router, model_deep, model_cheap FROM fos_model_settings WHERE workspace_id = $1`, ws).
		Scan(&r.Provider, &r.Agent, &r.Router, &r.Deep, &r.Cheap)
	if isNoRows(err) {
		return modelRow{Provider: "install"}, nil
	}
	return r, err
}

func putModelRow(ctx context.Context, tx pgx.Tx, ws uuid.UUID, r modelRow, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_model_settings (workspace_id, provider, model_agent, model_router, model_deep, model_cheap, updated_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (workspace_id) DO UPDATE SET provider = EXCLUDED.provider, model_agent = EXCLUDED.model_agent,
			model_router = EXCLUDED.model_router, model_deep = EXCLUDED.model_deep, model_cheap = EXCLUDED.model_cheap,
			updated_by = EXCLUDED.updated_by`,
		ws, r.Provider, r.Agent, r.Router, r.Deep, r.Cheap, by)
	return err
}

// ---- onboarding ----

type onboardingRow struct {
	Step                 string
	Skipped              []string
	UpstreamSessionID    *uuid.UUID
	ScanState            string
	ScanError            *string
	ScanJobID            *uuid.UUID
	ProfileDraft         []byte
	CompletedAt          *time.Time
	ChecklistCompletedAt *time.Time
}

func getOnboarding(ctx context.Context, tx pgx.Tx, ws uuid.UUID, lock bool) (onboardingRow, bool, error) {
	q := `SELECT step, skipped, upstream_session_id, scan_state, scan_error, scan_job_id, profile_draft, completed_at, checklist_completed_at
		FROM fos_onboarding WHERE workspace_id = $1`
	if lock {
		q += ` FOR UPDATE`
	}
	var r onboardingRow
	err := tx.QueryRow(ctx, q, ws).Scan(&r.Step, &r.Skipped, &r.UpstreamSessionID, &r.ScanState, &r.ScanError, &r.ScanJobID, &r.ProfileDraft, &r.CompletedAt, &r.ChecklistCompletedAt)
	if isNoRows(err) {
		return onboardingRow{Step: "workspace", Skipped: []string{}, ScanState: ScanIdle}, false, nil
	}
	return r, err == nil, err
}

func ensureOnboarding(ctx context.Context, tx pgx.Tx, ws uuid.UUID, by string) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_onboarding (workspace_id, started_by) VALUES ($1, $2) ON CONFLICT (workspace_id) DO NOTHING`, ws, by)
	return err
}

func setOnboardingStep(ctx context.Context, tx pgx.Tx, ws uuid.UUID, step string, skipped []string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_onboarding SET step = $2, skipped = $3 WHERE workspace_id = $1`, ws, step, skipped)
	return err
}

func setScan(ctx context.Context, tx pgx.Tx, ws uuid.UUID, state string, scanErr *string, job *uuid.UUID, session *uuid.UUID, draft []byte) error {
	_, err := tx.Exec(ctx, `
		UPDATE fos_onboarding SET scan_state = $2, scan_error = $3,
			scan_job_id = coalesce($4, scan_job_id), upstream_session_id = coalesce($5, upstream_session_id),
			profile_draft = CASE WHEN $6::jsonb IS NULL THEN profile_draft ELSE $6::jsonb END
		WHERE workspace_id = $1`, ws, state, scanErr, job, session, nullJSON(draft))
	return err
}

func completeOnboarding(ctx context.Context, tx pgx.Tx, ws uuid.UUID, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_onboarding SET step = 'done', completed_at = coalesce(completed_at, $2) WHERE workspace_id = $1`, ws, at)
	return err
}

func upstreamOnboardingComplete(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT fos_my_onboarding_complete()`)
	return err
}

func setChecklistCompleted(ctx context.Context, tx pgx.Tx, ws uuid.UUID, at time.Time, by string) (bool, error) {
	if _, err := tx.Exec(ctx, `INSERT INTO fos_onboarding (workspace_id, started_by) VALUES ($1, $2) ON CONFLICT (workspace_id) DO NOTHING`, ws, by); err != nil {
		return false, err
	}
	tag, err := tx.Exec(ctx, `UPDATE fos_onboarding SET checklist_completed_at = $2 WHERE workspace_id = $1 AND checklist_completed_at IS NULL`, ws, at)
	return tag.RowsAffected() == 1, err
}

type scanAggregates struct {
	Emails                       int64
	SenderDomains, Tools, Topics map[string]float64
	Categories                   map[string]float64
	FirstAt, LastAt              *time.Time
}

func myScanAggregates(ctx context.Context, tx pgx.Tx, session uuid.UUID) (scanAggregates, error) {
	var a scanAggregates
	var d, t, tp, c []byte
	err := tx.QueryRow(ctx, `SELECT emails, sender_domains, tools, topics, categories, first_at, last_at FROM fos_my_scan_aggregates($1)`, session).
		Scan(&a.Emails, &d, &t, &tp, &c, &a.FirstAt, &a.LastAt)
	if err != nil {
		return a, err
	}
	for _, x := range []struct {
		b []byte
		m *map[string]float64
	}{{d, &a.SenderDomains}, {t, &a.Tools}, {tp, &a.Topics}, {c, &a.Categories}} {
		*x.m = map[string]float64{}
		if len(x.b) > 0 {
			if err := json.Unmarshal(x.b, x.m); err != nil {
				return a, err
			}
		}
	}
	return a, nil
}

// startUpstreamOnboardingSession opens an upstream onboarding_sessions row
// for the scoped user in the scoped workspace (the Gmail scan writes its
// metadata against it).
func startUpstreamOnboardingSession(ctx context.Context, tx pgx.Tx) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT fos_my_onboarding_session_start()`).Scan(&id)
	return id, err
}

// ---- bring-up ----

type markRow struct {
	By string
	At time.Time
}

func setupMarks(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (map[string]markRow, error) {
	rows, err := tx.Query(ctx, `SELECT step_id, marked_by, marked_at FROM fos_setup_checks WHERE workspace_id = $1`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]markRow{}
	for rows.Next() {
		var id string
		var m markRow
		if err := rows.Scan(&id, &m.By, &m.At); err != nil {
			return nil, err
		}
		out[id] = m
	}
	return out, rows.Err()
}

func putMark(ctx context.Context, tx pgx.Tx, ws uuid.UUID, step, by string) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_setup_checks (workspace_id, step_id, marked_by) VALUES ($1, $2, $3)
		ON CONFLICT (workspace_id, step_id) DO NOTHING`, ws, step, by)
	return err
}

func dropMark(ctx context.Context, tx pgx.Tx, ws uuid.UUID, step string) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_setup_checks WHERE workspace_id = $1 AND step_id = $2`, ws, step)
	return err
}

func serviceLinkState(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (string, error) {
	var s string
	err := tx.QueryRow(ctx, `SELECT state FROM fos_service_links WHERE workspace_id = $1`, ws).Scan(&s)
	if isNoRows(err) {
		return "", nil
	}
	return s, err
}

func activeMemberCount(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `
		SELECT count(DISTINCT u) FROM (
			SELECT user_id AS u FROM workspace_members WHERE workspace_id = $1 AND coalesce(status, 'active') = 'active'
			UNION SELECT owner_id FROM workspaces WHERE id = $1) x`, ws).Scan(&n)
	return n, err
}

func departmentCount(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_departments WHERE workspace_id = $1`, ws).Scan(&n)
	return n, err
}

// latestActivityID is the newest activity row on topics that can change an
// auto step; the setup cache is fresh only while it hasn't moved.
func latestActivityID(ctx context.Context, tx pgx.Tx, ws uuid.UUID, topics []string) (int64, error) {
	var id *int64
	err := tx.QueryRow(ctx, `SELECT max(id) FROM fos_activity WHERE workspace_id = $1 AND topic = ANY($2)`, ws, topics).Scan(&id)
	if id == nil {
		return 0, err
	}
	return *id, err
}

// ---- danger zone ----

func heldReservations(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'held'`, ws).Scan(&n)
	return n, err
}

var tableName = regexp.MustCompile(`^fos_[a-z0-9_]{1,60}$`)

// countRows counts a fos_* table's rows in the workspace, or reports that the
// table doesn't exist (its module isn't built).
func countRows(ctx context.Context, tx pgx.Tx, ws uuid.UUID, table string) (int, bool, error) {
	if !tableName.MatchString(table) {
		return 0, false, fmt.Errorf("settings: bad table name %q", table)
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT to_regclass('public.' || $1) IS NOT NULL`, table).Scan(&exists); err != nil || !exists {
		return 0, false, err
	}
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE workspace_id = $1`, ws).Scan(&n)
	return n, true, err
}

func deleteWorkspaceRow(ctx context.Context, tx pgx.Tx) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT fos_ws_delete()`).Scan(&n)
	return n, err
}
