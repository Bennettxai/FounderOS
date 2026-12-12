package compute_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *compute.Service
	fake   *miosa.Fake
	engine *gin.Engine

	mu  sync.Mutex
	now time.Time

	ws                                    uuid.UUID
	owner, admin, manager, member, viewer fostest.User
	responses                             []string
}

func newEnv(t *testing.T, mods ...func(*platform.Config)) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "compute-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true}
	for _, m := range mods {
		m(&cfg)
	}
	e := &env{t: t, pool: pool, now: time.Now().UTC().Truncate(time.Second)}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Now = e.clock
	e.d, e.s, e.fake = d, compute.From(d), compute.FakeOf(d)
	if e.fake != nil {
		e.fake.Now = e.clock
	}
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "cmp-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "compute "+t.Name())
	for _, x := range []struct {
		u    *fostest.User
		role string
	}{{&e.admin, "admin"}, {&e.manager, "manager"}, {&e.member, "member"}, {&e.viewer, "viewer"}} {
		*x.u = fostest.NewUser(t, pool, "cmp-"+x.role)
		fostest.AddMember(t, pool, e.ws, *x.u, x.role)
	}
	compute.OnlyWorkspaces(e.s, e.ws)
	return e
}

func (e *env) clock() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.now
}

func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	e.now = e.now.Add(d)
	e.mu.Unlock()
}

func (e *env) userCtx(u fostest.User, role platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: u.ID, Role: role})
}

func (e *env) jobCtx() context.Context { return platform.JobScope(context.Background(), e.ws, "test") }

func (e *env) actor(u fostest.User, role platform.Role) compute.Actor {
	return compute.Actor{Kind: platform.ActorUser, ID: u.ID, Role: role}
}

type resp struct {
	status int
	body   map[string]any
	raw    string
}

func (r resp) errCode() string {
	if m, ok := r.body["error"].(map[string]any); ok {
		s, _ := m["code"].(string)
		return s
	}
	return ""
}

func (r resp) detail() map[string]any {
	if m, ok := r.body["error"].(map[string]any); ok {
		d, _ := m["detail"].(map[string]any)
		return d
	}
	return nil
}

// call sends a session request as u in e.ws.
func (e *env) call(method, path string, u *fostest.User, body any, headers ...string) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if u != nil {
		req.AddCookie(u.Cookie())
		req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	e.responses = append(e.responses, out.raw)
	return out
}

// worker sends a machine-token request.
func (e *env) worker(method, path, token string, body any) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

const api = "/api/v1/fos/compute"

// cloudComputer makes a computer on the fake and registers it, in status.
func (e *env) cloudComputer(name, status string, assign ...string) (uuid.UUID, string) {
	e.t.Helper()
	ctx := context.Background()
	c, err := e.fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: e.ws, Name: name, Size: "small"}, "")
	if err != nil {
		e.t.Fatal(err)
	}
	if status == "active" {
		if err := e.fake.Client().StartComputer(ctx, c.ID, ""); err != nil {
			e.t.Fatal(err)
		}
	}
	if status == "stopped" {
		if err := e.fake.Client().StopComputer(ctx, c.ID); err != nil {
			e.t.Fatal(err)
		}
	}
	word := compute.MapProvider(compute.KindComputer, status)
	aKind, aID := "none", (*string)(nil)
	if len(assign) == 2 {
		aKind, aID = assign[0], &assign[1]
	}
	var id uuid.UUID
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, size, status, provider_status, assigned_kind, assigned_id)
		VALUES ($1, 'miosa_computer', $2, $3, 'small', $4, $5, $6, $7) RETURNING id`, e.ws, name, c.ID, word, status, aKind, aID).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id, c.ID
}

// sandbox makes a running studio-worker sandbox through the Go interface.
func (e *env) sandbox(name string, mods ...func(*compute.SandboxSpec)) *compute.Computer {
	e.t.Helper()
	spec := compute.SandboxSpec{Name: name, Preset: "light", TTLSec: 3600, IdempotencyKey: "create-" + name + "-" + uuid.NewString()}
	for _, m := range mods {
		m(&spec)
	}
	c, err := e.s.CreateSandbox(e.jobCtx(), compute.SystemActor("test"), spec)
	if err != nil {
		e.t.Fatalf("create sandbox: %v", err)
	}
	return c
}

func (e *env) status(id uuid.UUID) string {
	var s string
	if err := e.pool.QueryRow(context.Background(), `SELECT status FROM fos_computers WHERE id = $1`, id).Scan(&s); err != nil {
		e.t.Fatal(err)
	}
	return s
}

func (e *env) count(q string, args ...any) int {
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func wantErr(t *testing.T, err error, status int, code string) *platform.Error {
	t.Helper()
	pe := platform.AsError(err)
	if err == nil || pe.Status != status || pe.Code != code {
		t.Fatalf("want %d %s, got %v", status, code, err)
	}
	return pe
}

func confirmToken(t *testing.T, err error) string {
	t.Helper()
	pe := wantErr(t, err, 412, "confirm_required")
	d, ok := pe.Detail.(compute.ConfirmDetail)
	if !ok || d.ConfirmToken == "" {
		t.Fatalf("412 without a confirm token: %#v", pe.Detail)
	}
	return d.ConfirmToken
}

func contains(s, sub string) bool { return strings.Contains(s, sub) }

func ioNop(s string) io.ReadCloser { return io.NopCloser(strings.NewReader(s)) }
