package platform

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *Deps
	engine *gin.Engine
	clock  *fakeClock
}

type fakeClock struct{ at time.Time }

func (c *fakeClock) now() time.Time      { return c.at }
func (c *fakeClock) add(d time.Duration) { c.at = c.at.Add(d) }

// newEnv builds platform deps on the package database and an engine with
// the platform routes mounted the way founderos.RegisterRoutes does.
func newEnv(t *testing.T) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := ConfigFrom(func(string) string { return "" })
	cfg.SSEHeartbeat = 50 * time.Millisecond
	d := NewDeps(cfg, fostest.AppFor(t, pool), nil, nil)
	clk := &fakeClock{at: time.Now().UTC()}
	d.Now = clk.now
	e := gin.New()
	api := e.Group("/api/v1")
	session := api.Group("/fos", RefMiddleware(), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), RequireWorkspace(d))
	signed := api.Group("/fos", RefMiddleware())
	worker := api.Group("/fos-worker", RefMiddleware(), RequireWorker(d))
	hooks := api.Group("/fos-hooks", RefMiddleware())
	d.Routes.Mount(session, worker, hooks, signed)
	Register(session, d)
	RegisterWorker(worker, d)
	return &env{t: t, pool: pool, d: d, engine: e, clock: clk}
}

// tenant is a workspace with one user per role.
type tenant struct {
	ws                            uuid.UUID
	owner, admin, manager, member fostest.User
}

func (e *env) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.manager = fostest.NewUser(e.t, e.pool, name+"-manager")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.manager, "manager")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	return tn
}

func userScope(ws uuid.UUID, u fostest.User, r Role) Scope {
	return Scope{WorkspaceID: ws, Actor: ActorUser, UserID: u.ID, Role: r}
}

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
			Code string `json:"code"`
			Ref  string `json:"ref"`
		} `json:"error"`
	}
	r.json(t, &b)
	if b.Error.Ref == "" {
		t.Fatalf("error without ref: %s", r.body)
	}
	return b.Error.Code
}

func (e *env) do(method, path string, u *fostest.User, ws uuid.UUID, body any, hdr map[string]string) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if u != nil {
		req.AddCookie(u.Cookie())
	}
	if ws != uuid.Nil {
		req.Header.Set(WorkspaceHeader, ws.String())
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}
