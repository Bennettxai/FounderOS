package importglados_test

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
	"golang.org/x/sys/unix"
	_ "modernc.org/sqlite"
)

// The fixture is synthetic: GladOS's own DDL (testdata/glados_schema.sql,
// read from glados-private with git show) filled with made-up rows that
// cover every mapping, every missing-file case and media, plus a Content
// Library tree with Drive id xattrs. No GladOS data is in it.

var fixedNow = time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)

type env struct {
	t     *testing.T
	pool  *pgxpool.Pool // the owner pool: checks outside RLS
	d     *platform.Deps
	ws    uuid.UUID
	owner fostest.User
	admin fostest.User
	mgr   fostest.User
	db    string // the snapshot
	lib   string // the Content Library
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "import-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	cfg.Fakes = map[string]bool{"llm": true, "miosa": true, "worker": true, "drive": false, "zernio": true, "apify": true, "oe": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Now = func() time.Time { return fixedNow }
	e := &env{t: t, pool: pool, d: d}
	e.owner = fostest.NewUser(t, pool, "imp-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "import "+t.Name())
	e.admin = fostest.NewUser(t, pool, "imp-admin")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	e.mgr = fostest.NewUser(t, pool, "imp-manager")
	fostest.AddMember(t, pool, e.ws, e.mgr, "manager")
	e.db, e.lib = buildFixture(t)
	return e
}

func (e *env) opts(apply bool, mods ...func(*importglados.Options)) importglados.Options {
	o := importglados.Options{SQLite: e.db, Library: e.lib, Workspace: e.ws, As: e.owner.ID, Media: "copy", Only: importglados.DefaultOnly(),
		SetAsideOlderThan: 14 * 24 * time.Hour, Apply: apply, Prefer: "founderos"}
	for _, m := range mods {
		m(&o)
	}
	return o
}

func (e *env) run(apply bool, mods ...func(*importglados.Options)) *importglados.Report {
	e.t.Helper()
	rep, err := importglados.Run(context.Background(), e.d, e.opts(apply, mods...))
	if err != nil {
		e.t.Fatalf("run: %v", err)
	}
	return rep
}

func (e *env) scalar(q string, args ...any) string {
	e.t.Helper()
	var v *string
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&v); err != nil {
		e.t.Fatalf("query %s: %v", q, err)
	}
	if v == nil {
		return ""
	}
	return *v
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("exec %s: %v", q, err)
	}
}

// count counts a workspace's rows in a table.
func (e *env) count(table string) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM `+pgx.Identifier{table}.Sanitize()+` WHERE workspace_id = $1`, e.ws).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// source runs a write against the fixture snapshot (the test plays GladOS).
func (e *env) source(q string, args ...any) {
	e.t.Helper()
	db, err := sql.Open("sqlite", "file:"+e.db+"?_pragma=journal_mode(DELETE)")
	if err != nil {
		e.t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(q, args...); err != nil {
		e.t.Fatalf("source %s: %v", q, err)
	}
}

// ---- the fixture ----

const (
	brand   = "01 Brands/Brody Automates/Styles/"
	sha1src = "1111111111111111111111111111111111111111111111111111111111111111"
	sha2src = "2222222222222222222222222222222222222222222222222222222222222222"
)

func ts(d time.Duration) string { return fixedNow.Add(d).Format(time.RFC3339Nano) }

func buildFixture(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "glados-snapshot.db")
	lib := filepath.Join(dir, "Content Library")
	files := map[string]string{
		brand + "talking-head-reel/v1/demo.mp4":                           "demo v1 bytes",
		brand + "talking-head-reel/v1/poster.jpg":                         "poster v1",
		brand + "talking-head-reel/v1/gates.json":                         `{"version":1,"ok":false,"gates":[]}`,
		brand + "talking-head-reel/v2/demo.mp4":                           "demo v2 bytes, longer",
		brand + "talking-head-reel/v2/poster.jpg":                         "poster v2",
		brand + "talking-head-reel/v2/picker.mp4":                         "picker v2",
		brand + "talking-head-reel/v2/preview.mp4":                        "card montage v2",
		brand + "talking-head-reel/v2/gates.json":                         `{"version":2,"ok":true,"gates":[{"name":"pace","ok":true}]}`,
		brand + "talking-head-reel/v2/skill/talking-head-reel/SKILL.md":   "# Talking head reel\nCut on the beat.",
		brand + "talking-head-reel/v2/skill/talking-head-reel/rules.md":   "no whoosh",
		brand + "vlog/poster.jpg":                                         "vlog poster",
		brand + "vlog/preview.mp4":                                        "vlog preview",
		"07 Skill Training/talking-head-reel/sources/" + sha2src + ".mp4": "training clip",
		"07 Skill Training/talking-head-reel/sources/abc.breakdown.json":  `{"cuts":12}`,
		"08 Assets/Music/night-drive.m4a":                                 "music bytes",
		"08 Assets/Music/_previews/a1.png":                                "png",
		"08 Assets/SFX/whoosh.wav":                                        "whoosh",
		"08 Assets/Overlays/frame.png":                                    "frame",
		"08 Assets/Images/loading.png":                                    "processing image",
		"08 Assets/Fonts/inter.ttf":                                       "font",
		"04 Finals/Reel/reel-v1.mp4":                                      "final reel v1",
		"04 Finals/_posters/reel-v1.jpg":                                  "final poster",
		"04 Finals/Old/old-v1.mp4":                                        "no drive id here",
	}
	for rel, body := range files {
		p := filepath.Join(lib, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for rel, id := range map[string]string{"04 Finals/Reel/reel-v1.mp4": "1ReelFinalDriveId0000000000000001", "04 Finals/_posters/reel-v1.jpg": "1ReelPosterDriveId000000000000002"} {
		if err := unix.Setxattr(filepath.Join(lib, filepath.FromSlash(rel)), importglados.DriveIDAttr, []byte(id), 0); err != nil {
			t.Skipf("this file system can't hold the Drive xattr: %v", err)
		}
	}
	schema, err := os.ReadFile(filepath.Join("testdata", "glados_schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+dbPath+"?_pragma=journal_mode(DELETE)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, stmt := range strings.Split(string(schema), ";\n") {
		if strings.TrimSpace(stripComments(stmt)) == "" {
			continue
		}
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("schema: %v\n%s", err, stmt)
		}
	}
	long := strings.Repeat("x", 70)
	body9k := strings.Repeat("b", 9000)
	rows := []struct {
		q    string
		args []any
	}{
		// Skills: the mirror (one removed).
		{`INSERT INTO glassjaw_skills VALUES ('brody-dialogue-cut', 'Dialogue cut', 'Zero dead space', 'aaaaaaaaaaaa', '# Dialogue cut', ?, NULL)`, []any{ts(-48 * time.Hour)}},
		{`INSERT INTO glassjaw_skills VALUES ('old-skill', 'Old', 'Gone', 'cccccccccccc', '# Old', ?, ?)`, []any{ts(-72 * time.Hour), ts(-24 * time.Hour)}},
		// Styles.
		{`INSERT INTO glassjaw_styles (id, name, description, format, aspect, skills, notes, graded, inspiration, thumb_path, preview_path, position, created_at, updated_at,
			status, version, demo_edit_id, picker_path, gate_report, test_footage, machine, skill_version, skill_branch, family, variant, approved_at, promoted_at, promote_note, name_set_by)
			VALUES ('talking-head-reel', 'Talking head reel', 'Tight dialogue to camera', 'short-form', '9:16', '["brody-dialogue-cut","talking-head-reel"]', 'The house look', 1,
			'["https://instagram.com/p/abc"]', ?, ?, 0, ?, ?, 'ready', 2, 'demo-th', ?, '{"version":2,"ok":true}', 'talking', 'macbook', 'bbbbbbbbbbbb', 'skill/talking-head-reel',
			'talking-head', 'A', ?, ?, 'Promoted for every reel', 'pipeline')`,
			[]any{brand + "talking-head-reel/v2/poster.jpg", brand + "talking-head-reel/v2/preview.mp4", ts(-30 * 24 * time.Hour), ts(-2 * 24 * time.Hour), brand + "talking-head-reel/v2/picker.mp4", ts(-3 * 24 * time.Hour), ts(-2 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_styles (id, name, format, aspect, skills, thumb_path, position, created_at, updated_at, status, version, demo_edit_id, family, variant, forked_from)
			VALUES ('talking-head-punchy', 'Talking head punchy', 'short-form', '9:16', '["brody-dialogue-cut"]', ?, 1, ?, ?, 'review', 1, 'demo-thp', 'talking-head', 'B', 'talking-head-reel@v2')`,
			[]any{brand + "talking-head-punchy/v1/poster.jpg", ts(-5 * 24 * time.Hour), ts(-5 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_styles (id, name, description, format, aspect, skills, position, created_at, updated_at, status, version, archived_at)
			VALUES ('vlog', 'Vlog', 'Story-first vlog', 'long-form', '16:9', '["brody-vlog-edit"]', 2, ?, ?, 'ready', 0, ?)`, []any{ts(-60 * 24 * time.Hour), ts(-10 * 24 * time.Hour), ts(-10 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_styles (id, name, format, aspect, created_at, updated_at) VALUES ('Bad Slug!', 'Bad slug', 'short-form', '9:16', ?, ?)`, []any{ts(-time.Hour), ts(-time.Hour)}},
		{`INSERT INTO glassjaw_styles (id, name, format, aspect, created_at, updated_at) VALUES ('long-name', ?, 'short-form', '9:16', ?, ?)`, []any{long, ts(-time.Hour), ts(-time.Hour)}},
		// Demo edits and their versions.
		{`INSERT INTO glassjaw_edits (id, video, name, stage, stage_changed_at, created_at, updated_at, kind, style_id) VALUES ('demo-th', 'demo', 'Talking head demo', 'finished', ?, ?, ?, 'style_demo', 'talking-head-reel')`,
			[]any{ts(-2 * 24 * time.Hour), ts(-30 * 24 * time.Hour), ts(-2 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_edits (id, video, name, stage, stage_changed_at, created_at, updated_at, kind, style_id) VALUES ('demo-thp', 'demo', 'Punchy demo', 'review', ?, ?, ?, 'style_demo', 'talking-head-punchy')`,
			[]any{ts(-5 * 24 * time.Hour), ts(-5 * 24 * time.Hour), ts(-5 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_versions VALUES ('demo-th', 1, '', NULL, 31.5, ?, ?, ?, 'Captions too big
Too many zooms')`, []any{ts(-20 * 24 * time.Hour), ts(-19 * 24 * time.Hour), ts(-19 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_versions VALUES ('demo-th', 2, ?, ?, 29.0, ?, NULL, NULL, NULL)`, []any{brand + "talking-head-reel/v2/demo.mp4", brand + "talking-head-reel/v2/poster.jpg", ts(-3 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_versions VALUES ('demo-thp', 1, ?, NULL, 20.0, ?, NULL, NULL, NULL)`, []any{brand + "talking-head-punchy/v1/demo.mp4", ts(-5 * 24 * time.Hour)}},
		// Training sources.
		{`INSERT INTO glassjaw_style_sources VALUES (1, 'talking-head-reel', 'link', 'https://instagram.com/p/xyz', 2, 30, NULL, ?, 28, 'analysed', NULL, ?, '07 Skill Training/talking-head-reel/sources/missing.measures.json', ?, 1)`,
			[]any{sha1src, "07 Skill Training/talking-head-reel/sources/abc.breakdown.json", ts(-25 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_style_sources VALUES (2, 'talking-head-reel', 'upload', 'clip.mp4', NULL, NULL, ?, ?, 12, 'fetched', NULL, NULL, NULL, ?, 2)`,
			[]any{"07 Skill Training/talking-head-reel/sources/" + sha2src + ".mp4", sha2src, ts(-24 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_style_sources VALUES (3, 'talking-head-reel', 'upload', 'gone.mp4', NULL, NULL, '07 Skill Training/talking-head-reel/sources/gone.mp4', NULL, 5, 'failed', 'download failed', NULL, NULL, ?, 2)`,
			[]any{ts(-24 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_style_sources VALUES (4, 'talking-head-punchy', 'edit', 'e-reel@v1', NULL, NULL, NULL, NULL, 30, 'fetched', NULL, NULL, NULL, ?, 1)`, []any{ts(-5 * 24 * time.Hour)}},
		// Rules and their history.
		{`INSERT INTO glassjaw_rules (id, text, scope, category, kind, status, source, created_by, created_at, updated_at, fired) VALUES (1, 'Never put captions over my face', 'universal', 'captions', 'prose', 'active', 'manual', 'Brody', ?, ?, 3)`, []any{ts(-40 * 24 * time.Hour), ts(-40 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, style_id, category, kind, status, source, created_by, created_at, updated_at, origin_style_id, origin_version) VALUES (2, 'Captions too big', 'style', 'talking-head-reel', 'captions', 'prose', 'active', 'reject', 'Brody', ?, ?, 'talking-head-reel', 1)`, []any{ts(-19 * 24 * time.Hour), ts(-19 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, category, kind, check_json, hard, status, source, created_by, created_at, updated_at) VALUES (3, 'Captions under 2 lines', 'universal', 'captions', 'check', '{"type":"caption_lines","max":2}', 1, 'active', 'manual', 'Mia', ?, ?)`, []any{ts(-15 * 24 * time.Hour), ts(-14 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, skill, category, kind, status, source, created_by, created_at, updated_at) VALUES (4, 'Cut every pause over 0.3 s', 'universal', 'brody-dialogue-cut', 'cutting', 'prose', 'active', 'note', 'Brody', ?, ?)`, []any{ts(-12 * 24 * time.Hour), ts(-12 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, edit_id, category, kind, status, source, created_by, created_at, updated_at, evidence) VALUES (5, 'Keep the intro under 2 s', 'edit', 'e-reel', 'pacing', 'prose', 'active', 'note', 'Brody', ?, ?, '[1]')`, []any{ts(-10 * 24 * time.Hour), ts(-10 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, category, kind, status, source, created_by, created_at, updated_at, suggested_scope, suggested_style_id, dismissed_edits) VALUES (6, 'No whoosh sounds', 'universal', 'sfx', 'check', 'suggested', 'note', 'Brody', ?, ?, 'style', 'talking-head-reel', 2)`, []any{ts(-9 * 24 * time.Hour), ts(-9 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rules (id, text, scope, category, kind, check_json, hard, status, source, created_by, created_at, updated_at) VALUES (7, 'Never use the asset Frame', 'universal', 'overlays', 'check', '{"type":"banned_assets","ids":["a3"]}', 1, 'active', 'ban', 'Brody', ?, ?)`, []any{ts(-8 * 24 * time.Hour), ts(-8 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rule_events VALUES (1, 1, ?, 'Brody', 'create', NULL, '{"text":"Never put captions over my face"}')`, []any{ts(-40 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rule_events VALUES (2, 3, ?, 'Mia', 'edit', '{"text":"Captions under 3 lines"}', '{"text":"Captions under 2 lines"}')`, []any{ts(-14 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rule_events VALUES (3, 3, ?, 'Mia', 'shuffle', NULL, NULL)`, []any{ts(-13 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_rule_events VALUES (4, 5, ?, 'Brody', 'create', NULL, NULL)`, []any{ts(-10 * 24 * time.Hour)}},
		// Assets.
		{`INSERT INTO glassjaw_assets (id, name, kind, tags, drive_path, md5, size, duration_s, source, source_url, license, preview, status, used_in, created_at, updated_at)
			VALUES ('a1', 'Night drive', 'music', '["night","lofi"]', '08 Assets/Music/night-drive.m4a', '0123456789abcdef0123456789abcdef', 999, 94.5, 'drop', 'https://artlist.io/song/night-drive', 'Brody: licensed (paid)', '08 Assets/Music/_previews/a1.png', 'active', '["e-reel","e-gone"]', ?, ?)`, []any{ts(-50 * 24 * time.Hour), ts(-50 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_assets (id, name, kind, drive_path, source, status, created_at, updated_at) VALUES ('a2', 'Whoosh', 'sfx', '07 Assets/SFX/whoosh.wav', 'drop', 'active', ?, ?)`, []any{ts(-49 * 24 * time.Hour), ts(-49 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_assets (id, name, kind, drive_path, width, height, alpha, blend, source, status, reason, ban_rule_id, created_at, updated_at) VALUES ('a3', 'Frame', 'overlay', '08 Assets/Overlays/frame.png', 1080, 1920, 1, 'screen', 'drop', 'banned', 'Overused', 7, ?, ?)`, []any{ts(-48 * 24 * time.Hour), ts(-8 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_assets (id, name, kind, drive_path, source, status, created_at, updated_at) VALUES ('a4', 'Lost', 'sfx', '08 Assets/SFX/lost.wav', 'drop', 'active', ?, ?)`, []any{ts(-47 * 24 * time.Hour), ts(-47 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_assets (id, name, kind, drive_path, source, status, created_at, updated_at) VALUES ('a5', 'Loading', 'image', '08 Assets/Images/loading.png', 'note', 'processing', ?, ?)`, []any{ts(-46 * 24 * time.Hour), ts(-46 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_assets (id, name, kind, drive_path, source, preview, status, created_at, updated_at) VALUES ('a6', 'Inter', 'font', '08 Assets/Fonts/inter.ttf', 'import', '08 Assets/Fonts/_previews/a6.png', 'active', ?, ?)`, []any{ts(-45 * 24 * time.Hour), ts(-45 * 24 * time.Hour)}},
		// Ideas, angle research, the calendar.
		{`INSERT INTO cc_ideas (id, title, day, pillar, hook, body, format, type, length_s, platforms, notes, created_at, updated_at) VALUES (1, 'Night routine in Austin', '2026-12-01', 'Lifestyle', 'What I do after 9', 'The walk, the gym, the edit', 'reel', 'main', 45, '["instagram","myspace"]', 'from a voice note', ?, ?)`, []any{ts(-20 * 24 * time.Hour), ts(-20 * 24 * time.Hour)}},
		{`INSERT INTO cc_ideas (id, title, body, created_at, updated_at) VALUES (2, 'The full script', ?, ?, ?)`, []any{body9k, ts(-19 * 24 * time.Hour), ts(-19 * 24 * time.Hour)}},
		{`INSERT INTO cc_ideas (id, title, hook, created_at, updated_at) VALUES (3, 'Why I left the agency', 'Margins', ?, ?)`, []any{ts(-18 * 24 * time.Hour), ts(-18 * 24 * time.Hour)}},
		{`INSERT INTO cc_ideas (id, title, created_at, updated_at, archived_at) VALUES (4, 'Old idea', ?, ?, ?)`, []any{ts(-17 * 24 * time.Hour), ts(-17 * 24 * time.Hour), ts(-16 * 24 * time.Hour)}},
		{`INSERT INTO cc_ideas (id, title, piece_id, created_at, updated_at) VALUES (5, 'Reel about the reel', 'p-1', ?, ?)`, []any{ts(-15 * 24 * time.Hour), ts(-15 * 24 * time.Hour)}},
		{`INSERT INTO cc_ideas (id, title, type, shoot_id, created_at, updated_at) VALUES (6, 'Odd type', 'weird', 'sh-1', ?, ?)`, []any{ts(-14 * 24 * time.Hour), ts(-14 * 24 * time.Hour)}},
		{`INSERT INTO cc_idea_shoots VALUES (6, 'sh-1', ?)`, []any{ts(-14 * 24 * time.Hour)}},
		{`INSERT INTO cc_links VALUES ('p-1', 'glassjaw', 'e-reel', 'The reel', 'Brody')`, nil},
		{`INSERT INTO cc_angle_runs (id, idea_id, status, step_note, pool, searched, angles_json, dropped_json, picked, hook_index, created_at, updated_at) VALUES (1, 1, 'ready', 'Wrote 3 angles', 40, 12, ?, '[{"title":"too broad"}]', 'lab-2', 1, ?, ?)`,
			[]any{`[{"title":"The 9pm reset","hooks":["Hook A"],"why":"Routines win","sources":[],"labIdeaId":"lab-1"},{"title":"Gym then edit","hook":"Hook B","why":"Contrast","sources":[{"url":"https://x.com/1"}],"labIdeaId":"lab-2"},{"title":"Walk it off","hook":"Hook C","why":"Calm","labIdeaId":"lab-3"}]`, ts(-19 * 24 * time.Hour), ts(-19 * 24 * time.Hour)}},
		{`INSERT INTO cc_angle_runs (id, idea_id, status, created_at, updated_at) VALUES (2, 2, 'writing', ?, ?)`, []any{ts(-18 * 24 * time.Hour), ts(-18 * 24 * time.Hour)}},
		{`INSERT INTO cc_entries (id, day, position, idea_id, platforms, created_at, updated_at) VALUES (1, '2026-12-01', 1, 1, '["instagram","facebook"]', ?, ?)`, []any{ts(-20 * 24 * time.Hour), ts(-20 * 24 * time.Hour)}},
		{`INSERT INTO cc_entries (id, day, position, idea_id, platforms, created_at, updated_at) VALUES (2, '2026-12-05', 1, 3, '["instagram"]', ?, ?)`, []any{ts(-18 * 24 * time.Hour), ts(-18 * 24 * time.Hour)}},
		{`INSERT INTO cc_entries (id, day, position, piece_id, created_at, updated_at) VALUES (3, '2026-12-02', 2, 'p-1', ?, ?)`, []any{ts(-15 * 24 * time.Hour), ts(-15 * 24 * time.Hour)}},
		// Edits, their versions and notes (with --with edits).
		{`INSERT INTO glassjaw_edits (id, video, name, format, brand, stage, stage_changed_at, created_at, updated_at, handoff, handoff_user) VALUES ('e-reel', 'reel', 'The reel', 'short-form', 'Brody Automates', 'review', ?, ?, ?, 'brody_only', NULL)`,
			[]any{ts(-2 * 24 * time.Hour), ts(-10 * 24 * time.Hour), ts(-2 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_edits (id, video, name, stage, stage_changed_at, created_at, updated_at, handoff, handoff_user) VALUES ('e-old', 'old', 'Old cut', 'in_progress', ?, ?, ?, 'team', 'Mia')`,
			[]any{ts(-30 * 24 * time.Hour), ts(-40 * 24 * time.Hour), ts(-30 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_edits (id, video, name, format, stage, stage_changed_at, created_at, updated_at) VALUES ('e-posted', 'posted', 'Posted one', 'long-form', 'posted', ?, ?, ?)`,
			[]any{ts(-60 * 24 * time.Hour), ts(-70 * 24 * time.Hour), ts(-60 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_versions VALUES ('e-reel', 1, '04 Finals/Reel/reel-v1.mp4', '04 Finals/_posters/reel-v1.jpg', 40.0, ?, NULL, NULL, NULL)`, []any{ts(-3 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_versions VALUES ('e-old', 1, '04 Finals/Old/old-v1.mp4', NULL, 60.0, ?, ?, NULL, NULL)`, []any{ts(-31 * 24 * time.Hour), ts(-31 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_notes (id, edit_id, version, at_ms, body, status, created_at, updated_at, scope, category) VALUES (1, 'e-reel', 1, 4000, 'The hook drags', 'new', ?, ?, 'edit', 'pacing')`, []any{ts(-2 * 24 * time.Hour), ts(-2 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_notes (id, edit_id, version, body, status, created_at, updated_at, rule_id) VALUES (2, 'e-reel', 1, 'Swap the B-roll', 'cant_do', ?, ?, 5)`, []any{ts(-2 * 24 * time.Hour), ts(-2 * 24 * time.Hour)}},
		{`INSERT INTO glassjaw_notes (id, edit_id, version, body, status, created_at, updated_at) VALUES (3, 'e-old', NULL, 'Louder music', 'draft', ?, ?)`, []any{ts(-31 * 24 * time.Hour), ts(-31 * 24 * time.Hour)}},
		// Everything else in glados.db: never read.
		{`INSERT INTO crm_contacts VALUES (1, 'A client', 'client@example.com')`, nil},
	}
	for _, r := range rows {
		if _, err := db.Exec(r.q, r.args...); err != nil {
			t.Fatalf("fixture: %v\n%s", err, r.q)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(dbPath + "-wal"); err == nil && st.Size() > 0 {
		t.Fatal("the fixture left a WAL")
	}
	return dbPath, lib
}

func stripComments(s string) string {
	var out []string
	for _, l := range strings.Split(s, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(l), "--") {
			out = append(out, l)
		}
	}
	return strings.Join(out, "\n")
}

func id(ws uuid.UUID, entity, gid string) string { return importglados.ID(ws, entity, gid).String() }

var _ = fmt.Sprint
