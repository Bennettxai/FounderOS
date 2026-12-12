package studio_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *studio.Service
	engine *gin.Engine

	mu  sync.Mutex
	now time.Time

	ws                                    uuid.UUID
	owner, admin, manager, member, viewer fostest.User
}

func newEnv(t *testing.T, mods ...func(*platform.Config)) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "studio-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"llm": true, "miosa": true, "worker": true, "drive": true, "zernio": true, "apify": true, "oe": true}
	for _, m := range mods {
		m(&cfg)
	}
	e := &env{t: t, pool: pool, now: time.Now().UTC().Truncate(time.Second)}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Now = e.clock
	e.d, e.s = d, studio.From(d)
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "stu-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "studio "+t.Name())
	for _, x := range []struct {
		u    *fostest.User
		role string
	}{{&e.admin, "admin"}, {&e.manager, "manager"}, {&e.member, "member"}, {&e.viewer, "viewer"}} {
		*x.u = fostest.NewUser(t, pool, "stu-"+x.role)
		fostest.AddMember(t, pool, e.ws, *x.u, x.role)
	}
	e.s.OnlyWorkspaces(e.ws)
	e.s.WakeSync, e.s.ProvisionSync = true, true
	e.s.SetBootAt(e.now.Add(-time.Hour))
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

func (e *env) ownerCtx() context.Context { return e.userCtx(e.owner, platform.RoleOwner) }

func (e *env) jobCtx() context.Context { return platform.JobScope(context.Background(), e.ws, "test") }

type resp struct {
	status int
	body   map[string]any
	raw    string
}

func (r resp) code() string {
	if m, ok := r.body["error"].(map[string]any); ok {
		s, _ := m["code"].(string)
		return s
	}
	return ""
}

func (r resp) msg() string {
	if m, ok := r.body["error"].(map[string]any); ok {
		s, _ := m["message"].(string)
		return s
	}
	return ""
}

func (r resp) decode(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal([]byte(r.raw), v); err != nil {
		t.Fatalf("decode %s: %v", r.raw, err)
	}
}

func (e *env) send(req *http.Request) resp {
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

func reader(body any) io.Reader {
	switch b := body.(type) {
	case nil:
		return nil
	case []byte:
		return bytes.NewReader(b)
	}
	j, _ := json.Marshal(body)
	return bytes.NewReader(j)
}

// call is a session request as u in e.ws on /api/v1/fos/studio.
func (e *env) call(method, path string, u fostest.User, body any) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, "/api/v1/fos/studio"+path, reader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	return e.send(req)
}

// wcall is a worker request with a machine token on /api/v1/fos-worker.
func (e *env) wcall(method, path, token string, body any) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, "/api/v1/fos-worker"+path, reader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	return e.send(req)
}

func want(t *testing.T, r resp, status int) {
	t.Helper()
	if r.status != status {
		t.Fatalf("status %d, want %d: %s", r.status, status, r.raw)
	}
}

func wantErr(t *testing.T, r resp, status int, code string) {
	t.Helper()
	if r.status != status || r.code() != code {
		t.Fatalf("got %d %s, want %d %s: %s", r.status, r.code(), status, code, r.raw)
	}
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("exec %s: %v", q, err)
	}
}

func (e *env) id(q string, args ...any) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&id); err != nil {
		e.t.Fatalf("query %s: %v", q, err)
	}
	return id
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

// ---- machines ----

type machine struct {
	computer uuid.UUID
	token    string
	worker   uuid.UUID
	name     string
}

// mac registers a Mac in M06 (role studio_worker), makes its Studio profile
// and beats once with caps and a passing self-check.
func (e *env) mac(name string, canGrade bool, caps ...string) machine {
	e.t.Helper()
	res, err := compute.From(e.d).RegisterMachine(e.ownerCtx(), compute.Actor{Kind: platform.ActorUser, ID: e.owner.ID, Role: platform.RoleOwner}, name, "macos", compute.RoleStudioWorker)
	if err != nil {
		e.t.Fatal(err)
	}
	r := e.call("POST", "/workers", e.owner, map[string]any{"computer_id": res.Computer.ID, "can_grade": canGrade})
	want(e.t, r, 201)
	m := machine{computer: res.Computer.ID, token: res.Token, name: name}
	m.worker = uuid.MustParse(r.body["id"].(string))
	if len(caps) == 0 {
		caps = []string{"edit", "render", "train"}
		if canGrade {
			caps = append(caps, "grade")
		}
	}
	e.beat(m, caps, "fake-"+studio.AdapterVersion, nil, true)
	want(e.t, e.wcall("GET", "/studio/jobs?queue=1", m.token, nil), 200) // the watcher's first poll marks it ready
	return m
}

// beat sends an M06 heartbeat (the clock moves 2 s so the 1/s limit holds).
func (e *env) beat(m machine, caps []string, version string, running *uuid.UUID, ok bool, failing ...string) {
	e.t.Helper()
	e.advance(2 * time.Second)
	if failing == nil {
		failing = []string{}
	}
	r := e.wcall("POST", "/heartbeat", m.token, map[string]any{"hostname": m.name, "platform": "darwin", "watcher_version": "1",
		"bundle_version": version, "caps": caps, "running_job_id": running, "self_check": map[string]any{"ok": ok, "failing": failing}})
	want(e.t, r, 200)
}

// cloud adds a cloud machine row (a sandbox already running) with a rate.
func (e *env) cloud(name string, cents *float64, status string) machine {
	e.t.Helper()
	cid := e.id(`INSERT INTO fos_computers (workspace_id, kind, role, name, status, size, cost_cents_per_hour, last_seen_at, caps, bundle_version, self_check)
		VALUES ($1, 'miosa_sandbox', 'studio_worker', $2, $3, 'medium', $4, $5, '{edit,render,train}', $6, '{"ok": true, "failing": []}') RETURNING id`,
		e.ws, name, status, cents, e.clock(), "fake-"+studio.AdapterVersion)
	wid := e.id(`INSERT INTO fos_studio_workers (workspace_id, computer_id, kind, ready_at, size) VALUES ($1, $2, 'cloud', $3, 'medium') RETURNING id`, e.ws, cid, e.clock())
	return machine{computer: cid, worker: wid, name: name}
}

// ---- footage and edits ----

func (e *env) source() uuid.UUID {
	return e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Uploads')
		ON CONFLICT (workspace_id) WHERE kind = 'upload' DO UPDATE SET name = EXCLUDED.name RETURNING id`, e.ws)
}

func (e *env) shoot(title string) uuid.UUID {
	return e.id(`INSERT INTO fos_studio_shoots (workspace_id, title, shot_on) VALUES ($1, $2, '2026-11-19') RETURNING id`, e.ws, title)
}

func (e *env) clip(shoot uuid.UUID, name string) uuid.UUID {
	return e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, origin, storage_key, filename, size_bytes)
		VALUES ($1, $2, $3, 'upload', $1::uuid::text || '/studio/clip-' || gen_random_uuid() || '/' || $4, $4, 100) RETURNING id`, e.ws, e.source(), shoot, name)
}

func (e *env) edit(name, stage string, versions int) uuid.UUID {
	e.t.Helper()
	id := e.id(`INSERT INTO fos_studio_edits (workspace_id, name, format, stage, owner_user_id) VALUES ($1, $2, 'short-form', $3, $4) RETURNING id`, e.ws, name, stage, e.owner.ID)
	for v := 1; v <= versions; v++ {
		e.exec(`INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, duration_s) VALUES ($1, $2, $3, $1::uuid::text || '/studio/v-' || $2::uuid::text || '/v' || $3::int::text || '.mp4', 30)`, e.ws, id, v)
	}
	return id
}

func (e *env) note(edit uuid.UUID, version int, at *int, body, status string) uuid.UUID {
	return e.id(`INSERT INTO fos_studio_notes (workspace_id, edit_id, version, at_ms, body, status, reason) VALUES ($1, $2, $3, $4, $5, $6,
		CASE WHEN $6 = 'cant_do' THEN 'no' END) RETURNING id`, e.ws, edit, version, at, body, status)
}

// job inserts a queued job directly.
func (e *env) job(kind string, edit *uuid.UUID, worker *uuid.UUID) uuid.UUID {
	return e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, worker_id, payload, requested_by_id) VALUES ($1, $2, $3, $4,
		jsonb_build_object('owner_user_id', $5::text, 'format', 'short-form'), $5) RETURNING id`, e.ws, kind, edit, worker, e.owner.ID)
}

func (e *env) claim(m machine, job uuid.UUID) resp {
	return e.wcall("POST", "/studio/jobs/"+job.String()+"/claim", m.token, nil)
}

func ms(v int) *int { return &v }

func str(v any) string { return fmt.Sprint(v) }

func contains(s, sub string) bool { return strings.Contains(s, sub) }

func mustUUID(s string) uuid.UUID { return uuid.MustParse(s) }
