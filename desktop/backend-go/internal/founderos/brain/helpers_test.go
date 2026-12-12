package brain_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos"

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *brain.Service
	engine *gin.Engine
	srv    *httptest.Server
	fake   *oe.Fake // nil when OE is live or not set up

	mu  sync.Mutex
	now time.Time
}

type opt func(*platform.Config)

// noOE builds with no OptimalEngine at all (state none).
func noOE(c *platform.Config) { delete(c.Fakes, "oe") }

// noLLM builds with no model provider.
func noLLM(c *platform.Config) { delete(c.Fakes, "llm") }

// liveOE points at the local engine (skips with the reason when it's down).
func liveOE(t *testing.T) opt {
	url, key := fostest.LiveOE(t)
	return func(c *platform.Config) {
		delete(c.Fakes, "oe")
		c.OE.URL, c.OE.BootstrapKey = url, key
	}
}

// newEnv mounts FounderOS as founderos.RegisterRoutes does, with the oe and
// llm fakes on and a controllable clock.
func newEnv(t *testing.T, opts ...opt) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "brain-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"oe": true, "llm": true}
	cfg.SSEHeartbeat = time.Second
	for _, o := range opts {
		o(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, s: brain.From(d), now: time.Now()}
	d.Now = func() time.Time {
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.now
	}
	if o := oe.From(d); o != nil {
		e.fake = o.FakeOE
	}
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	e.srv = httptest.NewServer(eng)
	t.Cleanup(func() {
		e.s.Wait()
		e.srv.Close()
		if cfg.OE.URL != "" {
			e.archiveLive(cfg.OE.URL, cfg.OE.BootstrapKey)
		}
	})
	return e
}

// advance moves the clock.
func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	e.now = e.now.Add(d)
	e.mu.Unlock()
}

type tenant struct {
	ws                            uuid.UUID
	owner, admin, manager, member fostest.User
}

func (e *env) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "brain "+name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.manager = fostest.NewUser(e.t, e.pool, name+"-manager")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.manager, "manager")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	// The built-in agents (the Conductor) land on the first request; make
	// them now so graphs don't change under a test.
	if err := agents.From(e.d).EnsureBuiltins(scope(tn.ws, tn.owner, platform.RoleOwner)); err != nil {
		e.t.Fatalf("built-ins: %v", err)
	}
	return tn
}

func scope(ws uuid.UUID, u fostest.User, r platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: r})
}

// oeWS ensures the workspace's OE link and returns its OE workspace id.
func (e *env) oeWS(tn tenant) string {
	e.t.Helper()
	_, ws, err := links.From(e.d).OE(scope(tn.ws, tn.owner, platform.RoleOwner))
	if err != nil {
		e.t.Fatalf("OE link: %v", err)
	}
	return ws
}

// seed adds n notes to the fake engine for tn.
func (e *env) seed(tn tenant, n int, node string) []string {
	e.t.Helper()
	ws := e.oeWS(tn)
	ids := make([]string, n)
	for i := range ids {
		ids[i] = e.fake.Seed(ws, "Note "+itoa(i), "Pricing and onboarding note number "+itoa(i)+" about the growth retainer.", node)
	}
	return ids
}

func itoa(i int) string { return strconv.Itoa(i) }

type resp struct {
	code int
	body []byte
	hdr  http.Header
}

func (r resp) json(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal(r.body, v); err != nil {
		t.Fatalf("decode %s: %v", r.body, err)
	}
}

func (r resp) errCode(t *testing.T) string {
	t.Helper()
	var b struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Ref     string `json:"ref"`
		} `json:"error"`
	}
	r.json(t, &b)
	if b.Error.Ref == "" {
		t.Fatalf("error without ref: %s", r.body)
	}
	return b.Error.Code
}

func (e *env) do(method, path string, u *fostest.User, ws uuid.UUID, body any, hdr ...map[string]string) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if u != nil {
		req.AddCookie(u.Cookie())
	}
	if ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, ws.String())
	}
	for _, h := range hdr {
		for k, v := range h {
			req.Header.Set(k, v)
		}
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

type part struct {
	name string
	data []byte
}

// upload posts files as multipart/form-data.
func (e *env) upload(tn tenant, u *fostest.User, files ...part) resp {
	e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, f := range files {
		w, err := mw.CreateFormFile("files", f.name)
		if err != nil {
			e.t.Fatal(err)
		}
		_, _ = w.Write(f.data)
	}
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, api+"/brain/ingest/file", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, tn.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

func want(t *testing.T, r resp, code int) {
	t.Helper()
	if r.code != code {
		t.Fatalf("got %d, want %d: %s", r.code, code, r.body)
	}
}

func wantErr(t *testing.T, r resp, code int, errCode string) {
	t.Helper()
	want(t, r, code)
	if got := r.errCode(t); got != errCode {
		t.Fatalf("error code %q, want %q: %s", got, errCode, r.body)
	}
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("count %q: %v", q, err)
	}
	return n
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("exec %q: %v", q, err)
	}
}

// waitFor polls cond for up to 10 s.
func (e *env) waitFor(what string, cond func() bool) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %s", what)
}

type sseEvent struct {
	ID, Event string
	Data      json.RawMessage
}

// stream reads an SSE route until it ends (or 15 s).
func (e *env) stream(path string, u fostest.User, ws uuid.UUID, lastID string) []sseEvent {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, e.srv.URL+path, nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	if lastID != "" {
		req.Header.Set("Last-Event-ID", lastID)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("stream: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(res.Body)
		e.t.Fatalf("stream %d: %s", res.StatusCode, b)
	}
	var out []sseEvent
	sc := bufio.NewScanner(res.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	var cur sseEvent
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			if cur.Event != "" && cur.Event != "heartbeat" {
				out = append(out, cur)
			}
			cur = sseEvent{}
		case strings.HasPrefix(line, "id: "):
			cur.ID = strings.TrimPrefix(line, "id: ")
		case strings.HasPrefix(line, "event: "):
			cur.Event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			cur.Data = json.RawMessage(strings.TrimPrefix(line, "data: "))
		}
	}
	return out
}

func names(evs []sseEvent) []string {
	out := make([]string, len(evs))
	for i, ev := range evs {
		out[i] = ev.Event
	}
	return out
}

// archiveLive archives the live OE workspaces this test's tenants made.
func (e *env) archiveLive(url, key string) {
	rows, err := e.pool.Query(context.Background(), `SELECT oe_workspace_id FROM fos_service_links l JOIN workspaces w ON w.id = l.workspace_id
		WHERE w.name LIKE 'brain live%' AND oe_workspace_id IS NOT NULL`)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			fostest.ArchiveOEWorkspace(url, key, id)
		}
	}
}

// payload is GET /graph?view=knowledge decoded loosely.
type payload struct {
	Nodes []struct {
		ID       string         `json:"id"`
		Kind     string         `json:"kind"`
		Label    string         `json:"label"`
		ParentID *string        `json:"parent_id"`
		Ring     *int           `json:"ring"`
		Status   string         `json:"status"`
		Data     map[string]any `json:"data"`
	} `json:"nodes"`
	Edges []struct {
		Source string `json:"source"`
		Target string `json:"target"`
		Kind   string `json:"kind"`
	} `json:"edges"`
	Meta struct {
		View       string `json:"view"`
		ContentKey string `json:"content_key"`
		OE         struct {
			State       string   `json:"state"`
			AgeS        *int64   `json:"age_s"`
			KeywordOnly bool     `json:"keyword_only"`
			Degraded    []string `json:"degraded"`
			Error       *string  `json:"error"`
		} `json:"oe"`
		Counts  map[string]int    `json:"counts"`
		CapsHit map[string]bool   `json:"caps_hit"`
		Stats   map[string]*int64 `json:"stats"`
		Empty   []map[string]any  `json:"empty_departments"`
	} `json:"meta"`
}

func (e *env) graph(tn tenant) payload {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/graph?view=knowledge", &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var p payload
	r.json(e.t, &p)
	return p
}

func (p payload) kinds(kind string) []string {
	var out []string
	for _, n := range p.Nodes {
		if n.Kind == kind {
			out = append(out, n.ID)
		}
	}
	return out
}
