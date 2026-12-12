package studio_test

import (
	"bytes"
	"log/slog"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// §9 smoke: every GET /api/v1/fos/studio/** answers 200 on a seeded
// workspace (streams answer 200 and are cut off; export answers a file).
func TestStudioGetRoutes200(t *testing.T) {
	e := newEnv(t)
	e.cloudEnv([]byte("bundle"))
	f := e.fixture()
	ed := f.edits["review"][0]
	ids := map[string]string{
		"/edits/:id": ed.String(), "/shoots/:id": f.austin.String(), "/styles/:id": f.style.String(),
		"/jobs/:id": f.failed.String(), "/skills/:slug": "captions",
	}
	e.exec(`INSERT INTO fos_studio_skills (workspace_id, slug, version) VALUES ($1, 'captions', '000000000001')`, e.ws)
	ids["/footage/shots/:id"] = e.scalar(`SELECT id::text FROM fos_studio_shots WHERE workspace_id = $1 LIMIT 1`, e.ws)
	ids["/photos/:id"] = e.scalar(`SELECT id::text FROM fos_studio_photos WHERE workspace_id = $1 LIMIT 1`, e.ws)
	ids["/threads/:id/player"] = e.thread(e.owner, nil).String()
	idea := e.call("POST", "/ideas", e.manager, map[string]any{"title": "Smoke idea"})
	ideaID := idea.body["idea"].(map[string]any)["id"].(string)
	ids["/ideas/:id/links"] = ideaID
	ids["/imports/:id"] = e.scalar(`INSERT INTO fos_import_runs (workspace_id, source, source_sha256, mode, actor) VALUES ($1, 'glados', repeat('0', 64), 'dry', 'smoke') RETURNING id::text`, e.ws)
	run := e.call("POST", "/ideas/"+ideaID+"/angles", e.manager, map[string]any{"confirm": true})
	ids["/ideas/:id/angles/:run"] = ideaID + "|" + run.body["run_id"].(string)
	pr := e.postable("Smoke post")
	r := e.call("POST", "/edits/"+pr.String()+"/post-runs", e.manager, map[string]any{"caption": "c", "platforms": []string{"instagram"}})
	ids["/post-runs/:id"] = r.body["post_run"].(map[string]any)["id"].(string)
	param := regexp.MustCompile(`:[a-z_]+`)
	for _, ri := range e.d.Routes.All() {
		if ri.Method != "GET" || !strings.HasPrefix(ri.Path, platform.PrefixSession+"/studio/") {
			continue
		}
		rel := strings.TrimPrefix(ri.Path, platform.PrefixSession+"/studio")
		if strings.HasSuffix(rel, "/stream") {
			continue // covered by the stream tests
		}
		path := rel
		if param.MatchString(rel) {
			key := rel
			for _, suffix := range []string{"/files", "/compare", "/timeline"} {
				key = strings.TrimSuffix(key, suffix)
			}
			v, ok := ids[key]
			if !ok {
				t.Errorf("no smoke id for %s", rel)
				continue
			}
			parts := strings.Split(v, "|")
			i := 0
			path = param.ReplaceAllStringFunc(rel, func(string) string { p := parts[i%len(parts)]; i++; return p })
		}
		if rel == "/tracker/export" {
			path += "?sheet=posts&format=csv"
		}
		got := e.call("GET", path, e.owner, nil)
		if got.status != 200 {
			t.Errorf("GET %s: %d %s", path, got.status, got.raw)
		}
	}
	for _, q := range []string{"/tracker?sheet=posts", "/calendar?month=2026-11", "/edits/search?stage=raw,review&q=austin", "/footage/search?q=drone&semantic=1",
		"/team?state=editing", "/threads?archived=true", "/turns?since=2026-01-01T00:00:00Z", "/actions?tool=studio_add_note"} {
		if got := e.call("GET", q, e.owner, nil); got.status != 200 {
			t.Errorf("GET %s: %d %s", q, got.status, got.raw)
		}
	}
	if got := e.call("GET", "/queue", e.member, nil); got.status != 200 {
		t.Errorf("member queue %d", got.status)
	}
}

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) String() string              { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

// §9 security: machine tokens never appear in logs (provisioning writes the
// secrets file, workers call with their tokens, a bad token is refused).
func TestNoTokenInLogs(t *testing.T) {
	buf := &syncBuf{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(prev)
	e := newEnv(t)
	e.d.Log = slog.Default()
	e.cloudEnv(nil)
	want(t, e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 1, "size": "small", "confirm": true}), 201)
	m := e.mac("Log Mac", false)
	e.wcall("GET", "/studio/jobs/"+e.job("smoke", nil, nil).String()+"/inputs", m.token, nil)
	e.wcall("GET", "/studio/jobs?queue=1", m.token+"x", nil)
	req := httptest.NewRequest("GET", "/api/v1/fos-worker/studio/jobs", nil)
	req.Header.Set("Authorization", "Bearer "+m.token)
	e.send(req)
	t.Logf("%d bytes of log captured", len(buf.String()))
	if buf.String() == "" {
		t.Fatal("nothing was logged, so the check proves nothing")
	}
	if strings.Contains(buf.String(), "fosw_") || strings.Contains(buf.String(), m.token[len(m.token)-12:]) {
		t.Fatalf("a machine token reached the log:\n%s", buf.String())
	}
}
