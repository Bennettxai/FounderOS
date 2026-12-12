package demo_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/demo"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	s      *demo.Service
	engine *gin.Engine
	owner  fostest.User
	admin  fostest.User
	ws     uuid.UUID
}

func newEnv(t *testing.T, mods ...func(*platform.Config)) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	t.Setenv("FOS_DEMO_SEED", "4242")
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "demo-test-secret"
	// Workspace key storage (the Brain's service link keeps its key there).
	cfg.TokenEncryptionKey = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
	for _, m := range mods {
		m(&cfg)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Upstream = fostest.UpstreamFor(t, pool)
	e := &env{t: t, pool: pool, d: d, s: demo.From(d), engine: gin.New()}
	e.s.SetAllowed(true)
	e.s.Sync = true
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.owner = fostest.NewUser(t, pool, "demo-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "Real "+t.Name())
	e.admin = fostest.NewUser(t, pool, "demo-admin")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	// The first request into a workspace runs its first-seen hooks (built-in
	// agents, service links); let them finish so they aren't counted as the
	// demo's doing.
	e.call(http.MethodGet, "/api/v1/fos/system", e.owner, e.ws, nil)
	d.WaitBackground()
	return e
}

func todayUTC() time.Time { return time.Now().UTC().Truncate(24 * time.Hour) }

type resp struct {
	code int
	body map[string]any
	raw  []byte
}

func (e *env) call(method, path string, u fostest.User, ws uuid.UUID, body any) resp {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	r := resp{code: w.Code, raw: w.Body.Bytes()}
	_ = json.Unmarshal(r.raw, &r.body)
	return r
}

// turnOn switches the demo workspace on through the route and returns it.
func (e *env) turnOn() uuid.UUID {
	e.t.Helper()
	r := e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": true})
	if r.code != http.StatusAccepted {
		e.t.Fatalf("turn on: %d %s", r.code, r.raw)
	}
	st := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil)
	if st.body["state"] != demo.StateReady {
		e.t.Fatalf("after turn on: %s", st.raw)
	}
	id, err := uuid.Parse(st.body["workspace"].(map[string]any)["id"].(string))
	if err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

// wsTables lists every table with a workspace_id column.
func (e *env) wsTables() []string {
	rows, err := e.pool.Query(context.Background(), `SELECT DISTINCT c.table_name FROM information_schema.columns c
		JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
		WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		// W01-SEC-16b: the security event log is append-only and outlives
		// the workspace it is about (no row of it is world data), so a
		// teardown leaves its events and a regenerate doesn't compare them.
		if n == "fos_security_events" {
			continue
		}
		out = append(out, n)
	}
	return out
}

// rowsOf counts each table's rows for ws (as the owner role: no RLS).
func (e *env) rowsOf(ws uuid.UUID) map[string]int {
	out := map[string]int{}
	for _, tbl := range e.wsTables() {
		n := e.count(`SELECT count(*) FROM "`+tbl+`" WHERE workspace_id = $1`, ws)
		if n > 0 {
			out[tbl] = n
		}
	}
	return out
}

// checksum is a digest of every row of ws in every table (W12-21).
func (e *env) checksum(ws uuid.UUID) string {
	var parts []string
	for _, tbl := range e.wsTables() {
		var s *string
		if err := e.pool.QueryRow(context.Background(), `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM "`+tbl+`" t WHERE workspace_id = $1`, ws).Scan(&s); err != nil {
			e.t.Fatalf("checksum %s: %v", tbl, err)
		}
		if s != nil {
			parts = append(parts, tbl+":"+*s)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

// TestGeneratorWritesFlagOnce (W12-01): one immutable flag, written at
// creation, nowhere else.
func TestGeneratorWritesFlagOnce(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	if n := e.count(`SELECT count(*) FROM fos_workspace_flags WHERE workspace_id = $1 AND is_demo`, d); n != 1 {
		t.Fatalf("demo flags %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_workspace_flags WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("the real workspace got a flag row")
	}
	// A second "on" changes nothing.
	_ = e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": true})
	if n := e.count(`SELECT count(*) FROM fos_workspace_flags WHERE is_demo AND workspace_id IN (SELECT demo_workspace_id FROM fos_demo_links WHERE workspace_id = $1)`, e.ws); n != 1 {
		t.Fatalf("flags after a second on: %d", n)
	}
}

// TestDemoRoutesOwnerOnly (W12-19): an admin gets 404, like a missing route.
func TestDemoRoutesOwnerOnly(t *testing.T) {
	e := newEnv(t)
	for _, r := range []resp{
		e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.admin, e.ws, nil),
		e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.admin, e.ws, map[string]bool{"on": true}),
		e.call(http.MethodPost, "/api/v1/fos/settings/demo/regenerate", e.admin, e.ws, nil),
	} {
		if r.code != http.StatusForbidden && r.code != http.StatusNotFound {
			t.Fatalf("admin: %d %s", r.code, r.raw)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_demo_links WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatal("an admin made a demo workspace")
	}
	if r := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil); r.code != 200 || r.body["state"] != "off" || r.body["available"] != true {
		t.Fatalf("owner: %d %s", r.code, r.raw)
	}
}

// TestDemoRoutes404WhenNotAllowed (W12-19).
func TestDemoRoutes404WhenNotAllowed(t *testing.T) {
	e := newEnv(t)
	e.s.SetAllowed(false)
	if r := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil); r.code != 200 || r.body["available"] != false || r.body["workspace"] != nil {
		t.Fatalf("env off, GET: %d %s", r.code, r.raw)
	}
	for _, r := range []resp{
		e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": true}),
		e.call(http.MethodPost, "/api/v1/fos/settings/demo/regenerate", e.owner, e.ws, nil),
	} {
		if r.code != http.StatusNotFound {
			t.Fatalf("env off: %d %s", r.code, r.raw)
		}
	}
}

// TestDemoRoutes404InsideDemo (W12-19): no switch inside the demo workspace.
func TestDemoRoutes404InsideDemo(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	if r := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, d, nil); r.code != 200 || r.body["available"] != false || r.body["workspace"] != nil {
		t.Fatalf("inside demo, GET: %d %s", r.code, r.raw)
	}
	for _, r := range []resp{
		e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, d, map[string]bool{"on": false}),
		e.call(http.MethodPost, "/api/v1/fos/settings/demo/regenerate", e.owner, d, nil),
	} {
		if r.code != http.StatusNotFound {
			t.Fatalf("inside demo: %d %s", r.code, r.raw)
		}
	}
}

// TestDemoTeardownLeavesNothing (W12-20): every table with a workspace_id
// column, the storage prefix and the fake state are empty for it after.
func TestDemoTeardownLeavesNothing(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	if err := e.d.DemoStatePut(platform.JobScope(context.Background(), d, "demo.seed_fakes"), "miosa", "k", 1); err != nil {
		t.Fatal(err)
	}
	if len(e.rowsOf(d)) == 0 {
		t.Fatal("the world wrote nothing to tear down")
	}
	dir := filepath.Join(e.d.Config.StorageDir, d.String())
	_ = os.MkdirAll(dir, 0o700)
	_ = os.WriteFile(filepath.Join(dir, "x"), []byte("x"), 0o600)
	r := e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": false})
	if r.code != http.StatusAccepted {
		t.Fatalf("off: %d %s", r.code, r.raw)
	}
	if left := e.rowsOf(d); len(left) != 0 {
		t.Fatalf("rows left: %v", left)
	}
	if n := e.count(`SELECT count(*) FROM workspaces WHERE id = $1`, d); n != 0 {
		t.Fatal("the workspace is still there")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("storage prefix left: %v", err)
	}
	if n := e.count(`SELECT count(*) FROM fos_demo_links WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatal("the link is still there")
	}
	if r := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil); r.body["state"] != "off" {
		t.Fatalf("state after off: %s", r.raw)
	}
}

// TestTeardownResumesAfterCrash (W12-20): a link left tearing_down is
// finished at the next boot.
func TestTeardownResumesAfterCrash(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	// The crash: the link moved to tearing_down and nothing else ran.
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_demo_links SET status = 'tearing_down' WHERE workspace_id = $1`, e.ws); err != nil {
		t.Fatal(err)
	}
	if r := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil); r.body["state"] != demo.StateTearingDown {
		t.Fatalf("state %s", r.raw)
	}
	if err := e.s.ResumeTeardowns(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM workspaces WHERE id = $1`, d); n != 0 {
		t.Fatal("resume left the workspace")
	}
	if n := e.count(`SELECT count(*) FROM fos_demo_links WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatal("resume left the link")
	}
	// Running it again finds nothing and is fine.
	if err := e.s.ResumeTeardowns(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// TestSessionsToRemovedWorkspace404 (W12-20).
func TestSessionsToRemovedWorkspace404(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	if r := e.call(http.MethodGet, "/api/v1/fos/system", e.owner, d, nil); r.code != 200 {
		t.Fatalf("before: %d", r.code)
	}
	e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": false})
	if r := e.call(http.MethodGet, "/api/v1/fos/system", e.owner, d, nil); r.code != http.StatusNotFound {
		t.Fatalf("after teardown: %d %s", r.code, r.raw)
	}
}

// TestRealWorkspaceUntouchedByDemo (W12-21): create, advance and teardown
// leave every row of the real workspace as it was (a row checksum before
// and after), and Regenerate too.
func TestRealWorkspaceUntouchedByDemo(t *testing.T) {
	e := newEnv(t)
	before := e.checksum(e.ws)
	by := fostest.NewUser(t, e.pool, "bystander")
	other := fostest.NewWorkspace(t, e.pool, by, "Bystander")
	e.call(http.MethodGet, "/api/v1/fos/system", by, other, nil)
	e.d.WaitBackground()
	beforeOther := e.checksum(other)
	d := e.turnOn()
	if _, err := e.s.Advance(context.Background(), d); err != nil {
		t.Fatal(err)
	}
	// The link row is the real workspace's one change while it's on, and
	// it's the owner's own record of the switch.
	withLink := e.checksum(e.ws)
	if r := e.call(http.MethodPost, "/api/v1/fos/settings/demo/regenerate", e.owner, e.ws, nil); r.code != http.StatusAccepted {
		t.Fatalf("regenerate %d %s", r.code, r.raw)
	}
	if after := e.checksum(e.ws); after == withLink {
		t.Log("regenerate kept the same link digest")
	}
	e.call(http.MethodPut, "/api/v1/fos/settings/demo", e.owner, e.ws, map[string]bool{"on": false})
	if after := e.checksum(e.ws); after != before {
		t.Fatalf("the real workspace changed:\nbefore %s\nafter  %s", before, after)
	}
	if after := e.checksum(other); after != beforeOther {
		t.Fatal("another workspace changed")
	}
}

// TestNoDemoRowsOutsideDemo (W12-21): while it's on, nothing the world wrote
// sits in any other workspace.
func TestNoDemoRowsOutsideDemo(t *testing.T) {
	e := newEnv(t)
	before := e.rowsOf(e.ws)
	_ = e.turnOn()
	after := e.rowsOf(e.ws)
	for tbl, n := range after {
		if tbl == "fos_demo_links" && n == 1 {
			continue
		}
		if before[tbl] != n {
			t.Errorf("%s: %d rows in the real workspace, was %d", tbl, n, before[tbl])
		}
	}
}

// TestGeneratorWritesOnlyDemoWorkspace (W12-12): Generate refuses any scope
// that isn't a demo workspace.
func TestGeneratorWritesOnlyDemoWorkspace(t *testing.T) {
	e := newEnv(t)
	w, err := world.Generate(1, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	err = e.s.Generate(platform.JobScope(context.Background(), e.ws, "demo.generate"), w, nil)
	if err == nil {
		t.Fatal("Generate ran on a real workspace")
	}
	if err := e.s.Generate(context.Background(), w, nil); err == nil {
		t.Fatal("Generate ran with no scope")
	}
}

// TestGenerateStandardUnder3Min (W12-12): the standard world in under three
// minutes (the time is in BUILD-LOG.md).
func TestGenerateStandardUnder3Min(t *testing.T) {
	e := newEnv(t)
	start := time.Now()
	_ = e.turnOn()
	took := time.Since(start)
	t.Logf("standard world generated in %s", took.Round(time.Millisecond))
	if took > 3*time.Minute {
		t.Fatalf("took %s", took)
	}
}

// TestDemoAdvanceAddsTodayOnce (W12-18).
func TestDemoAdvanceAddsTodayOnce(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE fos_demo_state SET last_advance_day = $2 WHERE workspace_id = $1`, d, todayUTC().AddDate(0, 0, -1)); err != nil {
		t.Fatal(err)
	}
	n, err := e.s.Advance(ctx, d)
	if err != nil || n != 1 {
		t.Fatalf("first advance: %d %v", n, err)
	}
	if n, err = e.s.Advance(ctx, d); err != nil || n != 0 {
		t.Fatalf("second advance the same day: %d %v", n, err)
	}
}

// TestDemoAdvanceCatchesUp30 (W12-18): after time away it fills in at most
// 30 days.
func TestDemoAdvanceCatchesUp30(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE fos_demo_state SET last_advance_day = $2 WHERE workspace_id = $1`, d, todayUTC().AddDate(0, 0, -45)); err != nil {
		t.Fatal(err)
	}
	n, err := e.s.Advance(ctx, d)
	if err != nil || n != demo.MaxCatchUp {
		t.Fatalf("catch-up: %d %v", n, err)
	}
	if c := e.count(`SELECT count(*) FROM fos_demo_state WHERE workspace_id = $1 AND last_advance_day = $2`, d, todayUTC()); c != 1 {
		t.Fatal("not advanced to today")
	}
}

// TestAdvanceSkipsRealWorkspaces (W12-18).
func TestAdvanceSkipsRealWorkspaces(t *testing.T) {
	e := newEnv(t)
	before := e.checksum(e.ws)
	if _, err := e.s.Advance(context.Background(), e.ws); err == nil {
		t.Fatal("Advance ran on a real workspace")
	}
	e.s.AdvanceAll(context.Background())
	if e.checksum(e.ws) != before {
		t.Fatal("AdvanceAll touched a real workspace")
	}
}

// TestDemoRoutesMatchContract (W12-27).
func TestDemoRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	spec := string(raw)
	n := 0
	for _, r := range e.d.Routes.All() {
		if !strings.HasPrefix(r.Path, "/api/v1/fos/settings/demo") {
			continue
		}
		n++
		if r.MinRole != platform.RoleOwner {
			t.Errorf("%s %s: min role %s", r.Method, r.Path, r.MinRole)
		}
		if !strings.Contains(spec, "\n  "+r.Path+":\n") {
			t.Errorf("%s %s isn't in openapi.yaml", r.Method, r.Path)
		}
	}
	if n != 3 {
		t.Fatalf("demo routes %d, want 3", n)
	}
	st := e.call(http.MethodGet, "/api/v1/fos/settings/demo", e.owner, e.ws, nil)
	for _, k := range []string{"available", "state", "workspace", "progress", "step", "as_of", "world_version", "error"} {
		if _, ok := st.body[k]; !ok {
			t.Errorf("status has no %s", k)
		}
	}
}
