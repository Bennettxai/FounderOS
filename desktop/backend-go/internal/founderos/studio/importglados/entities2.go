package importglados

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// ---- rules and rule events (research 02 §3.6) ----

var ruleActions = map[string]string{"create": "created", "created": "created", "insert": "created", "ban": "created", "promote": "promoted", "promoted": "promoted",
	"dismiss": "dismissed", "dismissed": "dismissed", "retire": "retired", "retired": "retired", "edit": "edited", "edited": "edited", "update": "edited",
	"suggest": "edited", "evidence": "edited", "import": "edited"}

func (im *Importer) rulesStep() error {
	rows, err := im.table("glassjaw_rules", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("rules", gid)
		n, _ := r.int("id")
		id := ID(im.ws, "rules", gid)
		body := c.between("text", strings.TrimSpace(r.str("text")), 1, 500)
		why := r.nz("why")
		if why != nil {
			c.max("why", *why, 300)
		}
		scope := c.oneOf("scope", r.str("scope"), []string{"edit", "style", "universal"}, "")
		var skill *string
		if sk := r.nz("skill"); sk != nil {
			// W09 §7.3 (Q-W09-4): a rule with a skill is skill-scoped; every such row is listed.
			scope, skill = "skill", sk
			c.note("has skill %q, so it imports scoped to that skill", *sk)
		}
		var styleID, editID *uuid.UUID
		switch scope {
		case "style":
			sid, ok := im.styles[r.str("style_id")]
			if !ok {
				c.drop("style "+r.str("style_id"), "the style isn't imported")
				c.skip("style_not_imported")
				continue
			}
			styleID = &sid
		case "edit":
			eid, ok := im.edits[r.str("edit_id")]
			if !ok {
				c.drop("edit "+r.str("edit_id"), "edit-scoped rules need their edit (--with edits)")
				c.skip("edit_not_imported")
				continue
			}
			editID = &eid
		}
		category := c.oneOf("category", r.str("category"), categories, "other")
		kind := c.oneOf("kind", r.str("kind"), []string{"prose", "check"}, "prose")
		check := r.json("check_json")
		if kind == "check" && check == nil {
			c.note("a check rule without its check (imported; FounderOS needs one before it runs)")
		}
		status := c.oneOf("status", r.str("status"), []string{"active", "suggested", "dismissed", "retired"}, "")
		source := c.oneOf("source", r.str("source"), []string{"note", "import", "ban", "manual", "reject", "chat"}, "import")
		hard := r.bool("hard")
		fired, _ := r.int("fired")
		var evidence []uuid.UUID
		var ev []int64
		if raw := r.json("evidence"); raw != nil {
			_ = json.Unmarshal(raw, &ev)
		}
		for _, x := range ev {
			if im.o.WithEdits() {
				evidence = append(evidence, ID(im.ws, "notes", fmt.Sprint(x)))
			}
		}
		if len(ev) > 0 && !im.o.WithEdits() {
			c.drop(fmt.Sprintf("%d evidence notes", len(ev)), "notes import with --with edits")
		}
		if evidence == nil {
			evidence = []uuid.UUID{}
		}
		var suggested, origin any
		if ss := r.str("suggested_scope"); ss != "" || r.str("suggested_style_id") != "" || r["dismissed_edits"] != nil {
			m := map[string]any{"scope": nz(ss)}
			if sid := r.str("suggested_style_id"); sid != "" {
				m["style_id"] = ID(im.ws, "styles", sid)
			}
			if d, ok := r.int("dismissed_edits"); ok {
				m["dismissed_edits"] = d
			}
			suggested = m
		}
		if os := r.str("origin_style_id"); os != "" {
			m := map[string]any{"style_id": ID(im.ws, "styles", os), "version": nil}
			if v, ok := r.int("origin_version"); ok {
				m["version"] = v
			}
			origin = m
		}
		if !c.ok {
			c.skip("invalid")
			continue
		}
		created, updated := r.tm("created_at", time.Now().UTC()), r.tm("updated_at", time.Now().UTC())
		meta := map[string]any{"glados_id": n, "created_by": r.str("created_by")}
		ws = append(ws, write{entity: "rules", sourceID: gid, table: "fos_studio_rules", targetID: id.String(), sourceSHA: rowSHA(r, nil, evidence), meta: meta,
			sel: `SELECT scope, style_id, edit_id, skill_slug, category, kind, hard, why, body, source, status, evidence, "check", fired_count, suggested, origin
				FROM fos_studio_rules WHERE id = $1::uuid`,
			after: func() { im.rules[n] = id },
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_rules (id, workspace_id, scope, style_id, edit_id, skill_slug, category, kind, hard, why, body, source,
					status, seen_count, evidence, "check", fired_count, suggested, origin, created_by, created_at, updated_at)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, false), $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
					ON CONFLICT (id) DO UPDATE SET scope = EXCLUDED.scope, style_id = EXCLUDED.style_id, edit_id = EXCLUDED.edit_id, skill_slug = EXCLUDED.skill_slug,
					category = EXCLUDED.category, kind = EXCLUDED.kind, hard = EXCLUDED.hard, why = EXCLUDED.why, body = EXCLUDED.body, source = EXCLUDED.source,
					status = EXCLUDED.status, evidence = EXCLUDED.evidence, "check" = EXCLUDED."check", fired_count = EXCLUDED.fired_count,
					suggested = EXCLUDED.suggested, origin = EXCLUDED.origin`,
					id, im.ws, scope, styleID, editID, skill, category, kind, hard, why, body, source, status, len(evidence), mustJSON(evidence), nilRaw(check),
					fired, nilAny(suggested), nilAny(origin), im.o.As, created, updated)
				return err
			}})
	}
	if err := im.commit("rules", ws); err != nil {
		return err
	}
	return im.ruleEvents()
}

func nz(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// ruleEvents: append-only with a bigserial id, so re-runs skip through the
// import map (W09 §7.2).
func (im *Importer) ruleEvents() error {
	rows, err := im.table("glassjaw_rule_events", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("rule_events", gid)
		rn, _ := r.int("rule_id")
		rid, ok := im.rules[rn]
		if !ok {
			c.skip("rule_not_imported")
			continue
		}
		action := ruleActions[r.str("action")]
		if action == "" {
			action = c.oneOf("action", r.str("action"), []string{"created", "promoted", "dismissed", "retired", "edited"}, "edited")
		}
		at := r.tm("at", time.Now().UTC())
		before, after := r.json("before_json"), r.json("after_json")
		ws = append(ws, write{entity: "rule_events", sourceID: gid, table: "fos_studio_rule_events", targetID: gid, appendOnly: true, sourceSHA: rowSHA(r, nil),
			meta: map[string]any{"actor": r.str("actor"), "action": r.str("action")},
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_rule_events (workspace_id, rule_id, action, actor, at, before, after) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
					im.ws, rid, action, im.o.As, at, nilRaw(before), nilRaw(after))
				return err
			}})
	}
	return im.commit("rule_events", ws)
}

// ---- assets (research 02 §3.5) ----

var assetFolders = map[string]string{"music": "Music", "sfx": "SFX", "overlay": "Overlays", "logo": "Logos", "font": "Fonts", "image": "Images", "broll": "B-roll", "other": "Other"}

func (im *Importer) assetsStep() error {
	rows, err := im.table("glassjaw_assets", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("assets", gid)
		id := ID(im.ws, "assets", gid)
		name := c.between("name", r.str("name"), 1, 120)
		kind := c.oneOf("kind", r.str("kind"), assetKinds, "")
		tags := r.strings("tags")
		if len(tags) > 20 {
			c.ent.Limits = append(c.ent.Limits, Limit{Row: gid, Field: "tags", Length: len(tags), Limit: 20})
			c.rep.block("assets %s: %d tags, over 20", gid, len(tags))
			c.ok = false
		}
		if tags == nil {
			tags = []string{}
		}
		status := r.str("status")
		state, banned := "active", false
		switch status {
		case "active":
		case "banned":
			banned = true
		case "processing", "failed":
			state = status
		default:
			state = c.oneOf("status", status, []string{"processing", "active", "banned", "failed"}, "active")
		}
		license := r.nz("license")
		if license != nil {
			c.max("license", *license, 300)
		}
		src := r.nz("source")
		if src != nil {
			if v := c.oneOf("source", *src, []string{"drop", "note", "import"}, "-"); v == "-" {
				src = nil
			}
		}
		srcURL := r.nz("source_url")
		if srcURL != nil {
			c.max("source_url", *srcURL, 500)
		}
		md5 := r.nz("md5")
		if md5 != nil && !hex32.MatchString(strings.ToLower(*md5)) {
			c.drop("md5", "not 32 hex")
			md5 = nil
		}
		blend := r.nz("blend")
		if blend != nil {
			c.max("blend", *blend, 40)
		}
		reason := r.nz("reason")
		if reason != nil && banned {
			c.max("reason", *reason, 300)
		}
		mc := im.media(c)
		file, ok := mc.plan("drive_path", r.str("drive_path"), true, func(f found) string { return studio.AssetKey(im.ws, id, path.Base(f.Rel)) })
		if !ok {
			if im.o.Media == "none" {
				c.skip("skipped_no_media")
			} else {
				c.skip("missing_file")
			}
			continue
		}
		var conv []string
		if folder := assetFolders[kind]; folder != "" {
			for _, e := range []string{".png", ".mp4", ".jpg"} {
				conv = append(conv, "08 Assets/"+folder+"/_previews/"+gid+e)
			}
		}
		preview, _ := mc.plan("preview", r.str("preview"), false, func(f found) string { return studio.AssetPreviewKey(im.ws, id, ext(f.Rel, ".png")) },
			convIf(r.str("preview") == "", conv)...)
		size := file.Src.Size
		if gs, ok := r.int("size"); ok && file.Src.Rel != "" && gs != size {
			c.note("size %d in GladOS, %d on disk; the disk wins", gs, size)
		} else if !ok || file.Src.Rel == "" {
			size, _ = r.int("size")
		}
		var banRule *uuid.UUID
		if br, ok := r.int("ban_rule_id"); ok {
			if rid, ok := im.rules[br]; ok {
				banRule = &rid
			} else {
				c.drop("ban rule", "its rule isn't imported")
			}
		}
		if !c.ok {
			c.skip("invalid")
			continue
		}
		used := r.strings("used_in")
		created, updated := r.tm("created_at", time.Now().UTC()), r.tm("updated_at", time.Now().UTC())
		var bannedAt *time.Time
		var banReason *string
		if banned {
			bannedAt, banReason = &updated, reason
		}
		mime := storage.ContentTypeFor(file.Src.Rel)
		if file.Src.Rel == "" {
			mime = storage.ContentTypeFor(r.str("drive_path"))
		}
		width, height := r.nint("width"), r.nint("height")
		media := []mediaPlan{file, preview}
		ws = append(ws, write{entity: "assets", sourceID: gid, table: "fos_studio_assets", targetID: id.String(), sourceSHA: rowSHA(r, media), media: media,
			meta: map[string]any{"glados_id": gid, "used_in": used},
			sel: `SELECT kind, name, tags, storage_key, size_bytes, mime, banned, banned_at, ban_reason, used_count, license, source, source_url, md5, duration_s,
				width, height, alpha, blend, preview_key, ban_rule_id, state FROM fos_studio_assets WHERE id = $1::uuid`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_assets (id, workspace_id, kind, name, tags, storage_key, size_bytes, mime, banned, banned_at, ban_reason,
					used_count, license, source, source_url, md5, duration_s, width, height, alpha, blend, preview_key, ban_rule_id, state, created_by, created_at, updated_at)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
					ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, tags = EXCLUDED.tags, storage_key = EXCLUDED.storage_key,
					size_bytes = EXCLUDED.size_bytes, mime = EXCLUDED.mime, banned = EXCLUDED.banned, banned_at = EXCLUDED.banned_at, ban_reason = EXCLUDED.ban_reason,
					used_count = EXCLUDED.used_count, license = EXCLUDED.license, source = EXCLUDED.source, source_url = EXCLUDED.source_url, md5 = EXCLUDED.md5,
					duration_s = EXCLUDED.duration_s, width = EXCLUDED.width, height = EXCLUDED.height, alpha = EXCLUDED.alpha, blend = EXCLUDED.blend,
					preview_key = EXCLUDED.preview_key, ban_rule_id = EXCLUDED.ban_rule_id, state = EXCLUDED.state`,
					id, im.ws, kind, name, tags, file.Key, size, mime, banned, bannedAt, banReason, len(used), license, src, srcURL, lowerPtr(md5),
					r.nfloat("duration_s"), posInt(width), posInt(height), r.bool("alpha"), blend, keyOf(preview), banRule, state, im.o.As, created, updated)
				return err
			}})
	}
	return im.commit("assets", ws)
}

func posInt(p *int64) *int64 {
	if p == nil || *p <= 0 {
		return nil
	}
	return p
}

// assetUses writes fos_studio_asset_uses for the edits this or an earlier
// run imported; other uses stay in the import map.
func (im *Importer) assetUses() error {
	rows, err := im.table("glassjaw_assets", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		aid := ID(im.ws, "assets", gid)
		for _, e := range r.strings("used_in") {
			eid, ok := im.edits[e]
			c := im.row("asset_uses", gid+"@"+e)
			if !ok {
				c.ent.Skipped["edit_not_imported"]++
				continue
			}
			sid := gid + "@" + e
			at := r.tm("updated_at", time.Now().UTC())
			ws = append(ws, write{entity: "asset_uses", sourceID: sid, table: "fos_studio_asset_uses", targetID: aid.String() + "@" + eid.String(), sourceSHA: rowSHA(Row{"a": gid, "e": e}, nil),
				sel: `SELECT asset_id, edit_id FROM fos_studio_asset_uses WHERE asset_id::text || '@' || edit_id::text = $1`,
				exec: func(ctx context.Context, tx pgx.Tx) error {
					_, err := tx.Exec(ctx, `INSERT INTO fos_studio_asset_uses (workspace_id, asset_id, edit_id, used_at)
						SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM fos_studio_assets WHERE id = $2) AND EXISTS (SELECT 1 FROM fos_studio_edits WHERE id = $3)
						ON CONFLICT DO NOTHING`, im.ws, aid, eid, at)
					return err
				}})
		}
	}
	return im.commit("asset_uses", ws)
}

// ---- ideas, angle runs, calendar entries (research 02 §3.8, W09-52) ----

var ideaTypes = []string{"main", "trial", "prompt_pack", "ad", "other"}

func (im *Importer) ideasStep() error {
	rows, err := im.table("cc_ideas", "id")
	if err != nil {
		return err
	}
	if shoots, _, _ := im.src.Table(im.ctx, "cc_idea_shoots", "idea_id"); len(shoots) > 0 {
		e := im.rep.entity("ideas")
		e.Dropped = append(e.Dropped, Dropped{Row: "*", What: fmt.Sprintf("%d idea shoot links", len(shoots)), Reason: "shoots need the Footage import, which is out of scope"})
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		n, _ := r.int("id")
		c := im.row("ideas", gid)
		id := ID(im.ws, "ideas", gid)
		title := c.between("title", strings.TrimSpace(r.str("title")), 1, 200)
		hook, body, notes := c.max("hook", r.str("hook"), 500), c.max("body", r.str("body"), 8000), c.max("notes", r.str("notes"), 4000)
		format, cta, tam := c.max("format", r.str("format"), 80), c.max("cta", r.str("cta"), 120), c.max("tam", r.str("tam"), 500)
		pillar := r.nz("pillar")
		if pillar != nil {
			c.max("pillar", *pillar, 80)
		}
		typ := r.str("type")
		if typ == "" {
			typ = "main"
		}
		typ = c.oneOf("type", typ, ideaTypes, "other")
		var length *int64
		if l, ok := r.int("length_s"); ok {
			if l >= 1 && l <= 7200 {
				length = &l
			} else {
				c.drop(fmt.Sprintf("length_s %d", l), "outside 1 to 7,200")
			}
		}
		plats := []string{}
		for _, p := range r.strings("platforms") {
			if has(platforms, p) {
				plats = append(plats, p)
			} else {
				c.drop("platform "+p, "not one of FounderOS's six")
			}
		}
		footage := c.max("footage_url", r.str("footage_url"), 500)
		var day *string
		if d := r.nz("day"); d != nil && len(*d) >= 10 {
			v := (*d)[:10]
			day = &v
		}
		if r.str("shoot_id") != "" {
			c.drop("shoot "+r.str("shoot_id"), "shoots need the Footage import")
		}
		archivedAt := r.time("archived_at")
		if !c.ok {
			c.skip("invalid")
			continue
		}
		created, updated := r.tm("created_at", time.Now().UTC()), r.tm("updated_at", time.Now().UTC())
		from := map[string]any{"kind": "glados_idea", "id": gid}
		ws = append(ws, write{entity: "ideas", sourceID: gid, table: "fos_studio_ideas", targetID: id.String(), sourceSHA: rowSHA(r, nil), meta: map[string]any{"glados_id": n, "piece_id": r.str("piece_id")},
			sel:   `SELECT title, day, pillar, hook, body, format, cta, tam, type, length_s, platforms, notes, footage_url, archived, archived_at FROM fos_studio_ideas WHERE id = $1::uuid`,
			after: func() { im.ideas[n] = id },
			exec: func(ctx context.Context, tx pgx.Tx) error {
				// Fingerprint collisions with ideas made in FounderOS are reported, never merged.
				var dup *string
				if err := tx.QueryRow(ctx, `SELECT i.title FROM fos_studio_ideas i WHERE i.fingerprint = fos_studio_idea_fingerprint($1, $2) AND NOT i.archived
					AND i.merged_into IS NULL AND i.id <> $3 AND i.source <> 'import' LIMIT 1`, title, hook, id).Scan(&dup); err == nil && dup != nil {
					im.rep.mu.Lock()
					c.ent.Notes = append(c.ent.Notes, fmt.Sprintf("%s: the same idea as FounderOS's %q (reported, not merged)", gid, *dup))
					im.rep.mu.Unlock()
				}
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_ideas (id, workspace_id, title, day, pillar, hook, body, format, cta, tam, type, length_s, platforms, notes,
					footage_url, archived, archived_at, source, captured_from, created_by, created_at, updated_at)
					VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'import', $18, $19, $20, $21)
					ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, day = EXCLUDED.day, pillar = EXCLUDED.pillar, hook = EXCLUDED.hook, body = EXCLUDED.body,
					format = EXCLUDED.format, cta = EXCLUDED.cta, tam = EXCLUDED.tam, type = EXCLUDED.type, length_s = EXCLUDED.length_s, platforms = EXCLUDED.platforms,
					notes = EXCLUDED.notes, footage_url = EXCLUDED.footage_url, archived = EXCLUDED.archived, archived_at = EXCLUDED.archived_at`,
					id, im.ws, title, day, pillar, hook, body, format, cta, tam, typ, length, plats, notes, footage, archivedAt != nil, archivedAt,
					mustJSON(from), im.o.As, created, updated)
				return err
			}})
	}
	if err := im.commit("ideas", ws); err != nil {
		return err
	}
	if err := im.angleRuns(); err != nil {
		return err
	}
	return im.entries()
}

var angleStatuses = []string{"queued", "researching", "writing", "ready", "picked", "failed"}

func (im *Importer) angleRuns() error {
	rows, err := im.table("cc_angle_runs", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("angle_runs", gid)
		in, _ := r.int("idea_id")
		iid, ok := im.ideas[in]
		if !ok {
			c.skip("idea_not_imported")
			continue
		}
		id := ID(im.ws, "angle_runs", gid)
		status := c.oneOf("status", r.str("status"), angleStatuses, "failed")
		type angle struct {
			Title     string          `json:"title"`
			Hook      string          `json:"hook"`
			Why       string          `json:"why"`
			Sources   json.RawMessage `json:"sources"`
			LabIdeaID string          `json:"labIdeaId"`
			Hooks     []string        `json:"hooks"`
		}
		var src []angle
		_ = json.Unmarshal(r.json("angles_json"), &src)
		if len(src) > 3 {
			c.drop(fmt.Sprintf("%d angles", len(src)-3), "FounderOS keeps 3")
			src = src[:3]
		}
		angles := []map[string]any{}
		var picked *int
		for i, a := range src {
			hook := a.Hook
			if hook == "" && len(a.Hooks) > 0 {
				hook = a.Hooks[0]
			}
			srcs := a.Sources
			if len(srcs) == 0 {
				srcs = json.RawMessage(`[]`)
			}
			angles = append(angles, map[string]any{"title": a.Title, "hook": hook, "why": a.Why, "sources": srcs})
			if p := r.str("picked"); p != "" && a.LabIdeaID == p {
				v := i + 1
				picked = &v
			}
		}
		step := r.nz("step_note")
		if step != nil {
			c.max("step_note", *step, 200)
		}
		if !c.ok {
			c.skip("invalid")
			continue
		}
		created := r.tm("created_at", time.Now().UTC())
		var finished *time.Time
		if status == "ready" || status == "picked" || status == "failed" {
			finished = r.time("updated_at")
		}
		meta := map[string]any{"picked_lab_idea": r.str("picked")}
		ws = append(ws, write{entity: "angle_runs", sourceID: gid, table: "fos_studio_angle_runs", targetID: id.String(), sourceSHA: rowSHA(r, nil), meta: meta,
			sel: `SELECT idea_id, status, angles, picked, error, dropped, pool, searched, hook_index, step_note FROM fos_studio_angle_runs WHERE id = $1::uuid`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_angle_runs (id, workspace_id, idea_id, status, angles, picked, error, dropped, pool, searched, hook_index,
					step_note, created_at, finished_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
					ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, angles = EXCLUDED.angles, picked = EXCLUDED.picked, error = EXCLUDED.error,
					dropped = EXCLUDED.dropped, pool = EXCLUDED.pool, searched = EXCLUDED.searched, hook_index = EXCLUDED.hook_index, step_note = EXCLUDED.step_note`,
					id, im.ws, iid, status, mustJSON(angles), picked, r.nz("error"), nilRaw(r.json("dropped_json")), r.nz("pool"), nilAny(jsonish(r["searched"])),
					r.nint("hook_index"), step, created, finished); err != nil {
					return err
				}
				// Research done once stays attached to its idea (research 02 §5.2).
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role, created_by) VALUES ($1, $2, 'angle_run', $3, 'related', $4)
					ON CONFLICT DO NOTHING`, im.ws, iid, id.String(), im.o.As)
				return err
			}})
	}
	return im.commit("angle_runs", ws)
}

func jsonish(v any) any {
	if v == nil {
		return nil
	}
	if s, ok := v.(string); ok && json.Valid([]byte(s)) {
		return json.RawMessage(s)
	}
	return v
}

// entries: a calendar collision with FounderOS's own entries is reported
// and never overwritten.
func (im *Importer) entries() error {
	rows, err := im.table("cc_entries", "id")
	if err != nil {
		return err
	}
	pieces := map[string]string{}
	if im.o.WithEdits() {
		if pieces, err = im.pieceEdits(); err != nil {
			return err
		}
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("entries", gid)
		id := ID(im.ws, "entries", gid)
		var ideaID, editID *uuid.UUID
		if in, ok := r.int("idea_id"); ok && r["idea_id"] != nil {
			v, ok := im.ideas[in]
			if !ok {
				c.skip("idea_not_imported")
				continue
			}
			ideaID = &v
		} else if p := r.str("piece_id"); p != "" {
			e, ok := im.edits[pieces[p]]
			if !ok {
				c.drop("piece "+p, "calendar pieces import with their edit (--with edits, through cc_links)")
				c.skip("piece_not_imported")
				continue
			}
			editID = &e
		}
		day := r.str("day")
		if len(day) >= 10 {
			day = day[:10]
		}
		pos, _ := r.int("position")
		if pos < 1 || pos > 2 {
			c.ent.Enums = append(c.ent.Enums, Enum{Row: gid, Field: "position", Value: fmt.Sprint(pos)})
			c.rep.block("entries %s: position %d (FounderOS has 2 a day)", gid, pos)
			continue
		}
		plats := []string{}
		for _, p := range r.strings("platforms") {
			if has(platforms, p) {
				plats = append(plats, p)
			}
		}
		if len(plats) == 0 {
			plats = []string{"instagram"}
			c.note("no known platform; instagram used")
		}
		var at *string
		if t := r.nz("time"); t != nil {
			at = t
		}
		draft := r.bool("draft")
		created := r.tm("created_at", time.Now().UTC())
		ws = append(ws, write{entity: "entries", sourceID: gid, table: "fos_studio_entries", targetID: id.String(), sourceSHA: rowSHA(r, nil),
			sel: `SELECT idea_id, edit_id, day, position, platforms, time, draft FROM fos_studio_entries WHERE id = $1::uuid`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				var taken bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_studio_entries WHERE day = $1::date AND position = $2 AND id <> $3)
					OR EXISTS (SELECT 1 FROM fos_studio_entries WHERE ((idea_id = $4 AND $4 IS NOT NULL) OR (edit_id = $5 AND $5 IS NOT NULL)) AND id <> $3)`,
					day, pos, id, ideaID, editID).Scan(&taken); err != nil {
					return err
				}
				if taken {
					im.rep.mu.Lock()
					c.ent.Conflict++
					c.ent.Notes = append(c.ent.Notes, fmt.Sprintf("%s: %s slot %d is taken in FounderOS (reported, not overwritten)", gid, day, pos))
					im.rep.mu.Unlock()
					return nil
				}
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_entries (id, workspace_id, idea_id, edit_id, day, position, platforms, time, draft, created_by, created_at)
					VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8::time, coalesce($9, false), $10, $11)
					ON CONFLICT (id) DO UPDATE SET day = EXCLUDED.day, position = EXCLUDED.position, platforms = EXCLUDED.platforms, time = EXCLUDED.time, draft = EXCLUDED.draft`,
					id, im.ws, ideaID, editID, day, pos, plats, at, draft, im.o.As, created)
				return err
			}})
	}
	return im.commit("entries", ws)
}

// ---- edits, versions, notes (--with edits; research 02 §3.7) ----

var noteStatus = map[string]string{"draft": "open", "new": "sent", "fixing": "fixing", "fixed": "fixed", "cant_do": "cant_do"}

func (im *Importer) editsStep() error {
	edits, err := im.table("glassjaw_edits", "id")
	if err != nil {
		return err
	}
	var ew []write
	sum := &EditsSummary{AsideDays: int(im.o.SetAsideOlderThan / (24 * time.Hour))}
	for _, e := range edits {
		if e.str("kind") == "style_demo" || im.demoEdits[e.str("id")] != "" {
			continue
		}
		w, ok := im.editWrite("edits", e, nil, false)
		if !ok {
			continue
		}
		ew = append(ew, w)
		sum.Imported++
		stage := stageMap[e.str("stage")]
		changed := e.tm("stage_changed_at", e.tm("updated_at", time.Now().UTC()))
		aside := (stage == "in_edit" || stage == "review") && im.d.Now().Sub(changed) > im.o.SetAsideOlderThan
		switch {
		case aside:
			sum.SetAside++
		case stage == "review" || stage == "in_edit":
			sum.NeedsYou++
		}
	}
	im.rep.Edits = sum
	if err := im.commit("edits", ew); err != nil {
		return err
	}
	versions, err := im.table("glassjaw_versions", "edit_id, number")
	if err != nil {
		return err
	}
	var vw []write
	for _, v := range versions {
		gid := v.str("edit_id")
		if im.demoEdits[gid] != "" {
			continue
		}
		if _, ok := im.edits[gid]; !ok {
			continue
		}
		n, _ := v.int("number")
		if w, ok := im.versionWrite("versions", v, nil, "", int(n)); ok {
			vw = append(vw, w)
		}
	}
	return im.commit("versions", vw)
}

// pieceEdits maps calendar pieces to the GladOS edits made from them (cc_links' glassjaw links).
func (im *Importer) pieceEdits() (map[string]string, error) {
	links, err := im.table("cc_links", "piece_id")
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, l := range links {
		if strings.Contains(strings.ToLower(l.str("source")), "glassjaw") {
			out[l.str("piece_id")] = l.str("ref")
		}
	}
	return out, nil
}

func (im *Importer) notesStep() error {
	rows, err := im.table("glassjaw_notes", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		n, _ := r.int("id")
		c := im.row("notes", gid)
		eid, ok := im.edits[r.str("edit_id")]
		if !ok {
			c.skip("edit_not_imported")
			continue
		}
		id := ID(im.ws, "notes", gid)
		body := c.between("body", strings.TrimSpace(r.str("body")), 1, 1000)
		status := noteStatus[r.str("status")]
		if status == "" {
			status = c.oneOf("status", r.str("status"), []string{"draft", "new", "fixing", "fixed", "cant_do"}, "open")
		}
		reason := r.nz("reason")
		if reason != nil {
			c.max("reason", *reason, 200)
		}
		if status == "cant_do" && reason == nil {
			v := "No reason was given in GladOS."
			reason = &v
			c.note("can't do without a reason; one was written")
		}
		ver, ok := r.int("version")
		if !ok || ver < 1 {
			ver = 1
			c.note("no version; v1 used")
		}
		lesson := r.nz("lesson")
		if lesson != nil {
			c.max("lesson", *lesson, 300)
		}
		var scope *string
		if s := r.nz("scope"); s != nil {
			if v := c.oneOf("scope", *s, []string{"edit", "style", "universal"}, "-"); v != "-" {
				scope = &v
			}
		}
		var category *string
		if s := r.nz("category"); s != nil {
			if v := c.oneOf("category", *s, categories, "-"); v != "-" {
				category = &v
			}
		}
		var sameAs, ruleID *uuid.UUID
		if s := r.str("same_as"); s != "" {
			v := ID(im.ws, "notes", s)
			sameAs = &v
		}
		if rn, ok := r.int("rule_id"); ok {
			if v, ok := im.rules[rn]; ok {
				ruleID = &v
			}
		}
		atMS := r.nint("at_ms")
		if !c.ok {
			c.skip("invalid")
			continue
		}
		created, updated := r.tm("created_at", time.Now().UTC()), r.tm("updated_at", time.Now().UTC())
		ws = append(ws, write{entity: "notes", sourceID: gid, table: "fos_studio_notes", targetID: id.String(), sourceSHA: rowSHA(r, nil),
			sel:   `SELECT edit_id, version, at_ms, body, status, reason, lesson, scope, category, same_as, rule_id FROM fos_studio_notes WHERE id = $1::uuid`,
			after: func() { im.notes[n] = id },
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_notes (id, workspace_id, edit_id, version, at_ms, body, status, reason, lesson, scope, category, same_as,
					rule_id, author_kind, author_user_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'user', $14, $15, $16)
					ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, at_ms = EXCLUDED.at_ms, body = EXCLUDED.body, status = EXCLUDED.status,
					reason = EXCLUDED.reason, lesson = EXCLUDED.lesson, scope = EXCLUDED.scope, category = EXCLUDED.category, same_as = EXCLUDED.same_as, rule_id = EXCLUDED.rule_id`,
					id, im.ws, eid, ver, atMS, body, status, reason, lesson, scope, category, sameAs, ruleID, im.o.As, created, updated)
				return err
			}})
	}
	return im.commit("notes", ws)
}

// ideaEdits links ideas to the edits made from them (cc_ideas.piece_id
// through cc_links' glassjaw link), as made links.
func (im *Importer) ideaEdits() error {
	pieceEdit, err := im.pieceEdits()
	if err != nil {
		return err
	}
	ideas, err := im.table("cc_ideas", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range ideas {
		n, _ := r.int("id")
		iid, ok := im.ideas[n]
		piece := r.str("piece_id")
		if !ok || piece == "" {
			continue
		}
		eid, ok := im.edits[pieceEdit[piece]]
		c := im.row("idea_edits", r.str("id"))
		if !ok {
			c.drop("piece "+piece, "no imported edit")
			continue
		}
		sid := r.str("id") + "@" + piece
		ws = append(ws, write{entity: "idea_edits", sourceID: sid, table: "fos_studio_idea_links", targetID: iid.String() + "@" + eid.String(), sourceSHA: rowSHA(Row{"i": n, "e": eid.String()}, nil),
			sel: `SELECT idea_id, ref FROM fos_studio_idea_links WHERE idea_id::text || '@' || ref = $1 AND kind = 'edit' AND role = 'made'`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role, created_by) VALUES ($1, $2, 'edit', $3, 'made', $4)
					ON CONFLICT DO NOTHING`, im.ws, iid, eid.String(), im.o.As); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET edit_id = $2 WHERE id = $1 AND edit_id IS NULL`, iid, eid)
				return err
			}})
	}
	return im.commit("idea_edits", ws)
}

// ---- plug-ins (W09-63) ----

func (im *Importer) runPlugins() error {
	for _, name := range knownPlugins {
		if _, ok := plugins.get(name); !ok {
			im.rep.Plugins[name] = "not in this build"
		}
	}
	for _, name := range plugins.names() {
		if !im.o.Wants(name) {
			continue
		}
		p, _ := plugins.get(name)
		ent := im.rep.entity(name)
		err := p(PluginInput{Source: im.src, Ctx: im.ctx, Workspace: im.ws, As: im.o.As, Apply: im.o.Apply, Report: ent,
			Tx: func(fn func(ctx context.Context, tx pgx.Tx) error) error { return im.tx(fn) }})
		if err != nil {
			im.rep.Plugins[name] = "failed: " + err.Error()
			im.rep.block("%s: %v", name, err)
			continue
		}
		im.rep.Plugins[name] = "ran"
	}
	return nil
}
