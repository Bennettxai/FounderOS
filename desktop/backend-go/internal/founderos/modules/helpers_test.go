package modules_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos"

type tenv struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	engine *gin.Engine
}

// newEnv mounts FounderOS as founderos.RegisterRoutes does (modules.Register
// included), with the named install fakes on and no connection env, so a
// service without a fake is not set up.
func newEnv(t *testing.T, fakes ...string) *tenv {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "modules-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{}
	for _, f := range fakes {
		cfg.Fakes[f] = true
	}
	cfg.SSEHeartbeat = time.Second
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	conn := connections.From(d)
	conn.SetEnv(func(string) string { return "" })
	conn.SetCheckOnRead(false)
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	t.Cleanup(func() {
		conn.Wait()
		agents.From(d).Wait()
	})
	return &tenv{t: t, pool: pool, d: d, engine: eng}
}

type tenant struct {
	ws             uuid.UUID
	owner, member  fostest.User
	member2, admin fostest.User
}

func (e *tenv) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "modules "+name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	tn.member2 = fostest.NewUser(e.t, e.pool, name+"-member2")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member2, "member")
	return tn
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

func (r resp) errCode(t *testing.T) string {
	t.Helper()
	var b struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	r.json(t, &b)
	return b.Error.Code
}

func (e *tenv) do(method, path string, u *fostest.User, ws uuid.UUID, body any, cookies ...*http.Cookie) resp {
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
	for _, c := range cookies {
		req.AddCookie(c)
	}
	if ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, ws.String())
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes()}
}

func want(t *testing.T, r resp, code int) {
	t.Helper()
	if r.code != code {
		t.Fatalf("got %d, want %d: %s", r.code, code, r.body)
	}
}

// switchOff turns a module off in Settings' table, as M12's toggle does.
func (e *tenv) switchOff(ws uuid.UUID, module string) {
	e.t.Helper()
	_, err := e.pool.Exec(context.Background(), `INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, $2, false)
		ON CONFLICT (workspace_id, module) DO UPDATE SET enabled = false`, ws, module)
	if err != nil {
		e.t.Fatal(err)
	}
	platform.ForgetModules(ws)
}

func (e *tenv) switchOn(ws uuid.UUID, module string) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_modules SET enabled = true WHERE workspace_id = $1 AND module = $2`, ws, module); err != nil {
		e.t.Fatal(err)
	}
	platform.ForgetModules(ws)
}
