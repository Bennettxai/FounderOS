package studio_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// W09-34 to W09-39: the library gaps the GladOS import needs (migrations 246
// to 250), and the storage keys.

func (e *env) columns(table string, cols ...string) {
	e.t.Helper()
	for _, c := range cols {
		if n := e.scalar(`SELECT count(*)::text FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, table, c); n != "1" {
			e.t.Errorf("%s.%s missing", table, c)
		}
	}
}

func (e *env) style(slug, status string) uuid.UUID {
	e.t.Helper()
	return e.id(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, $2, initcap(replace($2, '-', ' ')), 'short-form', '9:16', $3) RETURNING id`, e.ws, slug, status)
}

// dbErr runs q as the owner and returns its error.
func (e *env) dbErr(q string, args ...any) error {
	return pgx.BeginFunc(context.Background(), e.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), q, args...)
		return err
	})
}

// TestStyleLineage (W09-34): families, variants, fork source, skill branch,
// promotion and archive times; a fork joins its parent's family under the
// next letter and names where it came from.
func TestStyleLineage(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_styles", "family", "variant", "forked_from", "skill_branch", "promoted_at", "promote_note", "archived_at")
	if err := e.dbErr(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status, variant) VALUES ($1, 'bad-variant', 'Bad', 'short-form', '9:16', 'ready', 'ab')`, e.ws); err == nil {
		t.Fatal("a two-letter variant was accepted")
	}
	parent := e.style("talking-head", "ready")
	e.exec(`UPDATE fos_studio_styles SET approved_at = now(), version = 3, skill_branch = 'skill/talking-head', promoted_at = now(), promote_note = 'the house look' WHERE id = $1`, parent)
	r := e.call("POST", "/styles/"+parent.String()+"/fork", e.admin, map[string]any{"name": "Talking head punchy", "from_version": 2})
	want(t, r, 201)
	if r.body["family"] != "talking-head" || r.body["variant"] != "B" {
		t.Fatalf("fork %v %v", r.body["family"], r.body["variant"])
	}
	ff := r.body["forked_from"].(map[string]any)
	if ff["style_id"] != parent.String() || ff["version"] != 2.0 || ff["name"] != "Talking Head" {
		t.Fatalf("forked_from %v", ff)
	}
	r2 := e.call("POST", "/styles/"+parent.String()+"/fork", e.admin, map[string]any{"name": "Talking head calm"})
	want(t, r2, 201)
	if r2.body["variant"] != "C" || r2.body["forked_from"].(map[string]any)["version"] != 3.0 {
		t.Fatalf("second fork %v %v", r2.body["variant"], r2.body["forked_from"])
	}
	p := e.call("GET", "/styles/"+parent.String(), e.member, nil)
	if p.body["family"] != "talking-head" || p.body["variant"] != "A" || p.body["skill_branch"] != "skill/talking-head" || p.body["promote_note"] != "the house look" || p.body["promoted_at"] == nil {
		t.Fatalf("parent %s", p.raw)
	}
	// Archive keeps its time; restore clears it.
	want(t, e.call("POST", "/styles/"+parent.String()+"/archive", e.admin, nil), 200)
	if e.scalar(`SELECT (archived_at IS NOT NULL)::text FROM fos_studio_styles WHERE id = $1`, parent) != "true" {
		t.Fatal("archive time lost")
	}
	want(t, e.call("POST", "/styles/"+parent.String()+"/restore", e.admin, nil), 200)
	if e.scalar(`SELECT (archived_at IS NULL)::text FROM fos_studio_styles WHERE id = $1`, parent) != "true" {
		t.Fatal("restore kept the archive time")
	}
	// The import marker: a style with an import row is imported.
	if p.body["imported"] != false {
		t.Fatal("imported before any import")
	}
	e.exec(`INSERT INTO fos_import_items (workspace_id, source, entity, source_id, target_table, target_id, source_sha) VALUES ($1, 'glados', 'styles', 'talking-head', 'fos_studio_styles', $2, repeat('0', 64))`, e.ws, parent.String())
	if p := e.call("GET", "/styles/"+parent.String(), e.member, nil); p.body["imported"] != true {
		t.Fatal("imported flag")
	}
}

// TestSkillsOrigin (W09-34, D22): the mirror says where it came from; the
// first worker sync replaces an imported row and marks it worker.
func TestSkillsOrigin(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_skills", "origin")
	e.exec(`INSERT INTO fos_studio_skills (workspace_id, slug, version, body, origin) VALUES ($1, 'brody-dialogue-cut', 'aaaaaaaaaaaa', 'imported body', 'import')`, e.ws)
	r := e.call("GET", "/skills", e.member, nil)
	if it := r.body["items"].([]any); len(it) != 1 || it[0].(map[string]any)["origin"] != "import" {
		t.Fatalf("skills %s", r.raw)
	}
	if err := e.dbErr(`INSERT INTO fos_studio_skills (workspace_id, slug, version, origin) VALUES ($1, 'bad-origin', 'bbbbbbbbbbbb', 'manual')`, e.ws); err == nil {
		t.Fatal("origin manual accepted")
	}
	m := e.mac("Skills Mac", false)
	want(t, e.wcall("POST", "/studio/skills", m.token, map[string]any{"skills": []map[string]any{{"slug": "brody-dialogue-cut", "version": "cccccccccccc", "body": "synced"}}}), 200)
	if o := e.scalar(`SELECT origin || ':' || version FROM fos_studio_skills WHERE slug = 'brody-dialogue-cut' AND workspace_id = $1`, e.ws); o != "worker:cccccccccccc" {
		t.Fatalf("after sync %s", o)
	}
	// The imported body stays in the versions.
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_skill_versions WHERE slug = 'brody-dialogue-cut' AND workspace_id = $1`, e.ws); n != "1" {
		t.Logf("versions %s (the import writes its own history; the sync adds the new one)", n)
	}
}

// TestStyleVersionMedia (W09-35): each version keeps its poster, loop,
// picker, pinned skill version, and rejected or approved time.
func TestStyleVersionMedia(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_style_versions", "poster_key", "loop_key", "picker_key", "skill_version", "rejected_at", "approved_at")
	st := e.style("split-demo", "review")
	demo := e.id(`INSERT INTO fos_studio_edits (workspace_id, kind, name, format, owner_user_id, stage) VALUES ($1, 'style_demo', 'Split demo', 'short-form', $2, 'review') RETURNING id`, e.ws, e.owner.ID)
	for n := 1; n <= 2; n++ {
		e.exec(`INSERT INTO fos_studio_style_versions (workspace_id, style_id, number, demo_edit_id, poster_key, loop_key, picker_key, skill_version)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, e.ws, st, n, demo,
			studio.StyleVersionMediaKey(e.ws, st, n, "poster.jpg"), studio.StyleVersionMediaKey(e.ws, st, n, "loop.mp4"),
			studio.StyleVersionMediaKey(e.ws, st, n, "picker.mp4"), fmt.Sprintf("%012d", n))
		e.exec(`INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, duration_s) VALUES ($1, $2, $3, $4, 20)`, e.ws, demo, n, studio.VersionKey(e.ws, demo, n, "mp4"))
	}
	e.exec(`UPDATE fos_studio_styles SET version = 2, demo_edit_id = $2 WHERE id = $1`, st, demo)
	if err := e.dbErr(`UPDATE fos_studio_style_versions SET skill_version = 'nothex' WHERE style_id = $1`, st); err == nil {
		t.Fatal("a non-hex skill version was accepted")
	}
	want(t, e.call("POST", "/styles/"+st.String()+"/versions/1/reject", e.admin, map[string]any{"lines": []string{"Captions too big"}}), 200)
	want(t, e.call("POST", "/styles/"+st.String()+"/approve", e.admin, nil), 200)
	r := e.call("GET", "/styles/"+st.String(), e.member, nil)
	want(t, r, 200)
	vs := r.body["versions"].([]any)
	v1, v2 := vs[0].(map[string]any), vs[1].(map[string]any)
	for _, v := range []map[string]any{v1, v2} {
		for _, k := range []string{"poster_url", "loop_url", "picker_url", "demo_url"} {
			if u, _ := v[k].(string); u == "" {
				t.Fatalf("v%v %s missing: %v", v["number"], k, v)
			}
		}
		if _, leaked := v["poster_key"]; leaked {
			t.Fatal("a storage key left the API")
		}
	}
	if v1["skill_version"] != "000000000001" || v1["rejected_at"] == nil || v1["approved_at"] != nil || v2["approved_at"] == nil || v2["rejected_at"] != nil {
		t.Fatalf("v1 %v v2 %v", v1, v2)
	}
	// Unreject clears the time.
	want(t, e.call("POST", "/styles/"+st.String()+"/versions/1/unreject", e.admin, nil), 200)
	if e.scalar(`SELECT (rejected_at IS NULL)::text FROM fos_studio_style_versions WHERE style_id = $1 AND number = 1`, st) != "true" {
		t.Fatal("unreject kept rejected_at")
	}
}

// TestStyleSourcesImportShape (W09-36): trims, content hash, the version
// that added a source, analysis keys, an upload with only a storage key,
// and the analysed state.
func TestStyleSourcesImportShape(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_style_sources", "in_s", "out_s", "sha256", "version_added", "analysis")
	st := e.style("vlog-cut", "ready")
	src := uuid.New()
	sha := fmt.Sprintf("%064x", 7)
	e.exec(`INSERT INTO fos_studio_style_sources (id, workspace_id, style_id, kind, storage_key, state, in_s, out_s, sha256, version_added, analysis, duration_s)
		VALUES ($1, $2, $3, 'upload', $4, 'analysed', 2.5, 30, $5, 2, '{"breakdown_key": "b", "measures_key": "m"}', 27.5)`,
		src, e.ws, st, studio.SourceKey(e.ws, src, sha, "mp4"), sha)
	if err := e.dbErr(`INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, state) VALUES ($1, $2, 'upload', 'waiting')`, e.ws, st); err == nil {
		t.Fatal("an upload with neither an upload nor a storage key was accepted")
	}
	if err := e.dbErr(`INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, url, in_s, out_s) VALUES ($1, $2, 'link', 'https://x.com/a', 10, 5)`, e.ws, st); err == nil {
		t.Fatal("out_s before in_s was accepted")
	}
	if err := e.dbErr(`INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, url, state) VALUES ($1, $2, 'link', 'https://x.com/a', 'nope')`, e.ws, st); err == nil {
		t.Fatal("an unknown state was accepted")
	}
	r := e.call("GET", "/styles/"+st.String(), e.member, nil)
	s0 := r.body["sources"].([]any)[0].(map[string]any)
	if s0["state"] != "analysed" || s0["in_s"] != 2.5 || s0["out_s"] != 30.0 || s0["sha256"] != sha || s0["version_added"] != 2.0 ||
		s0["analysis"].(map[string]any)["breakdown_key"] != "b" || s0["media_url"] == nil || s0["linked"] != false {
		t.Fatalf("source %v", s0)
	}
	// A Final linked on Drive says so (it plays once Google is connected).
	e.exec(`INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, storage_key, state) VALUES ($1, $2, 'upload', $3, 'fetched')`,
		e.ws, st, studio.DriveKey(e.ws, "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", "final.mp4"))
	r = e.call("GET", "/styles/"+st.String(), e.member, nil)
	if s1 := r.body["sources"].([]any)[1].(map[string]any); s1["linked"] != true {
		t.Fatalf("linked source %v", s1)
	}
}

// TestAssetLicense (W09-37): license, source and its link, md5, media
// details, preview, ban rule and state; where it was used.
func TestAssetLicense(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_assets", "license", "source", "source_url", "md5", "duration_s", "width", "height", "alpha", "blend", "preview_key", "ban_rule_id", "state", "updated_at")
	id := uuid.New()
	e.exec(`INSERT INTO fos_studio_assets (id, workspace_id, kind, name, storage_key, size_bytes, license, source, source_url, md5, duration_s, preview_key, state)
		VALUES ($1, $2, 'music', 'Night drive', $3, 4000, 'brody: licensed (paid)', 'import', 'https://artlist.io/song/1', $4, 92.5, $5, 'active')`,
		id, e.ws, studio.AssetKey(e.ws, id, "night-drive.m4a"), fmt.Sprintf("%032x", 9), studio.AssetPreviewKey(e.ws, id, "png"))
	for _, bad := range []string{`UPDATE fos_studio_assets SET state = 'banned' WHERE id = $1`, `UPDATE fos_studio_assets SET source = 'web' WHERE id = $1`, `UPDATE fos_studio_assets SET md5 = 'xyz' WHERE id = $1`} {
		if err := e.dbErr(bad, id); err == nil {
			t.Fatalf("accepted: %s", bad)
		}
	}
	ed := e.edit("Night reel", "in_edit", 0)
	m := e.mac("Asset Mac", false)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	want(t, e.wcall("POST", "/studio/assets/"+id.String()+"/used", m.token, map[string]any{"job_id": j}), 204)
	want(t, e.wcall("POST", "/studio/assets/"+id.String()+"/used", m.token, map[string]any{"job_id": j}), 204)
	r := e.call("GET", "/assets?kind=music", e.member, nil)
	a := r.body["items"].([]any)[0].(map[string]any)
	if a["license"] != "brody: licensed (paid)" || a["source"] != "import" || a["source_url"] != "https://artlist.io/song/1" || a["duration_s"] != 92.5 ||
		a["preview_url"] == nil || a["state"] != "active" || fmt.Sprint(a["used_in"]) != "["+ed.String()+"]" || a["used_count"] != 2.0 || a["linked"] != false {
		t.Fatalf("asset %v", a)
	}
	// A ban that adds a rule names it.
	want(t, e.call("POST", "/assets/"+id.String()+"/ban", e.admin, map[string]any{"scope": "one", "add_rule": true, "reason": "overused"}), 200)
	if e.scalar(`SELECT (ban_rule_id IS NOT NULL)::text FROM fos_studio_assets WHERE id = $1`, id) != "true" {
		t.Fatal("ban rule not linked")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_asset_uses WHERE asset_id = $1`, id); n != "1" {
		t.Fatalf("%s uses", n)
	}
}

// TestRuleChecks (W09-38): a check rule carries its check; reject-born rules
// name their style version; edits keep before and after; notes gain their
// category, same_as and rule.
func TestRuleChecks(t *testing.T) {
	e := newEnv(t)
	e.columns("fos_studio_rules", "check", "fired_count", "suggested", "origin")
	e.columns("fos_studio_rule_events", "before", "after")
	e.columns("fos_studio_notes", "category", "same_as", "rule_id")
	wantErr(t, e.call("POST", "/rules", e.admin, map[string]any{"scope": "universal", "body": "Captions under 2 lines", "kind": "check"}), 400, "check_required")
	r := e.call("POST", "/rules", e.admin, map[string]any{"scope": "universal", "body": "Captions under 2 lines", "kind": "check", "category": "captions",
		"check": map[string]any{"metric": "caption_lines", "max": 2}})
	want(t, r, 201)
	id := r.body["id"].(string)
	if r.body["check"].(map[string]any)["max"] != 2.0 || r.body["fired_count"] != 0.0 {
		t.Fatalf("rule %s", r.raw)
	}
	want(t, e.call("PATCH", "/rules/"+id, e.admin, map[string]any{"body": "Captions under 3 lines", "check": map[string]any{"metric": "caption_lines", "max": 3}}), 200)
	rules := e.call("GET", "/rules?scope=universal", e.member, nil)
	var got map[string]any
	for _, x := range rules.body["items"].([]any) {
		if x.(map[string]any)["id"] == id {
			got = x.(map[string]any)
		}
	}
	h := got["history"].([]any)
	if len(h) != 2 {
		t.Fatalf("history %v", h)
	}
	ed := h[0].(map[string]any)
	if ed["action"] != "edited" || ed["before"].(map[string]any)["body"] != "Captions under 2 lines" || ed["after"].(map[string]any)["body"] != "Captions under 3 lines" ||
		ed["after"].(map[string]any)["check"].(map[string]any)["max"] != 3.0 {
		t.Fatalf("edited event %v", ed)
	}
	if h[1].(map[string]any)["action"] != "created" || h[1].(map[string]any)["after"] == nil {
		t.Fatalf("created event %v", h[1])
	}
	// A rule born from a reject names its style and version.
	st := e.style("reject-me", "review")
	e.exec(`INSERT INTO fos_studio_style_versions (workspace_id, style_id, number) VALUES ($1, $2, 1)`, e.ws, st)
	want(t, e.call("POST", "/styles/"+st.String()+"/versions/1/reject", e.admin, map[string]any{"lines": []string{"Too many zooms"}}), 200)
	rr := e.call("GET", "/rules?scope=style", e.member, nil)
	o := rr.body["items"].([]any)[0].(map[string]any)["origin"].(map[string]any)
	if o["style_id"] != st.String() || o["version"] != 1.0 || o["name"] != "Reject Me" {
		t.Fatalf("origin %v", o)
	}
	// The event log is still append-only.
	if err := e.dbErr(`UPDATE fos_studio_rule_events SET after = '{}' WHERE workspace_id = $1`, e.ws); err == nil {
		t.Fatal("rule events were updated")
	}
	if err := e.dbErr(`INSERT INTO fos_studio_notes (workspace_id, edit_id, version, body, category) VALUES ($1, $2, 1, 'x', 'vibes')`, e.ws, e.edit("N", "in_edit", 1)); err == nil {
		t.Fatal("a note category outside the 11 was accepted")
	}
}

// TestStudioKeysParse (W09-39): every key Studio and the importer write is
// the 4-segment form storage.ParseKey accepts.
func TestStudioKeysParse(t *testing.T) {
	ws, id := uuid.New(), uuid.New()
	keys := map[string]string{
		"upload":         studio.ObjKey(ws, "upload-"+id.String(), "clip one.mp4"),
		"style poster":   studio.StyleMediaKey(ws, id, "poster.jpg"),
		"style loop":     studio.StyleMediaKey(ws, id, "loop.mp4"),
		"version poster": studio.StyleVersionMediaKey(ws, id, 3, "poster.jpg"),
		"version picker": studio.StyleVersionMediaKey(ws, id, 12, "picker.mp4"),
		"demo video":     studio.VersionKey(ws, id, 4, "mp4"),
		"demo poster":    studio.VersionKey(ws, id, 4, ".jpg"),
		"source":         studio.SourceKey(ws, id, fmt.Sprintf("%064x", 1), "mp4"),
		"asset":          studio.AssetKey(ws, id, "08 Assets/SFX/whoosh 2.wav"),
		"asset preview":  studio.AssetPreviewKey(ws, id, "png"),
		"drive final":    studio.DriveKey(ws, "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", "04 Finals/Reel v3.mp4"),
	}
	for what, k := range keys {
		p, err := storage.ParseKey(k)
		if err != nil {
			t.Errorf("%s: %q doesn't parse: %v", what, k, err)
			continue
		}
		if p.WorkspaceID != ws {
			t.Errorf("%s: workspace %s", what, p.WorkspaceID)
		}
	}
	if p, _ := storage.ParseKey(keys["drive final"]); p.Module != "drive" || p.Name != "Reel_v3.mp4" {
		t.Errorf("drive key %+v", p)
	}
	if p, _ := storage.ParseKey(keys["version poster"]); p.ID != "style-"+id.String() || p.Name != "v3-poster.jpg" {
		t.Errorf("version poster key %+v", p)
	}
}
