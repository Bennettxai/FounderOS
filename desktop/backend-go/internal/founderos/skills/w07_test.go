package skills_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// W07 (spec/v2/workstreams/W07-skills.md): the timeline (W07-12), import
// file times (W07-13), view prefs (W07-14), skills.moved (W07-10), the
// view=skills additions, the contract shapes (W07-23) and roles (W07-24).

// w07Routes are W07's routes under /skills; TestM08RoleMatrix leaves them
// to TestW07RoleMatrix.
var w07Routes = map[string]bool{
	"GET " + api + "/skills/timeline":   true,
	"GET " + api + "/skills/view-prefs": true,
	"PUT " + api + "/skills/view-prefs": true,
}

var t0 = time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)

func (e *env) setNow(t time.Time) {
	e.mu.Lock()
	e.now = t
	e.mu.Unlock()
}

func (e *env) patch(tn tenant, u fostest.User, slug string, body map[string]any) resp {
	e.t.Helper()
	return e.do(http.MethodPatch, api+"/skills/"+slug, &u, tn.ws, body)
}

func (e *env) timeline(tn tenant, query string) skills.Timeline {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/skills/timeline"+query, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var tl skills.Timeline
	r.json(e.t, &tl)
	return tl
}

func itemOf(tl skills.Timeline, slug string) (skills.TimelineItem, bool) {
	for _, it := range tl.Items {
		if it.Slug == slug {
			return it, true
		}
	}
	return skills.TimelineItem{}, false
}

// events is the data of every activity row of a type, oldest first.
func (e *env) events(ws uuid.UUID, typ string) []map[string]any {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT data FROM fos_activity WHERE workspace_id = $1 AND type = $2 ORDER BY id`, ws, typ)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			e.t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, m)
	}
	return out
}

func (e *env) skillTimes(ws uuid.UUID, slug string) (origin *time.Time, approx bool, archived *time.Time, created time.Time) {
	e.t.Helper()
	if err := e.pool.QueryRow(context.Background(), `SELECT origin_created_at, origin_approx, archived_at, created_at FROM fos_skills WHERE workspace_id = $1 AND slug = $2`,
		ws, slug).Scan(&origin, &approx, &archived, &created); err != nil {
		e.t.Fatalf("%s: %v", slug, err)
	}
	return
}

// postImport posts an import with explicit parallel fields; lms nil sends
// no last_modified at all.
func (e *env) postImport(tn tenant, u *fostest.User, paths, contents, lms []string) resp {
	e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for i, p := range paths {
		w, err := mw.CreateFormFile("files", filepath.Base(p))
		if err != nil {
			e.t.Fatal(err)
		}
		_, _ = w.Write([]byte(contents[i]))
	}
	for _, p := range paths {
		_ = mw.WriteField("paths", p)
	}
	for _, v := range lms {
		_ = mw.WriteField("last_modified", v)
	}
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, api+"/skills/import", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, tn.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

// importWithTimes posts files (path -> content) with each file's
// last_modified (ms) from lm, in sorted path order.
func (e *env) importWithTimes(tn tenant, files map[string]string, lm map[string]int64) resp {
	e.t.Helper()
	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	contents := make([]string, len(paths))
	var lms []string
	for i, p := range paths {
		contents[i] = files[p]
		if lm != nil {
			lms = append(lms, strconv.FormatInt(lm[p], 10))
		}
	}
	return e.postImport(tn, &tn.manager, paths, contents, lms)
}

// importAndCommit runs the dry run and commits it.
func (e *env) importAndCommit(tn tenant, files map[string]string, lm map[string]int64) skills.ImportCreated {
	e.t.Helper()
	r := e.importWithTimes(tn, files, lm)
	want(e.t, r, http.StatusCreated)
	if bytes.Contains(r.body, []byte("origin_ms")) {
		e.t.Fatalf("the dry run report leaked origin_ms: %s", r.body)
	}
	var imp skills.ImportCreated
	r.json(e.t, &imp)
	want(e.t, e.do(http.MethodPost, api+"/skills/import/"+imp.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{}), http.StatusOK)
	return imp
}

func ms(t time.Time) int64 { return t.UnixMilli() }

// ---- W07-12: migration 243, archive and restore, the timeline ----

func TestM243Migration(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	cols := map[string][2]string{
		"origin_created_at": {"timestamp with time zone", "YES"},
		"origin_approx":     {"boolean", "NO"},
		"archived_at":       {"timestamp with time zone", "YES"},
	}
	for c, w := range cols {
		var typ, nullable string
		var def *string
		if err := pool.QueryRow(ctx, `SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'fos_skills' AND column_name = $1`, c).Scan(&typ, &nullable, &def); err != nil {
			t.Fatalf("%s: %v", c, err)
		}
		if typ != w[0] || nullable != w[1] {
			t.Fatalf("%s: %s nullable %s, want %s %s", c, typ, nullable, w[0], w[1])
		}
		if c == "origin_approx" && (def == nil || *def != "false") {
			t.Fatalf("origin_approx default %v", def)
		}
	}
	var idx string
	if err := pool.QueryRow(ctx, `SELECT indexdef FROM pg_indexes WHERE tablename = 'fos_skills' AND indexname = 'idx_fos_skills_appeared'`).Scan(&idx); err != nil {
		t.Fatalf("idx_fos_skills_appeared: %v", err)
	}
	if !strings.Contains(idx, "(workspace_id, COALESCE(origin_created_at, created_at))") {
		t.Fatalf("index %s", idx)
	}
	// The backfill: an archived row from before 243 takes its updated_at; a
	// live row stays null; a second run changes nothing.
	owner := fostest.NewUser(t, pool, "m243-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "m243")
	sha := strings.Repeat("a", 64)
	old := time.Date(2025, 6, 1, 10, 0, 0, 0, time.UTC)
	for _, q := range []string{
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source, status, created_at, updated_at) VALUES ($1, 'was-archived', 'n', 'd', 'D', 'G', '` + sha + `', 'api', 'archived', $2, $2)`,
		`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source, status, created_at, updated_at) VALUES ($1, 'still-live', 'n', 'd', 'D', 'G', '` + sha + `', 'api', 'live', $2, $2)`,
	} {
		if _, err := pool.Exec(ctx, q, ws, old); err != nil {
			t.Fatal(err)
		}
	}
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "database", "migrations", "243_fos_skills_timeline.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for run := 0; run < 2; run++ {
		if _, err := pool.Exec(ctx, string(raw)); err != nil {
			t.Fatalf("run %d: %v", run, err)
		}
		var archived, live *time.Time
		if err := pool.QueryRow(ctx, `SELECT (SELECT archived_at FROM fos_skills WHERE workspace_id = $1 AND slug = 'was-archived'),
			(SELECT archived_at FROM fos_skills WHERE workspace_id = $1 AND slug = 'still-live')`, ws).Scan(&archived, &live); err != nil {
			t.Fatal(err)
		}
		if archived == nil || !archived.Equal(old) || live != nil {
			t.Fatalf("run %d: backfill archived_at %v, live %v", run, archived, live)
		}
	}
	var approx bool
	if err := pool.QueryRow(ctx, `SELECT origin_approx FROM fos_skills WHERE workspace_id = $1 AND slug = 'still-live'`, ws).Scan(&approx); err != nil || approx {
		t.Fatalf("origin_approx %v %v", approx, err)
	}
}

func TestArchiveSetsArchivedAt(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("archive")
	e.setNow(t0)
	e.create(tn, "to-archive", "Archive me.", "Sales", "Calls")
	e.setNow(t0.Add(48 * time.Hour))
	if _, _, a, _ := e.skillTimes(tn.ws, "to-archive"); a != nil {
		t.Fatalf("archived_at %v before archiving", a)
	}
	want(t, e.patch(tn, tn.admin, "to-archive", map[string]any{"status": "archived"}), http.StatusOK)
	_, _, archived, created := e.skillTimes(tn.ws, "to-archive")
	if archived == nil || !archived.Equal(t0.Add(48*time.Hour)) || !created.Equal(t0) {
		t.Fatalf("archived_at %v created_at %v", archived, created)
	}
	if n := e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1 AND (status = 'archived') <> (archived_at IS NOT NULL)`, tn.ws); n != 0 {
		t.Fatalf("%d rows where status and archived_at disagree", n)
	}
	evs := e.events(tn.ws, "skills.archived")
	if len(evs) != 1 || evs[0]["slug"] != "to-archive" || evs[0]["domain"] != "Sales" || evs[0]["group"] != "Calls" {
		t.Fatalf("skills.archived %v", evs)
	}
	it, ok := itemOf(e.timeline(tn, ""), "to-archive")
	if !ok || it.ArchivedAt == nil || !it.ArchivedAt.Equal(t0.Add(48*time.Hour)) || !it.AppearedAt.Equal(t0) {
		t.Fatalf("timeline item %+v", it)
	}
	// A refused archive (a manager) leaves archived_at alone.
	e.create(tn, "kept", "Kept.", "Sales", "Calls")
	wantErr(t, e.patch(tn, tn.manager, "kept", map[string]any{"status": "archived"}), http.StatusForbidden, "role_required")
	if _, _, a, _ := e.skillTimes(tn.ws, "kept"); a != nil {
		t.Fatalf("a refused archive set archived_at %v", a)
	}
}

func TestRestoreClearsArchivedAt(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("restore")
	e.setNow(t0)
	e.create(tn, "comeback", "Back again.", "Ops", "Admin")
	e.create(tn, "to-draft", "Back to draft.", "Ops", "Admin")
	e.setNow(t0.Add(time.Hour))
	for _, slug := range []string{"comeback", "to-draft"} {
		want(t, e.patch(tn, tn.admin, slug, map[string]any{"status": "archived"}), http.StatusOK)
	}
	e.setNow(t0.Add(2 * time.Hour))
	want(t, e.patch(tn, tn.admin, "comeback", map[string]any{"status": "live"}), http.StatusOK)
	want(t, e.patch(tn, tn.admin, "to-draft", map[string]any{"status": "draft"}), http.StatusOK)
	for _, slug := range []string{"comeback", "to-draft"} {
		if _, _, a, _ := e.skillTimes(tn.ws, slug); a != nil {
			t.Fatalf("%s: archived_at %v after restore", slug, a)
		}
	}
	evs := e.events(tn.ws, "skills.restored")
	if len(evs) != 2 || evs[0]["slug"] != "comeback" || evs[0]["domain"] != "Ops" || evs[0]["group"] != "Admin" || evs[0]["status"] != "live" {
		t.Fatalf("skills.restored %v", evs)
	}
	tl := e.timeline(tn, "")
	for _, it := range tl.Items {
		if it.ArchivedAt != nil {
			t.Fatalf("restored %s still has archived_at on the timeline", it.Slug)
		}
	}
	// Archive again: a new archived_at, not the old one.
	e.setNow(t0.Add(3 * time.Hour))
	want(t, e.patch(tn, tn.admin, "comeback", map[string]any{"status": "archived"}), http.StatusOK)
	if _, _, a, _ := e.skillTimes(tn.ws, "comeback"); a == nil || !a.Equal(t0.Add(3*time.Hour)) {
		t.Fatalf("re-archived archived_at %v", a)
	}
}

func TestTimelineOrderAndCap(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("order")
	// Through the API: b and a at the same instant (slug breaks the tie), c
	// earlier, d later and archived.
	e.setNow(t0)
	e.create(tn, "b-skill", "B.", "Sales", "Calls")
	e.create(tn, "a-skill", "A.", "Sales", "Calls")
	e.setNow(t0.Add(-time.Hour))
	e.create(tn, "c-skill", "C.", "Ops", "Admin")
	e.setNow(t0.Add(time.Hour))
	e.create(tn, "d-skill", "D.", "Ops", "Admin")
	want(t, e.patch(tn, tn.admin, "d-skill", map[string]any{"status": "archived"}), http.StatusOK)
	tl := e.timeline(tn, "")
	var got []string
	for _, it := range tl.Items {
		got = append(got, it.Slug)
	}
	if strings.Join(got, ",") != "c-skill,a-skill,b-skill,d-skill" || tl.Truncated {
		t.Fatalf("order %v truncated %v", got, tl.Truncated)
	}
	if tl.FirstAt == nil || !tl.FirstAt.Equal(t0.Add(-time.Hour)) || !tl.Now.Equal(t0.Add(time.Hour)) {
		t.Fatalf("first_at %v now %v", tl.FirstAt, tl.Now)
	}
	if d := tl.Items[3]; d.ArchivedAt == nil || d.Domain != "Ops" || d.Group != "Admin" || d.Name != "d-skill" {
		t.Fatalf("archived item %+v", d)
	}
	// from and to bound appeared_at, inclusive.
	q := "?from=" + url.QueryEscape(t0.Format(time.RFC3339)) + "&to=" + url.QueryEscape(t0.Format(time.RFC3339))
	if tl := e.timeline(tn, q); len(tl.Items) != 2 || tl.Items[0].Slug != "a-skill" || !tl.FirstAt.Equal(t0) {
		t.Fatalf("from/to %+v", tl.Items)
	}
	for _, c := range []struct{ q, code string }{
		{"?from=yesterday", "invalid_from"},
		{"?to=2026-13-01T00:00:00Z", "invalid_to"},
		{"?from=" + url.QueryEscape(t0.Format(time.RFC3339)) + "&to=" + url.QueryEscape(t0.Add(-time.Second).Format(time.RFC3339)), "invalid_range"},
	} {
		wantErr(t, e.do(http.MethodGet, api+"/skills/timeline"+c.q, &tn.member, tn.ws, nil), http.StatusBadRequest, c.code)
	}

	// The cap: 5,001 skills in another workspace; 5,000 come back, in order.
	big := e.tenant("cap")
	e.exec(`INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source, status, created_at, updated_at)
		SELECT $1, 'cap-' || lpad(i::text, 5, '0'), 'cap ' || i, 'd', 'D' || (i % 7), 'G', repeat('a', 64), 'api', 'live',
			$2::timestamptz + ((5001 - i) / 3) * interval '1 second', $2
		FROM generate_series(1, 5001) AS i`, big.ws, t0)
	tl = e.timeline(big, "")
	if len(tl.Items) != skills.TimelineMax || !tl.Truncated {
		t.Fatalf("%d items, truncated %v", len(tl.Items), tl.Truncated)
	}
	for i := 1; i < len(tl.Items); i++ {
		a, b := tl.Items[i-1], tl.Items[i]
		if a.AppearedAt.After(b.AppearedAt) || a.AppearedAt.Equal(b.AppearedAt) && a.Slug >= b.Slug {
			t.Fatalf("out of order at %d: %s %v, %s %v", i, a.Slug, a.AppearedAt, b.Slug, b.AppearedAt)
		}
	}
	if !tl.FirstAt.Equal(t0) || tl.Items[0].Slug != "cap-04999" {
		t.Fatalf("first %v %s", tl.FirstAt, tl.Items[0].Slug)
	}
	// Exactly 5,000: not truncated.
	e.exec(`DELETE FROM fos_skills WHERE workspace_id = $1 AND slug = 'cap-00001'`, big.ws)
	if tl := e.timeline(big, ""); len(tl.Items) != skills.TimelineMax || tl.Truncated {
		t.Fatalf("at the cap: %d items, truncated %v", len(tl.Items), tl.Truncated)
	}
	// Empty: first_at is null.
	empty := e.tenant("empty")
	r := e.do(http.MethodGet, api+"/skills/timeline", &empty.member, empty.ws, nil)
	want(t, r, http.StatusOK)
	var raw map[string]any
	r.json(t, &raw)
	if items, _ := raw["items"].([]any); raw["first_at"] != nil || items == nil || len(items) != 0 || raw["truncated"] != false {
		t.Fatalf("empty timeline %s", r.body)
	}
}

func TestTimelineApproxFlag(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("approx")
	e.setNow(t0)
	e.create(tn, "built", "Built here.", "Sales", "Calls")
	old := time.Date(2024, 5, 6, 7, 8, 9, 0, time.UTC)
	e.importAndCommit(tn, map[string]string{
		"lib/dated/SKILL.md":   skillDoc("dated", "Dated."),
		"lib/dated/notes.md":   "notes",
		"lib/undated/SKILL.md": skillDoc("undated", "Undated."),
	}, map[string]int64{"lib/dated/SKILL.md": ms(old.Add(time.Hour)), "lib/dated/notes.md": ms(old), "lib/undated/SKILL.md": 0})
	tl := e.timeline(tn, "")
	cases := map[string]struct {
		at     time.Time
		approx bool
	}{"built": {t0, false}, "dated": {old, true}, "undated": {t0, false}}
	for slug, w := range cases {
		it, ok := itemOf(tl, slug)
		if !ok || !it.AppearedAt.Equal(w.at) || it.Approx != w.approx {
			t.Fatalf("%s: %+v, want appeared_at %v approx %v", slug, it, w.at, w.approx)
		}
	}
	if tl.Items[0].Slug != "dated" || !tl.FirstAt.Equal(old) {
		t.Fatalf("the imported history isn't first: %+v", tl.Items[0])
	}
	if o, approx, _, _ := e.skillTimes(tn.ws, "undated"); o != nil || approx {
		t.Fatalf("undated origin %v approx %v", o, approx)
	}
}

func TestTimelineTenancy(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("tl-a"), e.tenant("tl-b")
	for _, s := range []string{"a-one", "a-two", "a-three"} {
		e.create(a, s, "A's.", "Sales", "Calls")
	}
	want(t, e.patch(a, a.admin, "a-three", map[string]any{"status": "archived"}), http.StatusOK)
	e.create(b, "b-only", "B's.", "Ops", "Admin")
	tl := e.timeline(b, "")
	if len(tl.Items) != 1 || tl.Items[0].Slug != "b-only" {
		t.Fatalf("B sees %+v", tl.Items)
	}
	if tl := e.timeline(a, ""); len(tl.Items) != 3 {
		t.Fatalf("A sees %d items", len(tl.Items))
	}
	// A's member asking with B's workspace: 404, nothing of B's.
	r := e.do(http.MethodGet, api+"/skills/timeline", &a.member, b.ws, nil)
	want(t, r, http.StatusNotFound)
	if bytes.Contains(r.body, []byte("b-only")) {
		t.Fatalf("leaked: %s", r.body)
	}
	// A raw read as fos_app with A's settings sees none of B's rows.
	ctx := context.Background()
	tx, err := fostest.AppFor(t, e.pool).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true)`, a.ws.String()); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_skills WHERE workspace_id <> $1`, a.ws).Scan(&n); err != nil || n != 0 {
		t.Fatalf("fos_app saw %d foreign skills (%v)", n, err)
	}
}

// ---- W07-13: the import keeps file times ----

func TestImportOriginCreatedAt(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("origin")
	e.setNow(t0)
	// 79 files: 13 skills of 6 files each, plus a README outside them. Each
	// skill's earliest file is a different one of its six.
	files := map[string]string{"lib/README.md": "Not a skill."}
	lm := map[string]int64{"lib/README.md": ms(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC))}
	wantOrigin := map[string]time.Time{}
	names := []string{"SKILL.md", "GROUP", "refs/a.md", "refs/b.md", "scripts/run.sh", "notes.txt"}
	for i := 0; i < 13; i++ {
		slug := fmt.Sprintf("hist-%02d", i)
		base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(i) * 24 * time.Hour)
		for j, n := range names {
			p := "lib/" + slug + "/" + n
			switch n {
			case "SKILL.md":
				files[p] = skillDoc(slug, "Skill "+slug+".")
			case "GROUP":
				files[p] = "History/Batch " + strconv.Itoa(i%3) + "\n"
			default:
				files[p] = "file " + p
			}
			// File j is (j - i%6) mod 6 hours after the base, so file i%6 is the earliest.
			off := ((j - i%6) + 6) % 6
			lm[p] = ms(base.Add(time.Duration(off)*time.Hour + 123*time.Millisecond))
		}
		wantOrigin[slug] = base.Add(123 * time.Millisecond)
	}
	if len(files) != 79 {
		t.Fatalf("%d files", len(files))
	}
	e.importAndCommit(tn, files, lm)
	for slug, w := range wantOrigin {
		o, approx, _, created := e.skillTimes(tn.ws, slug)
		if o == nil || !o.Equal(w) || !approx || !created.Equal(t0) {
			t.Fatalf("%s: origin %v approx %v created %v, want origin %v", slug, o, approx, created, w)
		}
	}
	// The replay plays the history in order, not as one burst at t0.
	tl := e.timeline(tn, "")
	if len(tl.Items) != 13 || tl.Items[0].Slug != "hist-00" || tl.Items[12].Slug != "hist-12" || !tl.Items[5].Approx {
		t.Fatalf("timeline %+v", tl.Items)
	}
	// No times sent: origin stays null and approx false.
	e.importAndCommit(tn, map[string]string{"x/plain/SKILL.md": skillDoc("plain", "Plain.")}, nil)
	if o, approx, _, _ := e.skillTimes(tn.ws, "plain"); o != nil || approx {
		t.Fatalf("plain origin %v approx %v", o, approx)
	}
	// A clock ahead of the server's can't put a skill in the future.
	e.importAndCommit(tn, map[string]string{"x/ahead/SKILL.md": skillDoc("ahead", "Ahead.")}, map[string]int64{"x/ahead/SKILL.md": ms(t0.Add(72 * time.Hour))})
	if o, approx, _, _ := e.skillTimes(tn.ws, "ahead"); o == nil || !o.Equal(t0) || !approx {
		t.Fatalf("ahead origin %v approx %v", o, approx)
	}
	// An update of an existing skill keeps its origin, even with older file
	// times.
	upd, updLM := map[string]string{}, map[string]int64{}
	for p, c := range files {
		if strings.HasPrefix(p, "lib/hist-00/") {
			upd[p], updLM[p] = c, ms(time.Date(2019, 1, 1, 0, 0, 0, 0, time.UTC))
		}
	}
	upd["lib/hist-00/SKILL.md"] = skillDoc("hist-00", "Changed.")
	r := e.importWithTimes(tn, upd, updLM)
	want(t, r, http.StatusCreated)
	var imp skills.ImportCreated
	r.json(t, &imp)
	want(t, e.do(http.MethodPost, api+"/skills/import/"+imp.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{"update_changed": true}), http.StatusOK)
	if sk := e.get(tn, "hist-00"); sk.Description != "Changed." {
		t.Fatalf("the update didn't land: %+v", sk.SkillSummary)
	}
	if o, _, _, _ := e.skillTimes(tn.ws, "hist-00"); o == nil || !o.Equal(wantOrigin["hist-00"]) {
		t.Fatalf("an update moved the origin to %v", o)
	}
	// Bad fields.
	doc := skillDoc("bad", "Bad.")
	wantErr(t, e.postImport(tn, &tn.manager, []string{"b/bad/SKILL.md", "b/bad/x.md"}, []string{doc, "x"}, []string{"1"}), http.StatusBadRequest, "last_modified_mismatch")
	wantErr(t, e.postImport(tn, &tn.manager, []string{"b/bad/SKILL.md"}, []string{doc}, []string{"last tuesday"}), http.StatusBadRequest, "invalid_last_modified")
}

// ---- W07-14: view prefs ----

func (e *env) prefs(tn tenant, u fostest.User) skills.ViewPrefs {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/skills/view-prefs", &u, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var p skills.ViewPrefs
	r.json(e.t, &p)
	return p
}

func (e *env) putPrefs(tn tenant, u fostest.User, body any) resp {
	e.t.Helper()
	return e.do(http.MethodPut, api+"/skills/view-prefs", &u, tn.ws, body)
}

func TestSkillsViewPrefsOwnRow(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("prefs")
	def := skills.ViewPrefs{Layout: "auto", GroupBy: "domain"}
	if p := e.prefs(tn, tn.member); p != def {
		t.Fatalf("defaults %+v", p)
	}
	if n := e.count(`SELECT count(*) FROM fos_skills_view_prefs WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatalf("a read wrote %d rows", n)
	}
	r := e.putPrefs(tn, tn.member, map[string]any{"layout": "columns"})
	want(t, r, http.StatusOK)
	var p skills.ViewPrefs
	r.json(t, &p)
	if p != (skills.ViewPrefs{Layout: "columns", GroupBy: "domain"}) {
		t.Fatalf("put %+v", p)
	}
	want(t, e.putPrefs(tn, tn.member, map[string]any{"group_by": "agent"}), http.StatusOK)
	mine := skills.ViewPrefs{Layout: "columns", GroupBy: "agent"}
	if p := e.prefs(tn, tn.member); p != mine {
		t.Fatalf("partial put kept %+v", p)
	}
	// A second user reads the defaults, not the first's row, and their own
	// save leaves the first's alone.
	if p := e.prefs(tn, tn.manager); p != def {
		t.Fatalf("the manager read %+v", p)
	}
	want(t, e.putPrefs(tn, tn.manager, map[string]any{"layout": "radial"}), http.StatusOK)
	if p := e.prefs(tn, tn.manager); p != (skills.ViewPrefs{Layout: "radial", GroupBy: "domain"}) {
		t.Fatalf("manager %+v", p)
	}
	if p := e.prefs(tn, tn.member); p != mine {
		t.Fatalf("the manager's save changed the member's row: %+v", p)
	}
	var layout, group string
	if err := e.pool.QueryRow(context.Background(), `SELECT layout, group_by FROM fos_skills_view_prefs WHERE workspace_id = $1 AND user_id = $2`, tn.ws, tn.member.ID).Scan(&layout, &group); err != nil || layout != "columns" || group != "agent" {
		t.Fatalf("member row %s %s %v", layout, group, err)
	}
	// Under RLS as the manager: one row visible, and the member's row can't
	// be read, overwritten or forged.
	ctx := context.Background()
	tx, err := fostest.AppFor(t, e.pool).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, tn.ws.String(), tn.manager.ID); err != nil {
		t.Fatal(err)
	}
	var seen int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_skills_view_prefs`).Scan(&seen); err != nil || seen != 1 {
		t.Fatalf("the manager sees %d rows (%v)", seen, err)
	}
	tag, err := tx.Exec(ctx, `UPDATE fos_skills_view_prefs SET layout = 'auto' WHERE user_id = $1`, tn.member.ID)
	if err != nil || tag.RowsAffected() != 0 {
		t.Fatalf("overwrote the member's row: %v %v", tag, err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO fos_skills_view_prefs (workspace_id, user_id) VALUES ($1, $2)`, tn.ws, "someone-else"); err == nil {
		t.Fatal("wrote a row for another user")
	}
	_ = tx.Rollback(ctx)
	// Bad values.
	wantErr(t, e.putPrefs(tn, tn.member, map[string]any{"layout": "sideways"}), http.StatusBadRequest, "invalid_layout")
	wantErr(t, e.putPrefs(tn, tn.member, map[string]any{"group_by": "colour"}), http.StatusBadRequest, "invalid_group_by")
	wantErr(t, e.putPrefs(tn, tn.member, map[string]any{"layout": 3}), http.StatusBadRequest, "invalid_body")
	if p := e.prefs(tn, tn.member); p != mine {
		t.Fatalf("a refused save changed the row: %+v", p)
	}
	// Another workspace starts from the defaults.
	other := e.tenant("prefs-b")
	fostest.AddMember(t, e.pool, other.ws, tn.member, "member")
	if p := e.prefs(other, tn.member); p != def {
		t.Fatalf("the member's prefs crossed workspaces: %+v", p)
	}
}

// ---- W07-10: skills.moved ----

func TestSkillsMovedEvent(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("moved")
	e.create(tn, "mover", "Moves around.", "Sales", "Calls")
	if evs := e.events(tn.ws, "skills.created"); len(evs) != 1 || evs[0]["domain"] != "Sales" || evs[0]["group"] != "Calls" || evs[0]["slug"] != "mover" {
		t.Fatalf("skills.created %v", evs)
	}
	want(t, e.patch(tn, tn.manager, "mover", map[string]any{"group": "Demos"}), http.StatusOK)
	evs := e.events(tn.ws, "skills.moved")
	if len(evs) != 1 {
		t.Fatalf("%d skills.moved after a group change", len(evs))
	}
	from, _ := evs[0]["from"].(map[string]any)
	to, _ := evs[0]["to"].(map[string]any)
	if evs[0]["slug"] != "mover" || from["domain"] != "Sales" || from["group"] != "Calls" || to["domain"] != "Sales" || to["group"] != "Demos" {
		t.Fatalf("skills.moved %v", evs[0])
	}
	versions := len(e.events(tn.ws, "skills.version_added"))
	want(t, e.patch(tn, tn.manager, "mover", map[string]any{"description": "Moves around less."}), http.StatusOK)
	if n := len(e.events(tn.ws, "skills.moved")); n != 1 {
		t.Fatalf("a description change emitted skills.moved (%d)", n)
	}
	if n := len(e.events(tn.ws, "skills.version_added")); n != versions+1 {
		t.Fatalf("the description change wrote %d versions", n-versions)
	}
	// The same placement again is no move; a domain change is.
	want(t, e.patch(tn, tn.manager, "mover", map[string]any{"group": "Demos"}), http.StatusOK)
	want(t, e.patch(tn, tn.manager, "mover", map[string]any{"domain": "Ops", "group": "Admin"}), http.StatusOK)
	evs = e.events(tn.ws, "skills.moved")
	if len(evs) != 2 {
		t.Fatalf("%d skills.moved, want 2", len(evs))
	}
	from, _ = evs[1]["from"].(map[string]any)
	to, _ = evs[1]["to"].(map[string]any)
	if from["domain"] != "Sales" || from["group"] != "Demos" || to["domain"] != "Ops" || to["group"] != "Admin" {
		t.Fatalf("second move %v", evs[1])
	}
	// The registry follows the move.
	if sk := e.get(tn, "mover"); sk.Domain != "Ops" || sk.Group != "Admin" {
		t.Fatalf("after the move %+v", sk.SkillSummary)
	}
}

// ---- view=skills additions ----

func TestSkillsViewDomainsMeta(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("domains")
	sales, ops := e.dept(tn, "Sales", 1), e.dept(tn, "Ops", 2)
	rep, op := e.agent(tn, "Rep", &sales), e.agent(tn, "Operator", &ops)
	e.setNow(t0)
	for _, s := range [][3]string{
		{"pitch", "Sales", "Calls"}, {"follow-up", "Sales", "Calls"}, {"demo", "Sales", "Demos"},
		{"filing", "Ops", "Admin"}, {"gone", "Ops", "Admin"},
		{"alpha-one", "Alpha", "Y"}, {"alpha-two", "Alpha", "X"},
	} {
		e.create(tn, s[0], "Does "+s[0]+".", s[1], s[2])
	}
	old := time.Date(2024, 2, 3, 4, 5, 6, 0, time.UTC)
	e.importAndCommit(tn, map[string]string{"lib/ledger/SKILL.md": skillDoc("ledger", "Ledger."), "lib/ledger/GROUP": "Ops/Admin\n"},
		map[string]int64{"lib/ledger/SKILL.md": ms(old), "lib/ledger/GROUP": ms(old.Add(time.Hour))})
	// pitch is drawn twice (once per sector); it counts once.
	e.link(tn, "pitch", rep.ID, "")
	e.link(tn, "pitch", op.ID, "")
	e.link(tn, "filing", op.ID, "")
	want(t, e.patch(tn, tn.admin, "gone", map[string]any{"status": "archived"}), http.StatusOK)

	p := e.graph(tn, "skills")
	for _, id := range []string{skillID("pitch", sales.String()), skillID("pitch", ops.String()), skillID("demo", "unassigned")} {
		n, ok := p.node(id)
		if !ok {
			t.Fatalf("no node %s: %v", id, p.ids("skill"))
		}
		at, _ := time.Parse(time.RFC3339Nano, fmt.Sprint(n.Data["appeared_at"]))
		if !at.Equal(t0) || n.Data["approx"] != false || n.Data["domain"] == nil || n.Data["group"] == nil || n.Data["status"] == nil {
			t.Fatalf("%s data %v", id, n.Data)
		}
	}
	if n, ok := p.node(skillID("ledger", "unassigned")); !ok || n.Data["approx"] != true || n.Data["appeared_at"] != old.Format(time.RFC3339Nano) {
		t.Fatalf("ledger %+v", n.Data)
	}
	got, _ := json.Marshal(p.Meta["domains"])
	wantJSON := `[{"count":3,"groups":[{"count":2,"name":"Calls"},{"count":1,"name":"Demos"}],"name":"Sales"},` +
		`{"count":2,"groups":[{"count":1,"name":"X"},{"count":1,"name":"Y"}],"name":"Alpha"},` +
		`{"count":2,"groups":[{"count":2,"name":"Admin"}],"name":"Ops"}]`
	if string(got) != wantJSON {
		t.Fatalf("meta.domains\n got %s\nwant %s", got, wantJSON)
	}
	// Other views' meta carries no domains.
	if k := e.graph(tn, "knowledge"); k.Meta["domains"] != nil {
		t.Fatalf("view=knowledge meta has domains: %v", k.Meta["domains"])
	}
	// An empty workspace: domains is [], not missing.
	empty := e.tenant("domains-empty")
	if d, ok := e.graph(empty, "skills").Meta["domains"].([]any); !ok || len(d) != 0 {
		t.Fatalf("empty domains %v", d)
	}
}

// ---- W07-23: shapes ----

func TestW07Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("w07shapes")
	sales := e.dept(tn, "Sales", 1)
	rep := e.agent(tn, "Rep", &sales)
	e.create(tn, "shape-a", "A.", "Sales", "Calls")
	e.create(tn, "shape-b", "B.", "Sales", "Demos")
	e.link(tn, "shape-a", rep.ID, "")
	want(t, e.patch(tn, tn.admin, "shape-b", map[string]any{"status": "archived"}), http.StatusOK)
	want(t, e.patch(tn, tn.admin, "shape-b", map[string]any{"status": "live"}), http.StatusOK)
	want(t, e.patch(tn, tn.admin, "shape-b", map[string]any{"status": "archived"}), http.StatusOK)
	want(t, e.patch(tn, tn.manager, "shape-a", map[string]any{"group": "Closing"}), http.StatusOK)
	ir := e.importWithTimes(tn, map[string]string{"f/dated/SKILL.md": skillDoc("dated", "Dated.")}, map[string]int64{"f/dated/SKILL.md": 1700000000000})
	want(t, ir, http.StatusCreated)
	var imp skills.ImportCreated
	ir.json(t, &imp)

	P := api
	m := &tn.member
	calls := []struct {
		method, path, specPath, code string
		body                         any
	}{
		{"POST", P + "/skills/import/" + imp.ImportID.String() + "/commit", P + "/skills/import/{id}/commit", "200", map[string]any{}},
		{"GET", P + "/skills/timeline", P + "/skills/timeline", "200", nil},
		{"GET", P + "/skills/timeline?from=2020-01-01T00:00:00Z", P + "/skills/timeline", "200", nil},
		{"GET", P + "/skills/timeline?from=soon", P + "/skills/timeline", "400", nil},
		{"GET", P + "/skills/view-prefs", P + "/skills/view-prefs", "200", nil},
		{"PUT", P + "/skills/view-prefs", P + "/skills/view-prefs", "200", map[string]any{"layout": "radial"}},
		{"PUT", P + "/skills/view-prefs", P + "/skills/view-prefs", "200", map[string]any{}},
		{"PUT", P + "/skills/view-prefs", P + "/skills/view-prefs", "400", map[string]any{"group_by": "mood"}},
		{"GET", P + "/skills/view-prefs", P + "/skills/view-prefs", "200", nil},
		{"GET", P + "/graph?view=skills", P + "/graph", "200", nil},
	}
	for _, c := range calls {
		u := m
		if strings.HasSuffix(c.specPath, "/commit") {
			u = &tn.manager
		}
		got := e.do(c.method, c.path, u, tn.ws, c.body)
		if fmt.Sprint(got.code) != c.code {
			t.Fatalf("%s %s: %d %s", c.method, c.path, got.code, got.body)
		}
		var v any
		if err := json.Unmarshal(got.body, &v); err != nil {
			t.Fatalf("%s %s: %v", c.method, c.path, err)
		}
		for _, bad := range sp.check(sp.response(c.specPath, c.method, c.code), v, c.method+" "+c.path) {
			t.Error(bad)
		}
		if c.specPath == P+"/skills/timeline" && c.code == "200" {
			tl := v.(map[string]any)
			if items := tl["items"].([]any); len(items) != 3 {
				t.Fatalf("timeline items %v", items)
			}
		}
		if c.specPath == P+"/graph" {
			if d, _ := v.(map[string]any)["meta"].(map[string]any)["domains"].([]any); len(d) == 0 {
				t.Fatal("view=skills meta has no domains")
			}
		}
	}
	// An empty timeline (first_at null) keeps its shape too.
	empty := e.tenant("w07shapes-empty")
	er := e.do(http.MethodGet, P+"/skills/timeline", &empty.member, empty.ws, nil)
	want(t, er, http.StatusOK)
	var ev any
	_ = json.Unmarshal(er.body, &ev)
	for _, bad := range sp.check(sp.response(P+"/skills/timeline", "GET", "200"), ev, "GET timeline (empty)") {
		t.Error(bad)
	}
	// The import's dry run report (with last_modified sent) keeps its shape.
	var v any
	_ = json.Unmarshal(ir.body, &v)
	for _, bad := range sp.check(sp.response(P+"/skills/import", "POST", "201"), v, "POST import") {
		t.Error(bad)
	}
	// Event data: skills.moved matches SkillsMovedEvent; created, archived
	// and restored carry slug, domain and group.
	moved := e.events(tn.ws, "skills.moved")
	if len(moved) != 1 {
		t.Fatalf("%d skills.moved", len(moved))
	}
	for _, bad := range sp.check(sp.resolve("#/components/schemas/SkillsMovedEvent"), any(moved[0]), "skills.moved") {
		t.Error(bad)
	}
	place := sp.resolve("#/components/schemas/SkillPlacementRef")
	for _, typ := range []string{"skills.created", "skills.archived", "skills.restored"} {
		evs := e.events(tn.ws, typ)
		if len(evs) == 0 {
			t.Fatalf("no %s", typ)
		}
		for _, ev := range evs {
			if s, _ := ev["slug"].(string); s == "" {
				t.Errorf("%s without slug: %v", typ, ev)
			}
			for _, bad := range sp.check(place, any(map[string]any{"domain": ev["domain"], "group": ev["group"]}), typ) {
				t.Error(bad)
			}
		}
	}
}

// ---- W07-24: roles ----

func TestW07RoleMatrix(t *testing.T) {
	e := newEnv(t)
	n := 0
	for _, r := range e.d.Routes.All() {
		if !w07Routes[r.Method+" "+r.Path] {
			continue
		}
		n++
		wantClass := platform.ClassRead
		if r.Method == http.MethodPut {
			wantClass = platform.ClassWrite
		}
		if r.Module != "skills" || r.MinRole != platform.RoleMember || r.Class != wantClass || r.Kind != platform.KindSession {
			t.Errorf("%s %s: module %s min %s class %s kind %s", r.Method, r.Path, r.Module, r.MinRole, r.Class, r.Kind)
		}
	}
	if n != len(w07Routes) {
		t.Fatalf("%d W07 routes registered, want %d", n, len(w07Routes))
	}
	tn := e.tenant("w07roles")
	viewer := fostest.NewUser(t, e.pool, "w07roles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "/skills/timeline", nil},
		{http.MethodGet, "/skills/view-prefs", nil},
		{http.MethodPut, "/skills/view-prefs", map[string]any{"layout": "radial"}},
	} {
		wantErr(t, e.do(c.method, api+c.path, &viewer, tn.ws, c.body), http.StatusForbidden, "role_required")
		want(t, e.do(c.method, api+c.path, nil, tn.ws, c.body), http.StatusUnauthorized)
	}
	if n := e.count(`SELECT count(*) FROM fos_skills_view_prefs WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatalf("a refused save wrote %d rows", n)
	}
	layouts := []string{"radial", "columns", "auto", "radial"}
	groups := []string{"department", "agent", "domain", "agent"}
	users := []fostest.User{tn.member, tn.manager, tn.admin, tn.owner}
	for i, u := range users {
		want(t, e.do(http.MethodGet, api+"/skills/timeline", &u, tn.ws, nil), http.StatusOK)
		want(t, e.do(http.MethodGet, api+"/skills/view-prefs", &u, tn.ws, nil), http.StatusOK)
		want(t, e.putPrefs(tn, u, map[string]any{"layout": layouts[i], "group_by": groups[i]}), http.StatusOK)
	}
	// Each write touched only its caller's row.
	for i, u := range users {
		if p := e.prefs(tn, u); p != (skills.ViewPrefs{Layout: layouts[i], GroupBy: groups[i]}) {
			t.Fatalf("user %d reads %+v", i, p)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_skills_view_prefs WHERE workspace_id = $1`, tn.ws); n != len(users) {
		t.Fatalf("%d rows, want %d", n, len(users))
	}
}
