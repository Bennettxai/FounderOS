//go:build !fos_hosted

package canopy_test

// W13-27, W13-28, W13-29, W13-31, W13-32, W13-34: the Canopy table, the
// proxy's steps in order, the SPA, the key push and the status states, against
// an httptest stand-in for Canopy on loopback.

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/canopy"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

const (
	opSecret     = "operator-secret-0123456789abcdef0123456789"
	canopySecret = "canopy-shared-secret-0123456789abcdef0123"
	version      = "dfc4ec5fd495e2875b2d89be18a1d389b01ca4f0"
)

// fakeCanopy stands in for Canopy's backend: it checks the shared secret the
// way RequireSharedSecret does and records what reached it.
type fakeCanopy struct {
	srv  *httptest.Server
	mu   sync.Mutex
	reqs []*http.Request
	keys map[string]string // runtime -> api_key pushed
	down bool
}

func newFakeCanopy(t *testing.T) *fakeCanopy {
	f := &fakeCanopy{keys: map[string]string{}}
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.reqs = append(f.reqs, r.Clone(context.Background()))
		down := f.down
		f.mu.Unlock()
		if down {
			w.WriteHeader(503)
			return
		}
		if r.Header.Get("x-canopy-secret") != canopySecret {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		switch {
		case r.URL.Path == "/socket/websocket":
			ws, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			for {
				mt, msg, err := ws.ReadMessage()
				if err != nil {
					return
				}
				_ = ws.WriteMessage(mt, append([]byte("echo:"), msg...))
			}
		case r.URL.Path == "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case strings.HasPrefix(r.URL.Path, "/api/v1/runtimes/") && strings.HasSuffix(r.URL.Path, "/credentials") && r.Method == http.MethodPut:
			var body struct {
				Values map[string]string `json:"values"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			rt := strings.Split(r.URL.Path, "/")[4]
			f.mu.Lock()
			f.keys[rt] = body.Values["api_key"]
			f.mu.Unlock()
			_, _ = w.Write([]byte(`{"runtime_type":"` + rt + `","field_keys":["api_key"]}`))
		case strings.HasSuffix(r.URL.Path, "/events"):
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("event: ping\ndata: {}\n\n"))
		default:
			w.Header().Set("Set-Cookie", "_canopy_key=abc; Path=/")
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"path": r.URL.Path, "method": r.Method})
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeCanopy) last() *http.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.reqs) == 0 {
		return nil
	}
	return f.reqs[len(f.reqs)-1]
}

func (f *fakeCanopy) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.reqs)
}

type cenv struct {
	t       *testing.T
	owner   *pgxpool.Pool
	app     *pgxpool.Pool
	d       *platform.Deps
	s       *canopy.Service
	engine  *gin.Engine
	fake    *fakeCanopy
	ws, ws2 uuid.UUID
	op      fostest.User // the install operator, owner of ws and ws2
	member  fostest.User // a member of ws
	other   fostest.User // owns ws3; not the operator
	ws3     uuid.UUID
}

func spaBuild(t *testing.T) string {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<!doctype html><title>Canopy</title><script>window.__boot=1</script>`), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, "_app", "immutable"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "_app", "immutable", "app.js"), []byte("export{}"), 0o644)
	return dir
}

func newCEnv(t *testing.T, env ...string) *cenv {
	t.Helper()
	e := &cenv{t: t, fake: newFakeCanopy(t)}
	vals := map[string]string{
		"CANOPY_URL": e.fake.srv.URL, "CANOPY_SHARED_SECRET": canopySecret, "FOS_CANOPY_SPA_DIR": spaBuild(t),
		"FOS_CANOPY_VERSION": version, "SERVER_HOST": "", "ENVIRONMENT": "development", "FOS_CANOPY": "",
		"ANTHROPIC_API_KEY": "", "OPENAI_API_KEY": "", "GEMINI_API_KEY": "",
	}
	for i := 0; i+1 < len(env); i += 2 {
		vals[env[i]] = env[i+1]
	}
	for k, v := range vals {
		t.Setenv(k, v)
	}
	e.owner = fostest.DB(t)
	e.app = fostest.AppFor(t, e.owner)
	clearInstances(t, e.owner)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "canopy-test-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" // 32 zero bytes, test only
	e.d = founderos.Build(cfg, e.app, nil)
	e.s = canopy.From(e.d)
	auth := middleware.AuthMiddleware(fostest.UpstreamFor(t, e.owner))
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), auth, e.d)
	founderos.RegisterRoot(e.engine, auth, e.d)

	e.op = fostest.NewUser(t, e.owner, "canopy-op")
	e.ws = fostest.NewWorkspace(t, e.owner, e.op, "canopy "+t.Name())
	e.ws2 = fostest.NewWorkspace(t, e.owner, e.op, "canopy two "+t.Name())
	e.member = fostest.NewUser(t, e.owner, "canopy-member")
	fostest.AddMember(t, e.owner, e.ws, e.member, "member")
	e.other = fostest.NewUser(t, e.owner, "canopy-other")
	e.ws3 = fostest.NewWorkspace(t, e.owner, e.other, "canopy other "+t.Name())
	if _, err := e.owner.Exec(context.Background(), `INSERT INTO fos_install_operator (user_id) VALUES ($1)
		ON CONFLICT (singleton) DO UPDATE SET user_id = EXCLUDED.user_id`, e.op.ID); err != nil {
		t.Fatal(err)
	}
	security.InstallOperator(security.Operator{Secret: opSecret, LoopbackBind: vals["SERVER_HOST"] == "", Production: vals["ENVIRONMENT"] == "production", DB: e.app})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	return e
}

// clearInstances empties the table before and after a test: one local
// Canopy per install means every test in the package shares that one slot.
func clearInstances(t *testing.T, owner *pgxpool.Pool) {
	t.Helper()
	wipe := func() { _, _ = owner.Exec(context.Background(), `DELETE FROM fos_canopy_instances`) }
	wipe()
	t.Cleanup(wipe)
}

// call options
type opt func(*http.Request)

func operator(r *http.Request) { r.Header.Set(security.OperatorHeader, opSecret) }
func sameSite(r *http.Request) {
	r.Header.Set("Origin", "http://"+r.Host)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
}
func inWS(ws uuid.UUID) opt {
	return func(r *http.Request) { r.Header.Set(platform.WorkspaceHeader, ws.String()) }
}
func header(k, v string) opt { return func(r *http.Request) { r.Header.Set(k, v) } }

func (e *cenv) do(method, path string, u *fostest.User, body string, opts ...opt) *httptest.ResponseRecorder {
	e.t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if u != nil {
		req.AddCookie(u.Cookie())
	}
	for _, o := range opts {
		o(req)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w
}

// attached attaches Canopy to ws as the operator.
func (e *cenv) attached() {
	e.t.Helper()
	w := e.do(http.MethodPost, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws), operator, header("Idempotency-Key", uuid.NewString()))
	if w.Code != 201 {
		e.t.Fatalf("attach %d %s", w.Code, w.Body.String())
	}
}

func code(w *httptest.ResponseRecorder) string {
	var b struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &b)
	return b.Error.Code
}

// ---- W13-27: migration 270 ----

func TestMigration270(t *testing.T) {
	owner := fostest.DB(t)
	clearInstances(t, owner)
	ctx := context.Background()
	var forced, enabled bool
	if err := owner.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'fos_canopy_instances'`).Scan(&enabled, &forced); err != nil || !enabled || !forced {
		t.Fatalf("RLS enabled %v forced %v (%v)", enabled, forced, err)
	}
	var cols int
	_ = owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'fos_canopy_instances'
		AND column_name IN ('id','workspace_id','mode','base_url','version','status','status_reason','attached_by','created_at','status_at','health_at')`).Scan(&cols)
	if cols != 11 {
		t.Fatalf("%d of 11 columns", cols)
	}
	for _, idx := range []string{"uq_fos_canopy_instances_workspace", "uq_fos_canopy_local"} {
		var unique bool
		if err := owner.QueryRow(ctx, `SELECT indisunique FROM pg_index WHERE indexrelid = $1::regclass`, idx).Scan(&unique); err != nil || !unique {
			t.Errorf("index %s unique %v %v", idx, unique, err)
		}
	}
	var policies int
	_ = owner.QueryRow(ctx, `SELECT count(*) FROM pg_policy WHERE polrelid = 'fos_canopy_instances'::regclass`).Scan(&policies)
	if policies != 1 {
		t.Fatalf("%d policies, want only the workspace policy", policies)
	}
	u := fostest.NewUser(t, owner, "m270")
	ws := fostest.NewWorkspace(t, owner, u, "m270")
	for _, bad := range []string{
		`INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by) VALUES ($1, 'workspace_vm', 'http://127.0.0.1:9190', 'v', 'ready', 'u')`,
		`INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by) VALUES ($1, 'local', 'http://127.0.0.1:9190', 'v', 'running', 'u')`,
	} {
		if _, err := owner.Exec(ctx, bad, ws); err == nil {
			t.Errorf("accepted: %s", bad)
		}
	}
	// The launchers are switchable modules.
	for _, m := range []string{"desktop", "canopy"} {
		if _, err := owner.Exec(ctx, `INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, $2, false)`, ws, m); err != nil {
			t.Errorf("fos_modules refused %s: %v", m, err)
		}
		if !platform.SwitchableModule(m) {
			t.Errorf("%s isn't switchable", m)
		}
	}
}

func TestCanopyInstancesRLS(t *testing.T) {
	e := newCEnv(t)
	ctx := context.Background()
	// The row belongs to ws3 (another account's workspace, so not the
	// operator's: a hand-made row, since attach needs operator mode).
	if _, err := e.owner.Exec(ctx, `INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by)
		VALUES ($1, 'local', $2, $3, 'ready', $4)`, e.ws3, e.fake.srv.URL, version, e.other.ID); err != nil {
		t.Fatal(err)
	}
	in, err := e.s.Instance(platform.JobScope(ctx, e.ws, "t"))
	if err != nil || in != nil {
		t.Fatalf("ws read ws3's instance: %+v %v", in, err)
	}
	// As fos_app with no workspace set: nothing.
	var n int
	if err := e.app.QueryRow(ctx, `SELECT count(*) FROM fos_canopy_instances`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("fos_app without a workspace saw %d (%v)", n, err)
	}
	// Another account's Canopy is invisible: ws reads not set up.
	w := e.do(http.MethodGet, "/api/v1/fos/canopy/status", &e.op, "", inWS(e.ws), operator)
	if !strings.Contains(w.Body.String(), `"state":"not_set_up"`) || strings.Contains(w.Body.String(), e.ws3.String()) {
		t.Fatalf("status %s", w.Body.String())
	}
	// And the proxy refuses ws even with a forged cookie naming it.
	w = e.do(http.MethodGet, "/canopy/api/v1/health", &e.op, "", operator, header("Cookie", e.op.Cookie().String()+"; fos_canopy_ws="+e.ws.String()))
	if w.Code != 404 {
		t.Fatalf("proxy for a workspace without the instance %d %s", w.Code, w.Body.String())
	}
}

func TestOneLocalInstance(t *testing.T) {
	owner := fostest.DB(t)
	clearInstances(t, owner)
	ctx := context.Background()
	u := fostest.NewUser(t, owner, "one-local")
	a, b := fostest.NewWorkspace(t, owner, u, "a"), fostest.NewWorkspace(t, owner, u, "b")
	ins := `INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by) VALUES ($1, 'local', 'http://127.0.0.1:9190', 'v', 'starting', 'u')`
	if _, err := owner.Exec(ctx, ins, a); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, ins, b); err == nil || !strings.Contains(err.Error(), "uq_fos_canopy_local") {
		t.Fatalf("a second local instance: %v", err)
	}
	if _, err := owner.Exec(ctx, ins, a); err == nil {
		t.Fatal("two rows for one workspace")
	}
}

// ---- W13-32: status, attach, detach ----

func TestCanopyStatusStates(t *testing.T) {
	ctx := context.Background()
	state := func(e *cenv, u *fostest.User, ws uuid.UUID, opts ...opt) (string, map[string]any) {
		t.Helper()
		w := e.do(http.MethodGet, "/api/v1/fos/canopy/status", u, "", append([]opt{inWS(ws)}, opts...)...)
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		if w.Code != 200 {
			t.Fatalf("status %d %s", w.Code, w.Body.String())
		}
		s, _ := m["state"].(string)
		return s, m
	}
	e := newCEnv(t)
	// A browser tab or the phone (no operator header), and a member: not here.
	if s, m := state(e, &e.op, e.ws); s != canopy.StateNotHere || !strings.Contains(m["reason"].(string), "opens in the FounderOS app on this Mac") {
		t.Fatalf("browser: %s %v", s, m)
	}
	if s, _ := state(e, &e.member, e.ws, operator); s != canopy.StateNotHere {
		t.Fatalf("member with the header: %s", s)
	}
	if s, _ := state(e, &e.op, e.ws, operator); s != canopy.StateNotSetUp {
		t.Fatalf("operator before attach: %s", s)
	}
	e.attached()
	if s, m := state(e, &e.op, e.ws, operator); s != canopy.StateReady || m["url"] != "/canopy/" || m["version"] != version || m["health_at"] == nil {
		t.Fatalf("ready: %s %v", s, m)
	}
	if s, _ := state(e, &e.op, e.ws2, operator); s != canopy.StateOther {
		t.Fatalf("other workspace: %s", s)
	}
	// Canopy stops answering: starting within the grace, then error.
	e.fake.mu.Lock()
	e.fake.down = true
	e.fake.mu.Unlock()
	e.s = canopy.From(e.d)
	time.Sleep(10 * time.Millisecond)
	canopy.ForgetProbes(e.s)
	if s, _ := state(e, &e.op, e.ws, operator); s != canopy.StateError {
		t.Fatalf("down after ready: %s", s)
	}
	if _, err := e.owner.Exec(ctx, `UPDATE fos_canopy_instances SET status = 'starting', created_at = now() WHERE workspace_id = $1`, e.ws); err != nil {
		t.Fatal(err)
	}
	canopy.ForgetProbes(e.s)
	if s, _ := state(e, &e.op, e.ws, operator); s != canopy.StateStarting {
		t.Fatalf("just attached, not answering yet: %s", s)
	}

	// Not installed: no secret.
	e2 := newCEnv(t, "CANOPY_SHARED_SECRET", "")
	if s, m := state(e2, &e2.op, e2.ws, operator); s != canopy.StateNotInstalled || !strings.Contains(m["reason"].(string), "make fos-canopy-dev") {
		t.Fatalf("not installed: %s %v", s, m)
	}
	e3 := newCEnv(t, "FOS_CANOPY", "off")
	if s, _ := state(e3, &e3.op, e3.ws, operator); s != canopy.StateNotInstalled {
		t.Fatalf("FOS_CANOPY=off: %s", s)
	}
	// Hosted: not here, whatever the header says.
	e4 := newCEnv(t, "SERVER_HOST", "0.0.0.0")
	if s, m := state(e4, &e4.op, e4.ws, operator); s != canopy.StateNotHere || !strings.Contains(m["reason"].(string), "hosted") {
		t.Fatalf("hosted: %s %v", s, m)
	}
}

func TestAttachOwnerOperatorOnly(t *testing.T) {
	e := newCEnv(t)
	post := func(u *fostest.User, opts ...opt) *httptest.ResponseRecorder {
		return e.do(http.MethodPost, "/api/v1/fos/canopy/instance", u, "", append([]opt{inWS(e.ws), header("Idempotency-Key", uuid.NewString())}, opts...)...)
	}
	if w := post(&e.member, operator); w.Code != 403 {
		t.Fatalf("member %d %s", w.Code, w.Body.String())
	}
	if w := post(&e.op); w.Code != 403 || code(w) != "not_operator" {
		t.Fatalf("owner from a browser %d %s", w.Code, w.Body.String())
	}
	if w := post(&e.op, header(security.OperatorHeader, "wrong-secret-0123456789abcdef0123456")); w.Code != 403 {
		t.Fatalf("wrong secret %d", w.Code)
	}
	w := post(&e.op, operator)
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"mode":"local"`) || strings.Contains(w.Body.String(), "base_url") || strings.Contains(w.Body.String(), canopySecret) {
		t.Fatalf("attach %d %s", w.Code, w.Body.String())
	}
	// Repeating it returns the same instance.
	var first, again struct{ ID string }
	_ = json.Unmarshal(w.Body.Bytes(), &first)
	w = post(&e.op, operator)
	_ = json.Unmarshal(w.Body.Bytes(), &again)
	if w.Code != 201 || again.ID != first.ID {
		t.Fatalf("repeat %d %s", w.Code, w.Body.String())
	}
	// Detach: owner and operator only.
	if w := e.do(http.MethodDelete, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws)); w.Code != 403 {
		t.Fatalf("detach without the header %d", w.Code)
	}
	if w := e.do(http.MethodDelete, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws), operator); w.Code != 204 {
		t.Fatalf("detach %d %s", w.Code, w.Body.String())
	}
	if w := e.do(http.MethodDelete, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws), operator); w.Code != 404 {
		t.Fatalf("second detach %d", w.Code)
	}
}

func TestAttachOtherWorkspace409(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	w := e.do(http.MethodPost, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws2), operator, header("Idempotency-Key", uuid.NewString()))
	if w.Code != 409 || code(w) != "other_workspace" {
		t.Fatalf("second workspace %d %s", w.Code, w.Body.String())
	}
}

// ---- W13-28: the proxy, step by step ----

// proxied sends a Canopy request in ws as the operator (cookie, header,
// workspace, same origin) unless opts override it.
func (e *cenv) proxied(method, path, body string, opts ...opt) *httptest.ResponseRecorder {
	return e.do(method, path, &e.op, body, append([]opt{operator, inWS(e.ws), sameSite}, opts...)...)
}

func TestProxyNoSession401(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	if w := e.do(http.MethodGet, "/canopy/api/v1/sessions", nil, "", operator, inWS(e.ws)); w.Code != 401 {
		t.Fatalf("API without a session %d %s", w.Code, w.Body.String())
	}
	if w := e.do(http.MethodPost, "/canopy/api/v1/sessions", nil, `{}`, operator, inWS(e.ws), sameSite); w.Code != 401 {
		t.Fatalf("write without a session %d", w.Code)
	}
	if e.fake.count() != before {
		t.Fatal("a request without a session reached Canopy")
	}
}

func TestProxyNotOperator403(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	// The owner in a browser tab (no header), the member with a stolen-looking
	// header, and the operator's own cookie with a wrong secret.
	if w := e.do(http.MethodGet, "/canopy/api/v1/sessions", &e.op, "", inWS(e.ws)); w.Code != 403 || code(w) != "not_operator" {
		t.Fatalf("no header %d %s", w.Code, w.Body.String())
	}
	if w := e.do(http.MethodGet, "/canopy/api/v1/sessions", &e.member, "", inWS(e.ws), operator); w.Code != 403 {
		t.Fatalf("member %d", w.Code)
	}
	if w := e.do(http.MethodGet, "/canopy/api/v1/sessions", &e.op, "", inWS(e.ws), header(security.OperatorHeader, "nope")); w.Code != 403 {
		t.Fatalf("wrong secret %d", w.Code)
	}
	// The static SPA too.
	if w := e.do(http.MethodGet, "/canopy/", &e.op, "", inWS(e.ws)); w.Code != 403 {
		t.Fatalf("SPA without the header %d", w.Code)
	}
	if e.fake.count() != before {
		t.Fatal("a non-operator request reached Canopy")
	}
}

func TestProxyOtherWorkspace404(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	if w := e.proxied(http.MethodGet, "/canopy/api/v1/sessions", "", inWS(e.ws2)); w.Code != 404 {
		t.Fatalf("the operator's other workspace %d %s", w.Code, w.Body.String())
	}
	if w := e.proxied(http.MethodGet, "/canopy/api/v1/sessions", "", inWS(e.ws3)); w.Code != 404 {
		t.Fatalf("someone else's workspace %d", w.Code)
	}
	if w := e.proxied(http.MethodGet, "/canopy/api/v1/sessions", "", inWS(uuid.New())); w.Code != 404 {
		t.Fatalf("no such workspace %d", w.Code)
	}
	if e.fake.count() != before {
		t.Fatal("another workspace reached Canopy")
	}
}

func TestProxyCrossSite403(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	cases := []struct {
		name string
		opts []opt
	}{
		{"no origin", []opt{header("Origin", ""), header("Sec-Fetch-Site", "")}},
		{"other origin", []opt{header("Origin", "https://evil.example")}},
		{"other port", []opt{header("Origin", "http://example.com:5273")}},
		{"cross-site fetch", []opt{header("Sec-Fetch-Site", "cross-site")}},
		{"same-site fetch", []opt{header("Sec-Fetch-Site", "same-site")}},
	}
	for _, c := range cases {
		for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
			if w := e.proxied(m, "/canopy/api/v1/sessions/x", `{}`, c.opts...); w.Code != 403 || code(w) != "cross_site" {
				t.Errorf("%s %s: %d %s", c.name, m, w.Code, w.Body.String())
			}
		}
	}
	// The socket upgrade too.
	if w := e.proxied(http.MethodGet, "/canopy/socket/websocket", "", header("Upgrade", "websocket"), header("Connection", "Upgrade"), header("Origin", "https://evil.example")); w.Code != 403 {
		t.Errorf("cross-site socket %d", w.Code)
	}
	if e.fake.count() != before {
		t.Fatal("a cross-site write reached Canopy")
	}
	// A same-origin write passes.
	if w := e.proxied(http.MethodPost, "/canopy/api/v1/sessions", `{"name":"a"}`); w.Code != 200 {
		t.Fatalf("same-origin write %d %s", w.Code, w.Body.String())
	}
}

func TestProxyParkedGroup404(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	for _, p := range []string{
		"/canopy/api/v1/issues", "/canopy/api/v1/goals", "/canopy/api/v1/governance/x", "/canopy/api/v1/knowledge-bases",
		"/canopy/api/v1/miosa/health", "/canopy/api/v1/settings/miosa", "/canopy/api/v1/mcp/servers",
		"/canopy/api/v1/workspaces/w/engine/run", "/canopy/api/v1/workspaces/w/agents/sync",
		"/canopy/api/v1/sessions/1/worktree/push", "/canopy/api/v2/sessions", "/canopy/api/v1", "/canopy/api/v1/",
		"/canopy/live/websocket", "/canopy/socket/longpoll",
	} {
		if w := e.proxied(http.MethodGet, p, ""); w.Code != 404 {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
	if w := e.proxied(http.MethodPost, "/canopy/api/v1/sessions/1/worktree/push", `{}`); w.Code != 404 {
		t.Errorf("push %d", w.Code)
	}
	// The read-only groups the SPA's sidebar reads: GET passes, writes don't.
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		for _, p := range []string{"/canopy/api/v1/agents", "/canopy/api/v1/agents/1/hire", "/canopy/api/v1/notifications/1"} {
			if w := e.proxied(m, p, `{}`); w.Code != 404 {
				t.Errorf("%s %s: %d", m, p, w.Code)
			}
		}
	}
	if e.fake.count() != before {
		t.Fatal("a parked group reached Canopy")
	}
	for _, p := range []string{"/canopy/api/v1/health", "/canopy/api/v1/sessions", "/canopy/api/v1/sessions/1/worktree/diff",
		"/canopy/api/v1/workspaces", "/canopy/api/v1/runtimes", "/canopy/api/v1/sessions/1/scrollback",
		"/canopy/api/v1/agents?hired=true", "/canopy/api/v1/notifications/unread_count"} {
		if w := e.proxied(http.MethodGet, p, ""); w.Code != 200 {
			t.Errorf("allowed %s: %d %s", p, w.Code, w.Body.String())
		}
	}
	if w := e.proxied(http.MethodPost, "/canopy/api/v1/sessions/1/worktree/commit", `{"message":"m"}`); w.Code != 200 {
		t.Errorf("commit %d", w.Code)
	}
}

func TestProxyStripsCookieAddsSecret(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	w := e.proxied(http.MethodPost, "/canopy/api/v1/sessions?x=1", `{"name":"a"}`,
		header("Authorization", "Bearer founderos"), header("X-FOS-Trace", "t"), header("X-CSRF-Token", "csrf"))
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	r := e.fake.last()
	if r.URL.Path != "/api/v1/sessions" || r.URL.RawQuery != "x=1" {
		t.Fatalf("forwarded %s?%s", r.URL.Path, r.URL.RawQuery)
	}
	for _, h := range []string{"Cookie", "Authorization", security.OperatorHeader, "X-Fos-Trace", "X-Csrf-Token", platform.WorkspaceHeader} {
		if v := r.Header.Get(h); v != "" {
			t.Errorf("Canopy saw %s: %q", h, v)
		}
	}
	if r.Header.Get("x-canopy-secret") != canopySecret {
		t.Fatal("no shared secret")
	}
	if strings.Contains(w.Header().Get("Set-Cookie"), "_canopy_key") {
		t.Fatal("Canopy's cookie reached FounderOS's host")
	}
	if strings.Contains(w.Body.String(), canopySecret) || w.Header().Get("x-canopy-secret") != "" {
		t.Fatal("the secret came back")
	}
	// SSE passes through.
	if w := e.proxied(http.MethodGet, "/canopy/api/v1/sessions/1/events", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "event: ping") {
		t.Fatalf("SSE %d %q", w.Code, w.Body.String())
	}
}

func TestSocketProxyFrames(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	dial := func(h http.Header) (*websocket.Conn, *http.Response, error) {
		return websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/canopy/socket/websocket?vsn=2.0.0", h)
	}
	h := http.Header{}
	h.Set("Cookie", e.op.Cookie().String()+"; fos_canopy_ws="+e.ws.String())
	h.Set(security.OperatorHeader, opSecret)
	h.Set("Origin", srv.URL)
	h.Set("Sec-Fetch-Site", "same-origin")
	ws, _, err := dial(h)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	frame := `["1","1","terminal:session:abc","phx_join",{}]`
	if err := ws.WriteMessage(websocket.TextMessage, []byte(frame)); err != nil {
		t.Fatal(err)
	}
	_ = ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, msg, err := ws.ReadMessage()
	if err != nil || string(msg) != "echo:"+frame {
		t.Fatalf("relayed %q %v", msg, err)
	}
	if up := e.fake.last(); up.Header.Get("x-canopy-secret") != canopySecret || up.Header.Get("Cookie") != "" || up.URL.RawQuery != "vsn=2.0.0" {
		t.Fatalf("upgrade headers %v %s", up.Header, up.URL.RawQuery)
	}
	// Without the operator header, or cross-site, the upgrade is refused.
	bad := h.Clone()
	bad.Del(security.OperatorHeader)
	if _, r, err := dial(bad); err == nil || r == nil || r.StatusCode != 403 {
		t.Fatalf("no header: %v %v", r, err)
	}
	bad = h.Clone()
	bad.Set("Origin", "http://evil.example")
	if _, r, err := dial(bad); err == nil || r == nil || r.StatusCode != 403 {
		t.Fatalf("cross-site: %v %v", r, err)
	}
}

func TestProxyDown502(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	e.fake.srv.Close()
	w := e.proxied(http.MethodGet, "/canopy/api/v1/sessions", "")
	if w.Code != 502 || code(w) != "canopy_down" || !strings.Contains(w.Body.String(), "isn't answering") {
		t.Fatalf("down %d %s", w.Code, w.Body.String())
	}
}

// ---- W13-29: the SPA ----

func TestCanopyStaticNeedsSession(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	w := e.do(http.MethodGet, "/canopy/", nil, "", operator)
	if w.Code != 302 || w.Header().Get("Location") != "/login?next=%2Fcanopy%2F" {
		t.Fatalf("signed out %d %v", w.Code, w.Header())
	}
	if w := e.do(http.MethodGet, "/canopy", nil, ""); w.Code != 301 || w.Header().Get("Location") != "/canopy/" {
		t.Fatalf("/canopy %d", w.Code)
	}
	// Opened from FounderOS with ?ws=: the cookie is set, then the page loads.
	w = e.do(http.MethodGet, "/canopy/?ws="+e.ws.String(), &e.op, "", operator)
	ck := w.Header().Get("Set-Cookie")
	if w.Code != 302 || w.Header().Get("Location") != "/canopy/" || !strings.Contains(ck, "fos_canopy_ws="+e.ws.String()) ||
		!strings.Contains(ck, "HttpOnly") || !strings.Contains(ck, "SameSite=Strict") || !strings.Contains(ck, "Path=/canopy") {
		t.Fatalf("open %d %v", w.Code, w.Header())
	}
	page := e.do(http.MethodGet, "/canopy/sessions/42", &e.op, "", operator, header("Cookie", e.op.Cookie().String()+"; fos_canopy_ws="+e.ws.String()))
	if page.Code != 200 || !strings.Contains(page.Body.String(), "<title>Canopy</title>") {
		t.Fatalf("SPA fallback %d %s", page.Code, page.Body.String())
	}
	asset := e.do(http.MethodGet, "/canopy/_app/immutable/app.js", &e.op, "", operator, inWS(e.ws))
	if asset.Code != 200 || asset.Body.String() != "export{}" {
		t.Fatalf("asset %d", asset.Code)
	}
	if w := e.do(http.MethodGet, "/canopy/missing.js", &e.op, "", operator, inWS(e.ws)); w.Code != 404 {
		t.Fatalf("missing asset %d", w.Code)
	}
	// No workspace at all: say how to open it.
	if w := e.do(http.MethodGet, "/canopy/", &e.op, "", operator); w.Code != 404 || !strings.Contains(w.Body.String(), "Open Canopy from FounderOS") {
		t.Fatalf("no workspace %d %s", w.Code, w.Body.String())
	}
}

func TestCanopyStaticCSP(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	w := e.do(http.MethodGet, "/canopy/", &e.op, "", operator, inWS(e.ws))
	csp := w.Header().Get("Content-Security-Policy")
	for _, want := range []string{"default-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "script-src 'self' 'sha256-", "object-src 'none'", "form-action 'self'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP %q lacks %q", csp, want)
		}
	}
	if strings.Contains(csp, "unsafe-eval") || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Errorf("CSP allows inline or eval scripts: %q", csp)
	}
	if w.Header().Get("X-Frame-Options") != "DENY" {
		t.Errorf("framing %q", w.Header().Get("X-Frame-Options"))
	}
}

// ---- W13-31: keys ----

func (e *cenv) pushed(rt string) string {
	e.fake.mu.Lock()
	defer e.fake.mu.Unlock()
	return e.fake.keys[rt]
}

func TestKeysPushedOnStart(t *testing.T) {
	e := newCEnv(t, "OPENAI_API_KEY", "sk-openai-install-level-0001")
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.op.ID, Role: platform.RoleOwner})
	if _, err := e.d.Secrets.Put(ctx, "llm", "ANTHROPIC_API_KEY", "sk-ant-workspace-0001"); err != nil {
		t.Fatal(err)
	}
	e.attached() // attach probes and pushes
	canopy.ForgetPushes(e.s)
	e.fake.mu.Lock()
	e.fake.keys = map[string]string{}
	e.fake.mu.Unlock()
	// A server start: the loop's first tick pushes.
	canopy.ForgetProbes(e.s)
	e.s.Tick(context.Background())
	if e.pushed("claude-local") != "sk-ant-workspace-0001" || e.pushed("codex-local") != "sk-openai-install-level-0001" {
		t.Fatalf("pushed %v", e.fake.keys)
	}
	if e.pushed("gemini-local") != "" {
		t.Fatal("pushed a key FounderOS doesn't hold")
	}
}

func TestKeysPushedOnChange(t *testing.T) {
	e := newCEnv(t)
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.op.ID, Role: platform.RoleOwner})
	if _, err := e.d.Secrets.Put(ctx, "llm", "ANTHROPIC_API_KEY", "sk-ant-first"); err != nil {
		t.Fatal(err)
	}
	e.attached()
	if e.pushed("claude-local") != "sk-ant-first" {
		t.Fatalf("first push %q", e.pushed("claude-local"))
	}
	n := e.fake.count()
	canopy.ForgetProbes(e.s)
	e.s.Tick(context.Background())
	puts := 0
	e.fake.mu.Lock()
	for _, r := range e.fake.reqs[n:] {
		if r.Method == http.MethodPut {
			puts++
		}
	}
	e.fake.mu.Unlock()
	if puts != 0 {
		t.Fatalf("%d pushes with no change", puts)
	}
	if _, err := e.d.Secrets.Put(ctx, "llm", "ANTHROPIC_API_KEY", "sk-ant-second"); err != nil {
		t.Fatal(err)
	}
	canopy.ForgetProbes(e.s)
	e.s.Tick(context.Background())
	if e.pushed("claude-local") != "sk-ant-second" {
		t.Fatalf("after the change %q", e.pushed("claude-local"))
	}
}

func TestBrowserCredentialWrite403(t *testing.T) {
	e := newCEnv(t)
	e.attached()
	before := e.fake.count()
	for _, c := range []struct{ m, p string }{
		{http.MethodPut, "/canopy/api/v1/runtimes/claude-local/credentials"},
		{http.MethodPut, "/canopy/api/v1/runtimes/codex-local/auth/credentials"},
		{http.MethodDelete, "/canopy/api/v1/runtimes/gemini-local/auth/credentials"},
		{http.MethodPost, "/canopy/api/v1/runtimes/claude-local/credentials"},
	} {
		w := e.proxied(c.m, c.p, `{"values":{"api_key":"sk-browser"}}`)
		if w.Code != 403 || !strings.Contains(w.Body.String(), "Keys are set in FounderOS Connections.") {
			t.Errorf("%s %s: %d %s", c.m, c.p, w.Code, w.Body.String())
		}
	}
	if e.fake.count() != before {
		t.Fatal("a browser key write reached Canopy")
	}
	// Reading which fields are stored, and device-code sign-in, pass.
	for _, c := range []struct{ m, p string }{
		{http.MethodGet, "/canopy/api/v1/runtimes/claude-local/credentials"},
		{http.MethodPost, "/canopy/api/v1/runtimes/claude-local/auth/start"},
		{http.MethodPost, "/canopy/api/v1/runtimes/claude-local/auth/poll"},
		{http.MethodGet, "/canopy/api/v1/runtimes/claude-local/auth/status"},
	} {
		if w := e.proxied(c.m, c.p, `{}`); w.Code != 200 {
			t.Errorf("%s %s: %d", c.m, c.p, w.Code)
		}
	}
}

type logBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBuf) Write(p []byte) (int, error) { l.mu.Lock(); defer l.mu.Unlock(); return l.b.Write(p) }
func (l *logBuf) String() string              { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

func TestKeyNeverInLogs(t *testing.T) {
	logs := &logBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })
	marker := "sk-ant-W13KEYMARKER-9931"
	e := newCEnv(t, "GEMINI_API_KEY", "gm-W13KEYMARKER-2")
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.op.ID, Role: platform.RoleOwner})
	if _, err := e.d.Secrets.Put(ctx, "llm", "ANTHROPIC_API_KEY", marker); err != nil {
		t.Fatal(err)
	}
	e.attached()
	// A refused push (wrong secret on Canopy's side) logs too, without the key.
	e.fake.mu.Lock()
	e.fake.down = true
	e.fake.mu.Unlock()
	canopy.ForgetPushes(e.s)
	e.s.PushKeys(context.Background(), e.ws, e.fake.srv.URL, true)
	w := e.do(http.MethodGet, "/api/v1/fos/canopy/status", &e.op, "", inWS(e.ws), operator)
	out := logs.String() + w.Body.String()
	for _, secret := range []string{marker, "W13KEYMARKER", canopySecret, opSecret} {
		if strings.Contains(out, secret) {
			t.Fatalf("%q reached a log or a response:\n%s", secret, out)
		}
	}
	if !strings.Contains(logs.String(), "runtime key push") && !strings.Contains(logs.String(), "runtime keys pushed") {
		t.Fatalf("no push log at all (the test would prove nothing):\n%s", logs.String())
	}
}

// ---- W13-34: hosted ----

func TestCanopyOffWhenHosted(t *testing.T) {
	for _, env := range [][]string{{"ENVIRONMENT", "production"}, {"SERVER_HOST", "0.0.0.0"}} {
		e := newCEnv(t, env...)
		// Even a row made by hand doesn't open anything.
		if _, err := e.owner.Exec(context.Background(), `INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by)
			VALUES ($1, 'local', $2, $3, 'ready', $4)`, e.ws, e.fake.srv.URL, version, e.op.ID); err != nil {
			t.Fatal(err)
		}
		before := e.fake.count()
		for _, p := range []string{"/canopy", "/canopy/", "/canopy/api/v1/health", "/canopy/socket/websocket", "/canopy/_app/immutable/app.js"} {
			if w := e.proxied(http.MethodGet, p, ""); w.Code != 404 {
				t.Errorf("%v %s: %d", env, p, w.Code)
			}
		}
		if w := e.proxied(http.MethodPost, "/canopy/api/v1/sessions", `{}`); w.Code != 404 {
			t.Errorf("%v POST: %d", env, w.Code)
		}
		// (In production upstream's session cookie has another name, so the
		// attach is refused before FounderOS's handler: never a 2xx.)
		if w := e.do(http.MethodPost, "/api/v1/fos/canopy/instance", &e.op, "", inWS(e.ws2), operator, header("Idempotency-Key", uuid.NewString())); w.Code < 400 ||
			(env[0] == "SERVER_HOST" && w.Code != 404) {
			t.Errorf("%v attach: %d %s", env, w.Code, w.Body.String())
		}
		// The loop starts nothing.
		e.s.Start(context.Background())
		time.Sleep(50 * time.Millisecond)
		if e.fake.count() != before {
			t.Errorf("%v: something reached Canopy", env)
		}
	}
}
