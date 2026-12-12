package studio

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const styleSelect = `SELECT st.id, st.slug, st.name, st.name_set_by, st.purpose, st.description, st.format, st.aspect, st.skills, st.notes, st.graded,
	st.inspiration, st.status, st.version, st.gate_report, st.demo_edit_id, st.poster_key, st.loop_key, st.picker_key, st.thumb_key, st.position,
	st.test_footage, st.train_worker_id, st.approved_at, st.approved_by, st.created_at, st.updated_at,
	st.family, st.variant, st.skill_branch, st.promoted_at, st.promote_note, st.archived_at,
	CASE WHEN st.forked_from IS NULL THEN NULL ELSE st.forked_from || jsonb_build_object('name',
		(SELECT p.name FROM fos_studio_styles p WHERE p.id::text = st.forked_from->>'style_id')) END AS forked_from,
	EXISTS (SELECT 1 FROM fos_import_items ii WHERE ii.target_table = 'fos_studio_styles' AND ii.target_id = st.id::text) AS imported
	FROM fos_studio_styles st`

func getStyle(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Style, error) {
	return one[Style](ctx, tx, styleSelect+` WHERE st.id = $1`, id)
}

func lockStyle(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Style, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_styles WHERE id = $1 FOR UPDATE`, id); err != nil {
		return Style{}, err
	}
	return getStyle(ctx, tx, id)
}

type newStyle struct {
	Slug, Name, NameSetBy, Format, Status, Notes, Description string
	Purpose, TestFootage                                      *string
	Skills                                                    []SkillPin
	Graded                                                    *bool
	Inspiration                                               []string
	TrainWorker                                               *uuid.UUID
	By                                                        *string
}

func insertStyle(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newStyle) (uuid.UUID, error) {
	aspect := "16:9"
	if n.Format == "short-form" {
		aspect = "9:16"
	}
	if n.Skills == nil {
		n.Skills = []SkillPin{}
	}
	if n.Inspiration == nil {
		n.Inspiration = []string{}
	}
	if n.NameSetBy == "" {
		n.NameSetBy = "user"
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_styles (workspace_id, slug, name, name_set_by, purpose, description, format, aspect,
		skills, notes, graded, inspiration, status, test_footage, train_worker_id, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
		ws, n.Slug, n.Name, n.NameSetBy, n.Purpose, n.Description, n.Format, aspect, jsonOf(n.Skills), n.Notes, n.Graded, n.Inspiration,
		n.Status, n.TestFootage, n.TrainWorker, n.By).Scan(&id)
	return id, mapPgErr(err)
}

func patchStyleRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p StyleInput) error {
	var skills []byte
	if p.Skills != nil {
		skills = jsonOf(p.Skills)
	}
	_, err := exec(ctx, tx, `UPDATE fos_studio_styles SET name = coalesce($2, name), format = coalesce($3, format),
		aspect = CASE WHEN $3::text IS NULL THEN aspect WHEN $3 = 'short-form' THEN '9:16' ELSE '16:9' END,
		skills = coalesce($4, skills), notes = coalesce($5, notes), graded = coalesce($6, graded),
		inspiration = coalesce($7, inspiration), position = coalesce($8, position), description = coalesce($9, description) WHERE id = $1`,
		id, p.Name, p.Format, skills, p.Notes, p.Graded, nilIfEmpty(p.Inspiration), p.Position, p.Description)
	return err
}

func setStyleStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET status = $2 WHERE id = $1`, id, status)
	return err
}

func styleVersions(ctx context.Context, tx pgx.Tx, id uuid.UUID) ([]StyleVersion, error) {
	return all[StyleVersion](ctx, tx, `SELECT sv.number, sv.demo_edit_id, sv.gate_report, sv.rejected, sv.reject_lines, sv.created_at,
		sv.poster_key, sv.loop_key, sv.picker_key, sv.skill_version, sv.rejected_at, sv.approved_at,
		(SELECT v.video_key FROM fos_studio_versions v WHERE v.edit_id = sv.demo_edit_id AND v.number = sv.number) AS demo_key
		FROM fos_studio_style_versions sv WHERE sv.style_id = $1 ORDER BY sv.number`, id)
}

func styleSources(ctx context.Context, tx pgx.Tx, id uuid.UUID) ([]StyleSource, error) {
	return all[StyleSource](ctx, tx, styleSourceSelect+` WHERE style_id = $1 ORDER BY created_at`, id)
}

const styleSourceSelect = `SELECT id, style_id, kind, url, edit_id, upload_id, state, duration_s::float8 AS duration_s, error, created_at,
	in_s::float8 AS in_s, out_s::float8 AS out_s, sha256, version_added, analysis, storage_key FROM fos_studio_style_sources`

func insertStyleSource(ctx context.Context, tx pgx.Tx, ws, style uuid.UUID, in SourceInput, dur *float64) error {
	state := "waiting"
	if in.Kind == "edit" {
		state = "fetched"
	}
	var key *string
	if in.Kind == "upload" {
		state = "uploading"
		// An upload that finished before the style was made is ready now.
		if in.UploadID != nil {
			if u, err := getUpload(ctx, tx, *in.UploadID); err == nil && u.State == "complete" {
				state, key = "fetched", &u.Key
			}
		}
	}
	var url *string
	if in.URL != "" {
		url = &in.URL
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, url, edit_id, upload_id, state, duration_s, storage_key)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, ws, style, in.Kind, url, in.EditID, in.UploadID, state, dur, key)
	return mapPgErr(err)
}

// ---- rules ----

const ruleSelect = `SELECT r.id, r.scope, r.style_id, r.edit_id, r.skill_slug, r.category, r.kind, r.hard, r.why, r.body, r.source, r.status, r.seen_count,
	r.evidence, r.created_by, r.created_at, r.updated_at, r."check", r.fired_count, r.suggested,
	CASE WHEN r.origin IS NULL THEN NULL ELSE r.origin || jsonb_build_object('name',
		(SELECT st.name FROM fos_studio_styles st WHERE st.id::text = r.origin->>'style_id')) END AS origin
	FROM fos_studio_rules r`

func getRule(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Rule, error) {
	return one[Rule](ctx, tx, ruleSelect+` WHERE r.id = $1`, id)
}

type newRule struct {
	Scope, Category, Kind, Body, Source, Status string
	StyleID, EditID                             *uuid.UUID
	SkillSlug, Why                              *string
	Hard                                        bool
	Evidence                                    []uuid.UUID
	By                                          string
	Check                                       json.RawMessage
	Origin                                      *RuleOrigin
}

func insertRule(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newRule) (uuid.UUID, error) {
	if n.Category == "" {
		n.Category = "other"
	}
	if n.Kind == "" {
		n.Kind = "prose"
	}
	if n.Status == "" {
		n.Status = "active"
	}
	if n.Evidence == nil {
		n.Evidence = []uuid.UUID{}
	}
	var id uuid.UUID
	var check, origin []byte
	if len(n.Check) > 0 && string(n.Check) != "null" {
		check = n.Check
	}
	if n.Origin != nil {
		origin = jsonOf(n.Origin)
	}
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_rules (workspace_id, scope, style_id, edit_id, skill_slug, category, kind, hard, why,
		body, source, status, evidence, seen_count, created_by, "check", origin) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, nullif($15, ''), $16, $17)
		RETURNING id`, ws, n.Scope, n.StyleID, n.EditID, n.SkillSlug, n.Category, n.Kind, n.Hard, n.Why, n.Body, n.Source, n.Status,
		jsonOf(n.Evidence), len(n.Evidence), n.By, check, origin).Scan(&id)
	if err != nil {
		return id, mapPgErr(err)
	}
	return id, ruleEventDiff(ctx, tx, ws, id, "created", n.By, nil, map[string]any{"body": n.Body, "scope": n.Scope, "kind": n.Kind, "category": n.Category, "status": n.Status})
}

func ruleEvent(ctx context.Context, tx pgx.Tx, ws, rule uuid.UUID, action, actor string) error {
	return ruleEventDiff(ctx, tx, ws, rule, action, actor, nil, nil)
}

// ruleEventDiff appends a rule event with what changed (W09-38): before and after.
func ruleEventDiff(ctx context.Context, tx pgx.Tx, ws, rule uuid.UUID, action, actor string, before, after map[string]any) error {
	var b, a []byte
	if before != nil {
		b = jsonOf(before)
	}
	if after != nil {
		a = jsonOf(after)
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_rule_events (workspace_id, rule_id, action, actor, before, after) VALUES ($1, $2, $3, nullif($4, ''), $5, $6)`,
		ws, rule, action, actor, b, a)
	return err
}

// ruleHistory is each rule's events, newest first.
func ruleHistory(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID][]RuleEvent, error) {
	type row struct {
		RuleEvent
		RuleID uuid.UUID `json:"rule_id"`
	}
	rows, err := all[row](ctx, tx, `SELECT rule_id, action, actor, at, before, after FROM fos_studio_rule_events WHERE rule_id = ANY($1) ORDER BY at DESC, id DESC`, ids)
	out := map[uuid.UUID][]RuleEvent{}
	for _, r := range rows {
		out[r.RuleID] = append(out[r.RuleID], r.RuleEvent)
	}
	return out, err
}

func patchRuleRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p RuleInput) error {
	var check []byte
	if len(p.Check) > 0 && string(p.Check) != "null" {
		check = p.Check
	}
	_, err := exec(ctx, tx, `UPDATE fos_studio_rules SET category = coalesce($2, category), kind = coalesce($3, kind),
		hard = coalesce($4, hard), why = coalesce($5, why), body = coalesce($6, body), "check" = coalesce($7, "check") WHERE id = $1`,
		id, p.Category, p.Kind, p.Hard, p.Why, p.Body, check)
	return err
}

func setRuleStatusRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_rules SET status = $2 WHERE id = $1`, id, status)
	return err
}

// ---- assets ----

const assetSelect = `SELECT a.id, a.kind, a.name, a.tags, a.storage_key, a.size_bytes, a.mime, a.banned, a.banned_at, a.ban_reason, a.used_count, a.last_used_at,
	a.created_at, a.license, a.source, a.source_url, a.md5, a.duration_s::float8 AS duration_s, a.width, a.height, a.alpha, a.blend, a.preview_key,
	a.ban_rule_id, a.state, coalesce((SELECT array_agg(u.edit_id ORDER BY u.used_at DESC) FROM fos_studio_asset_uses u WHERE u.asset_id = a.id), '{}') AS used_in,
	(split_part(a.storage_key, '/', 2) = 'drive') AS linked
	FROM fos_studio_assets a`

func getAsset(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Asset, error) {
	return one[Asset](ctx, tx, assetSelect+` WHERE a.id = $1`, id)
}

func insertAsset(ctx context.Context, tx pgx.Tx, ws uuid.UUID, kind, name string, tags []string, key string, size int64, mime, by string) (uuid.UUID, error) {
	if tags == nil {
		tags = []string{}
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `INSERT INTO fos_studio_assets (workspace_id, kind, name, tags, storage_key, size_bytes, mime, created_by, source)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'drop') RETURNING id`, ws, kind, name, tags, key, size, mime, by).Scan(&id)
	return id, mapPgErr(err)
}

func patchAssetRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, p AssetPatch) error {
	_, err := exec(ctx, tx, `UPDATE fos_studio_assets SET kind = coalesce($2, kind), name = coalesce($3, name), tags = coalesce($4, tags) WHERE id = $1`,
		id, p.Kind, p.Name, nilIfEmpty(p.Tags))
	return err
}

func banAssets(ctx context.Context, tx pgx.Tx, where string, reason *string, now time.Time, args ...any) (int64, error) {
	a := append([]any{reason, now}, args...)
	return exec(ctx, tx, `UPDATE fos_studio_assets SET banned = true, banned_at = $2, ban_reason = $1 WHERE `+where, a...)
}

// ---- skills ----

func listSkills(ctx context.Context, tx pgx.Tx) ([]Skill, error) {
	return all[Skill](ctx, tx, `SELECT k.slug, k.name, k.description, k.version, k.removed_at, k.synced_at, k.origin,
		(SELECT count(*) FROM fos_studio_styles st WHERE st.status IN ('ready', 'review') AND st.skills @> jsonb_build_array(jsonb_build_object('slug', k.slug))) AS used_by
		FROM fos_studio_skills k WHERE k.removed_at IS NULL ORDER BY k.slug`)
}

func getSkill(ctx context.Context, tx pgx.Tx, slug string) (Skill, error) {
	return one[Skill](ctx, tx, `SELECT k.slug, k.name, k.description, k.version, k.body, k.removed_at, k.synced_at, k.origin,
		(SELECT count(*) FROM fos_studio_styles st WHERE st.status IN ('ready', 'review') AND st.skills @> jsonb_build_array(jsonb_build_object('slug', k.slug))) AS used_by,
		coalesce((SELECT jsonb_agg(jsonb_build_object('version', v.version, 'first_seen_at', v.first_seen_at) ORDER BY v.first_seen_at)
			FROM fos_studio_skill_versions v WHERE v.slug = k.slug), '[]'::jsonb) AS versions
		FROM fos_studio_skills k WHERE k.slug = $1`, slug)
}
