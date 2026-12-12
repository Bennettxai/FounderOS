package brainevents_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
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
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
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
	ev     *brainevents.Service
	b      *brain.Service
	fake   *oe.Fake
	engine *gin.Engine
	srv    *httptest.Server

	mu   sync.Mutex
	now  time.Time
	seen []seen
}

type seen struct {
	ws uuid.UUID
	e  brainevents.Event
}

// newEnv builds FounderOS as RegisterRoutes mounts it, with the OE and LLM
// fakes, a controllable clock, a 50 ms heartbeat, and every emitted event
// recorded (each one is also checked against K6).
func newEnv(t *testing.T) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "brainevents-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"oe": true, "llm": true}
	cfg.SSEHeartbeat = 50 * time.Millisecond
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, ev: brainevents.From(d), b: brain.From(d), now: time.Now().UTC()}
	d.Now = func() time.Time {
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.now
	}
	if o := oe.From(d); o != nil {
		e.fake = o.FakeOE
	}
	e.ev.Tap(func(ws uuid.UUID, ev brainevents.Event) {
		if err := ev.Validate(); err != nil {
			t.Errorf("emitted a non-K6 event: %v", err)
		}
		e.mu.Lock()
		e.seen = append(e.seen, seen{ws: ws, e: ev})
		e.mu.Unlock()
	})
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	e.srv = httptest.NewServer(eng)
	t.Cleanup(func() {
		e.b.Wait()
		e.ev.FlushNow()
		e.ev.WaitLog()
		e.srv.Close()
	})
	return e
}

func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	e.now = e.now.Add(d)
	e.mu.Unlock()
}

// events returns what ws got so far (after the coalescing window, when
// settle is true), and clears the record.
func (e *env) events(ws uuid.UUID, settle bool) []brainevents.Event {
	if settle {
		time.Sleep(brainevents.CoalesceWindow + 100*time.Millisecond)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	var out, rest []seen
	for _, s := range e.seen {
		if s.ws == ws {
			out = append(out, s)
		} else {
			rest = append(rest, s)
		}
	}
	e.seen = rest
	evs := make([]brainevents.Event, len(out))
	for i, s := range out {
		evs[i] = s.e
	}
	return evs
}

func brainText(title, text string) brain.TextInput { return brain.TextInput{Title: title, Text: text} }

func types(evs []brainevents.Event) []string {
	out := make([]string, len(evs))
	for i, ev := range evs {
		out[i] = ev.Type
	}
	return out
}

type tenant struct {
	ws                    uuid.UUID
	owner, member, viewer fostest.User
}

func (e *env) tenant(name string) tenant {
	tn := tenant{owner: fostest.NewUser(e.t, e.pool, name+"-owner")}
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "brainevents "+name)
	tn.member = fostest.NewUser(e.t, e.pool, name+"-member")
	tn.viewer = fostest.NewUser(e.t, e.pool, name+"-viewer")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.member, "member")
	fostest.AddMember(e.t, e.pool, tn.ws, tn.viewer, "viewer")
	if err := agents.From(e.d).EnsureBuiltins(scope(tn.ws, tn.owner, platform.RoleOwner)); err != nil {
		e.t.Fatalf("built-ins: %v", err)
	}
	return tn
}

func scope(ws uuid.UUID, u fostest.User, r platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: r})
}

func (tn tenant) ctx() context.Context { return scope(tn.ws, tn.owner, platform.RoleOwner) }

// oeWS ensures tn's OE link and returns its OE workspace id.
func (e *env) oeWS(tn tenant) string {
	e.t.Helper()
	_, ws, err := links.From(e.d).OE(tn.ctx())
	if err != nil {
		e.t.Fatalf("OE link: %v", err)
	}
	return ws
}

// refresh runs the Brain's 60 s refresh for tn now: the clock moves past
// the view TTL and the Brain reads.
func (e *env) refresh(tn tenant) {
	e.t.Helper()
	e.advance(brain.ViewTTL + time.Second)
	if _, err := e.b.State(tn.ctx()); err != nil {
		e.t.Fatalf("brain read: %v", err)
	}
}

func (e *env) tool(name string, tn tenant, agentID, runID string, args any) (agents.ToolResult, error) {
	e.t.Helper()
	return e.toolIn(tn.ctx(), tn.ws, tn.owner.ID, name, agentID, runID, args)
}

// toolIn runs an agent tool as the runtime does: an agent scope, the
// agent and run on the tool context.
func (e *env) toolIn(ctx context.Context, ws uuid.UUID, userID, name, agentID, runID string, args any) (agents.ToolResult, error) {
	e.t.Helper()
	tool, ok := agents.LookupTool(e.d, name)
	if !ok {
		e.t.Fatalf("%s isn't registered", name)
	}
	raw, _ := json.Marshal(args)
	tc := agents.ToolCtx{Ctx: platform.AgentScope(ctx, agentID), WorkspaceID: ws.String(), AgentID: agentID, RunID: runID, UserID: userID, Deps: e.d}
	return tool.Run(tc, raw)
}

// seedDocs adds n notes to tn's engine out of band (as a connector sync or
// another client would), returning their context ids.
func (e *env) seedDocs(tn tenant, n int, node string) []string {
	e.t.Helper()
	ws := e.oeWS(tn)
	ids := make([]string, n)
	for i := range ids {
		ids[i] = e.fake.Seed(ws, fmt.Sprintf("Note %d", i), fmt.Sprintf("Pricing note %d about the growth retainer.", i), node)
	}
	return ids
}

// uriOf is a seeded note's uri (the fake's form).
func (e *env) uriOf(tn tenant, node, id string) string {
	if node == "" {
		node = "inbox"
	}
	return "optimal://" + e.oeWS(tn) + "/" + node + "/signals/" + id
}

// files makes multipart file headers, as a POST /brain/ingest/file parses them.
func (e *env) files(t *testing.T, names ...string) []*multipart.FileHeader {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, n := range names {
		w, err := mw.CreateFormFile("files", n)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte("# " + n + "\n\nA note about the retainer.\n"))
	}
	_ = mw.Close()
	form, err := multipart.NewReader(&buf, mw.Boundary()).ReadForm(1 << 20)
	if err != nil {
		t.Fatal(err)
	}
	return form.File["files"]
}

// ---- HTTP ----

type resp struct {
	code int
	body []byte
	hdr  http.Header
}

func (e *env) do(method, path string, u *fostest.User, ws uuid.UUID) resp {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req := httptest.NewRequest(method, path, nil).WithContext(ctx)
	if u != nil {
		req.AddCookie(u.Cookie())
	}
	if ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, ws.String())
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

func errOf(t *testing.T, r resp) (code, reason string) {
	t.Helper()
	var b struct {
		Error struct {
			Code   string `json:"code"`
			Reason string `json:"reason"`
		} `json:"error"`
	}
	if err := json.Unmarshal(r.body, &b); err != nil {
		t.Fatalf("decode %s: %v", r.body, err)
	}
	return b.Error.Code, b.Error.Reason
}

// frame is one thing read off the SSE stream: an event, or a comment.
type frame struct {
	event, data, id, comment string
}

// stream opens GET /brain/events for u in ws over a real connection.
func (e *env) stream(u fostest.User, ws uuid.UUID, hdr map[string]string) (<-chan frame, *http.Response, func()) {
	e.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, e.srv.URL+api+"/brain/events", nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	req.Header.Set("Accept", "text/event-stream")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		e.t.Fatalf("open stream: %v", err)
	}
	ch := make(chan frame, 1024)
	go func() {
		defer close(ch)
		sc := bufio.NewScanner(res.Body)
		var f frame
		for sc.Scan() {
			line := sc.Text()
			switch {
			case line == "":
				if f != (frame{}) {
					ch <- f
				}
				f = frame{}
			case strings.HasPrefix(line, ":"):
				f.comment = strings.TrimSpace(strings.TrimPrefix(line, ":"))
			case strings.HasPrefix(line, "event: "):
				f.event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				f.data = strings.TrimPrefix(line, "data: ")
			case strings.HasPrefix(line, "id: "):
				f.id = strings.TrimPrefix(line, "id: ")
			}
		}
	}()
	waitFor(e.t, func() bool { return e.ev.Subscribers(ws) > 0 }, "the subscriber to register")
	return ch, res, func() { cancel(); res.Body.Close() }
}

// nextEvent returns the next event frame (comments skipped), or fails.
func nextEvent(t *testing.T, ch <-chan frame, within time.Duration) frame {
	t.Helper()
	deadline := time.After(within)
	for {
		select {
		case f, ok := <-ch:
			if !ok {
				t.Fatal("the stream closed")
			}
			if f.event != "" {
				return f
			}
		case <-deadline:
			t.Fatal("no event in time")
		}
	}
}

// drain collects every event frame for d.
func drain(ch <-chan frame, d time.Duration) []frame {
	var out []frame
	deadline := time.After(d)
	for {
		select {
		case f, ok := <-ch:
			if !ok {
				return out
			}
			if f.event != "" {
				out = append(out, f)
			}
		case <-deadline:
			return out
		}
	}
}

func waitFor(t *testing.T, ok func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
