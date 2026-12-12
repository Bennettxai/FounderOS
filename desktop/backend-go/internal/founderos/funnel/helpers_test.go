package funnel_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const api = "/api/v1/fos"

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *funnel.Service
	engine *gin.Engine

	mu  sync.Mutex
	now time.Time
}

type opt func(*platform.Config)

// withFakes turns on M04's source fakes (and keeps llm on).
func withFakes(names ...string) opt {
	return func(c *platform.Config) {
		for _, n := range names {
			c.Fakes[n] = true
		}
	}
}

// newEnv mounts FounderOS as founderos.RegisterRoutes does, with the llm
// fake on, no M04 source fakes unless asked, and a controllable clock.
func newEnv(t *testing.T, opts ...opt) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "funnel-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	cfg.Fakes = map[string]bool{"llm": true}
	cfg.SSEHeartbeat = time.Second
	for _, o := range opts {
		o(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, s: funnel.From(d), now: time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)}
	d.Now = func() time.Time {
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.now
	}
	conn := connections.From(d)
	conn.SetEnv(func(string) string { return "" })
	conn.SetCheckOnRead(false)
	e.s.SetEnv(func(string) string { return "" })
	eng := gin.New()
	founderos.RegisterRoutes(eng.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.engine = eng
	t.Cleanup(func() {
		e.s.Wait()
		conn.Wait()
		agents.From(d).Wait()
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
	tn.ws = fostest.NewWorkspace(e.t, e.pool, tn.owner, "funnel "+name)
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
}

func (r resp) json(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal(r.body, v); err != nil {
		t.Fatalf("decode %s: %v", r.body, err)
	}
}

type apiErr struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Detail  map[string]any `json:"detail"`
	Setup   string         `json:"setup"`
	Ref     string         `json:"ref"`
}

func (r resp) err(t *testing.T) apiErr {
	t.Helper()
	var b struct {
		Error apiErr `json:"error"`
	}
	r.json(t, &b)
	if b.Error.Ref == "" {
		t.Fatalf("error without ref: %s", r.body)
	}
	return b.Error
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

func wantErr(t *testing.T, r resp, code int, errCode string) apiErr {
	t.Helper()
	want(t, r, code)
	e := r.err(t)
	if e.Code != errCode {
		t.Fatalf("error code %q, want %q: %s", e.Code, errCode, r.body)
	}
	return e
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("count %q: %v", q, err)
	}
	return n
}

func (e *env) waitFor(what string, ok func() bool) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %s", what)
}

// ---- provider stand-ins on the recorded fixtures ----

// provider serves the recorded Attio, GHL and Trakyo fixtures at their API
// paths, so the real clients run. fail makes one source answer 500 (or 429).
type provider struct {
	srv   *httptest.Server
	fail  sync.Map // slug -> status code
	calls atomic.Int32
	// empty serves every source live with nothing in it (W11-22's empty fixture).
	empty atomic.Bool
}

// emptyBodies are the providers' answers with zero rows.
var emptyBodies = map[string]string{
	"attio_deals": `{"data":[]}`, "attio_people": `{"data":[]}`, "attio_companies": `{"data":[]}`, "ghl_opportunities": `{"opportunities":[]}`,
	"trakyo_content": `{"data":[]}`, "trakyo_sources": `{"data":[]}`, "trakyo_leads": `{"data":[]}`, "trakyo_events": `{"data":[]}`,
	"trakyo_funnel":     `{"period":"30d","currency":"USD","counts":{"clicks":0,"visits":0,"form_submissions":0,"bookings":0,"closes":0},"revenue":"0.00"}`,
	"trakyo_metrics":    `{"totals":{"clicks":0,"visits":0,"form_submissions":0,"bookings":0,"revenue":"0.00"}}`,
	"trakyo_timeseries": `{"points":[]}`,
}

func readFixture(t *testing.T, name string) []byte {
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newProvider(t *testing.T) *provider {
	p := &provider{}
	files := map[string][]byte{}
	for _, n := range []string{"attio_statuses", "attio_deals", "attio_people", "attio_companies", "ghl_pipelines", "ghl_opportunities",
		"trakyo_funnel", "trakyo_metrics", "trakyo_content", "trakyo_sources", "trakyo_leads", "trakyo_timeseries", "trakyo_events"} {
		files[n] = readFixture(t, n+".json")
	}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.calls.Add(1)
		path := r.URL.Path
		slug := "attio"
		switch {
		case strings.HasPrefix(path, "/ghl/"):
			slug, path = "gohighlevel", strings.TrimPrefix(path, "/ghl")
		case strings.HasPrefix(path, "/trakyo/v1/"):
			slug, path = "trakyo", strings.TrimPrefix(path, "/trakyo/v1")
		}
		if v, ok := p.fail.Load(slug); ok {
			if v.(int) == 429 {
				w.Header().Set("Retry-After", "12")
			}
			w.WriteHeader(v.(int))
			_, _ = w.Write([]byte(`{"message":"provider stand-in failing"}`))
			return
		}
		name := ""
		switch path {
		case "/v2/objects/deals/attributes/stage/statuses":
			name = "attio_statuses"
		case "/v2/objects/deals/records/query":
			var q struct{ Offset int }
			_ = json.NewDecoder(r.Body).Decode(&q)
			if q.Offset > 0 {
				_, _ = w.Write([]byte(`{"data":[]}`))
				return
			}
			name = "attio_deals"
		case "/v2/objects/people/records/query":
			name = "attio_people"
		case "/v2/objects/companies/records/query":
			name = "attio_companies"
		case "/opportunities/pipelines":
			name = "ghl_pipelines"
		case "/opportunities/search":
			if r.URL.Query().Get("page") != "1" {
				_, _ = w.Write([]byte(`{"opportunities":[]}`))
				return
			}
			name = "ghl_opportunities"
		case "/funnel":
			name = "trakyo_funnel"
		case "/metrics":
			name = "trakyo_metrics"
		case "/content":
			name = "trakyo_content"
		case "/sources":
			name = "trakyo_sources"
		case "/leads":
			name = "trakyo_leads"
		case "/metrics/timeseries":
			name = "trakyo_timeseries"
		default:
			if strings.HasSuffix(path, "/events") {
				name = "trakyo_events"
			}
		}
		if name == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if b, ok := emptyBodies[name]; ok && p.empty.Load() {
			_, _ = w.Write([]byte(b))
			return
		}
		_, _ = w.Write(files[name])
	}))
	t.Cleanup(p.srv.Close)
	return p
}

// keyed points the sources at the provider and keys them at install level.
func (e *env) keyed(p *provider, slugs ...string) {
	env := map[string]string{}
	for _, s := range slugs {
		switch s {
		case "attio":
			env["ATTIO_API_KEY"] = "attio-test-key"
			e.s.SetBase("attio", p.srv.URL)
		case "gohighlevel":
			env["GHL_API_KEY"], env["GHL_LOCATION_ID"] = "ghl-test-key", "loc_1"
			e.s.SetBase("gohighlevel", p.srv.URL+"/ghl")
		case "trakyo":
			env["TRAKYO_API_KEY"] = "trakyo-test-key"
			e.s.SetBase("trakyo", p.srv.URL+"/trakyo/v1")
		}
		connections.From(e.d).SetBase(s, p.srv.URL)
	}
	connections.From(e.d).SetEnv(func(k string) string { return env[k] })
}
