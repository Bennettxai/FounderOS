package skills_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos"

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *skills.Service
	a      *agents.Service
	engine *gin.Engine
	fake   *oe.Fake
	llm    *llm.Service
	store  string

	mu  sync.Mutex
	now time.Time
}

type opt func(*platform.Config)

func noOE(c *platform.Config) { delete(c.Fakes, "oe") }

// newEnv mounts FounderOS as founderos.RegisterRoutes does, with the oe and
// llm fakes on, a controllable clock and indexing run inline.
func newEnv(t *testing.T, opts ...opt) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "skills-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"oe": true, "llm": true}
	cfg.SSEHeartbeat = time.Second
	for _, o := range opts {
		o(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, s: skills.From(d), a: agents.From(d), llm: llm.From(d), store: cfg.StorageDir, now: time.Now().UTC()}
	d.Now = func() time.Time {
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.now
	}
	skills.SetSyncIndex(e.s, true)
	if o := oe.From(d); o != nil {
		e.fake = o.FakeOE
	}
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	e.a.RouterTimeout = 300 * time.Millisecond
	t.Cleanup(func() {
		e.s.Wait()
		e.a.Wait()
	})
	return e
}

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
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "skills "+name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.manager = fostest.NewUser(e.t, e.pool, name+"-manager")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.manager, "manager")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	if err := e.a.EnsureBuiltins(scope(tn.ws, tn.owner, platform.RoleOwner)); err != nil {
		e.t.Fatalf("built-ins: %v", err)
	}
	return tn
}

func scope(ws uuid.UUID, u fostest.User, r platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: r})
}

func (tn tenant) ctx() context.Context { return scope(tn.ws, tn.owner, platform.RoleOwner) }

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

func (r resp) errBody(t *testing.T) (string, string) {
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
	return b.Error.Code, b.Error.Message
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

func want(t *testing.T, r resp, code int) {
	t.Helper()
	if r.code != code {
		t.Fatalf("got %d, want %d: %s", r.code, code, r.body)
	}
}

func wantErr(t *testing.T, r resp, code int, errCode string) string {
	t.Helper()
	want(t, r, code)
	got, msg := r.errBody(t)
	if got != errCode {
		t.Fatalf("error code %q, want %q: %s", got, errCode, r.body)
	}
	return msg
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("count %s: %v", q, err)
	}
	return n
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("exec %s: %v", q, err)
	}
}

// files lists every stored file under the storage dir.
func (e *env) files() []string {
	var out []string
	_ = filepath.Walk(e.store, func(p string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			rel, _ := filepath.Rel(e.store, p)
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	sort.Strings(out)
	return out
}

// create makes a skill through the API as the manager.
func (e *env) create(tn tenant, name, desc, domain, group string) skills.Skill {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/skills", &tn.manager, tn.ws, map[string]any{"name": name, "description": desc, "domain": domain, "group": group})
	want(e.t, r, http.StatusCreated)
	var sk skills.Skill
	r.json(e.t, &sk)
	return sk
}

func (e *env) get(tn tenant, slug string) skills.Skill {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/skills/"+slug, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var sk skills.Skill
	r.json(e.t, &sk)
	return sk
}

func (e *env) putBody(tn tenant, slug, body, ifMatch string) resp {
	e.t.Helper()
	return e.do(http.MethodPut, api+"/skills/"+slug+"/body", &tn.manager, tn.ws, map[string]any{"body": body}, map[string]string{"If-Match": ifMatch})
}

func (e *env) agent(tn tenant, name string, dept *uuid.UUID) agents.Agent {
	e.t.Helper()
	body := map[string]any{"name": name, "role": name + " role"}
	if dept != nil {
		body["department_id"] = dept.String()
	}
	r := e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, body)
	want(e.t, r, http.StatusCreated)
	var a agents.Agent
	r.json(e.t, &a)
	return a
}

func (e *env) dept(tn tenant, name string, pos int) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, $2, $3, $4) RETURNING id`,
		tn.ws, name, strings.ToLower(name), pos).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) link(tn tenant, slug string, agent uuid.UUID, pinned string) {
	e.t.Helper()
	body := map[string]any{"agent_id": agent.String()}
	if pinned != "" {
		body["pinned_sha"] = pinned
	}
	want(e.t, e.do(http.MethodPost, api+"/skills/"+slug+"/agents", &tn.manager, tn.ws, body), http.StatusCreated)
}

func (e *env) dep(tn tenant, slug, on string) resp {
	return e.do(http.MethodPost, api+"/skills/"+slug+"/deps", &tn.manager, tn.ws, map[string]any{"builds_on": on})
}

// skillDoc is a SKILL.md with the given frontmatter lines.
func skillDoc(name, desc string, extra ...string) string {
	return "---\nname: " + name + "\ndescription: " + desc + "\n" + strings.Join(extra, "\n") + func() string {
		if len(extra) > 0 {
			return "\n"
		}
		return ""
	}() + "---\n\nBody of " + name + ".\n"
}

// importFolder posts files (path -> content) to POST /skills/import.
func (e *env) importFolder(tn tenant, u *fostest.User, files map[string]string) resp {
	e.t.Helper()
	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, p := range paths {
		w, err := mw.CreateFormFile("files", filepath.Base(p))
		if err != nil {
			e.t.Fatal(err)
		}
		_, _ = w.Write([]byte(files[p]))
	}
	for _, p := range paths {
		_ = mw.WriteField("paths", p)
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

// fixtureFolder reads web/tests/fixtures/skills/import (shared with the
// Playwright import spec) as path -> content, paths relative to it.
func fixtureFolder(t *testing.T) map[string]string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "web", "tests", "fixtures", "skills", "import")
	out := map[string]string{}
	err := filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		out["import/"+filepath.ToSlash(rel)] = string(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}
