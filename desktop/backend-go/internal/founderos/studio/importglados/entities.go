package importglados

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// The field map is research 02 §3.1 to §3.8 with W09 §7.3's rulings.

var (
	styleSlugRe = regexp.MustCompile(`^[a-z0-9-]{1,48}$`)
	skillSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,79}$`)
	hex12       = regexp.MustCompile(`^[0-9a-f]{12}$`)
	hex64       = regexp.MustCompile(`^[0-9a-f]{64}$`)
	hex32       = regexp.MustCompile(`^[0-9a-f]{32}$`)
	variantRe   = regexp.MustCompile(`^[A-Z]$`)
	forkedRe    = regexp.MustCompile(`^(.+)@v(\d+)$`)
	editRefRe   = regexp.MustCompile(`^(.+)@v(\d+)$`)
	formats     = []string{"short-form", "long-form", "ad-16x9"}
	aspects     = []string{"9:16", "16:9"}
	categories  = []string{"cutting", "captions", "sfx", "music", "overlays", "motion", "framing", "colour", "pacing", "screen", "other"}
	platforms   = []string{"instagram", "facebook", "tiktok", "youtube", "linkedin", "x"}
	assetKinds  = []string{"music", "sfx", "overlay", "logo", "font", "image", "broll", "other"}
)

func statDir(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	st, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
		return "", fmt.Errorf("not a folder")
	}
	return abs, nil
}

// steps runs the entities in dependency order (W09 §7.2).
func (im *Importer) steps() error {
	type step struct {
		want bool
		name string
		run  func() error
	}
	// Edits (opt-in) come before what points at them: edit-scoped rules,
	// edit training sources, calendar pieces; their notes come after the
	// rules they name.
	needEdits := im.o.WithEdits()
	steps := []step{
		{im.o.Wants("skills"), "skills", im.skills},
		{im.o.Wants("styles"), "styles", im.stylesStep},
		{needEdits, "edits", im.editsStep},
		{im.o.Wants("styles"), "sources", im.sourcesStep},
		{im.o.Wants("rules"), "rules", im.rulesStep},
		{im.o.Wants("assets"), "assets", im.assetsStep},
		{im.o.Wants("ideas"), "ideas", im.ideasStep},
		{needEdits, "notes", im.notesStep},
		{needEdits && im.o.Wants("ideas"), "idea_edits", im.ideaEdits},
		{im.o.Wants("assets"), "asset_uses", im.assetUses},
	}
	for _, s := range steps {
		if !s.want {
			continue
		}
		if err := s.run(); err != nil {
			return fmt.Errorf("%s: %w", s.name, err)
		}
	}
	return im.runPlugins()
}

func (im *Importer) table(name, order string) ([]Row, error) {
	rows, ok, err := im.src.Table(im.ctx, name, order)
	if err != nil {
		return nil, err
	}
	if !ok {
		im.rep.mu.Lock()
		im.rep.Missing = append(im.rep.Missing, name)
		im.rep.mu.Unlock()
	}
	return rows, nil
}

// ---- skills (D22) ----

// folderHash is the skill version: sha256 over the folder's files (sorted
// relative path, NUL, bytes, NUL), first 12 hex (M02 §6.8).
func folderHash(dir string) (string, string, error) {
	var files []string
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type().IsRegular() {
			rel, _ := filepath.Rel(dir, p)
			files = append(files, filepath.ToSlash(rel))
		}
		return nil
	})
	if err != nil {
		return "", "", err
	}
	sort.Strings(files)
	h := sha256.New()
	body := ""
	for _, f := range files {
		b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(f)))
		if err != nil {
			return "", "", err
		}
		h.Write([]byte(f))
		h.Write([]byte{0})
		h.Write(b)
		h.Write([]byte{0})
		if f == "SKILL.md" {
			body = string(b)
		}
	}
	return hex.EncodeToString(h.Sum(nil))[:12], body, nil
}

// versionSkill is a style version folder's skill snapshot.
type versionSkill struct{ slug, version, body string }

// snapshot finds Styles/<slug>/v<N>/skill/<skill>/ and hashes it.
func (im *Importer) snapshot(styleSlug string, n int) (versionSkill, bool) {
	if im.lib.root == "" {
		return versionSkill{}, false
	}
	for _, base := range styleConvention(styleSlug, n, "skill") {
		dir := im.lib.abs(base)
		ents, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range ents {
			if !e.IsDir() || !skillSlugRe.MatchString(e.Name()) {
				continue
			}
			v, body, err := folderHash(filepath.Join(dir, e.Name()))
			if err == nil && len([]byte(body)) <= 262144 {
				return versionSkill{slug: e.Name(), version: v, body: body}, true
			}
		}
	}
	return versionSkill{}, false
}

func (im *Importer) skills() error {
	rows, err := im.table("glassjaw_skills", "slug")
	if err != nil {
		return err
	}
	// The worker's sync owns the mirror once it has run (D22).
	if err := im.tx(func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT slug, version, origin FROM fos_studio_skills WHERE removed_at IS NULL`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var slug, ver, origin string
			if err := rows.Scan(&slug, &ver, &origin); err != nil {
				return err
			}
			if origin == "worker" {
				im.mirrorHeld = true
			}
			im.skillVer[slug] = ver
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	ent := im.rep.entity("skills")
	if im.mirrorHeld {
		ent.Notes = append(ent.Notes, "The workspace already has a worker-synced skills mirror, so the import writes only skill versions (D22).")
	}
	var mirror, versions []write
	for _, r := range rows {
		slug := r.str("slug")
		c := im.row("skills", slug)
		if !skillSlugRe.MatchString(slug) {
			c.oneOf("slug", slug, nil, "")
			continue
		}
		ver := r.str("version")
		if !hex12.MatchString(ver) {
			c.ent.Enums = append(c.ent.Enums, Enum{Row: slug, Field: "version", Value: ver})
			c.rep.block("skills %s: version %q isn't 12 hex", slug, ver)
			continue
		}
		name, desc, body := c.max("name", r.str("name"), 120), c.max("description", r.str("description"), 1000), r.str("body")
		if len([]byte(body)) > 262144 {
			c.ent.Limits = append(c.ent.Limits, Limit{Row: slug, Field: "body", Length: len([]byte(body)), Limit: 262144})
			c.rep.block("skills %s: SKILL.md is over 256 KB", slug)
			c.ok = false
		}
		if !c.ok {
			continue
		}
		removed, synced := r.time("removed_at"), r.tm("synced_at", time.Now().UTC())
		versions = append(versions, im.skillVersion(slug, ver, body, r, "mirror"))
		if im.mirrorHeld {
			continue
		}
		if removed == nil {
			im.skillVer[slug] = ver
		}
		mirror = append(mirror, write{entity: "skills", sourceID: slug, table: "fos_studio_skills", targetID: slug, sourceSHA: rowSHA(r, nil),
			sel: `SELECT slug, name, description, version, body, removed_at FROM fos_studio_skills WHERE slug = $1`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_skills (workspace_id, slug, name, description, version, body, removed_at, synced_at, origin)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'import')
					ON CONFLICT (workspace_id, slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, version = EXCLUDED.version,
					body = EXCLUDED.body, removed_at = EXCLUDED.removed_at, synced_at = EXCLUDED.synced_at, origin = 'import'
					WHERE fos_studio_skills.origin = 'import'`, im.ws, slug, name, desc, ver, body, removed, synced)
				return err
			}})
	}
	if err := im.commit("skills", mirror); err != nil {
		return err
	}
	return im.commit("skill_versions", versions)
}

func (im *Importer) skillVersion(slug, ver, body string, r Row, from string) write {
	sid := slug + "@" + ver
	return write{entity: "skill_versions", sourceID: sid, table: "fos_studio_skill_versions", targetID: sid,
		sourceSHA: rowSHA(Row{"slug": slug, "version": ver, "body": body}, nil),
		sel:       `SELECT slug, version, body FROM fos_studio_skill_versions WHERE slug || '@' || version = $1`,
		meta:      map[string]any{"from": from},
		exec: func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO fos_studio_skill_versions (workspace_id, slug, version, body) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, im.ws, slug, ver, body)
			return err
		}}
}

// ---- styles, demo edits and versions, style versions, sources ----

var stageMap = map[string]string{"in_progress": "in_edit", "review": "review", "finished": "approved", "posted": "posted"}

func (im *Importer) stylesStep() error {
	styles, err := im.table("glassjaw_styles", "position, id")
	if err != nil {
		return err
	}
	edits, err := im.table("glassjaw_edits", "id")
	if err != nil {
		return err
	}
	versions, err := im.table("glassjaw_versions", "edit_id, number")
	if err != nil {
		return err
	}
	editByID := map[string]Row{}
	for _, e := range edits {
		editByID[e.str("id")] = e
	}
	bySlug := map[string]Row{}
	for _, s := range styles {
		bySlug[s.str("id")] = s
	}
	// Demo edits: a style's demo_edit_id, or kind style_demo.
	var demoWrites []write
	for _, s := range styles {
		slug := s.str("id")
		if !styleSlugRe.MatchString(slug) {
			continue
		}
		did := s.str("demo_edit_id")
		if did == "" {
			continue
		}
		e, ok := editByID[did]
		if !ok {
			im.row("styles", slug).drop("demo_edit_id "+did, "no such edit in the snapshot")
			continue
		}
		im.demoEdits[did] = slug
		if w, ok := im.editWrite("demo_edits", e, s, true); ok {
			demoWrites = append(demoWrites, w)
		}
	}
	if err := im.commit("demo_edits", demoWrites); err != nil {
		return err
	}
	// Styles.
	var sw []write
	for _, s := range styles {
		if w, ok := im.styleWrite(s); ok {
			sw = append(sw, w)
		}
	}
	if err := im.commit("styles", sw); err != nil {
		return err
	}
	// Demo versions and style versions.
	var dv, sv []write
	var snaps []write
	for _, v := range versions {
		did := v.str("edit_id")
		slug, ok := im.demoEdits[did]
		if !ok {
			continue
		}
		st := bySlug[slug]
		n64, _ := v.int("number")
		n := int(n64)
		if w, ok := im.versionWrite("demo_versions", v, editByID[did], slug, n); ok {
			dv = append(dv, w)
		}
		w, snap, ok := im.styleVersionWrite(st, v, did, n)
		if ok {
			sv = append(sv, w)
		}
		if snap != nil {
			snaps = append(snaps, *snap)
		}
	}
	if err := im.commit("demo_versions", dv); err != nil {
		return err
	}
	if err := im.commit("skill_versions", snaps); err != nil {
		return err
	}
	return im.commit("style_versions", sv)
}

func (im *Importer) styleWrite(s Row) (write, bool) {
	slug := s.str("id")
	c := im.row("styles", slug)
	if !styleSlugRe.MatchString(slug) {
		c.ent.Enums = append(c.ent.Enums, Enum{Row: slug, Field: "id", Value: slug})
		c.rep.block("styles %s: the slug doesn't fit FounderOS's ^[a-z0-9-]{1,48}$", slug)
		return write{}, false
	}
	id := ID(im.ws, "styles", slug)
	name := c.between("name", s.str("name"), 1, 60)
	desc := c.max("description", s.str("description"), 300)
	format := c.oneOf("format", s.str("format"), formats, "")
	aspect := c.oneOf("aspect", s.str("aspect"), aspects, "")
	notes := c.max("notes", s.str("notes"), 4000)
	nameSetBy := "user"
	if s.str("name_set_by") == "pipeline" {
		nameSetBy = "training"
	}
	status := s.str("status")
	if status == "" {
		status = "ready"
	}
	status = c.oneOf("status", status, []string{"training", "review", "ready", "archived"}, "")
	archivedAt := s.time("archived_at")
	if archivedAt != nil {
		status = "archived"
	}
	version, _ := s.int("version")
	if version < 1 {
		c.note("version %d became 1 (FounderOS counts from 1)", version)
		version = 1
	}
	pos, _ := s.int("position")
	if pos < 0 || pos > 1000 {
		c.note("position %d was clamped to 0..1000", pos)
		pos = max(0, min(1000, pos))
	}
	insp := s.strings("inspiration")
	if len(insp) > 20 {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: slug, Field: "inspiration", Length: len(insp), Limit: 20})
		c.rep.block("styles %s: %d inspiration links, over 20", slug, len(insp))
		c.ok = false
	}
	for _, x := range insp {
		c.max("inspiration", x, 400)
	}
	if insp == nil {
		insp = []string{}
	}
	// Skills: [slug] → [{slug, version}], the style's own trained skill at its skill_version.
	pins := []studio.SkillPin{}
	for _, k := range s.strings("skills") {
		ver := im.skillVer[k]
		if sv := s.str("skill_version"); sv != "" && hex12.MatchString(sv) && (k == slug || len(s.strings("skills")) == 1) && ver == "" {
			ver = sv
		}
		if ver == "" {
			c.drop("skill "+k, "not in the skills mirror, so there's no version to pin")
			continue
		}
		pins = append(pins, studio.SkillPin{Slug: k, Version: ver})
	}
	if len(pins) > 12 {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: slug, Field: "skills", Length: len(pins), Limit: 12})
		c.rep.block("styles %s: %d skills, over 12", slug, len(pins))
		c.ok = false
	}
	var testFootage *string
	if tf := s.nz("test_footage"); tf != nil {
		if v := c.oneOf("test_footage", *tf, []string{"faceless", "talking", "both", "clips"}, "-"); v != "-" {
			testFootage = &v
		}
	}
	if m := s.str("machine"); m != "" {
		c.drop("machine "+m, "GladOS editors have no FounderOS worker; set to none")
	}
	family := s.nz("family")
	if family != nil {
		c.max("family", *family, 48)
	}
	variant := s.nz("variant")
	if variant != nil && !variantRe.MatchString(*variant) {
		c.oneOf("variant", *variant, []string{"A to Z"}, "-")
		variant = nil
	}
	var forked any
	if f := s.str("forked_from"); f != "" {
		if m := forkedRe.FindStringSubmatch(f); m != nil {
			var n int
			fmt.Sscan(m[2], &n)
			forked = map[string]any{"style_id": ID(im.ws, "styles", m[1]), "version": n}
		} else {
			c.drop("forked_from "+f, "not <parent>@v<N>")
		}
	}
	branch := s.nz("skill_branch")
	if branch != nil {
		c.max("skill_branch", *branch, 120)
	}
	note := s.nz("promote_note")
	if note != nil {
		c.max("promote_note", *note, 300)
	}
	var gate json.RawMessage = s.json("gate_report")
	graded := s.bool("graded")
	var demo *uuid.UUID
	if did := s.str("demo_edit_id"); did != "" {
		if _, ok := im.demoEdits[did]; ok {
			d := ID(im.ws, "edits", did)
			demo = &d
		}
	}
	// Card media (W09 §7.3: preview_path is the loop, whatever its length).
	mc := im.media(c)
	poster, _ := mc.plan("thumb_path", s.str("thumb_path"), false, func(f found) string { return studio.StyleMediaKey(im.ws, id, "poster"+ext(f.Rel, ".jpg")) },
		convIf(s.str("thumb_path") == "", styleRootConvention(slug, "poster.jpg"))...)
	loop, _ := mc.plan("preview_path", s.str("preview_path"), false, func(f found) string { return studio.StyleMediaKey(im.ws, id, "loop"+ext(f.Rel, ".mp4")) },
		convIf(s.str("preview_path") == "", styleRootConvention(slug, "preview.mp4"))...)
	picker, _ := mc.plan("picker_path", s.str("picker_path"), false, func(f found) string { return studio.StyleMediaKey(im.ws, id, "picker"+ext(f.Rel, ".mp4")) })
	if !c.ok {
		c.skip("invalid")
		return write{}, false
	}
	created, updated := s.tm("created_at", time.Now().UTC()), s.tm("updated_at", time.Now().UTC())
	approved, promoted := s.time("approved_at"), s.time("promoted_at")
	media := []mediaPlan{poster, loop, picker}
	meta := map[string]any{"glados_id": slug}
	if m := s.str("machine"); m != "" {
		meta["machine"] = m
	}
	return write{entity: "styles", sourceID: slug, table: "fos_studio_styles", targetID: id.String(), sourceSHA: rowSHA(s, media), media: media, meta: meta,
		sel: `SELECT slug, name, name_set_by, description, format, aspect, skills, notes, graded, inspiration, status, version, gate_report, poster_key, loop_key,
			picker_key, position, test_footage, approved_at, family, variant, forked_from, skill_branch, promoted_at, promote_note, archived_at
			FROM fos_studio_styles WHERE id = $1::uuid`,
		after: func() { im.styles[slug] = id; im.styleNames[slug] = name },
		exec: func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO fos_studio_styles (id, workspace_id, slug, name, name_set_by, description, format, aspect, skills, notes, graded,
				inspiration, status, version, gate_report, demo_edit_id, poster_key, loop_key, picker_key, position, test_footage, approved_at, approved_by,
				family, variant, forked_from, skill_branch, promoted_at, promote_note, archived_at, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, CASE WHEN $22::timestamptz IS NULL THEN NULL ELSE $23 END,
				$24, $25, $26, $27, $28, $29, $30, $23, $31, $32)
				ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, name_set_by = EXCLUDED.name_set_by, description = EXCLUDED.description,
				format = EXCLUDED.format, aspect = EXCLUDED.aspect, skills = EXCLUDED.skills, notes = EXCLUDED.notes, graded = EXCLUDED.graded,
				inspiration = EXCLUDED.inspiration, status = EXCLUDED.status, version = EXCLUDED.version, gate_report = EXCLUDED.gate_report,
				demo_edit_id = EXCLUDED.demo_edit_id, poster_key = EXCLUDED.poster_key, loop_key = EXCLUDED.loop_key, picker_key = EXCLUDED.picker_key,
				position = EXCLUDED.position, test_footage = EXCLUDED.test_footage, approved_at = EXCLUDED.approved_at, family = EXCLUDED.family,
				variant = EXCLUDED.variant, forked_from = EXCLUDED.forked_from, skill_branch = EXCLUDED.skill_branch, promoted_at = EXCLUDED.promoted_at,
				promote_note = EXCLUDED.promote_note, archived_at = EXCLUDED.archived_at`,
				id, im.ws, slug, name, nameSetBy, desc, format, aspect, mustJSON(pins), notes, graded, insp, status, version, nilRaw(gate), demo,
				keyOf(poster), keyOf(loop), keyOf(picker), pos, testFootage, approved, im.o.As, family, variant, nilAny(forked), branch, promoted, note, archivedAt,
				created, updated)
			return err
		}}, true
}

func convIf(ok bool, c []string) []string {
	if ok {
		return c
	}
	return nil
}

func ext(rel, def string) string {
	if e := strings.ToLower(path.Ext(rel)); e != "" {
		return e
	}
	return def
}

func nilRaw(r json.RawMessage) any {
	if len(r) == 0 {
		return nil
	}
	return []byte(r)
}

func nilAny(v any) any {
	if v == nil {
		return nil
	}
	return mustJSON(v)
}

// editWrite maps a GladOS edit (a style's demo, or with --with edits any edit).
func (im *Importer) editWrite(entity string, e Row, style Row, demo bool) (write, bool) {
	gid := e.str("id")
	c := im.row(entity, gid)
	id := ID(im.ws, "edits", gid)
	name := e.str("name")
	format := e.str("format")
	var styleID *uuid.UUID
	if demo && style != nil {
		name = style.str("name")
		format = style.str("format")
		sid := ID(im.ws, "styles", style.str("id"))
		styleID = &sid
	} else if sl := e.str("style_id"); sl != "" {
		sid := ID(im.ws, "styles", sl)
		styleID = &sid
	}
	c.between("name", name, 1, 80)
	if format == "" {
		c.note("format was empty; short-form used")
		format = "short-form"
	}
	format = c.oneOf("format", format, formats, "short-form")
	stage := stageMap[e.str("stage")]
	if stage == "" {
		stage = c.oneOf("stage", e.str("stage"), []string{"in_progress", "review", "finished", "posted"}, "in_edit")
	}
	handoff := "owner_only"
	if h := e.str("handoff"); h != "" && h != "brody_only" {
		handoff = "team"
	}
	kind := "video"
	if demo {
		kind = "style_demo"
	}
	changed := e.tm("stage_changed_at", e.tm("updated_at", time.Now().UTC()))
	setAside := false
	if !demo && (stage == "in_edit" || stage == "review") && im.d.Now().Sub(changed) > im.o.SetAsideOlderThan {
		setAside = true
	}
	progress := e.nfloat("progress")
	if progress != nil && (*progress < 0 || *progress > 1) {
		progress = nil
	}
	var due *string
	if d := e.nz("due_on"); d != nil && len(*d) >= 10 {
		v := (*d)[:10]
		due = &v
	}
	meta := map[string]any{"glados_id": gid}
	for _, k := range []string{"handoff_user", "brand", "video", "shoot_id"} {
		if v := e.str(k); v != "" {
			meta[k] = v
		}
	}
	if !demo {
		for _, k := range []string{"brand", "video", "main_cut", "shoot_id"} {
			if v := e.str(k); v != "" && v != "0" {
				c.drop(k, "FounderOS has no column for it (kept in the import map)")
			}
		}
	}
	created := e.tm("created_at", time.Now().UTC())
	w := write{entity: entity, sourceID: gid, table: "fos_studio_edits", targetID: id.String(), sourceSHA: rowSHA(e, nil, name, format, setAside), meta: meta,
		sel:   `SELECT kind, name, format, stage, progress, style_id, due_on, handoff, set_aside FROM fos_studio_edits WHERE id = $1::uuid`,
		after: func() { im.edits[gid] = id },
		exec: func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO fos_studio_edits (id, workspace_id, kind, name, format, stage, progress, stage_changed_at, style_id, due_on,
				owner_user_id, handoff, set_aside, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12, $13, $11, $14, $14)
				ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, format = EXCLUDED.format, stage = EXCLUDED.stage,
				progress = EXCLUDED.progress, stage_changed_at = EXCLUDED.stage_changed_at, style_id = EXCLUDED.style_id, due_on = EXCLUDED.due_on,
				handoff = EXCLUDED.handoff, set_aside = EXCLUDED.set_aside`,
				id, im.ws, kind, name, format, stage, progress, changed, styleID, due, im.o.As, handoff, setAside, created)
			return err
		}}
	if !c.ok {
		c.skip("invalid")
		return write{}, false
	}
	return w, true
}

// versionWrite maps a version (a demo's, or an edit's with --with edits):
// the video is required, the poster optional; Finals link to Drive.
func (im *Importer) versionWrite(entity string, v, e Row, styleSlug string, n int) (write, bool) {
	gid := v.str("edit_id")
	rowID := fmt.Sprintf("%s@v%d", gid, n)
	c := im.row(entity, rowID)
	eid := ID(im.ws, "edits", gid)
	mc := im.media(c)
	var conv, pconv []string
	if styleSlug != "" {
		conv, pconv = styleConvention(styleSlug, n, "demo.mp4"), styleConvention(styleSlug, n, "poster.jpg")
	}
	video, ok := mc.plan("video_path", v.str("video_path"), true, func(f found) string { return studio.VersionKey(im.ws, eid, n, ext(f.Rel, ".mp4")) }, conv...)
	if !ok {
		if im.o.Media == "none" {
			c.skip("skipped_no_media")
		} else {
			c.skip("missing_file")
		}
		return write{}, false
	}
	poster, _ := mc.plan("poster_path", v.str("poster_path"), false, func(f found) string { return studio.VersionKey(im.ws, eid, n, ext(f.Rel, ".jpg")) },
		convIf(v.str("poster_path") == "", pconv)...)
	dur, _ := v.float("duration_s")
	if dur <= 0 || dur > 86400 {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: rowID, Field: "duration_s", Length: int(dur), Limit: 86400})
		c.rep.block("%s %s: duration_s %v is outside 0 to 86,400", entity, rowID, dur)
		c.skip("invalid")
		return write{}, false
	}
	seen, created := v.time("seen_at"), v.tm("created_at", time.Now().UTC())
	media := []mediaPlan{video, poster}
	return write{entity: entity, sourceID: rowID, table: "fos_studio_versions", targetID: versionTarget(im.ws, gid, n), sourceSHA: rowSHA(v, media), media: media,
		sel: `SELECT video_key, poster_key, duration_s, seen_at FROM fos_studio_versions WHERE edit_id::text || '@v' || number = $1`,
		exec: func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, poster_key, duration_s, seen_at, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
				ON CONFLICT (edit_id, number) DO UPDATE SET video_key = EXCLUDED.video_key, poster_key = EXCLUDED.poster_key, duration_s = EXCLUDED.duration_s,
				seen_at = EXCLUDED.seen_at`, im.ws, eid, n, video.Key, keyOf(poster), dur, seen, created)
			return err
		}, after: nil, meta: nil}, true
}

// versionTarget is a version's target id: FounderOS's edit id and its number.
func versionTarget(ws uuid.UUID, gid string, n int) string {
	return fmt.Sprintf("%s@v%d", ID(ws, "edits", gid), n)
}

// styleVersionWrite: one per demo version, with its own card media, gate
// report, skill snapshot and reject or approve time (W09-35).
func (im *Importer) styleVersionWrite(st, v Row, demoEdit string, n int) (write, *write, bool) {
	slug := st.str("id")
	rowID := fmt.Sprintf("%s@v%d", slug, n)
	c := im.row("style_versions", rowID)
	sid := ID(im.ws, "styles", slug)
	did := ID(im.ws, "edits", demoEdit)
	mc := im.media(c)
	poster, _ := mc.plan("poster", "", false, func(f found) string { return studio.StyleVersionMediaKey(im.ws, sid, n, "poster"+ext(f.Rel, ".jpg")) }, styleConvention(slug, n, "poster.jpg")...)
	loop, _ := mc.plan("loop", "", false, func(f found) string { return studio.StyleVersionMediaKey(im.ws, sid, n, "loop"+ext(f.Rel, ".mp4")) }, styleConvention(slug, n, "preview.mp4")...)
	picker, _ := mc.plan("picker", "", false, func(f found) string { return studio.StyleVersionMediaKey(im.ws, sid, n, "picker"+ext(f.Rel, ".mp4")) }, styleConvention(slug, n, "picker.mp4")...)
	// gates.json on disk; the style row's gate_report for its latest version.
	var gate json.RawMessage
	if im.lib.root != "" {
		for _, g := range styleConvention(slug, n, "gates.json") {
			if b, err := os.ReadFile(im.lib.abs(g)); err == nil && json.Valid(b) {
				gate = b
				break
			}
		}
	}
	if ver, _ := st.int("version"); gate == nil && int(ver) == n {
		gate = st.json("gate_report")
	}
	var snap *write
	var skillVer *string
	if vs, ok := im.snapshot(slug, n); ok {
		w := im.skillVersion(vs.slug, vs.version, vs.body, nil, rowID)
		snap, skillVer = &w, &vs.version
	} else if ver, _ := st.int("version"); int(ver) == n && hex12.MatchString(st.str("skill_version")) {
		sv := st.str("skill_version")
		skillVer = &sv
	}
	rejectedAt := v.time("rejected_at")
	lines := []string{}
	for _, l := range strings.Split(v.str("rejected_note"), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			lines = append(lines, l)
		}
	}
	if len(lines) > 20 {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: rowID, Field: "reject_lines", Length: len(lines), Limit: 20})
		c.rep.block("style_versions %s: %d reject lines, over 20", rowID, len(lines))
		c.ok = false
	}
	for _, l := range lines {
		c.max("rejected_note line", l, 300)
	}
	var approvedAt *time.Time
	if ver, _ := st.int("version"); int(ver) == n && rejectedAt == nil {
		approvedAt = st.time("approved_at")
	}
	if !c.ok {
		c.skip("invalid")
		return write{}, snap, false
	}
	created := v.tm("created_at", time.Now().UTC())
	media := []mediaPlan{poster, loop, picker}
	return write{entity: "style_versions", sourceID: rowID, table: "fos_studio_style_versions", targetID: fmt.Sprintf("%s@%d", sid, n),
		sourceSHA: rowSHA(v, media, gate, skillVer, approvedAt), media: media,
		sel: `SELECT number, demo_edit_id, gate_report, rejected, reject_lines, poster_key, loop_key, picker_key, skill_version, rejected_at, approved_at
			FROM fos_studio_style_versions WHERE style_id::text || '@' || number = $1`,
		exec: func(ctx context.Context, tx pgx.Tx) error {
			var demo *uuid.UUID
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_studio_edits WHERE id = $1)`, did).Scan(&exists); err != nil {
				return err
			}
			if exists {
				demo = &did
			}
			_, err := tx.Exec(ctx, `INSERT INTO fos_studio_style_versions (workspace_id, style_id, number, demo_edit_id, gate_report, rejected, reject_lines,
				poster_key, loop_key, picker_key, skill_version, rejected_at, approved_at, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
				ON CONFLICT (style_id, number) DO UPDATE SET demo_edit_id = EXCLUDED.demo_edit_id, gate_report = EXCLUDED.gate_report, rejected = EXCLUDED.rejected,
				reject_lines = EXCLUDED.reject_lines, poster_key = EXCLUDED.poster_key, loop_key = EXCLUDED.loop_key, picker_key = EXCLUDED.picker_key,
				skill_version = EXCLUDED.skill_version, rejected_at = EXCLUDED.rejected_at, approved_at = EXCLUDED.approved_at`,
				im.ws, sid, n, demo, nilRaw(gate), rejectedAt != nil, lines, keyOf(poster), keyOf(loop), keyOf(picker), skillVer, rejectedAt, approvedAt, created)
			return err
		}}, snap, true
}

var sourceStates = map[string]string{"queued": "waiting", "fetched": "fetched", "analysed": "analysed", "failed": "failed"}

func (im *Importer) sourcesStep() error {
	rows, err := im.table("glassjaw_style_sources", "id")
	if err != nil {
		return err
	}
	var ws []write
	for _, r := range rows {
		gid := r.str("id")
		c := im.row("sources", gid)
		slug := r.str("style_id")
		if _, ok := im.styles[slug]; !ok {
			c.drop("style "+slug, "the style isn't imported")
			c.skip("style_not_imported")
			continue
		}
		id := ID(im.ws, "sources", gid)
		sid := ID(im.ws, "styles", slug)
		kind := c.oneOf("kind", r.str("kind"), []string{"link", "upload", "edit"}, "")
		state := sourceStates[r.str("status")]
		if state == "" {
			state = c.oneOf("status", r.str("status"), []string{"queued", "fetched", "analysed", "failed"}, "failed")
		}
		var url *string
		var editID *uuid.UUID
		ref := r.str("ref")
		switch kind {
		case "link":
			url = &ref
			c.max("ref", ref, 400)
		case "edit":
			if m := editRefRe.FindStringSubmatch(ref); m != nil {
				if e, ok := im.edits[m[1]]; ok {
					editID = &e
				}
			}
			if editID == nil {
				c.drop("source edit "+ref, "that edit isn't imported")
				c.skip("edit_not_imported")
				continue
			}
		}
		sha := r.nz("sha256")
		if sha != nil && !hex64.MatchString(strings.ToLower(*sha)) {
			c.drop("sha256", "not 64 hex")
			sha = nil
		}
		mc := im.media(c)
		var file mediaPlan
		if p := r.str("path"); p != "" {
			name := path.Base(p)
			file, _ = mc.plan("path", p, false, func(f found) string {
				if sha != nil {
					return studio.SourceKey(im.ws, id, strings.ToLower(*sha), ext(f.Rel, ".mp4"))
				}
				return studio.AssetKey(im.ws, id, name)
			})
		}
		if kind == "upload" && file.Key == "" {
			// An upload source needs its file (the check accepts a storage key only).
			c.skip("missing_file")
			continue
		}
		var analysis map[string]any
		var extra []mediaPlan
		for _, k := range []string{"breakdown_path", "measures_path"} {
			if p := r.str(k); p != "" {
				mp, _ := mc.plan(k, p, false, func(f found) string {
					return studio.AssetKey(im.ws, id, strings.TrimSuffix(k, "_path")+ext(f.Rel, ".json"))
				})
				if mp.Key != "" {
					if analysis == nil {
						analysis = map[string]any{}
					}
					analysis[strings.TrimSuffix(k, "_path")+"_key"] = mp.Key
					extra = append(extra, mp)
				}
			}
		}
		dur := r.nfloat("duration_s")
		if dur != nil && *dur > 900 {
			c.ent.Limits = append(c.ent.Limits, Limit{Row: gid, Field: "duration_s", Length: int(*dur), Limit: 900})
			c.rep.block("sources %s: duration_s %.0f is over 900", gid, *dur)
			c.ok = false
		}
		in, out := r.nfloat("in_s"), r.nfloat("out_s")
		if in != nil && out != nil && *out <= *in {
			c.drop("trim", "out_s isn't after in_s")
			in, out = nil, nil
		}
		reason := r.nz("reason")
		if reason != nil {
			c.max("reason", *reason, 500)
		}
		if !c.ok {
			c.skip("invalid")
			continue
		}
		verAdded := r.nint("version_added")
		added := r.tm("added_at", time.Now().UTC())
		media := append([]mediaPlan{file}, extra...)
		ws = append(ws, write{entity: "sources", sourceID: gid, table: "fos_studio_style_sources", targetID: id.String(), sourceSHA: rowSHA(r, media), media: media,
			sel: `SELECT kind, url, edit_id, state, duration_s, storage_key, error, in_s, out_s, sha256, version_added, analysis FROM fos_studio_style_sources WHERE id = $1::uuid`,
			exec: func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO fos_studio_style_sources (id, workspace_id, style_id, kind, url, edit_id, state, duration_s, storage_key, error,
					in_s, out_s, sha256, version_added, analysis, created_at)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
					ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, url = EXCLUDED.url, edit_id = EXCLUDED.edit_id, state = EXCLUDED.state,
					duration_s = EXCLUDED.duration_s, storage_key = EXCLUDED.storage_key, error = EXCLUDED.error, in_s = EXCLUDED.in_s, out_s = EXCLUDED.out_s,
					sha256 = EXCLUDED.sha256, version_added = EXCLUDED.version_added, analysis = EXCLUDED.analysis`,
					id, im.ws, sid, kind, url, editID, state, dur, keyOf(file), reason, in, out, lowerPtr(sha), verAdded, nilAny(nilMap(analysis)), added)
				return err
			}})
	}
	return im.commit("sources", ws)
}

func nilMap(m map[string]any) any {
	if m == nil {
		return nil
	}
	return m
}

func lowerPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.ToLower(*p)
	return &v
}
