package blueprint_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/blueprint"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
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
	s      *blueprint.Service
	a      *agents.Service
	engine *gin.Engine
	rec    *recorder
}

type opt func(*platform.Config)

func noLLM(c *platform.Config) { delete(c.Fakes, "llm") }

// newEnv mounts FounderOS as founderos.RegisterRoutes does, with the oe and
// llm fakes on and a recording stub provider.
func newEnv(t *testing.T, opts ...opt) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "blueprint-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"oe": true, "llm": true}
	for _, o := range opts {
		o(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, s: blueprint.From(d), a: agents.From(d)}
	if cfg.Fake("llm") {
		e.rec = &recorder{reply: "stub"}
		llm.From(d).UseProvider(e.rec)
	}
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	t.Cleanup(func() {
		e.a.Wait()
		skills.From(d).Wait()
		d.WaitBackground()
	})
	return e
}

// recorder is the stub provider that also records what it was sent.
type recorder struct {
	mu    sync.Mutex
	turns []llm.Turn
	reply string
	calls atomic.Int32
}

func (r *recorder) Name() string { return "stub" }
func (r *recorder) Live() bool   { return false }
func (r *recorder) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	r.calls.Add(1)
	r.mu.Lock()
	r.turns = append(r.turns, t)
	reply := r.reply
	r.mu.Unlock()
	if reply == "stub" {
		res, err := llm.Stub{}.Complete(ctx, t, onText)
		return res, err
	}
	onText(reply)
	return llm.TurnResult{Message: llm.AssistantText(reply), Stop: "end_turn", Usage: llm.Usage{In: 10, Out: 5}, Model: t.Model}, nil
}

func (r *recorder) last() llm.Turn {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.turns[len(r.turns)-1]
}

type tenant struct {
	ws                            uuid.UUID
	owner, admin, manager, member fostest.User
}

func (e *env) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "blueprint "+name)
	tn.admin = fostest.NewUser(e.t, e.pool, name+"-admin")
	tn.manager = fostest.NewUser(e.t, e.pool, name+"-manager")
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.admin, "admin")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.manager, "manager")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	return tn
}

func (tn tenant) ctx(u fostest.User, r platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: tn.ws, Actor: platform.ActorUser, UserID: u.ID, Role: r})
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

func (r resp) errCode(t *testing.T) (string, string, string) {
	t.Helper()
	var b struct {
		Error struct {
			Code, Message, Setup, Ref string
		} `json:"error"`
	}
	r.json(t, &b)
	return b.Error.Code, b.Error.Message, b.Error.Setup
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
	return resp{code: w.Code, body: w.Body.Bytes()}
}

func want(t *testing.T, r resp, code int) {
	t.Helper()
	if r.code != code {
		t.Fatalf("got %d, want %d: %s", r.code, code, r.body)
	}
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("exec %s: %v", q, err)
	}
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("count %s: %v", q, err)
	}
	return n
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

func (e *env) skill(tn tenant, name, domain, group string) skills.Skill {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/skills", &tn.manager, tn.ws, map[string]any{"name": name, "description": name + " skill.", "domain": domain, "group": group})
	want(e.t, r, http.StatusCreated)
	var sk skills.Skill
	r.json(e.t, &sk)
	return sk
}

func (e *env) link(tn tenant, slug string, agent uuid.UUID) {
	e.t.Helper()
	want(e.t, e.do(http.MethodPost, api+"/skills/"+slug+"/agents", &tn.manager, tn.ws, map[string]any{"agent_id": agent.String()}), http.StatusCreated)
}

func (e *env) graph(tn tenant, view string) graph.Payload {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/graph?view="+view, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var p graph.Payload
	r.json(e.t, &p)
	return p
}

func nodeIDs(p graph.Payload, kind string) map[string]graph.Node {
	out := map[string]graph.Node{}
	for _, n := range p.Nodes {
		if kind == "" || n.Kind == kind {
			out[n.ID] = n
		}
	}
	return out
}
