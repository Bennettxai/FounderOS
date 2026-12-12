package compute_test

// W13-15, W13-17, W13-20: the Editor's saves (ETag, If-Match, file_saved)
// and the relay's logging.

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// raw sends a files request with a raw body as the manager.
func (e *env) raw(method, path string, body []byte, headers ...string) *httptest.ResponseRecorder {
	e.t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.AddCookie(e.manager.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	req.Header.Set("Content-Type", "application/octet-stream")
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w
}

func TestFileETag(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("etag")
	files := e.s.Files(compute.SystemActor("t"), sb.ID)
	if _, err := files.Put(e.jobCtx(), "/workspace/a.txt", strings.NewReader("one")); err != nil {
		t.Fatal(err)
	}
	url := api + "/computers/" + sb.ID.String() + "/files/content?path=/workspace/a.txt"
	w := e.raw(http.MethodGet, url, nil)
	tag := w.Header().Get("ETag")
	if w.Code != 200 || tag != compute.FileETag([]byte("one")) || !strings.HasPrefix(tag, `"`) || len(tag) != 34 {
		t.Fatalf("GET %d etag %q", w.Code, tag)
	}
	if again := e.raw(http.MethodGet, url, nil).Header().Get("ETag"); again != tag {
		t.Fatalf("the tag isn't stable: %q then %q", tag, again)
	}
	if _, err := files.Put(e.jobCtx(), "/workspace/a.txt", strings.NewReader("two")); err != nil {
		t.Fatal(err)
	}
	if next := e.raw(http.MethodGet, url, nil).Header().Get("ETag"); next == tag {
		t.Fatal("a changed file kept its tag")
	}
	// Same bytes at a different size can't collide with a prefix.
	if compute.FileETag([]byte("ab")) == compute.FileETag([]byte("a")) {
		t.Fatal("tags collide")
	}
}

func TestPutIfMatch409(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("ifmatch")
	files := e.s.Files(compute.SystemActor("t"), sb.ID)
	if _, err := files.Put(e.jobCtx(), "/workspace/b.txt", strings.NewReader("base")); err != nil {
		t.Fatal(err)
	}
	url := api + "/computers/" + sb.ID.String() + "/files/content?path=/workspace/b.txt"
	opened := e.raw(http.MethodGet, url, nil).Header().Get("ETag")
	// Someone else changes it underneath.
	if _, err := files.Put(e.jobCtx(), "/workspace/b.txt", strings.NewReader("theirs")); err != nil {
		t.Fatal(err)
	}
	w := e.raw(http.MethodPut, url, []byte("mine"), "If-Match", opened)
	var conflict struct {
		Error struct {
			Code   string            `json:"code"`
			Detail map[string]string `json:"detail"`
		} `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &conflict)
	if w.Code != 409 || conflict.Error.Code != "file_changed" || conflict.Error.Detail["current_etag"] != compute.FileETag([]byte("theirs")) {
		t.Fatalf("stale save %d %s", w.Code, w.Body.String())
	}
	if got, _ := files.Get(e.jobCtx(), "/workspace/b.txt"); string(got) != "theirs" {
		t.Fatalf("a refused save wrote %q", got)
	}
	// Overwrite: the editor resends with the current tag.
	cur := compute.FileETag([]byte("theirs"))
	w = e.raw(http.MethodPut, url, []byte("mine"), "If-Match", cur)
	if w.Code != 201 || w.Header().Get("ETag") != compute.FileETag([]byte("mine")) || !strings.Contains(w.Body.String(), `"etag":`) {
		t.Fatalf("overwrite %d %s %v", w.Code, w.Body.String(), w.Header())
	}
	// A new file takes "new"; "new" on an existing file is a conflict.
	nu := api + "/computers/" + sb.ID.String() + "/files/content?path=/workspace/new.txt"
	if w := e.raw(http.MethodPut, nu, []byte("fresh"), "If-Match", compute.NewFileETag); w.Code != 201 {
		t.Fatalf("new file %d %s", w.Code, w.Body.String())
	}
	if w := e.raw(http.MethodPut, nu, []byte("again"), "If-Match", compute.NewFileETag); w.Code != 409 {
		t.Fatalf("new over existing %d %s", w.Code, w.Body.String())
	}
	// Unquoted tags are accepted too.
	if w := e.raw(http.MethodPut, url, []byte("mine2"), "If-Match", strings.Trim(compute.FileETag([]byte("mine")), `"`)); w.Code != 201 {
		t.Fatalf("unquoted tag %d %s", w.Code, w.Body.String())
	}
}

func TestPutWithoutIfMatchUnchanged(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("plainput")
	url := api + "/computers/" + sb.ID.String() + "/files/content?path=/workspace/c.bin"
	w := e.raw(http.MethodPut, url, []byte("payload"))
	if w.Code != 201 || w.Body.String() != `{"path":"/workspace/c.bin","size":7}` || w.Header().Get("ETag") != "" {
		t.Fatalf("M02 upload changed: %d %s %v", w.Code, w.Body.String(), w.Header())
	}
	// It overwrites without any check, as before.
	if w := e.raw(http.MethodPut, url, []byte("payload2")); w.Code != 201 {
		t.Fatalf("second upload %d", w.Code)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.file_saved'`, e.ws); n != 0 {
		t.Fatalf("an upload without If-Match recorded %d file_saved rows", n)
	}
}

func TestFileSaveRecordsActivityNoContent(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("saver")
	marker := "W13-CONTENT-MARKER-7f3a"
	url := api + "/computers/" + sb.ID.String() + "/files/content?path=/workspace/notes/plan.md"
	w := e.raw(http.MethodPut, url, []byte("# plan\n"+marker+"\n"), "If-Match", compute.NewFileETag)
	if w.Code != 201 {
		t.Fatalf("save %d %s", w.Code, w.Body.String())
	}
	var summary, data string
	if err := e.pool.QueryRow(context.Background(), `SELECT summary, data::text FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.file_saved'`, e.ws).Scan(&summary, &data); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(data, `"path": "/workspace/notes/plan.md"`) || !strings.Contains(data, `"size": 31`) {
		t.Fatalf("activity data %s", data)
	}
	if strings.Contains(data, marker) || strings.Contains(summary, marker) || strings.Contains(summary, "# plan") {
		t.Fatalf("the activity row holds the content: %q %s", summary, data)
	}
}

// logCapture swaps the default logger (FounderOS's d.Log is built on it)
// for one writing into a buffer.
type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logCapture) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logCapture) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func captureLogs(t *testing.T) *logCapture {
	t.Helper()
	c := &logCapture{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(c, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })
	return c
}

// openStream dials the exec stream through a real server as the manager,
// with extra cookies, and reads frames until it sees the prompt.
func openStream(t *testing.T, e *env, id string, extra ...*http.Cookie) (*websocket.Conn, func()) {
	t.Helper()
	srv := httptest.NewServer(e.engine)
	h := http.Header{}
	parts := []string{e.manager.Cookie().String()}
	for _, c := range extra {
		parts = append(parts, c.String())
	}
	h.Set("Cookie", strings.Join(parts, "; "))
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + api + "/computers/" + id + "/exec/stream?workspace_id=" + e.ws.String()
	ws, _, err := websocket.DefaultDialer.Dial(url, h)
	if err != nil {
		srv.Close()
		t.Fatal(err)
	}
	return ws, func() { _ = ws.Close(); srv.Close() }
}

// readUntil reads frames until one's data contains want.
func readUntil(t *testing.T, ws *websocket.Conn, want string) string {
	t.Helper()
	var all strings.Builder
	_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		var f miosa.ExecFrame
		if err := ws.ReadJSON(&f); err != nil {
			t.Fatalf("reading for %q: %v (so far %q)", want, err, all.String())
		}
		all.WriteString(f.Data)
		if strings.Contains(all.String(), want) {
			return all.String()
		}
	}
}

func TestRelayNeverLogsInput(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	sb := e.sandbox("nolog")
	ws, done := openStream(t, e, sb.ID.String())
	defer done()
	readUntil(t, ws, miosa.Prompt)
	marker := "W13INPUTMARKER91"
	// Raw keystrokes, one frame per key, as the interactive terminal sends.
	for _, r := range "echo " + marker + "\r" {
		if err := ws.WriteJSON(miosa.ExecFrame{Type: "stdin", Data: string(r)}); err != nil {
			t.Fatal(err)
		}
	}
	readUntil(t, ws, marker+"\r\n"+miosa.Prompt)
	_ = ws.WriteJSON(miosa.ExecFrame{Type: "resize", Rows: 40, Cols: 120})
	_ = ws.WriteJSON(miosa.ExecFrame{Type: "stdin", Data: "exit\r"})
	readUntil(t, ws, "")
	time.Sleep(100 * time.Millisecond)
	if strings.Contains(logs.String(), marker) {
		t.Fatalf("the relay logged terminal input:\n%s", logs.String())
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.terminal' AND data::text LIKE '%' || $2 || '%'`, e.ws, marker); n != 0 {
		t.Fatal("the terminal's activity row holds input")
	}
}

func TestRelayNeverLogsCookie(t *testing.T) {
	logs := captureLogs(t)
	e := newEnv(t)
	sb := e.sandbox("nocookie")
	marker := "W13COOKIEMARKER55"
	ws, done := openStream(t, e, sb.ID.String(), &http.Cookie{Name: "fos_probe", Value: marker})
	readUntil(t, ws, miosa.Prompt)
	_ = ws.WriteJSON(miosa.ExecFrame{Type: "stdin", Data: "exit\r"})
	done()
	// A refused upgrade (another workspace's member) logs nothing either.
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	h := http.Header{}
	h.Set("Cookie", e.member.Cookie().String()+"; fos_probe="+marker)
	h.Set("Authorization", "Bearer "+marker)
	_, _, _ = websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+api+"/computers/"+sb.ID.String()+"/exec/stream?workspace_id="+e.ws.String(), h)
	time.Sleep(100 * time.Millisecond)
	out := logs.String()
	if strings.Contains(out, marker) || strings.Contains(out, e.manager.Cookie().Value) {
		t.Fatalf("the relay logged a cookie or header:\n%s", out)
	}
}
