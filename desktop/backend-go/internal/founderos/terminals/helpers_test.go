package terminals_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos/terminals"

// testSecret is this package's operator secret (at least 32 characters).
const testSecret = "terminals-test-operator-secret-0123456789"

type tenv struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *terminals.Service
	engine *gin.Engine

	ws                     uuid.UUID
	owner, manager, member fostest.User
	macA, macB, cloud      uuid.UUID
}

// newEnv mounts FounderOS as founderos.RegisterRoutes does, makes a
// workspace with an owner (the install operator), a manager and a member,
// two own_machine rows (Mac A and Mac B) and one cloud computer, and turns
// local operator mode on for the owner with testSecret.
func newEnv(t *testing.T) *tenv {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "terminals-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e := &tenv{t: t, pool: pool, d: d, s: terminals.From(d), engine: eng}
	e.owner = fostest.NewUser(t, pool, "term-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "terminals "+t.Name())
	e.manager = fostest.NewUser(t, pool, "term-manager")
	e.member = fostest.NewUser(t, pool, "term-member")
	fostest.AddMember(t, pool, e.ws, e.manager, "manager")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	ctx := context.Background()
	for _, x := range []struct {
		id         *uuid.UUID
		kind, name string
	}{{&e.macA, "own_machine", "Mac A"}, {&e.macB, "own_machine", "Mac B"}, {&e.cloud, "miosa_computer", "Cloud"}} {
		var prov any
		if x.kind != "own_machine" {
			prov = "fake-" + uuid.NewString()
		}
		if err := pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, status, provider_id) VALUES ($1, $2, $3, 'running', $4) RETURNING id`,
			e.ws, x.kind, x.name, prov).Scan(x.id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO fos_install_operator (user_id) VALUES ($1)
		ON CONFLICT (singleton) DO UPDATE SET user_id = EXCLUDED.user_id`, e.owner.ID); err != nil {
		t.Fatal(err)
	}
	security.InstallOperator(security.Operator{Secret: testSecret, LoopbackBind: true, DB: fostest.AppFor(t, pool)})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	return e
}

type resp struct {
	code int
	body []byte
}

func (r resp) json(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal(r.body, v); err != nil {
		t.Fatalf("decode %s: %v", r.body, err)
	}
}

func (r resp) m(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	r.json(t, &m)
	return m
}

func (r resp) errOf(t *testing.T) (code, reason string) {
	t.Helper()
	var b struct {
		Error struct {
			Code   string `json:"code"`
			Reason string `json:"reason"`
		} `json:"error"`
	}
	r.json(t, &b)
	return b.Error.Code, b.Error.Reason
}

// req is one request: who, and whether it comes from Electron main on a
// machine (operator header plus X-FOS-Machine-ID).
type req struct {
	u       fostest.User
	ws      uuid.UUID
	machine uuid.UUID // zero: no machine header
	op      bool      // send the operator secret
	raw     []byte
}

func (e *tenv) as(u fostest.User) req { return req{u: u, ws: e.ws} }

func (r req) on(machine uuid.UUID) req { r.op, r.machine = true, machine; return r }

func (r req) operator() req { r.op = true; return r }

func (e *tenv) do(r req, method, path string, body any) resp {
	e.t.Helper()
	var rd io.Reader
	if r.raw != nil {
		rd = bytes.NewReader(r.raw)
	} else if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	}
	hr := httptest.NewRequest(method, path, rd)
	if rd != nil {
		hr.Header.Set("Content-Type", "application/json")
	}
	hr.AddCookie(r.u.Cookie())
	if r.ws != uuid.Nil {
		hr.Header.Set(platform.WorkspaceHeader, r.ws.String())
	}
	if r.op {
		hr.Header.Set(security.OperatorHeader, testSecret)
	}
	if r.machine != uuid.Nil {
		hr.Header.Set(terminals.MachineHeader, r.machine.String())
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, hr)
	return resp{code: w.Code, body: w.Body.Bytes()}
}

func want(t *testing.T, r resp, code int) {
	t.Helper()
	if r.code != code {
		t.Fatalf("got %d, want %d: %s", r.code, code, r.body)
	}
}

// project makes a project on mac as the operator and returns its id.
func (e *tenv) project(mac uuid.UUID, name, path string) string {
	e.t.Helper()
	r := e.do(e.as(e.owner).on(mac), http.MethodPost, api+"/projects", map[string]any{"name": name, "repo_path": path, "remote_url": "https://github.com/acme/" + name})
	want(e.t, r, http.StatusCreated)
	return r.m(e.t)["id"].(string)
}

func (e *tenv) workspace(mac uuid.UUID, project, kind, path, branch string) string {
	e.t.Helper()
	r := e.do(e.as(e.owner).on(mac), http.MethodPost, api+"/workspaces", map[string]any{"project_id": project, "kind": kind, "path": path, "branch": branch, "name": branch})
	want(e.t, r, http.StatusCreated)
	return r.m(e.t)["id"].(string)
}

func (e *tenv) count(sql string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// ownerCtx is the owner's workspace scope, for calls that skip HTTP (the
// bridge). Both builds use it (presets_db_test.go runs under fos_hosted too).
func (e *tenv) ownerCtx() context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
}
