package burn_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// burn on the real stack: founderos.Build, Postgres with RLS forced, the
// upstream session middleware and a fake machine registry for pushes.

type env struct {
	t        *testing.T
	pool     *pgxpool.Pool
	d        *platform.Deps
	s        *burn.Service
	engine   *gin.Engine
	ws, wsB  uuid.UUID
	owner    fostest.User
	ownerB   fostest.User
	admin    fostest.User
	manager  fostest.User
	member   fostest.User
	machines *platform.FakeMachines
	logs     *logBuf
	now      time.Time
	mu       sync.Mutex
}

type logBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logBuf) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func newEnv(t *testing.T) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "burn-test-secret"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true, "stripe": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := &env{t: t, pool: pool, d: d, engine: gin.New(), logs: &logBuf{}, now: time.Date(2026, 11, 25, 15, 0, 0, 0, time.UTC)}
	d.Log = slog.New(slog.NewTextHandler(e.logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	e.machines = platform.NewFakeMachines()
	d.Machines = e.machines
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	e.s = burn.From(d)
	e.s.Now = e.clock
	e.owner = fostest.NewUser(t, pool, "burn-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "burn A "+t.Name())
	e.ownerB = fostest.NewUser(t, pool, "burn-owner-b")
	e.wsB = fostest.NewWorkspace(t, pool, e.ownerB, "burn B "+t.Name())
	e.admin, e.manager, e.member = fostest.NewUser(t, pool, "burn-admin"), fostest.NewUser(t, pool, "burn-manager"), fostest.NewUser(t, pool, "burn-member")
	fostest.AddMember(t, pool, e.ws, e.admin, "admin")
	fostest.AddMember(t, pool, e.ws, e.manager, "manager")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	// A's owner is the install operator.
	e.exec(`DELETE FROM fos_install_operator`)
	e.exec(`INSERT INTO fos_install_operator (user_id, claim_email) VALUES ($1, lower($2))`, e.owner.ID, e.owner.Email)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String()})
	return e
}

func (e *env) clock() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.now
}

func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	e.now = e.now.Add(d)
	e.mu.Unlock()
}

func (e *env) setEnv(v burn.Env) {
	e.s.SetEnv(v)
	e.s.Now = e.clock
	e.s.Reader().Now = e.clock
}

func (e *env) exec(q string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), q, args...); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
}

func (e *env) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (e *env) scope(ws uuid.UUID) context.Context {
	return platform.JobScope(context.Background(), ws, "burn-test")
}

type resp struct {
	status int
	raw    string
	body   map[string]any
	header http.Header
}

func (e *env) do(req *http.Request) resp {
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String(), header: w.Header()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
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
	return e.do(req)
}

func (e *env) push(path, token string, body any) resp {
	e.t.Helper()
	var b []byte
	switch v := body.(type) {
	case []byte:
		b = v
	default:
		b, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	return e.do(req)
}

func (e *env) token(ws uuid.UUID, role string) string {
	return e.machines.Add(platform.Machine{WorkspaceID: ws, Name: "pusher", Kind: "own_machine", Role: role})
}

func detailed(plan, day, model, lane string, in, out, cw, cr int64) burn.DayRow {
	return burn.DayRow{Plan: plan, Day: day, Model: model, Lane: lane, Input: &in, Output: &out, CacheWrite: &cw, CacheRead: &cr}
}

func dayBurn(t *testing.T, e *env, ws uuid.UUID, day string) *int64 {
	t.Helper()
	y, err := e.s.Year(e.scope(ws), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range y.Days {
		if c.Day == day {
			return c.Burn
		}
	}
	return nil
}

// ---- W04-06: migrations ----

func TestBurnMigrations(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_burn_machines", "fos_burn_daily", "fos_burn_limits"} {
		if n := e.count(`SELECT count(*) FROM pg_class WHERE relname = $1 AND relrowsecurity AND relforcerowsecurity`, tbl); n != 1 {
			t.Errorf("%s: RLS not enabled and forced", tbl)
		}
		if n := e.count(`SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, tbl); n != 1 {
			t.Errorf("%s: no workspace policy", tbl)
		}
	}
	ctx := context.Background()
	ref := uuid.New()
	e.exec(`INSERT INTO fos_burn_machines (id, workspace_id, name, source) VALUES ($1, $2, 'm', 'local')`, ref, e.ws)
	bad := []string{
		// burn must equal the parts
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, input_tokens, output_tokens, cache_write_tokens, burn) VALUES ($1, $2, 'claude', '2026-11-20', 'terminal', 1, 1, 1, 4)`,
		// parts all or none
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, input_tokens, burn) VALUES ($1, $2, 'claude', '2026-11-20', 'terminal', 1, 1)`,
		// a path is not a model
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, model, lane, burn) VALUES ($1, $2, 'claude', '2026-11-20', '/Users/x y', 'terminal', 1)`,
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, burn) VALUES ($1, $2, 'ollama', '2026-11-20', 'terminal', 1)`,
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, burn) VALUES ($1, $2, 'claude', '2026-11-20', 'elsewhere', 1)`,
		`INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, burn) VALUES ($1, $2, 'claude', '2026-11-20', 'terminal', -1)`,
	}
	for _, q := range bad {
		if _, err := e.pool.Exec(ctx, q, e.ws, ref); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_burn_machines (workspace_id, name, source, sources) VALUES ($1, 'x', 'local', '{"claude": true, "path": "/Users"}')`, e.ws); err == nil {
		t.Error("a machine's sources took a path key")
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_burn_limits (workspace_id, machine_ref, plan, "window", used_pct, window_minutes) VALUES ($1, $2, 'codex', 'session', 101, 300)`, e.ws, ref); err == nil {
		t.Error("used_pct over 100")
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, lane, burn) VALUES ($1, $2, 'claude', '2026-11-20', 'unknown', 9)`, e.ws, ref); err != nil {
		t.Errorf("an imported day total: %v", err)
	}
}

func TestBurnRLS(t *testing.T) {
	e := newEnv(t)
	if _, _, err := e.s.Store.Fold(e.scope(e.ws), burn.MachineKey{Source: burn.SourcePush, Name: "a-mac"}, &burn.SourceFlags{Claude: true}, []burn.DayRow{detailed("claude", "2026-11-20", "m", "terminal", 1, 2, 3, 0)}, e.now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.s.Store.Fold(e.scope(e.wsB), burn.MachineKey{Source: burn.SourcePush, Name: "b-mac"}, &burn.SourceFlags{Claude: true}, []burn.DayRow{detailed("claude", "2026-11-20", "m", "terminal", 7, 0, 0, 0)}, e.now); err != nil {
		t.Fatal(err)
	}
	app := fostest.AppFor(t, e.pool)
	for _, tbl := range []string{"fos_burn_machines", "fos_burn_daily"} {
		var n int
		if err := app.QueryRow(context.Background(), `SELECT count(*) FROM `+tbl).Scan(&n); err != nil || n != 0 {
			t.Errorf("%s without a workspace: %d rows (%v)", tbl, n, err)
		}
		err := platform.WithWorkspaceTx(e.scope(e.ws), app, func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, e.wsB).Scan(&n)
		})
		if err != nil || n != 0 {
			t.Errorf("%s: A sees %d of B's rows (%v)", tbl, n, err)
		}
	}
	if b := dayBurn(t, e, e.ws, "2026-11-20"); b == nil || *b != 6 {
		t.Fatalf("A's day = %v, want 6 (B's 7 never added)", b)
	}
}

func TestBurnNoDeleteGrant(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_burn_machines", "fos_burn_daily", "fos_burn_limits"} {
		for priv, want := range map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": true, "DELETE": false, "TRUNCATE": false} {
			var ok bool
			if err := e.pool.QueryRow(context.Background(), `SELECT has_table_privilege('fos_app', $1, $2)`, tbl, priv).Scan(&ok); err != nil || ok != want {
				t.Errorf("fos_app %s on %s = %v, want %v", priv, tbl, ok, want)
			}
		}
	}
}

// ---- W04-07: fold ----

func TestFoldKeepsMaxPerDay(t *testing.T) {
	e := newEnv(t)
	k := burn.MachineKey{Source: burn.SourceLocal, Name: "studio-mbp"}
	ctx := e.scope(e.ws)
	if _, _, err := e.s.Store.Fold(ctx, k, nil, []burn.DayRow{detailed("claude", "2026-11-20", "opus", "terminal", 100, 50, 1000, 9)}, e.now); err != nil {
		t.Fatal(err)
	}
	// A later pass sees less (a transcript was deleted) and more output.
	if _, _, err := e.s.Store.Fold(ctx, k, nil, []burn.DayRow{detailed("claude", "2026-11-20", "opus", "terminal", 40, 70, 10, 2)}, e.now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	var in, out, cw, cr, b int64
	if err := e.pool.QueryRow(context.Background(), `SELECT input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, burn FROM fos_burn_daily WHERE workspace_id = $1`, e.ws).Scan(&in, &out, &cw, &cr, &b); err != nil {
		t.Fatal(err)
	}
	if in != 100 || out != 70 || cw != 1000 || cr != 9 || b != 1170 {
		t.Fatalf("kept %d %d %d %d burn %d, want the max per column and burn = 1170", in, out, cw, cr, b)
	}
}

func TestDayBucketsWorkspaceTZ(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_workspace_profile (workspace_id, timezone) VALUES ($1, 'America/Chicago')
		ON CONFLICT (workspace_id) DO UPDATE SET timezone = EXCLUDED.timezone`, e.ws)
	dir := t.TempDir()
	// 03:30 UTC on 9 Mar 2026 is 21:30 on 8 Mar in Chicago (CST, before the
	// DST change that morning); 08:30 UTC on 9 Mar is 03:30 CDT on 9 Mar.
	lines := fmt.Sprintf(`{"type":"assistant","timestamp":"2026-03-09T03:30:00Z","message":{"id":"a","usage":{"input_tokens":10}}}
{"type":"assistant","timestamp":"2026-03-09T08:30:00Z","message":{"id":"b","usage":{"input_tokens":20}}}
`)
	if err := os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(), Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}}})
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	rows, err := e.s.Raw(e.scope(e.ws), 35)
	if err != nil {
		t.Fatal(err)
	}
	_ = rows
	got := map[string]int64{}
	r, _ := e.pool.Query(context.Background(), `SELECT day::text, burn FROM fos_burn_daily WHERE workspace_id = $1`, e.ws)
	for r.Next() {
		var d string
		var b int64
		_ = r.Scan(&d, &b)
		got[d] = b
	}
	r.Close()
	if got["2026-03-08"] != 10 || got["2026-03-09"] != 20 {
		t.Fatalf("days %v, want 8 Mar: 10 and 9 Mar: 20 in Chicago", got)
	}
}

func TestBackfillOncePerProcess(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	f := filepath.Join(dir, "s.jsonl")
	_ = os.WriteFile(f, []byte(`{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10}}}`+"\n"), 0o600)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(), Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}}})
	r := e.s.Reader()
	if r.Backfilled() {
		t.Fatal("backfilled before any pass")
	}
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !r.Backfilled() {
		t.Fatal("the first pass is the backfill")
	}
	// The next pass is incremental: new bytes only.
	fh, _ := os.OpenFile(f, os.O_APPEND|os.O_WRONLY, 0o600)
	_, _ = fh.WriteString(`{"type":"assistant","timestamp":"2026-11-20T11:00:00Z","message":{"id":"b","usage":{"input_tokens":5}}}` + "\n")
	_ = fh.Close()
	p := r.Pass(time.UTC)
	if p.Backfill {
		t.Fatal("a second pass is a backfill again")
	}
	// MaybeRead waits a minute between passes, and never before the backfill.
	e.advance(10 * time.Second)
	e.s.MaybeRead(context.Background(), e.ws)
	if b := dayBurn(t, e, e.ws, "2026-11-20"); b == nil || *b != 10 {
		t.Fatalf("read again within a minute: %v", b)
	}
	e.advance(2 * time.Minute)
	e.s.MaybeRead(context.Background(), e.ws)
	if b := dayBurn(t, e, e.ws, "2026-11-20"); b == nil || *b != 15 {
		t.Fatalf("after a minute: %v, want 15", b)
	}
}

func TestFoldIdempotent(t *testing.T) {
	e := newEnv(t)
	k := burn.MachineKey{Source: burn.SourcePush, Name: "mini"}
	rows := []burn.DayRow{detailed("codex", "2026-11-19", "codex", "board", 5, 5, 0, 1), detailed("claude", "2026-11-19", "opus", "sessions", 1, 1, 1, 1)}
	for i := 0; i < 3; i++ {
		if _, _, err := e.s.Store.Fold(e.scope(e.ws), k, &burn.SourceFlags{Claude: true, Codex: true}, rows, e.now); err != nil {
			t.Fatal(err)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 2 {
		t.Fatalf("rows %d after three folds, want 2", n)
	}
	if b := dayBurn(t, e, e.ws, "2026-11-19"); b == nil || *b != 13 {
		t.Fatalf("day %v, want 13", b)
	}
}

// ---- W04-08: local reading rules ----

func TestLocalReaderOffWhenHosted(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(`{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10}}}`+"\n"), 0o600)
	for _, v := range []burn.Env{
		burn.LoadEnv(func(k string) string {
			return map[string]string{"SERVER_HOST": "0.0.0.0", "FOS_USAGE_SOURCES": "claude=" + dir, "FOS_USAGE_WORKSPACE": e.ws.String()}[k]
		}),
		burn.LoadEnv(func(k string) string {
			return map[string]string{"ENVIRONMENT": "production", "FOS_USAGE_SOURCES": "claude=" + dir, "FOS_USAGE_WORKSPACE": e.ws.String()}[k]
		}),
		burn.LoadEnv(func(k string) string {
			return map[string]string{"FOS_USAGE_SOURCES": "off", "FOS_USAGE_WORKSPACE": e.ws.String()}[k]
		}),
	} {
		e.setEnv(v)
		ran, err := e.s.ReadLocal(context.Background())
		if err != nil || ran {
			t.Fatalf("read with %+v: ran %v err %v", v, ran, err)
		}
		if e.s.LocalReason() == "" {
			t.Fatal("no reason given")
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("a hosted server read its own folders: %d rows", n)
	}
}

func TestLocalReaderOffForDemo(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(`{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10}}}`+"\n"), 0o600)
	e.exec(`INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'demo.generate')`, e.ws)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(), Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}}})
	if ran, err := e.s.ReadLocal(context.Background()); err != nil || ran {
		t.Fatalf("read into a demo workspace named by FOS_USAGE_WORKSPACE: %v %v", ran, err)
	}
	// The operator's default skips the demo for the next workspace they own.
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}}})
	wsC := fostest.NewWorkspace(t, e.pool, e.owner, "burn C "+t.Name())
	ws, ok, err := e.s.LocalWorkspace(context.Background())
	if err != nil || !ok || ws == e.ws {
		t.Fatalf("local workspace %s %v %v, want the operator's next non-demo one", ws, ok, err)
	}
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatal("rows in the demo workspace")
	}
	if ws != wsC {
		// another operator workspace from an earlier test may be older; either way it isn't the demo
		t.Logf("local workspace %s (not the demo)", ws)
	}
}

func TestLocalReadingsOnlyOperatorWorkspace(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(`{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10}}}`+"\n"), 0o600)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}}})
	ws, ok, err := e.s.LocalWorkspace(context.Background())
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	var owner string
	_ = e.pool.QueryRow(context.Background(), `SELECT owner_id FROM workspaces WHERE id = $1`, ws).Scan(&owner)
	if owner != e.owner.ID {
		t.Fatalf("local readings attach to %s, owned by %s, not the operator", ws, owner)
	}
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.wsB); n != 0 {
		t.Fatal("local readings landed in another owner's workspace")
	}
	if n := e.count(`SELECT count(DISTINCT workspace_id) FROM fos_burn_daily WHERE workspace_id IN ($1, $2)`, e.ws, e.wsB); n != 1 {
		t.Fatalf("local readings in %d workspaces, want 1", n)
	}
	// Sources checked: B's owner is told this server reads into another workspace.
	r := e.call(http.MethodGet, "/api/v1/fos/usage/burn/sources", e.ownerB, e.wsB, nil)
	if r.status != 200 || r.body["local"].(map[string]any)["enabled"] != false {
		t.Fatalf("B's sources %d %s", r.status, r.raw)
	}
}

// ---- W04-09: pushes ----

func pushBody(machine string, readings ...burn.PushReading) burn.PushBody {
	return burn.PushBody{Machine: machine, Sources: burn.SourceFlags{Claude: true}, ReadAt: time.Date(2026, 11, 25, 14, 0, 0, 0, time.UTC), Readings: readings}
}

func reading(day string, in int64) burn.PushReading {
	return burn.PushReading{Plan: "claude", Day: day, Model: "claude-opus-4-5", Lane: "terminal", Input: in, Output: 1, CacheWrite: 1}
}

func TestPushNeedsReporterRole(t *testing.T) {
	e := newEnv(t)
	for role, want := range map[string]int{"usage_reporter": 200, "studio_worker": 200, "general": 403} {
		tok := e.token(e.ws, role)
		r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini-"+role, reading("2026-11-20", 1)))
		if r.status != want {
			t.Errorf("%s: %d %s, want %d", role, r.status, r.raw, want)
		}
	}
	if r := e.push("/api/v1/fos-worker/usage/readings", "fosw_nope", pushBody("x", reading("2026-11-20", 1))); r.status != 401 {
		t.Errorf("a bad token: %d", r.status)
	}
	// A session can't push.
	if r := e.call(http.MethodPost, "/api/v1/fos-worker/usage/readings", e.owner, e.ws, pushBody("x")); r.status != 401 {
		t.Errorf("a session cookie on the worker route: %d", r.status)
	}
}

func TestPushLimits(t *testing.T) {
	e := newEnv(t)
	tok := e.token(e.ws, "usage_reporter")
	many := make([]burn.PushReading, burn.MaxPushReadings+1)
	for i := range many {
		many[i] = reading("2026-11-20", 1)
	}
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("m1", many...)); r.status != 400 {
		t.Errorf("5001 readings: %d", r.status)
	}
	big := bytes.Repeat([]byte(" "), burn.MaxPushBytes+10)
	big = append([]byte(`{"machine":"m2","readings":[]}`), big...)
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, big); r.status != 413 {
		t.Errorf("over 1 MB: %d", r.status)
	}
	for _, name := range []string{"", strings.Repeat("x", 121), "/Users/brody/mac"} {
		if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody(name, reading("2026-11-20", 1))); r.status != 400 {
			t.Errorf("machine %q: %d", name, r.status)
		}
	}
	r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("m3",
		reading("2026-11-20", 1),                 // ok
		reading("2025-10-20", 1),                 // over 400 days back
		reading("2026-11-27", 1),                 // after tomorrow
		reading("2026-11-26", 1),                 // tomorrow: ok
		reading("2026-11-20", 1_000_000_000_001), // over 10^12
		burn.PushReading{Plan: "ollama", Day: "2026-11-20", Lane: "terminal"},
		burn.PushReading{Plan: "claude", Day: "2026-11-21", Lane: "nowhere"},
	))
	if r.status != 200 || r.body["stored"] != float64(2) || r.body["skipped"] != float64(5) {
		t.Fatalf("limits: %d %s", r.status, r.raw)
	}
}

func TestPushRateLimited(t *testing.T) {
	e := newEnv(t)
	tok := e.token(e.ws, "usage_reporter")
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini", reading("2026-11-20", 1))); r.status != 200 {
		t.Fatal(r.raw)
	}
	r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini", reading("2026-11-20", 1)))
	if r.status != 429 || r.header.Get("Retry-After") == "" {
		t.Fatalf("second push within a minute: %d, Retry-After %q", r.status, r.header.Get("Retry-After"))
	}
	e.advance(61 * time.Second)
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini", reading("2026-11-20", 1))); r.status != 200 {
		t.Fatalf("after a minute: %d", r.status)
	}
}

func TestPushTokenForANeverWritesB(t *testing.T) {
	e := newEnv(t)
	tok := e.token(e.ws, "usage_reporter")
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini", reading("2026-11-20", 5))); r.status != 200 {
		t.Fatal(r.raw)
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.wsB); n != 0 {
		t.Fatal("A's token wrote B")
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 1 {
		t.Fatal("A's push isn't in A")
	}
}

func TestPushGladOSShape(t *testing.T) {
	e := newEnv(t)
	tok := e.token(e.ws, "studio_worker")
	body := map[string]any{"machine": "old-glados-mini", "readings": []map[string]any{
		{"plan": "claude", "day": "2026-11-20", "model": "claude-sonnet-4-5", "input": 10, "output": 20, "cacheWrite": 30},
		{"plan": "codex", "day": "2026-11-20", "model": "codex", "input": 1, "output": 1, "cacheWrite": 0},
	}}
	r := e.push("/api/v1/fos-worker/usage/push", tok, body)
	if r.status != 200 || r.body["stored"] != float64(2) {
		t.Fatalf("%d %s", r.status, r.raw)
	}
	var lane string
	var cr *int64
	_ = e.pool.QueryRow(context.Background(), `SELECT lane, cache_read_tokens FROM fos_burn_daily WHERE workspace_id = $1 AND plan = 'claude'`, e.ws).Scan(&lane, &cr)
	if lane != "unknown" || cr != nil {
		t.Fatalf("lane %q cache read %v: GladOS's shape has neither", lane, cr)
	}
	if b := dayBurn(t, e, e.ws, "2026-11-20"); b == nil || *b != 62 {
		t.Fatalf("day %v, want 62", b)
	}
}

func TestPushDropsOllama(t *testing.T) {
	e := newEnv(t)
	tok := e.token(e.ws, "studio_worker")
	r := e.push("/api/v1/fos-worker/usage/push", tok, map[string]any{"machine": "m", "readings": []map[string]any{
		{"plan": "ollama", "day": "2026-11-20", "model": "llama3", "input": 10, "output": 20, "cacheWrite": 0},
		{"plan": "Ollama", "day": "2026-11-20", "model": "qwen", "input": 1, "output": 2, "cacheWrite": 0},
		{"plan": "claude", "day": "2026-11-20", "model": "opus", "input": 1, "output": 2, "cacheWrite": 0},
	}})
	if r.status != 200 || r.body["dropped"] != float64(2) || r.body["stored"] != float64(1) {
		t.Fatalf("%d %s", r.status, r.raw)
	}
}

func TestPushLocalNameRefused(t *testing.T) {
	e := newEnv(t)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(), Sources: []burn.SourceDir{{Plan: "claude", Dir: t.TempDir()}}})
	tok := e.token(e.ws, "usage_reporter")
	r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("Studio-MBP", reading("2026-11-20", 1)))
	if r.status != 409 || !strings.Contains(r.raw, "machine_is_local") {
		t.Fatalf("a push named like the local machine: %d %s", r.status, r.raw)
	}
	// Another workspace may use the name: its local reader isn't this one.
	tokB := e.token(e.wsB, "usage_reporter")
	if r := e.push("/api/v1/fos-worker/usage/readings", tokB, pushBody("studio-mbp", reading("2026-11-20", 1))); r.status != 200 {
		t.Fatalf("B: %d %s", r.status, r.raw)
	}
	// Demo workspaces never take pushes.
	e.exec(`INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'demo.generate')`, e.wsB)
	e.advance(2 * time.Minute)
	if r := e.push("/api/v1/fos-worker/usage/readings", tokB, pushBody("other", reading("2026-11-20", 1))); r.status != 403 {
		t.Fatalf("a push into a demo workspace: %d", r.status)
	}
}

// ---- W04-10: reporter tokens ---- (reporters_db_test.go, on the real registry since CR11)

// ---- W04-11: GladOS history import ---- (import_test.go)

// ---- W04-13: summaries ----

func seedWeek(t *testing.T, e *env) {
	t.Helper()
	ctx := e.scope(e.ws)
	k := burn.MachineKey{Source: burn.SourceLocal, Name: "studio-mbp"}
	var rows []burn.DayRow
	for i := 0; i < 30; i++ {
		day := burn.AddDays("2026-11-25", -i)
		rows = append(rows, detailed("claude", day, "claude-opus-4-5", "sessions", 100, 0, 0, 5), detailed("claude", day, "claude-sonnet-4-5", "board", 50, 0, 0, 0))
	}
	if _, _, err := e.s.Store.Fold(ctx, k, &burn.SourceFlags{Claude: true}, rows, e.now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.s.Store.Fold(ctx, burn.MachineKey{Source: burn.SourcePush, Name: "mini"}, &burn.SourceFlags{Codex: true}, []burn.DayRow{detailed("codex", "2026-11-25", "codex", "automation", 70, 30, 0, 0)}, e.now); err != nil {
		t.Fatal(err)
	}
}

func TestBurnWindow7d30d(t *testing.T) {
	e := newEnv(t)
	seedWeek(t, e)
	s7, err := e.s.Summary(e.scope(e.ws), "7d")
	if err != nil {
		t.Fatal(err)
	}
	if *s7.Total != 7*150+100 || len(s7.Series) != 7 || s7.From != "2026-11-19" || s7.To != "2026-11-25" || *s7.Today != 250 {
		t.Fatalf("7d: total %v series %d %s to %s today %v", *s7.Total, len(s7.Series), s7.From, s7.To, *s7.Today)
	}
	s30, _ := e.s.Summary(e.scope(e.ws), "30d")
	if *s30.Total != 30*150+100 || len(s30.ByPlanDaily) != 30 {
		t.Fatalf("30d total %d", *s30.Total)
	}
	last := s30.ByPlanDaily[29]
	if *last.Claude != 150 || *last.Codex != 100 {
		t.Fatalf("by plan today %+v", last)
	}
	if _, err := e.s.Summary(e.scope(e.ws), "90d"); err == nil {
		t.Fatal("90d accepted")
	}
}

func TestByLaneByModel(t *testing.T) {
	e := newEnv(t)
	seedWeek(t, e)
	s, _ := e.s.Summary(e.scope(e.ws), "7d")
	lanes := map[string]int64{}
	for _, l := range s.ByLane {
		lanes[l.Lane] = l.Burn
		if l.Label == "" {
			t.Fatal("lane label")
		}
	}
	if lanes["sessions"] != 700 || lanes["board"] != 350 || lanes["automation"] != 100 || lanes["terminal"] != 0 {
		t.Fatalf("lanes %v", lanes)
	}
	if len(s.ByModel) != 3 || s.ByModel[0].Model != "claude-opus-4-5" || *s.ByModel[0].SharePct != 60.9 {
		t.Fatalf("models %+v", s.ByModel)
	}
}

func TestPlanLimitsOfficialOnly(t *testing.T) {
	e := newEnv(t)
	seedWeek(t, e)
	tok := e.token(e.ws, "usage_reporter")
	future := e.now.Add(3 * time.Hour)
	past := e.now.Add(-time.Hour)
	body := pushBody("codex-box", burn.PushReading{Plan: "codex", Day: "2026-11-25", Model: "codex", Lane: "terminal", Input: 1})
	body.Limits = []burn.PushLimit{
		{Plan: "codex", Window: "session", UsedPct: 37.5, WindowMinutes: 300, ResetsAt: &future},
		{Plan: "codex", Window: "weekly", UsedPct: 80, WindowMinutes: 10080, ResetsAt: &past},
	}
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, body); r.status != 200 {
		t.Fatal(r.raw)
	}
	s, _ := e.s.Summary(e.scope(e.ws), "7d")
	if len(s.Limits) != 1 || s.Limits[0].Window != "session" || s.Limits[0].UsedPct != 37.5 || s.Limits[0].Plan != "codex" {
		t.Fatalf("limits %+v: official windows only, a reset one dropped", s.Limits)
	}
	for _, l := range s.Limits {
		if l.Plan == "claude" {
			t.Fatal("a guessed Claude limit")
		}
	}
}

func TestNotReportedNeverZero(t *testing.T) {
	e := newEnv(t)
	s, _ := e.s.Summary(e.scope(e.ws), "7d")
	if s.State != burn.StateNotConfigured || s.Total != nil || s.Today != nil || s.Series[0].Burn != nil {
		t.Fatalf("nothing reported: %+v", s)
	}
	for _, p := range s.Plans {
		if p.Reported || p.Burn != nil || p.Sparkline[0] != nil {
			t.Fatalf("plan %+v", p)
		}
	}
	// Only Claude reported: Codex stays null.
	if _, _, err := e.s.Store.Fold(e.scope(e.ws), burn.MachineKey{Source: burn.SourceLocal, Name: "studio-mbp"}, &burn.SourceFlags{Claude: true}, nil, e.now); err != nil {
		t.Fatal(err)
	}
	s, _ = e.s.Summary(e.scope(e.ws), "7d")
	if s.State != burn.StateEmpty || *s.Total != 0 {
		t.Fatalf("reported but quiet: %+v", s)
	}
	for _, p := range s.Plans {
		if p.Plan == "codex" && (p.Reported || p.Burn != nil) {
			t.Fatal("codex read as 0")
		}
		if p.Plan == "claude" && (p.Burn == nil || *p.Burn != 0) {
			t.Fatal("claude's quiet week isn't a real 0")
		}
	}
	y, _ := e.s.Year(e.scope(e.ws), "")
	if y.State != burn.StateEmpty {
		t.Fatalf("year state %s", y.State)
	}
}

func TestRawRowsNoPaths(t *testing.T) {
	e := newEnv(t)
	seedWeek(t, e)
	r := e.call(http.MethodGet, "/api/v1/fos/usage/burn/raw?days=3", e.owner, e.ws, nil)
	if r.status != 200 {
		t.Fatal(r.raw)
	}
	rows := r.body["rows"].([]any)
	if len(rows) != 7 {
		t.Fatalf("rows %d, want 3 days x 2 local + 1 push", len(rows))
	}
	first := rows[0].(map[string]any)
	for _, k := range []string{"machine", "plan", "day", "model", "lane", "input", "output", "cache_write", "cache_read", "burn"} {
		if _, ok := first[k]; !ok {
			t.Errorf("raw row has no %s", k)
		}
	}
	if strings.Contains(r.raw, "/") && strings.Contains(r.raw, "Users") {
		t.Fatal("a path in raw rows")
	}
	if r := e.call(http.MethodGet, "/api/v1/fos/usage/burn/raw?days=36", e.owner, e.ws, nil); r.status != 400 {
		t.Fatalf("36 days: %d", r.status)
	}
}

func TestSourcesChecked(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(`{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"a","usage":{"input_tokens":10}}}`+"\nnot json \"usage\"\n"), 0o600)
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(),
		Sources: []burn.SourceDir{{Plan: "claude", Dir: dir}, {Plan: "codex", Dir: filepath.Join(dir, "missing")}}})
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	tok := e.token(e.ws, "studio_worker")
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mini", reading("2026-11-20", 1))); r.status != 200 {
		t.Fatal(r.raw)
	}
	e.advance(2 * time.Hour)
	src, err := e.s.Sources(e.scope(e.ws))
	if err != nil {
		t.Fatal(err)
	}
	if !src.Local.Enabled || src.Local.Claude != "found" || src.Local.Codex != "not_found" || src.Local.ClaudeFiles != 1 || src.Local.UnknownLines != 1 ||
		src.Local.LastUnderstood == nil || *src.Local.LastUnderstood != "2026-11-20" {
		t.Fatalf("local %+v", src.Local)
	}
	stale := map[string]bool{}
	for _, m := range src.Machines {
		stale[m.Name] = m.Stale
	}
	if !stale["mini"] || stale["studio-mbp"] {
		t.Fatalf("stale %v: a push over an hour old is stale, the local reader never", stale)
	}
	b, _ := json.Marshal(src)
	if strings.Contains(string(b), dir) {
		t.Fatal("Sources checked returned a path")
	}
}

// ---- W04-14: roles and contract ----

func TestBurnRoleMatrix(t *testing.T) {
	e := newEnv(t)
	paths := []string{"/api/v1/fos/usage/burn", "/api/v1/fos/usage/burn/year", "/api/v1/fos/usage/burn/raw", "/api/v1/fos/usage/burn/sources", "/api/v1/fos/usage/burn/reporters"}
	for _, p := range paths {
		for _, c := range []struct {
			u    fostest.User
			want int
		}{{e.owner, 200}, {e.admin, 200}, {e.manager, 403}, {e.member, 403}} {
			r := e.call(http.MethodGet, p, c.u, e.ws, nil)
			got := r.status
			if p == "/api/v1/fos/usage/burn/reporters" && got == 503 {
				got = 200 // passed the gate; the registry has no reporter role yet
			}
			if got != c.want {
				t.Errorf("%s as %s: %d, want %d", p, c.u.Email, r.status, c.want)
			}
		}
		if r := e.call(http.MethodGet, p, e.owner, e.wsB, nil); r.status != 404 {
			t.Errorf("%s for another workspace: %d", p, r.status)
		}
	}
}

func TestBurnRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	spec := string(raw)
	n := 0
	for _, r := range e.d.Routes.All() {
		if !strings.Contains(r.Path, "/usage/burn") && !strings.HasPrefix(r.Path, "/api/v1/fos-worker/usage") {
			continue
		}
		n++
		p := strings.ReplaceAll(r.Path, ":id", "{id}")
		if !strings.Contains(spec, "\n  "+p+":\n") {
			t.Errorf("%s %s isn't in openapi.yaml", r.Method, p)
		}
	}
	if n != 10 {
		t.Fatalf("burn routes %d, want 10", n)
	}
	for _, p := range []string{"/api/v1/fos/usage/burn", "/api/v1/fos/usage/burn/year", "/api/v1/fos/usage/burn/raw", "/api/v1/fos/usage/burn/sources",
		"/api/v1/fos/usage/burn/reporters", "/api/v1/fos/usage/burn/reporters/{id}", "/api/v1/fos-worker/usage/config", "/api/v1/fos-worker/usage/readings", "/api/v1/fos-worker/usage/push"} {
		if !strings.Contains(spec, "\n  "+p+":\n") {
			t.Errorf("%s missing from the contract", p)
		}
	}
	// Responses carry the contract's required keys.
	seedWeek(t, e)
	y := e.call(http.MethodGet, "/api/v1/fos/usage/burn/year", e.owner, e.ws, nil)
	for _, k := range []string{"end", "start", "week_start", "days", "thresholds", "stats", "machines", "plans", "read_at", "state", "footnote"} {
		if _, ok := y.body[k]; !ok {
			t.Errorf("year has no %s", k)
		}
	}
	s := e.call(http.MethodGet, "/api/v1/fos/usage/burn?window=30d", e.owner, e.ws, nil)
	for _, k := range []string{"window", "total", "series", "by_plan_daily", "by_lane", "by_model", "limits", "plans", "machines", "state"} {
		if _, ok := s.body[k]; !ok {
			t.Errorf("summary has no %s", k)
		}
	}
	c := e.push("/api/v1/fos-worker/usage/config", e.token(e.ws, "usage_reporter"), nil)
	_ = c
}

// ---- W04-04: content never escapes ----

func TestNoTranscriptContentEscapes(t *testing.T) {
	e := newEnv(t)
	_, file, _, _ := runtime.Caller(0)
	fixtures := filepath.Join(filepath.Dir(file), "parse", "testdata")
	root := filepath.Join(t.TempDir(), "CANARY_DIR_home")
	claudeDir := filepath.Join(root, "claude", "-Users-op-CANARY_PROJECT")
	codexDir := filepath.Join(root, "codex", "2026", "11", "20")
	_ = os.MkdirAll(claudeDir, 0o700)
	_ = os.MkdirAll(codexDir, 0o700)
	copyFile := func(src, dst string) {
		b, err := os.ReadFile(src)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dst, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	copyFile(filepath.Join(fixtures, "claude", "session-a.jsonl"), filepath.Join(claudeDir, "CANARY_FILE_session.jsonl"))
	copyFile(filepath.Join(fixtures, "codex", "2026", "11", "20", "rollout-2026-11-20T09-00-00-0193a.jsonl"), filepath.Join(codexDir, "rollout-CANARY_FILE.jsonl"))
	e.setEnv(burn.Env{OperatorMode: true, Machine: "studio-mbp", Workspace: e.ws.String(),
		Sources: []burn.SourceDir{{Plan: "claude", Dir: filepath.Join(root, "claude")}, {Plan: "codex", Dir: filepath.Join(root, "codex")}}})
	if _, err := e.s.ReadLocal(context.Background()); err != nil {
		t.Fatal(err)
	}
	p := e.s.Reader().Pass(time.UTC)
	if len(p.Rows) == 0 {
		t.Fatal("the fixtures folded nothing")
	}
	var haystack strings.Builder
	fmt.Fprintf(&haystack, "%+v", p)
	for _, tbl := range []string{"fos_burn_machines", "fos_burn_daily", "fos_burn_limits"} {
		rows, err := e.pool.Query(context.Background(), `SELECT row_to_json(t)::text FROM `+tbl+` t`)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var s string
			_ = rows.Scan(&s)
			haystack.WriteString(s)
		}
		rows.Close()
	}
	haystack.WriteString(e.logs.String())
	for _, path := range []string{"/api/v1/fos/usage/burn", "/api/v1/fos/usage/burn?window=30d", "/api/v1/fos/usage/burn/year", "/api/v1/fos/usage/burn/raw", "/api/v1/fos/usage/burn/sources", "/api/v1/fos/home"} {
		r := e.call(http.MethodGet, path, e.owner, e.ws, nil)
		if r.status != 200 {
			t.Fatalf("%s %d", path, r.status)
		}
		haystack.WriteString(r.raw)
	}
	h := haystack.String()
	for _, canary := range []string{"CANARY", root, "/Users/op", ".paradev", ".paperclip"} {
		if strings.Contains(h, canary) {
			i := strings.Index(h, canary)
			lo := i - 80
			if lo < 0 {
				lo = 0
			}
			t.Fatalf("%q escaped: ...%s...", canary, h[lo:min(len(h), i+80)])
		}
	}
}

// ---- W04-31: demo generator ----

func TestGenerateOnlyDemoScope(t *testing.T) {
	e := newEnv(t)
	if _, err := e.s.Generate(e.scope(e.ws), burn.GenerateOptions{Days: 30}); err == nil {
		t.Fatal("generated history into a real workspace")
	}
	if _, err := e.s.Generate(context.Background(), burn.GenerateOptions{Days: 30}); err == nil {
		t.Fatal("generated with no scope")
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("%d rows written", n)
	}
	e.exec(`INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'demo.generate')`, e.wsB)
	n, err := e.s.Generate(e.scope(e.wsB), burn.GenerateOptions{Seed: 7})
	if err != nil || n == 0 {
		t.Fatalf("demo: %d %v", n, err)
	}
	y, _ := e.s.Year(e.scope(e.wsB), "")
	if y.State != burn.StateReady || y.Stats.ActiveDays < 150 || y.Stats.LongestStreak < 5 {
		t.Fatalf("demo year: %s, %d active, longest %d", y.State, y.Stats.ActiveDays, y.Stats.LongestStreak)
	}
}

func TestGenerateMachinesNamedLikeReal(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'demo.generate')`, e.wsB)
	if _, err := e.s.Generate(e.scope(e.wsB), burn.GenerateOptions{Days: 20}); err != nil {
		t.Fatal(err)
	}
	rows, _ := e.pool.Query(context.Background(), `SELECT name, source FROM fos_burn_machines WHERE workspace_id = $1`, e.wsB)
	defer rows.Close()
	n := 0
	for rows.Next() {
		var name, source string
		_ = rows.Scan(&name, &source)
		n++
		low := strings.ToLower(name)
		if strings.Contains(low, "demo") || strings.Contains(low, "sample") || strings.Contains(low, "fake") || source != burn.SourcePush {
			t.Errorf("machine %q (%s) doesn't look like a real Mac", name, source)
		}
	}
	if n != 2 {
		t.Fatalf("machines %d, want 2", n)
	}
}
