package compute

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security/origins"
)

// The exec and file routes (M06-A04): exec over REST, the interactive shell
// over a WebSocket relay (browser <-> Go <-> FounderOS Compute; the key
// never reaches the browser), and /workspace files. Manager and up (§5.6).

// MaxUpload is the largest file PUT /files/content takes.
const MaxUpload = 2 << 30

type execBody struct {
	Command    string `json:"command"`
	TimeoutSec int    `json:"timeout_sec"`
}

func (h *handlers) exec(c *gin.Context) {
	id, ok := h.known(c)
	if !ok {
		return
	}
	var in execBody
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with command and timeout_sec."))
		return
	}
	out, err := h.s.Exec(c.Request.Context(), actorOf(c), id, in.Command, in.TimeoutSec)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// allowedOrigin is the exec stream's WebSocket origin check, the same rule as
// upstream's terminal (security/origins, W01-SEC-07b): the request's own host
// and ALLOWED_ORIGINS always; in development also localhost and 127.0.0.1 on
// the exact web port (FOS_WEB_PORT) and desktop port (FOS_DESKTOP_PORT), and
// app://localhost. Production accepts no loopback origin and no app://
// origin unless ALLOWED_ORIGINS names it (old packaged builds). A request
// with no Origin (not a browser) passes; the session and role still gate it.
func allowedOrigin(r *http.Request, cfg platform.Config) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	p := origins.FromEnv(os.Getenv)
	p.Production = cfg.IsProduction()
	if cfg.WebPort > 0 {
		p.DevPorts[0] = cfg.WebPort
	}
	return p.Allow(o, r.Host)
}

// execStream is GET /computers/:id/exec/stream: every check runs before the
// upgrade, so another workspace's id is a 404 and a missing role a 403.
func (h *handlers) execStream(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	a := actorOf(c)
	ctx := c.Request.Context()
	comp, err := h.s.relayTarget(ctx, a, id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !websocket.IsWebSocketUpgrade(c.Request) {
		platform.Fail(c, platform.BadRequest("websocket_required", "This route is a WebSocket: open it with an upgrade."))
		return
	}
	// T-37, T-40: a terminal session's stream (exec_session.go).
	var sess *ExecSession
	if q := c.Query("session"); q != "" {
		sid, err := uuid.Parse(q)
		hook := h.s.execSessions()
		if err != nil || hook == nil {
			platform.Fail(c, platform.NotFound())
			return
		}
		if sess, err = hook(ctx, comp.ID, sid); err != nil {
			platform.Fail(c, err)
			return
		}
	}
	kind := "computer"
	if comp.Kind == KindSandbox {
		kind = "sandbox"
	}
	up, err := h.s.client().ExecStream(context.WithoutCancel(ctx), kind, *comp.ProviderID)
	if err != nil {
		platform.Fail(c, providerError(err))
		return
	}
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return allowedOrigin(r, h.s.d.Config) }}
	ws, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		_ = up.Close()
		return
	}
	_, _ = h.s.d.Activity.Record(ctx, h.s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.terminal",
		SubjectKind: "computer", SubjectID: comp.ID.String(), Summary: "Opened a terminal on " + comp.Name + ".",
		Data: map[string]any{"id": comp.ID}})
	var tee func(miosa.ExecFrame)
	if sess != nil {
		tee = sess.Tee
		probe := func(ctx context.Context, cmd string) (string, error) {
			r, err := h.s.exec(ctx, comp, cmd, 10)
			return r.Stdout + r.Output, err
		}
		notice, err := WrapTmux(context.WithoutCancel(ctx), up, probe, sess.ID)
		if err != nil {
			_ = up.Close()
			_ = ws.Close()
			return
		}
		if notice != "" {
			_ = ws.WriteJSON(miosa.ExecFrame{Type: "stdout", Data: notice})
		}
	}
	relay(ws, up, tee)
}

// relay pumps frames both ways until either side closes. Browser frames are
// stdin, resize and close; machine frames go back as they come.
func relay(ws *websocket.Conn, up miosa.ExecConn, tee func(miosa.ExecFrame)) {
	var once sync.Once
	var wmu sync.Mutex
	done := make(chan struct{})
	finish := func() {
		once.Do(func() {
			close(done)
			_ = up.Close()
			wmu.Lock()
			_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
			wmu.Unlock()
			_ = ws.Close()
		})
	}
	write := func(f miosa.ExecFrame) error {
		wmu.Lock()
		defer wmu.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
		return ws.WriteJSON(f)
	}
	go func() {
		defer finish()
		for {
			f, err := up.Recv()
			if err != nil {
				_ = write(miosa.ExecFrame{Type: "close"})
				return
			}
			if f.Type == "stdout" || f.Type == "stderr" || f.Type == "error" {
				f.Data = miosa.ScrubVendor(f.Data)
			}
			if tee != nil {
				tee(f) // T-40: the view mirror's read-only copy
			}
			if err := write(f); err != nil || f.Type == "close" {
				return
			}
		}
	}()
	defer finish()
	ws.SetReadLimit(1 << 20)
	for {
		var f miosa.ExecFrame
		if err := ws.ReadJSON(&f); err != nil {
			return
		}
		switch f.Type {
		case "stdin", "resize":
			if err := up.Send(f); err != nil {
				_ = write(miosa.ExecFrame{Type: "error", Data: "The shell stopped answering."})
				return
			}
		case "close":
			_ = write(miosa.ExecFrame{Type: "close"})
			return
		default:
			_ = write(miosa.ExecFrame{Type: "error", Data: "Frames are stdin, resize or close."})
		}
		select {
		case <-done:
			return
		default:
		}
	}
}

// FileList is GET /computers/:id/files.
type FileList struct {
	Path  string      `json:"path"`
	Items []FileEntry `json:"items"`
}

func (h *handlers) files(c *gin.Context) {
	id, ok := h.known(c)
	if !ok {
		return
	}
	p := c.Query("path")
	if p == "" {
		p = WorkspaceRoot
	}
	items, err := h.s.ListFiles(c.Request.Context(), actorOf(c), id, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	clean, _ := CleanPath(p)
	c.JSON(http.StatusOK, FileList{Path: clean, Items: items})
}

func (h *handlers) download(c *gin.Context) {
	id, ok := h.known(c)
	if !ok {
		return
	}
	b, err := h.s.GetFile(c.Request.Context(), actorOf(c), id, c.Query("path"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	name := strings.NewReplacer(`"`, "", "\\", "", "\n", "", "\r", "").Replace(path.Base(c.Query("path")))
	c.Header("Content-Disposition", `attachment; filename="`+name+`"`)
	c.Header("Cache-Control", "no-store")
	c.Header("ETag", FileETag(b)) // W13-17: the Editor's save sends it back as If-Match
	c.Data(http.StatusOK, "application/octet-stream", b)
}

// FileETag is a file version's tag (W13-17): a hash of its size and bytes.
// MIOSA's file read returns no modified time, so the bytes are the version.
func FileETag(b []byte) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%d:", len(b))
	h.Write(b)
	return `"` + hex.EncodeToString(h.Sum(nil))[:32] + `"`
}

// NewFileETag is the If-Match value for a file that doesn't exist yet.
const NewFileETag = `"new"`

// MaxEditSave is the largest body a save with If-Match takes: the Editor
// opens text files up to 2 MB, and the check reads the body to tag it.
const MaxEditSave = 8 << 20

// normalETag accepts a tag with or without quotes and without a weak prefix.
func normalETag(v string) string {
	v = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(v), "W/"))
	if v == "" {
		return ""
	}
	if !strings.HasPrefix(v, `"`) {
		v = `"` + v + `"`
	}
	return v
}

type uploadResult struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	ETag string `json:"etag,omitempty"`
}

func (h *handlers) upload(c *gin.Context) {
	id, ok := h.known(c)
	if !ok {
		return
	}
	p, err := CleanPath(c.Query("path"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if c.Request.ContentLength > MaxUpload {
		platform.Fail(c, platform.BadRequest("too_large", "A file is at most 2 GB."))
		return
	}
	if ifMatch := normalETag(c.GetHeader("If-Match")); ifMatch != "" {
		h.save(c, id, p, ifMatch)
		return
	}
	// No If-Match: M02's uploads, unchanged.
	body := http.MaxBytesReader(c.Writer, c.Request.Body, MaxUpload)
	n, err := h.s.PutFile(c.Request.Context(), actorOf(c), id, p, body)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, uploadResult{Path: p, Size: n})
}

// save is PUT /files/content with If-Match (the Editor, W13-16, W13-17): the
// file is read first, and a different tag is 409 file_changed with the
// current tag, writing nothing. The save is recorded as computer.file_saved
// with the path and size, never the content (W13-20).
func (h *handlers) save(c *gin.Context, id uuid.UUID, p, ifMatch string) {
	ctx, a := c.Request.Context(), actorOf(c)
	if c.Request.ContentLength > MaxEditSave {
		platform.Fail(c, platform.BadRequest("too_large", "A save from the editor is at most 8 MB. Upload larger files without If-Match."))
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, MaxEditSave))
	if err != nil {
		platform.Fail(c, platform.BadRequest("too_large", "A save from the editor is at most 8 MB. Upload larger files without If-Match."))
		return
	}
	cur, err := h.s.GetFile(ctx, a, id, p)
	current := NewFileETag
	switch {
	case err == nil:
		current = FileETag(cur)
	case platform.AsError(err).Status == http.StatusNotFound:
	default:
		platform.Fail(c, err)
		return
	}
	if current != ifMatch {
		platform.Fail(c, platform.Conflict("file_changed", "The file changed since you opened it. Reload it, or overwrite it with your version.").
			WithDetail(map[string]string{"current_etag": current}))
		return
	}
	n, err := h.s.PutFile(ctx, a, id, p, bytes.NewReader(body))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	tag := FileETag(body)
	if comp, lerr := h.s.load(ctx, id); lerr == nil {
		_, _ = h.s.d.Activity.Record(ctx, h.s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.file_saved",
			SubjectKind: "computer", SubjectID: comp.ID.String(), Summary: fmt.Sprintf("Saved %s on %s.", path.Base(p), comp.Name),
			Data: map[string]any{"id": comp.ID, "path": p, "size": n}})
	}
	c.Header("ETag", tag)
	c.JSON(http.StatusCreated, uploadResult{Path: p, Size: n, ETag: tag})
}

// childrenOf turns a provider listing into the directory's own children:
// entries deeper than one level become their top directory (FounderOS
// Compute may list a tree; the Files tab browses one level at a time).
func childrenOf(dir string, items []FileEntry) []FileEntry {
	dir = strings.TrimRight(dir, "/")
	seen := map[string]int{}
	out := []FileEntry{}
	for _, f := range items {
		rel := strings.TrimPrefix(f.Path, dir+"/")
		if rel == f.Path || rel == "" {
			continue
		}
		if i := strings.Index(rel, "/"); i >= 0 {
			name := rel[:i]
			if _, ok := seen[name]; !ok {
				seen[name] = len(out)
				out = append(out, FileEntry{Name: name, Path: dir + "/" + name, IsDir: true})
			}
			continue
		}
		if j, ok := seen[rel]; ok {
			if f.IsDir {
				out[j].ModifiedAt = f.ModifiedAt
			}
			continue
		}
		seen[rel] = len(out)
		out = append(out, f)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// known parses :id and answers 404 for an id outside this workspace before
// anything else is checked.
func (h *handlers) known(c *gin.Context) (uuid.UUID, bool) {
	id, ok := idParam(c)
	if !ok {
		return id, false
	}
	if _, err := h.s.load(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return id, false
	}
	return id, true
}
