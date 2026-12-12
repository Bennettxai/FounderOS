package phone_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"gopkg.in/yaml.v3"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	d      *platform.Deps
	engine *gin.Engine
	ws     uuid.UUID
	owner  fostest.User
	member fostest.User
}

func newEnv(t *testing.T, fakes map[string]bool) *env {
	t.Helper()
	t.Setenv("VAPID_PUBLIC_KEY", "")
	t.Setenv("VAPID_PRIVATE_KEY", "")
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "phone-test-secret"
	cfg.Fakes = fakes
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	d.Upstream = fostest.UpstreamFor(t, pool)
	e := &env{t: t, pool: pool, d: d}
	e.engine = gin.New()
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware(t, pool), d)
	e.owner = fostest.NewUser(t, pool, "ph-owner")
	e.ws = fostest.NewWorkspace(t, pool, e.owner, "phone "+t.Name())
	e.member = fostest.NewUser(t, pool, "ph-member")
	fostest.AddMember(t, pool, e.ws, e.member, "member")
	return e
}

const glancePath = "/api/v1/fos/phone/glance"

func (e *env) get(u fostest.User, ws uuid.UUID) (int, map[string]any, []byte) {
	e.t.Helper()
	req := httptest.NewRequest(http.MethodGet, glancePath, nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return w.Code, body, w.Body.Bytes()
}

func obj(t *testing.T, v any, key string) map[string]any {
	t.Helper()
	m, ok := v.(map[string]any)[key].(map[string]any)
	if !ok {
		t.Fatalf("%s is not an object in %v", key, v)
	}
	return m
}

// TestGlanceShape: the answer has exactly the contract's fields (Glance in
// docs/founderos/openapi/phone.yaml), with a 7-day week.
func TestGlanceShape(t *testing.T) {
	e := newEnv(t, map[string]bool{"miosa": true, "llm": true})
	code, body, _ := e.get(e.owner, e.ws)
	if code != 200 {
		t.Fatalf("%d %v", code, body)
	}
	want := map[string][]string{
		"revenue":   {"state", "today_cents", "month_cents", "currency"},
		"usage":     {"state", "today_cost_cents", "today_tokens", "week"},
		"needs_you": {"approvals", "reviews", "failed_runs"},
		"compute":   {"state", "running", "burn_cents_per_hour", "unknown_rate_count"},
	}
	if len(body) != len(want)+1 || body["as_of"] == nil {
		t.Fatalf("top-level keys %v", body)
	}
	for k, fields := range want {
		m := obj(t, body, k)
		if len(m) != len(fields) {
			t.Errorf("%s has %d keys, want %v: %v", k, len(m), fields, m)
		}
		for _, f := range fields {
			if _, ok := m[f]; !ok {
				t.Errorf("%s.%s missing", k, f)
			}
		}
		if st, ok := m["state"]; ok && st != "ok" && st != "not_set_up" && st != "error" {
			t.Errorf("%s.state %v", k, st)
		}
	}
	if w, ok := obj(t, body, "usage")["week"].([]any); !ok || len(w) != 7 {
		t.Fatalf("week %v", obj(t, body, "usage")["week"])
	}
	// The contract agrees.
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi", "phone.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Components struct {
			Schemas map[string]struct {
				Required   []string                  `yaml:"required"`
				Properties map[string]map[string]any `yaml:"properties"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	g := doc.Components.Schemas["Glance"]
	for k, fields := range want {
		props, _ := g.Properties[k]["required"].([]any)
		if len(props) != len(fields) {
			t.Errorf("contract %s required %v, handler %v", k, props, fields)
		}
	}
}

// TestGlanceNullsNotGuesses: a fresh workspace with nothing set up shows
// nulls and zeros it can stand behind, never invented numbers.
func TestGlanceNullsNotGuesses(t *testing.T) {
	e := newEnv(t, map[string]bool{})
	_, body, _ := e.get(e.owner, e.ws)
	rev := obj(t, body, "revenue")
	if rev["state"] != "not_set_up" || rev["today_cents"] != nil || rev["month_cents"] != nil || rev["currency"] != nil {
		t.Fatalf("revenue %v", rev)
	}
	u := obj(t, body, "usage")
	if u["today_tokens"] != nil {
		t.Fatalf("tokens %v without a transcript reader", u)
	}
	for _, v := range u["week"].([]any) {
		if v != nil {
			t.Fatalf("week %v", u["week"])
		}
	}
	if u["state"] == "ok" && u["today_cost_cents"] != nil && u["today_cost_cents"].(float64) != 0 {
		t.Fatalf("spend %v with no usage events", u)
	}
	n := obj(t, body, "needs_you")
	if n["approvals"].(float64) != 0 {
		t.Fatalf("approvals %v", n)
	}
	c := obj(t, body, "compute")
	if c["running"].(float64) != 0 || c["unknown_rate_count"].(float64) != 0 {
		t.Fatalf("compute %v", c)
	}
	if c["state"] == "ok" && c["burn_cents_per_hour"] != nil && c["burn_cents_per_hour"].(float64) != 0 {
		t.Fatalf("burn %v with nothing running", c)
	}
	// A running machine with no rate is counted, never priced.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, size)
		VALUES ($1, 'miosa_computer', 'No rate', $2, 'running', 'small')`, e.ws, "cmp_"+uuid.NewString()[:8]); err != nil {
		t.Fatal(err)
	}
	_, body, _ = e.get(e.owner, e.ws)
	c = obj(t, body, "compute")
	if c["state"] == "ok" && (c["running"].(float64) != 1 || c["unknown_rate_count"].(float64) != 1 || c["burn_cents_per_hour"] != nil) {
		t.Fatalf("unpriced machine %v", c)
	}
}

// TestGlanceTenancy: another workspace's approvals never count here, and a
// non-member gets the same 404 as an unknown workspace.
func TestGlanceTenancy(t *testing.T) {
	e := newEnv(t, map[string]bool{"miosa": true, "llm": true})
	other := fostest.NewUser(t, e.pool, "ph-other")
	ws2 := fostest.NewWorkspace(t, e.pool, other, "phone other")
	if err := e.d.Approvals.RegisterKind(platform.ApprovalKind{Name: "w14.glance", Class: platform.ClassWrite}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws2, Actor: platform.ActorAgent, ActorID: "a"})
		if _, err := e.d.Approvals.Request(ctx, platform.ApprovalRequest{Kind: "w14.glance", Summary: "theirs"}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorAgent, ActorID: "a"})
	if _, err := e.d.Approvals.Request(ctx, platform.ApprovalRequest{Kind: "w14.glance", Summary: "ours"}); err != nil {
		t.Fatal(err)
	}
	_, body, _ := e.get(e.member, e.ws)
	if n := obj(t, body, "needs_you")["approvals"].(float64); n != 1 {
		t.Fatalf("approvals %v, want 1", n)
	}
	_, body, _ = e.get(other, ws2)
	if n := obj(t, body, "needs_you")["approvals"].(float64); n != 3 {
		t.Fatalf("other workspace approvals %v", n)
	}
	if code, _, _ := e.get(e.member, ws2); code != 404 {
		t.Fatalf("non-member: %d", code)
	}
}

// TestGlanceUnder4KB: the lean read stays small (W14 §6).
func TestGlanceUnder4KB(t *testing.T) {
	e := newEnv(t, map[string]bool{"miosa": true, "llm": true})
	_, _, raw := e.get(e.owner, e.ws)
	if len(raw) >= 4096 {
		t.Fatalf("%d bytes", len(raw))
	}
	if len(raw) > 1200 {
		t.Logf("glance is %d bytes", len(raw))
	}
}

// TestRoutesMatchContract: the phone and notification-target routes are in
// docs/founderos/openapi.yaml with their class and role, and the contract
// lists no phone route that doesn't exist.
func TestRoutesMatchContract(t *testing.T) {
	e := newEnv(t, map[string]bool{})
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]struct {
			Class string `yaml:"x-action-class"`
			Role  string `yaml:"x-min-role"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	param := regexp.MustCompile(`:([A-Za-z_]+)`)
	mine := map[string]bool{"/api/v1/fos/phone/glance": true, "/api/v1/fos/notifications/{id}/target": true}
	found := 0
	for _, r := range e.d.Routes.All() {
		p := param.ReplaceAllString(r.Path, "{$1}")
		if !mine[p] {
			continue
		}
		found++
		op, ok := doc.Paths[p][strings.ToLower(r.Method)]
		if !ok {
			t.Errorf("%s %s isn't in the contract", r.Method, p)
			continue
		}
		if op.Class != string(r.Class) || op.Role != r.MinRole.String() {
			t.Errorf("%s %s: contract %s/%s, route %s/%s", r.Method, p, op.Class, op.Role, r.Class, r.MinRole)
		}
	}
	if found != len(mine) {
		t.Fatalf("%d of %d routes registered", found, len(mine))
	}
	for p := range doc.Paths {
		if strings.HasPrefix(p, "/api/v1/fos/phone") && !mine[p] {
			t.Errorf("the contract documents %s, which doesn't exist", p)
		}
	}
}
