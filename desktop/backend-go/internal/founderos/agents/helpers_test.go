package agents_test

import (
	"bufio"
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
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *agents.Service
	engine *gin.Engine
	srv    *httptest.Server
	llm    *llm.Service
	ran    *toolLog
}

// newEnv mounts FounderOS as founderos.RegisterRoutes does, with every
// model call on the stub (FOS_FAKES=llm) and a set of test tools, one per
// class. mod edits the config first.
func newEnv(t *testing.T, mod ...func(*platform.Config)) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "agents-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"llm": true}
	cfg.SSEHeartbeat = time.Second
	for _, m := range mod {
		m(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, llm: llm.From(d), ran: &toolLog{}}
	registerTestTools(d, e.ran)
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	e.s = agents.From(d)
	e.s.RouterTimeout = 300 * time.Millisecond
	e.srv = httptest.NewServer(eng)
	t.Cleanup(func() {
		e.s.Wait()
		e.srv.Close()
	})
	return e
}

// toolLog records test tool runs.
type toolLog struct {
	mu   sync.Mutex
	runs map[string]int
	args map[string][]string
}

func (l *toolLog) add(name string, args json.RawMessage) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.runs == nil {
		l.runs, l.args = map[string]int{}, map[string][]string{}
	}
	l.runs[name]++
	l.args[name] = append(l.args[name], string(args))
}

func (l *toolLog) count(name string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.runs[name]
}

type echoArgs struct {
	Text   string `json:"text,omitempty" desc:"What to echo"`
	Secret string `json:"secret,omitempty" secret:"true"`
}

type loopArgs struct {
	N int `json:"n,omitempty"`
}

// registerTestTools adds one tool per class under the agents module.
func registerTestTools(d *platform.Deps, log *toolLog) {
	cents := 12.0
	mk := func(name string, class platform.ActionClass) agents.Tool {
		return agents.Tool{
			Name: name, Module: agents.Module, Class: class, Args: echoArgs{},
			Description: "Test tool " + name + ".",
			Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
				log.add(name, args)
				var a echoArgs
				_ = json.Unmarshal(args, &a)
				if a.Text == "fail" {
					return agents.ToolResult{}, fmt.Errorf("%s refused: fail", name)
				}
				return agents.ToolResult{Summary: name + " ran: " + a.Text, Data: map[string]any{"echo": a.Text, "tool": name}}, nil
			},
		}
	}
	agents.RegisterTool(d, mk("agents_test_read", platform.ClassRead))
	agents.RegisterTool(d, mk("agents_test_write", platform.ClassWrite))
	sp := mk("agents_test_spend", platform.ClassSpend)
	sp.Estimate = func(agents.ToolCtx, json.RawMessage) (agents.Estimate, error) {
		return agents.Estimate{Cents: &cents, Kind: platform.UsageCompute, Statement: "This costs about $0.12."}, nil
	}
	agents.RegisterTool(d, sp)
	agents.RegisterTool(d, mk("agents_test_send", platform.ClassSend))
	de := mk("agents_test_destroy", platform.ClassDestroy)
	de.Loss = func(agents.ToolCtx, json.RawMessage) (string, error) {
		return "The test record is deleted for good.", nil
	}
	agents.RegisterTool(d, de)
	nc := mk("agents_test_unset", platform.ClassRead)
	nc.Configured = func(agents.ToolCtx) (bool, string) { return false, "/connections#zernio" }
	agents.RegisterTool(d, nc)
	agents.RegisterTool(d, agents.Tool{
		Name: "agents_test_loop", Module: agents.Module, Class: platform.ClassRead, Args: loopArgs{},
		Description: "Answers with another tool call, to drive the loop to max_steps.",
		Run: func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
			log.add("agents_test_loop", nil)
			return agents.ToolResult{Summary: "again", Data: "again [[tool:agents_test_loop]]"}, nil
		},
	})
}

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

const api = "/api/v1/fos"

// agent creates an agent as the manager and returns it.
func (e *env) agent(tn tenant, name, role, charter string) agents.Agent {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": name, "role": role, "charter": charter})
	want(e.t, r, http.StatusCreated)
	var a agents.Agent
	r.json(e.t, &a)
	return a
}

// grant gives an agent tools (as the owner, so auto-approve is allowed).
func (e *env) grant(tn tenant, agent uuid.UUID, grants ...agents.GrantInput) {
	e.t.Helper()
	if grants == nil {
		grants = []agents.GrantInput{}
	}
	r := e.do(http.MethodPut, api+"/agents/"+agent.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": grants})
	want(e.t, r, http.StatusOK)
}

func (e *env) team(tn tenant, u fostest.User) agents.Thread {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/threads/team", &u, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var th agents.Thread
	r.json(e.t, &th)
	return th
}

func (e *env) direct(tn tenant, u fostest.User, agent uuid.UUID, key string) agents.Thread {
	e.t.Helper()
	body := map[string]any{"kind": "direct", "agent_id": agent}
	if key != "" {
		body["context_key"] = key
	}
	r := e.do(http.MethodPost, api+"/threads", &u, tn.ws, body)
	if r.code != http.StatusOK && r.code != http.StatusCreated {
		e.t.Fatalf("open direct: %d %s", r.code, r.body)
	}
	var th agents.Thread
	r.json(e.t, &th)
	return th
}

func (e *env) post(tn tenant, u fostest.User, thread uuid.UUID, content string, extra ...map[string]any) agents.PostResult {
	e.t.Helper()
	body := map[string]any{"content": content}
	for _, x := range extra {
		for k, v := range x {
			body[k] = v
		}
	}
	r := e.do(http.MethodPost, api+"/threads/"+thread.String()+"/messages", &u, tn.ws, body)
	want(e.t, r, http.StatusAccepted)
	var out agents.PostResult
	r.json(e.t, &out)
	return out
}

func (e *env) messages(tn tenant, u fostest.User, thread uuid.UUID) []agents.Message {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/threads/"+thread.String()+"/messages?limit=200", &u, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var out struct {
		Items []agents.Message `json:"items"`
	}
	r.json(e.t, &out)
	return out.Items
}

func (e *env) run(id uuid.UUID) (status string, steps int, ok *bool) {
	e.t.Helper()
	if err := e.pool.QueryRow(context.Background(), `SELECT status, steps, ok FROM fos_agent_runs WHERE id = $1`, id).Scan(&status, &steps, &ok); err != nil {
		e.t.Fatalf("run %s: %v", id, err)
	}
	return
}

func (e *env) runStatus(id uuid.UUID) string {
	s, _, _ := e.run(id)
	return s
}

// waitRun waits for a run to reach a final (or waiting) status.
func (e *env) waitRun(id uuid.UUID) string {
	e.t.Helper()
	var st string
	e.waitFor("run "+id.String(), func() bool {
		st = e.runStatus(id)
		return st == agents.RunDone || st == agents.RunFailed || st == agents.RunCancelled || st == agents.RunWaitingApproval
	})
	return st
}

// sse is a live thread stream client.
type sse struct {
	resp   *http.Response
	events chan sseEvent
	cancel context.CancelFunc
}

type sseEvent struct {
	ID, Event string
	Data      json.RawMessage
}

func (e *env) stream(tn tenant, u fostest.User, thread uuid.UUID, lastID string) *sse {
	e.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, e.srv.URL+api+"/threads/"+thread.String()+"/stream", nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, tn.ws.String())
	if lastID != "" {
		req.Header.Set("Last-Event-ID", lastID)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		e.t.Fatalf("stream: %v", err)
	}
	if res.StatusCode != http.StatusOK {
		cancel()
		e.t.Fatalf("stream: HTTP %d", res.StatusCode)
	}
	s := &sse{resp: res, events: make(chan sseEvent, 4096), cancel: cancel}
	go func() {
		defer close(s.events)
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 1<<20), 1<<22)
		var cur sseEvent
		for sc.Scan() {
			line := sc.Text()
			switch {
			case line == "":
				if cur.Event != "" {
					s.events <- cur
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
	}()
	e.t.Cleanup(s.close)
	return s
}

func (s *sse) close() { s.cancel(); s.resp.Body.Close() }

// until collects events until one named last arrives (10 s).
func (s *sse) until(t *testing.T, last string) []sseEvent {
	t.Helper()
	var out []sseEvent
	timeout := time.After(10 * time.Second)
	for {
		select {
		case ev, ok := <-s.events:
			if !ok {
				t.Fatalf("stream closed before %s; got %v", last, names(out))
			}
			out = append(out, ev)
			if ev.Event == last {
				return out
			}
		case <-timeout:
			t.Fatalf("no %s within 10 s; got %v", last, names(out))
		}
	}
}

func names(evs []sseEvent) []string {
	var out []string
	for _, e := range evs {
		out = append(out, e.Event)
	}
	return out
}

// slowStub streams the stub's reply one word every delay and honours ctx.
type slowStub struct {
	delay time.Duration
	mu    sync.Mutex
	calls int
}

func (*slowStub) Name() string { return "stub" }
func (*slowStub) Live() bool   { return false }
func (p *slowStub) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	p.mu.Lock()
	p.calls++
	p.mu.Unlock()
	var words []string
	res, err := llm.Stub{}.Complete(ctx, t, func(w string) { words = append(words, w) })
	if err != nil {
		return res, err
	}
	for _, w := range words {
		select {
		case <-ctx.Done():
			return llm.TurnResult{}, ctx.Err()
		case <-time.After(p.delay):
		}
		onText(w)
	}
	select {
	case <-ctx.Done():
		return llm.TurnResult{}, ctx.Err()
	case <-time.After(p.delay):
	}
	return res, nil
}

// recorder wraps the stub, keeps every turn, and answers router calls with
// pick (or sleeps past the router timeout when hang is set).
type recorder struct {
	mu    sync.Mutex
	turns []llm.Turn
	pick  string
	hang  time.Duration
}

func (*recorder) Name() string { return "stub" }
func (*recorder) Live() bool   { return false }
func (r *recorder) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	r.mu.Lock()
	r.turns = append(r.turns, t)
	pick, hang := r.pick, r.hang
	r.mu.Unlock()
	if strings.HasPrefix(t.System, "You route a team chat message") {
		if hang > 0 {
			select {
			case <-ctx.Done():
				return llm.TurnResult{}, ctx.Err()
			case <-time.After(hang):
			}
		}
		if pick != "" {
			onText(pick)
			return llm.TurnResult{Message: llm.AssistantText(pick), Stop: llm.StopEndTurn, Usage: llm.Usage{In: 10, Out: 1}, Model: t.Model}, nil
		}
	}
	return llm.Stub{}.Complete(ctx, t, onText)
}

func (r *recorder) systems() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, t := range r.turns {
		out = append(out, t.System)
	}
	return out
}

func fmtSscan(id string, s, n *int64) (int, error) { return fmt.Sscanf(id, "%d.%d", s, n) }

// liveOE is the local OptimalEngine (skips with the reason when it's down).
func liveOE(t *testing.T) (string, string) {
	t.Helper()
	url, key := fostest.LiveOE(t)
	t.Cleanup(func() {
		pool := fostest.DB(t)
		rows, err := pool.Query(context.Background(), `SELECT oe_workspace_id FROM fos_service_links l JOIN workspaces w ON w.id = l.workspace_id
			WHERE w.name = 'liveoe' AND oe_workspace_id IS NOT NULL`)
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
	})
	return url, key
}
