package connections_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/integrations"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

// testKey is a valid TOKEN_ENCRYPTION_KEY (32 zero bytes, base64), test only.
const testKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

const base = "/api/v1/fos/connections"

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *connections.Service
	engine *gin.Engine
	vars   *envMap
}

// envMap is the service's env for one test.
type envMap struct {
	mu sync.Mutex
	m  map[string]string
}

func (e *envMap) get(k string) string { e.mu.Lock(); defer e.mu.Unlock(); return e.m[k] }
func (e *envMap) set(k, v string)     { e.mu.Lock(); e.m[k] = v; e.mu.Unlock() }

// newEnv mounts FounderOS the way founderos.RegisterRoutes does. No fakes
// unless mod turns them on; on-read rechecks are off so nothing calls a
// vendor; OAuth providers are none until a test adds them.
func newEnv(t *testing.T, mod ...func(*platform.Config)) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "connections-test-secret"
	cfg.TokenEncryptionKey = testKey
	for _, m := range mod {
		m(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	s := connections.From(d)
	vars := &envMap{m: map[string]string{}}
	s.SetEnv(vars.get)
	s.SetCheckOnRead(false)
	s.SetTimeout(400 * time.Millisecond)
	s.SetProviders(func(string) (connections.OAuthProvider, bool) { return nil, false })
	// No check ever reaches a vendor from a test: every check points at a
	// local server that refuses, until a test points it at a fixture.
	deny := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"test server: no fixture for this check"}`))
	}))
	t.Cleanup(deny.Close)
	for _, slug := range connections.CheckSlugs() {
		s.SetBase(slug, deny.URL)
	}
	t.Cleanup(s.Wait)
	return &env{t: t, pool: pool, d: d, s: s, engine: e, vars: vars}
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

// as is a user scope for calling the service directly.
func as(ws uuid.UUID, u fostest.User, r platform.Role) context.Context {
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
	return resp{code: w.Code, body: w.Body.Bytes()}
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

func (e *env) entry(a tenant, u *fostest.User, slug string) connections.EntryDetail {
	e.t.Helper()
	r := e.do("GET", base+"/"+slug, u, a.ws, nil)
	want(e.t, r, 200)
	var d connections.EntryDetail
	r.json(e.t, &d)
	return d
}

func (e *env) list(a tenant, u *fostest.User, query string) connections.List {
	e.t.Helper()
	r := e.do("GET", base+query, u, a.ws, nil)
	want(e.t, r, 200)
	var l connections.List
	r.json(e.t, &l)
	return l
}

// ---- recorded fixtures ----

type fixtureResp struct {
	Status  int             `json:"status"`
	Body    json.RawMessage `json:"body"`
	DelayMS int             `json:"delay_ms"`
}

type fixture struct {
	fixtureResp
	Meta   map[string]any         `json:"_fixture"`
	Routes map[string]fixtureResp `json:"routes"`
}

func loadFixture(t *testing.T, slug, name string) fixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "checks", slug, name+".json"))
	if err != nil {
		t.Fatalf("fixture %s/%s: %v", slug, name, err)
	}
	var f fixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("fixture %s/%s: %v", slug, name, err)
	}
	if f.Meta["source"] == nil {
		t.Fatalf("fixture %s/%s has no _fixture.source", slug, name)
	}
	return f
}

// fixtureServer replays a recorded fixture; hits counts requests, and
// seen keeps the request headers (to prove which key was sent).
type fixtureServer struct {
	*httptest.Server
	hits atomic.Int32
	mu   sync.Mutex
	seen []http.Header
}

func serveFixture(t *testing.T, f fixture) *fixtureServer {
	t.Helper()
	fs := &fixtureServer{}
	fs.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fs.hits.Add(1)
		fs.mu.Lock()
		fs.seen = append(fs.seen, r.Header.Clone())
		fs.mu.Unlock()
		resp := f.fixtureResp
		if rr, ok := f.Routes[r.URL.Path]; ok {
			resp = rr
		} else if len(f.Routes) > 0 {
			http.NotFound(w, r)
			return
		}
		if resp.DelayMS > 0 {
			select {
			case <-time.After(time.Duration(resp.DelayMS) * time.Millisecond):
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		if resp.Status == 0 {
			resp.Status = 200
		}
		w.WriteHeader(resp.Status)
		_, _ = w.Write(resp.Body)
	}))
	t.Cleanup(fs.Close)
	return fs
}

func (f *fixtureServer) headers() []http.Header {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]http.Header(nil), f.seen...)
}

// ---- OAuth provider stand-in (an httptest OAuth server behind it) ----

type fakeProvider struct {
	name    string
	authURL string
	mu      sync.Mutex
	users   map[string]*integrations.ConnectionStatus
	tokens  map[string]string
	gone    []string
}

func newFakeProvider(name, authURL string) *fakeProvider {
	return &fakeProvider{name: name, authURL: authURL, users: map[string]*integrations.ConnectionStatus{}, tokens: map[string]string{}}
}

func (p *fakeProvider) connect(user, email, token string, scopes ...string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	at := time.Now().UTC().Truncate(time.Second)
	p.users[user] = &integrations.ConnectionStatus{Connected: true, ConnectedAt: &at, AccountID: "acct-" + user, AccountEmail: email, Scopes: scopes}
	p.tokens[user] = token
}

func (p *fakeProvider) Name() string { return p.name }
func (p *fakeProvider) GetAuthURL(state string) string {
	if p.authURL == "" {
		return ""
	}
	return p.authURL + "?state=" + urlEscape(state)
}
func (p *fakeProvider) GetConnectionStatus(_ context.Context, user string) (*integrations.ConnectionStatus, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if st, ok := p.users[user]; ok {
		c := *st
		return &c, nil
	}
	return &integrations.ConnectionStatus{Connected: false}, nil
}
func (p *fakeProvider) GetToken(_ context.Context, user string) (*integrations.Token, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if t, ok := p.tokens[user]; ok {
		return &integrations.Token{AccessToken: t}, nil
	}
	return nil, os.ErrNotExist
}
func (p *fakeProvider) Disconnect(_ context.Context, user string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.users, user)
	delete(p.tokens, user)
	p.gone = append(p.gone, user)
	return nil
}

func (e *env) providers(ps ...*fakeProvider) {
	m := map[string]connections.OAuthProvider{}
	for _, p := range ps {
		m[p.name] = p
	}
	e.s.SetProviders(func(n string) (connections.OAuthProvider, bool) { p, ok := m[n]; return p, ok })
}

// connectRow marks a user as connected in upstream's user_integrations
// (what the member count reads).
func (e *env) connectRow(user fostest.User, provider string) {
	e.t.Helper()
	e.exec(`INSERT INTO integration_providers (id, name, category) VALUES ($1, $1, 'test') ON CONFLICT (id) DO NOTHING`, provider)
	e.exec(`INSERT INTO user_integrations (user_id, provider_id, status) VALUES ($1, $2, 'connected')`, user.ID, provider)
}

func urlEscape(s string) string { return url.QueryEscape(s) }
