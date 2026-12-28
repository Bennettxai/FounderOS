package platform

// W12 and W01-SEC-10: the demo flag, IsDemo, the egress guard, the fake
// state and the link tables.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// demoPair is a real workspace and the demo workspace its owner made.
type demoPair struct {
	real, demo uuid.UUID
	owner      fostest.User
}

func (e *env) demoPair(name string) demoPair {
	e.t.Helper()
	tn := e.tenant(name)
	return demoPair{real: tn.ws, demo: fostest.NewDemoWorkspace(e.t, e.pool, tn.owner, tn.ws), owner: tn.owner}
}

type countingBeginner struct {
	b Beginner
	n atomic.Int32
}

func (c *countingBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	c.n.Add(1)
	return c.b.Begin(ctx)
}

type failingBeginner struct{}

func (failingBeginner) Begin(context.Context) (pgx.Tx, error) {
	return nil, errors.New("connection refused")
}

// TestIsDemoCached (W12-03): the flag is read once per process.
func TestIsDemoCached(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-cache")
	demoCache.Delete(p.demo)
	demoCache.Delete(p.real)
	cb := &countingBeginner{b: e.d.DB}
	ctx := context.Background()
	if !IsDemo(ctx, cb, p.demo) || !IsDemo(ctx, cb, p.demo) {
		t.Fatal("the demo workspace reads as real")
	}
	if IsDemo(ctx, cb, p.real) || IsDemo(ctx, cb, p.real) {
		t.Fatal("the real workspace reads as demo")
	}
	if n := cb.n.Load(); n != 2 {
		t.Fatalf("%d flag reads for 4 calls, want 2 (one per workspace)", n)
	}
}

// TestIsDemoFailClosed (W12-03): a read error counts as demo and isn't cached.
func TestIsDemoFailClosed(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("w12-failclosed")
	demoCache.Delete(tn.ws)
	if !IsDemo(context.Background(), failingBeginner{}, tn.ws) {
		t.Fatal("a failed flag read let the workspace through as real")
	}
	if !IsDemo(context.Background(), nil, tn.ws) {
		t.Fatal("no database let the workspace through as real")
	}
	if _, known := cachedDemo(tn.ws); known {
		t.Fatal("a failed read was cached")
	}
	if IsDemo(context.Background(), e.d.DB, tn.ws) {
		t.Fatal("after the failure, a good read still says demo")
	}
}

// TestJobScopeCarriesDemo (W12-03): RequireWorkspace and JobScope put the
// flag on Scope.Demo.
func TestJobScopeCarriesDemo(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-jobscope")
	if err := e.d.PrimeDemoCache(context.Background()); err != nil {
		t.Fatal(err)
	}
	s, _ := ScopeFrom(JobScope(context.Background(), p.demo, "demo.advance"))
	if !s.Demo {
		t.Fatal("JobScope on the demo workspace: Demo false")
	}
	s, _ = ScopeFrom(JobScope(context.Background(), p.real, "platform.sweep"))
	if s.Demo {
		t.Fatal("JobScope on the real workspace: Demo true")
	}
	// RequireWorkspace: a session request into the demo workspace.
	var seen Scope
	e.d.Routes.Handle(e.d.Routes.Session(), http.MethodGet, "/w12-scope-probe", RouteOpt{Perm: "settings.w12_probe.read", Module: "settings", Class: ClassRead, Role: RoleMember},
		func(c *gin.Context) { seen = MustScope(c); c.Status(http.StatusOK) })
	r := e.do(http.MethodGet, "/api/v1/fos/w12-scope-probe", &p.owner, p.demo, nil, nil)
	if r.code != http.StatusOK || !seen.Demo {
		t.Fatalf("RequireWorkspace into the demo workspace: %d demo=%v", r.code, seen.Demo)
	}
	r = e.do(http.MethodGet, "/api/v1/fos/w12-scope-probe", &p.owner, p.real, nil, nil)
	if r.code != http.StatusOK || seen.Demo {
		t.Fatalf("RequireWorkspace into the real workspace: %d demo=%v", r.code, seen.Demo)
	}
}

// TestDemoFlagImmutable (W01-SEC-10a, W12-01): no role changes or removes a
// flag; it leaves only with its workspace.
func TestDemoFlagImmutable(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-immutable")
	ctx := context.Background()
	// The owner role (the migrator, a superuser in dev) can't either.
	if _, err := e.pool.Exec(ctx, `UPDATE fos_workspace_flags SET is_demo = false WHERE workspace_id = $1`, p.demo); err == nil {
		t.Fatal("UPDATE of the demo flag succeeded")
	}
	if _, err := e.pool.Exec(ctx, `DELETE FROM fos_workspace_flags WHERE workspace_id = $1`, p.demo); err == nil {
		t.Fatal("DELETE of the demo flag succeeded")
	}
	if _, err := e.pool.Exec(ctx, `TRUNCATE fos_workspace_flags`); err == nil {
		t.Fatal("TRUNCATE of the flags succeeded")
	}
	// A real workspace can't become demo: fos_app can't insert a flag, and
	// fos_demo_create only flags a workspace it makes.
	err := WithWorkspaceTx(JobScope(ctx, p.real, "test"), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'x')`, p.real)
		return err
	})
	if err == nil {
		t.Fatal("fos_app inserted a demo flag on a real workspace")
	}
	var demo bool
	if err := e.pool.QueryRow(ctx, `SELECT is_demo FROM fos_workspace_flags WHERE workspace_id = $1`, p.demo).Scan(&demo); err != nil || !demo {
		t.Fatalf("flag after the attempts: %v %v", demo, err)
	}
	// The cascade still removes it with its workspace.
	if _, err := e.pool.Exec(ctx, `DELETE FROM workspaces WHERE id = $1`, p.demo); err != nil {
		t.Fatalf("deleting the demo workspace: %v", err)
	}
	var n int
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM fos_workspace_flags WHERE workspace_id = $1`, p.demo).Scan(&n)
	if n != 0 {
		t.Fatal("the flag outlived its workspace")
	}
}

// TestDemoFlagNoRouteWrites (W01-SEC-10a): fos_app, the login every route
// runs as, holds only SELECT on the flags; no route path names them.
func TestDemoFlagNoRouteWrites(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for _, priv := range []string{"INSERT", "UPDATE", "DELETE", "TRUNCATE"} {
		var has bool
		if err := e.pool.QueryRow(ctx, `SELECT has_table_privilege('fos_app', 'fos_workspace_flags', $1)`, priv).Scan(&has); err != nil {
			t.Fatal(err)
		}
		if has {
			t.Errorf("fos_app has %s on fos_workspace_flags", priv)
		}
	}
	var sel bool
	_ = e.pool.QueryRow(ctx, `SELECT has_table_privilege('fos_app', 'fos_workspace_flags', 'SELECT')`).Scan(&sel)
	if !sel {
		t.Error("fos_app can't read the flags (IsDemo needs it)")
	}
	for _, ri := range e.d.Routes.All() {
		if strings.Contains(ri.Path, "flag") || strings.Contains(ri.Perm, "workspace_flag") {
			t.Errorf("route %s %s touches workspace flags", ri.Method, ri.Path)
		}
	}
}

// TestDemoStateRLS (W12-02): a demo workspace's state is visible only in it,
// and a real workspace can't hold a state row.
func TestDemoStateRLS(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-state")
	ctx := context.Background()
	count := func(ws uuid.UUID) int {
		var n int
		if err := WithWorkspaceTx(JobScope(ctx, ws, "test"), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM fos_demo_state`).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count(p.demo) != 1 || count(p.real) != 0 {
		t.Fatalf("state rows: demo %d real %d", count(p.demo), count(p.real))
	}
	err := WithWorkspaceTx(JobScope(ctx, p.real, "test"), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_demo_state (workspace_id, world_version, seed, as_of, status) VALUES ($1, 1, 1, current_date, 'ready')`, p.real)
		return err
	})
	if err == nil {
		t.Fatal("a real workspace took a demo state row")
	}
}

// TestDemoLinkOwnerOnly (W12-02): the link shows only to the owner who made
// it, even to an admin of the same workspace.
func TestDemoLinkOwnerOnly(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("w12-link")
	demo := fostest.NewDemoWorkspace(t, e.pool, tn.owner, tn.ws)
	ctx := context.Background()
	see := func(u fostest.User, r Role) int {
		var n int
		if err := WithWorkspaceTx(WithScope(ctx, userScope(tn.ws, u, r)), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM fos_demo_links WHERE demo_workspace_id = $1`, demo).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if see(tn.owner, RoleOwner) != 1 {
		t.Fatal("the owner can't see their link")
	}
	if see(tn.admin, RoleAdmin) != 0 {
		t.Fatal("an admin sees the owner's link")
	}
	// Only the owner can make one: an admin calling fos_demo_create fails.
	err := WithWorkspaceTx(WithScope(ctx, userScope(tn.ws, tn.admin, RoleAdmin)), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `SELECT fos_demo_create('X', 'x-not-owner', 1, 1, current_date)`)
		return err
	})
	if err == nil {
		t.Fatal("an admin made a demo workspace")
	}
	// And a demo workspace makes no demo workspace.
	err = WithWorkspaceTx(WithScope(ctx, userScope(demo, tn.owner, RoleOwner)), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `SELECT fos_demo_create('X', 'x-nested-demo', 1, 1, current_date)`)
		return err
	})
	if err == nil {
		t.Fatal("a demo workspace made another")
	}
	// fos_demo_delete refuses a real workspace even if a link were forged:
	// fos_app can't insert links at all.
	err = WithWorkspaceTx(WithScope(ctx, userScope(tn.ws, tn.owner, RoleOwner)), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_demo_links (workspace_id, demo_workspace_id, owner_user_id) VALUES ($1, gen_random_uuid(), $2)`, tn.ws, tn.owner.ID)
		return err
	})
	if err == nil {
		t.Fatal("fos_app inserted a demo link")
	}
}

// TestFakeStateRefusesRealWorkspace (W12-02): fake state only in a demo
// workspace.
func TestFakeStateRefusesRealWorkspace(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-fakestate")
	ctx := context.Background()
	if err := e.d.DemoStatePut(JobScope(ctx, p.demo, "demo.seed_fakes"), "miosa", "computer:1", map[string]string{"status": "running"}); err != nil {
		t.Fatalf("demo put: %v", err)
	}
	if err := e.d.DemoStatePut(JobScope(ctx, p.real, "test"), "miosa", "computer:1", "x"); !errors.Is(err, ErrNotDemo) {
		t.Fatalf("real put: %v", err)
	}
	// Even straight SQL as fos_app in the real scope is refused by the trigger.
	err := WithWorkspaceTx(JobScope(ctx, p.real, "test"), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_demo_fake_state (workspace_id, fake, key, value) VALUES ($1, 'miosa', 'k', '{}')`, p.real)
		return err
	})
	if err == nil {
		t.Fatal("a real workspace took a fake-state row")
	}
	var got map[string]string
	if ok, err := e.d.DemoStateGet(JobScope(ctx, p.demo, "test"), "miosa", "computer:1", &got); err != nil || !ok || got["status"] != "running" {
		t.Fatalf("demo get: %v %v %v", got, ok, err)
	}
}

// ---- the egress guard (W12-05, W01-SEC-10c) ----

// recorder is a base transport that records the hosts it was asked for and
// answers 200 without any network.
type recorder struct {
	mu    sync.Mutex
	hosts []string
}

func (r *recorder) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	r.hosts = append(r.hosts, req.URL.Host)
	r.mu.Unlock()
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}")), Header: http.Header{}, Request: req}, nil
}

func (r *recorder) seen() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.hosts...)
}

func get(ctx context.Context, c *http.Client, u string) (*http.Response, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	return c.Do(req)
}

// TestDemoEgressRefused: a demo scope never reaches a non-loopback host,
// through any registered slug, and Dial refuses too.
func TestDemoEgressRefused(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-egress")
	ctx := JobScope(context.Background(), p.demo, "demo.advance")
	for _, slug := range ServiceSlugs {
		rec := &recorder{}
		c := OutboundWrap(slug, &http.Client{Transport: rec})
		for _, u := range []string{"https://api.anthropic.com/v1/messages", "http://203.0.113.9/", "https://127.0.0.1.nip.io/", "https://[2001:db8::1]/"} {
			if resp, err := get(ctx, c, u); err == nil || !errors.Is(err, ErrDemoEgress) {
				if resp != nil {
					resp.Body.Close()
				}
				t.Errorf("%s: %s from a demo scope: err %v", slug, u, err)
			}
		}
		if h := rec.seen(); len(h) != 0 {
			t.Errorf("%s: the base transport was reached: %v", slug, h)
		}
	}
	if _, err := Dial(ctx, "tcp", "203.0.113.9:25"); !errors.Is(err, ErrDemoEgress) {
		t.Fatalf("Dial from a demo scope: %v", err)
	}
	// A scope whose flag isn't cached yet is checked through the database.
	demoCache.Delete(p.demo)
	sc := WithScope(context.Background(), Scope{WorkspaceID: p.demo, Actor: ActorSystem, ActorID: "test"})
	if _, err := get(sc, OutboundClient("llm", 0), "https://api.anthropic.com/"); !errors.Is(err, ErrDemoEgress) {
		t.Fatalf("uncached demo scope: %v", err)
	}
}

// TestDemoEgressLogged: each refusal writes one activity row with the slug
// and host, and no payload.
func TestDemoEgressLogged(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-egress-log")
	ctx := WithRoute(JobScope(context.Background(), p.demo, "demo.advance"), "POST /api/v1/fos/studio/edits/:id/post-runs")
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.zernio.com/v2/posts", strings.NewReader(`{"caption":"secret caption"}`))
	if _, err := OutboundClient("zernio", 0).Do(req); !errors.Is(err, ErrDemoEgress) {
		t.Fatalf("post from demo: %v", err)
	}
	var n int
	var data string
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*), coalesce(max(data::text), '') FROM fos_activity WHERE workspace_id = $1 AND type = $2`,
		p.demo, ActivityDemoEgressRefused).Scan(&n, &data); err != nil {
		t.Fatal(err)
	}
	if n != 1 || !strings.Contains(data, `"zernio"`) || !strings.Contains(data, "zernio.com") || !strings.Contains(data, "post-runs") || strings.Contains(data, "secret caption") {
		t.Fatalf("refusal rows %d, data %s", n, data)
	}
}

// TestDemoEgressRefusedAndLogged is W01-SEC-10c's name for the two above.
func TestDemoEgressRefusedAndLogged(t *testing.T) {
	t.Run("refused", TestDemoEgressRefused)
	t.Run("logged", TestDemoEgressLogged)
}

// TestLoopbackAllowedInDemo: the guard lets a demo scope reach loopback (the
// suite's servers, the in-process fakes).
func TestLoopbackAllowedInDemo(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-loopback")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	defer srv.Close()
	ctx := JobScope(context.Background(), p.demo, "demo.advance")
	resp, err := get(ctx, OutboundClient("oe", 0), srv.URL)
	if err != nil || resp.StatusCode != 204 {
		t.Fatalf("loopback from demo: %v", err)
	}
	resp.Body.Close()
	for _, h := range []string{"localhost:80", "127.0.0.1", "[::1]:8080", "app.localhost"} {
		if !IsLoopbackHost(h) {
			t.Errorf("%s is loopback", h)
		}
	}
	for _, h := range []string{"127.0.0.1.nip.io", "10.0.0.1", "example.com", "localhost.example.com"} {
		if IsLoopbackHost(h) {
			t.Errorf("%s is not loopback", h)
		}
	}
	// In-process fakes never dial.
	inproc := InProcessClient(&recorder{}, 0)
	if resp, err := get(ctx, OutboundWrap("miosa", inproc), "http://miosa.fake/api/v1/computers"); err != nil {
		t.Fatalf("in-process fake from demo: %v", err)
	} else {
		resp.Body.Close()
	}
}

// TestRealScopeUnaffected: a real workspace, and install-level work with no
// scope, go out as before.
func TestRealScopeUnaffected(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-real")
	for _, ctx := range []context.Context{JobScope(context.Background(), p.real, "test"), context.Background()} {
		rec := &recorder{}
		resp, err := get(ctx, OutboundWrap("llm", &http.Client{Transport: rec}), "https://api.anthropic.com/v1/models")
		if err != nil {
			t.Fatalf("real scope refused: %v", err)
		}
		resp.Body.Close()
		if h := rec.seen(); len(h) != 1 || h[0] != "api.anthropic.com" {
			t.Fatalf("real scope reached %v", h)
		}
	}
}

// TestDemoWorkerTokenRefused (W12-08): a machine token for a demo workspace
// never authenticates.
func TestDemoWorkerTokenRefused(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-worker")
	fm := NewFakeMachines()
	e.d.Machines = fm
	realTok := fm.Add(Machine{ID: uuid.New(), WorkspaceID: p.real, Role: "studio_worker"})
	demoTok := fm.Add(Machine{ID: uuid.New(), WorkspaceID: p.demo, Role: "studio_worker"})
	call := func(tok string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/fos-worker/session", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		e.engine.ServeHTTP(w, req)
		return w.Code
	}
	if c := call(demoTok); c != http.StatusUnauthorized {
		t.Fatalf("demo machine token: %d, want 401", c)
	}
	if c := call(realTok); c == http.StatusUnauthorized || c == http.StatusForbidden {
		t.Fatalf("real machine token: %d", c)
	}
}

// TestDemoReporterTokenRefused (W12-08): the usage reporter's token is a
// machine token on the same middleware, so it is refused the same way.
func TestDemoReporterTokenRefused(t *testing.T) {
	e := newEnv(t)
	p := e.demoPair("w12-reporter")
	fm := NewFakeMachines()
	e.d.Machines = fm
	tok := fm.Add(Machine{ID: uuid.New(), WorkspaceID: p.demo, Role: "usage_reporter"})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/fos-worker/session", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("demo reporter token: %d", w.Code)
	}
}

// TestSlugWithoutFakeFailsBoot (W12-04): a service with no fake, or a slug
// nobody listed, can't register; a listed slug that never registered fails
// Check, and OutboundClient refuses an unlisted slug.
func TestSlugWithoutFakeFailsBoot(t *testing.T) {
	d := NewDeps(ConfigFrom(func(string) string { return "" }), nil, nil, nil)
	if err := d.Clients.Register("miosa", ClientSpec{Real: func() any { return 1 }}); err == nil {
		t.Fatal("a slug with no fake registered")
	}
	if err := d.Clients.Register("bank", ClientSpec{Fake: func() any { return 1 }}); err == nil {
		t.Fatal("an unlisted slug registered")
	}
	if err := d.Clients.Check(); err == nil {
		t.Fatal("Check passed with nothing registered")
	}
	defer func() {
		if recover() == nil {
			t.Fatal("OutboundClient took an unlisted slug")
		}
	}()
	_ = OutboundClient("bank", 0)
}
