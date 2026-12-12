package contentlab_test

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
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos/lab"

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *contentlab.Service
	fake   *cintel.Fake
	engine *gin.Engine
}

type opt func(*platform.Config)

func withClient(url, key string) opt {
	return func(c *platform.Config) {
		delete(c.Fakes, "cintel")
		c.CINTEL.URL, c.CINTEL.InternalKey = url, key
	}
}

func noCintel(c *platform.Config) { delete(c.Fakes, "cintel") }

func newEnv(t *testing.T, opts ...opt) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "lab-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	cfg.Fakes = map[string]bool{"cintel": true, "llm": true, "oe": true}
	for _, o := range opts {
		o(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, s: contentlab.From(d)}
	if sc, ok := cintel.From(d).(*cintel.Scoped); ok {
		e.fake = sc.TheFake()
	}
	e.s.SetEnv(func(string) string { return "" })
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	return e
}

type tenant struct {
	ws                            uuid.UUID
	owner, admin, manager, member fostest.User
}

func (e *env) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "lab "+name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.manager = fostest.NewUser(e.t, e.pool, name+"-manager")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.manager, "manager")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	return tn
}

func scope(ws uuid.UUID, u fostest.User, r platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: r})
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

func (r resp) err(t *testing.T) (string, string) {
	t.Helper()
	var b struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Setup   string `json:"setup"`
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

// scalar reads one value as the workspace (RLS on).
func (e *env) scalar(ws uuid.UUID, sql string, args ...any) any {
	e.t.Helper()
	var v any
	err := platform.WithWorkspaceTx(platform.JobScope(context.Background(), ws, "test"), e.pool, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, sql, args...).Scan(&v)
	})
	if err != nil {
		e.t.Fatalf("scalar %s: %v", sql, err)
	}
	return v
}

// acting is the fake's CINTEL workspace id for a FounderOS workspace.
func (e *env) acting(tn tenant) string {
	e.t.Helper()
	w, err := cintel.From(e.d).EnsureWorkspace(context.Background(), tn.ws)
	if err != nil {
		e.t.Fatal(err)
	}
	return w.ID
}
