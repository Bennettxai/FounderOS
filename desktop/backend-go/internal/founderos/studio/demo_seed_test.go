package studio_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

func demoStudio(t *testing.T) (*env, uuid.UUID, *world.World) {
	t.Helper()
	e := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{} }) // nothing install-wide: a demo needs no fakes on
	t.Cleanup(studio.UseDemoPack(demoPackForTest))
	demo := fostest.NewDemoWorkspace(t, e.pool, e.owner, e.ws)
	w, err := world.Generate(42, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if err := studio.DemoSeed(platform.JobScope(context.Background(), demo, "demo.generate"), e.d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("Studio DemoSeed took %s", time.Since(start).Round(time.Millisecond))
	return e, demo, w
}

func (e *env) demoGet(path string, ws uuid.UUID) (int, []byte) {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/fos/studio"+path, nil)
	req.AddCookie(e.owner.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w.Code, w.Body.Bytes()
}

func (e *env) countIn(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func noDenyWords(t *testing.T, where string, raw []byte) {
	t.Helper()
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("%s: %v: %s", where, err, raw)
	}
	var walk func(k string, v any)
	walk = func(k string, v any) {
		switch x := v.(type) {
		case string:
			if k == "kind" || k == "status" || k == "stage" || k == "state" || k == "source" {
				return
			}
			if d, ok := world.ContainsDenyWord(x); ok {
				t.Errorf("%s: %s=%q shows %q", where, k, x, d)
			}
		case []any:
			for _, y := range x {
				walk(k, y)
			}
		case map[string]any:
			for kk, y := range x {
				walk(kk, y)
			}
		}
	}
	walk("", v)
}

// TestDemoSeed (W12-12, W12-13): the Studio seed's counts match the world,
// through Studio's own read routes, in the demo workspace only.
func TestDemoSeed(t *testing.T) {
	e, demo, w := demoStudio(t)
	ctx := context.Background()
	if err := studio.DemoSeed(platform.JobScope(ctx, e.ws, "demo.generate"), e.d, w); err == nil {
		t.Fatal("DemoSeed ran on a real workspace")
	}
	// Running it again writes nothing more.
	before := e.countIn(`SELECT count(*) FROM fos_studio_edits WHERE workspace_id = $1`, demo)
	if err := studio.DemoSeed(platform.JobScope(ctx, demo, "demo.generate"), e.d, w); err != nil {
		t.Fatal(err)
	}
	if after := e.countIn(`SELECT count(*) FROM fos_studio_edits WHERE workspace_id = $1`, demo); after != before || after != len(w.Edits) {
		t.Fatalf("edits %d then %d, world %d", before, after, len(w.Edits))
	}
	lists := map[string]int{"/styles": len(w.Styles), "/assets": len(w.Assets), "/shoots?limit=200": len(w.Shoots)}
	for path, want := range lists {
		code, raw := e.demoGet(path, demo)
		var items []any
		if code != 200 || json.Unmarshal(raw, &items) != nil {
			var wrapped struct {
				Items []any `json:"items"`
			}
			if code != 200 || json.Unmarshal(raw, &wrapped) != nil {
				t.Fatalf("%s: %d %s", path, code, raw)
			}
			items = wrapped.Items
		}
		if len(items) != want {
			t.Errorf("%s: %d items, world %d", path, len(items), want)
		}
		noDenyWords(t, path, raw)
	}
	posted := 0
	for _, x := range w.Edits {
		if x.State == "posted" {
			posted++
		}
	}
	if n := e.countIn(`SELECT count(*) FROM fos_studio_edits WHERE workspace_id = $1 AND stage = 'posted'`, demo); n != posted {
		t.Errorf("posted edits %d, world %d", n, posted)
	}
	// Each posted edit is one owned post: the same platform and day.
	if n := e.countIn(`SELECT count(*) FROM fos_studio_posts WHERE workspace_id = $1`, demo); n != posted {
		t.Errorf("posts %d, posted edits %d", n, posted)
	}
	for _, x := range w.Edits {
		if x.State != "posted" {
			continue
		}
		p, _ := w.PostByKey(x.Post)
		if n := e.countIn(`SELECT count(*) FROM fos_studio_posts sp JOIN fos_studio_edits ed ON ed.id = sp.edit_id
			WHERE sp.workspace_id = $1 AND ed.name = $2 AND sp.platform = $3 AND sp.posted_on = $4::date`, demo, x.Name, p.Platform, p.At); n != 1 {
			t.Errorf("edit %s: %d posts for %s on %s", x.Key, n, p.Platform, p.At.Format("2006-01-02"))
		}
	}
	// The queue: one running, three waiting, two in review.
	code, raw := e.demoGet("/queue", demo)
	var q struct {
		Running []any `json:"running"`
		Next    []any `json:"next"`
		Waiting []any `json:"waiting"`
		Review  []any `json:"review"`
	}
	if code != 200 || json.Unmarshal(raw, &q) != nil {
		t.Fatalf("queue %d %s", code, raw)
	}
	if len(q.Running) != 1 || len(q.Next)+len(q.Waiting) != 3 || len(q.Review) != 2 {
		t.Errorf("queue: %d running, %d waiting, %d review", len(q.Running), len(q.Next)+len(q.Waiting), len(q.Review))
	}
	noDenyWords(t, "queue", raw)
	if code, raw := e.demoGet("/calendar?month="+w.AsOf.Format("2006-01"), demo); code != 200 {
		t.Errorf("calendar %d %s", code, raw)
	} else {
		noDenyWords(t, "calendar", raw)
	}
	if n := e.countIn(`SELECT count(*) FROM fos_studio_entries WHERE workspace_id = $1`, demo); n < 10 {
		t.Errorf("calendar entries %d", n)
	}
	if n := e.countIn(`SELECT count(*) FROM fos_studio_ideas WHERE workspace_id = $1`, demo); n != len(w.Ideas) {
		t.Errorf("ideas %d, world %d", n, len(w.Ideas))
	}
	// Nothing was written to the real workspace beside it.
	for _, tbl := range []string{"fos_studio_edits", "fos_studio_styles", "fos_studio_assets", "fos_studio_shoots", "fos_studio_clips", "fos_studio_posts", "fos_studio_jobs", "fos_studio_ideas"} {
		if n := e.countIn(`SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, e.ws); n != 0 {
			t.Errorf("%s: %d rows in the real workspace", tbl, n)
		}
	}
}

// TestEveryDemoMediaRowResolves (W12-14): every Studio row that points at
// media points at an object in storage under the demo workspace, with the
// recorded hash.
func TestEveryDemoMediaRowResolves(t *testing.T) {
	e, demo, _ := demoStudio(t)
	ctx := context.Background()
	st := storage.From(e.d)
	rows, err := e.pool.Query(ctx, `
		SELECT k, NULL FROM (SELECT unnest(ARRAY[poster_key, thumb_key, loop_key]) AS k FROM fos_studio_styles WHERE workspace_id = $1) a
		UNION ALL SELECT poster_key, NULL FROM fos_studio_style_versions WHERE workspace_id = $1
		UNION ALL SELECT storage_key, NULL FROM fos_studio_assets WHERE workspace_id = $1
		UNION ALL SELECT poster_key, NULL FROM fos_studio_shoots WHERE workspace_id = $1
		UNION ALL SELECT storage_key, sha256 FROM fos_studio_clips WHERE workspace_id = $1
		UNION ALL SELECT video_key, NULL FROM fos_studio_versions WHERE workspace_id = $1
		UNION ALL SELECT poster_key, NULL FROM fos_studio_versions WHERE workspace_id = $1`, demo)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	n := 0
	seen := map[string]bool{}
	for rows.Next() {
		var key, sum *string
		if err := rows.Scan(&key, &sum); err != nil {
			t.Fatal(err)
		}
		if key == nil {
			t.Error("a media column is empty")
			continue
		}
		n++
		p, err := storage.ParseKey(*key)
		if err != nil || p.WorkspaceID != demo {
			t.Errorf("%s: not under the demo workspace (%v)", *key, err)
			continue
		}
		rc, obj, err := st.Get(ctx, *key, nil)
		if err != nil || obj.Size == 0 {
			t.Errorf("%s doesn't resolve: %v", *key, err)
			continue
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		h := sha256.Sum256(b)
		hs := hex.EncodeToString(h[:])
		if sum != nil && *sum != hs {
			t.Errorf("%s: stored hash %s, recorded %s", *key, hs, *sum)
		}
		if seen[hs] {
			t.Errorf("%s repeats another object's bytes", *key)
		}
		seen[hs] = true
	}
	if n < 300 {
		t.Fatalf("only %d media rows", n)
	}
	t.Logf("%d media rows, every one stored", n)
}

// TestDemoAdvanceReadsViews (W12-18): the daily advance reads new views on
// the last three weeks' posts, once a day, and never in a real workspace.
func TestDemoAdvanceReadsViews(t *testing.T) {
	e, demo, w := demoStudio(t)
	ctx := context.Background()
	sum := func() int {
		return e.countIn(`SELECT coalesce(sum(views), 0)::int FROM fos_studio_posts WHERE workspace_id = $1`, demo)
	}
	before := sum()
	day := w.AsOf.AddDate(0, 0, 1)
	if err := studio.DemoAdvance(platform.JobScope(ctx, demo, "demo.advance"), e.d, w, day); err != nil {
		t.Fatal(err)
	}
	once := sum()
	if once <= before {
		t.Fatalf("views %d -> %d", before, once)
	}
	if err := studio.DemoAdvance(platform.JobScope(ctx, demo, "demo.advance"), e.d, w, day); err != nil {
		t.Fatal(err)
	}
	if sum() != once {
		t.Fatal("the same day read views twice")
	}
	if err := studio.DemoAdvance(platform.JobScope(ctx, e.ws, "demo.advance"), e.d, w, day); err == nil {
		t.Fatal("advance ran on a real workspace")
	}
}
