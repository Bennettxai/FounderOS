package connections_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// M10-B07: the check job; M10-B08: the Go API; M10-B09: bring-up steps;
// M10-A02: the agent tools.

func TestCheckJobTransitionsOnly(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.LLM.AnthropicKey = "sk-ant-job-000001" })
	a := e.tenant("job")
	ok := serveFixture(t, loadFixture(t, "llm", "ok"))
	e.s.SetBase("llm", ok.URL)
	jctx := platform.JobScope(context.Background(), a.ws, connections.JobType)
	transitions := func() int {
		return e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'connections.state_changed'`, a.ws)
	}
	sum, err := e.s.CheckWorkspace(jctx, connections.RecheckJob)
	if err != nil || sum.Checked != 1 || sum.Changed != 1 {
		t.Fatalf("first run %+v %v", sum, err)
	}
	if transitions() != 1 {
		t.Fatalf("transitions %d after key_saved -> live", transitions())
	}
	var data map[string]string
	var raw []byte
	_ = e.pool.QueryRow(context.Background(), `SELECT data FROM fos_activity WHERE workspace_id = $1 AND type = 'connections.state_changed'`, a.ws).Scan(&raw)
	_ = json.Unmarshal(raw, &data)
	if data["slug"] != "llm" || data["from"] != "key_saved" || data["to"] != "live" {
		t.Fatalf("event data %v", data)
	}
	// Fresh rows are skipped; a forced recheck that stays live writes nothing.
	if sum, _ := e.s.CheckWorkspace(jctx, connections.RecheckJob); sum.Checked != 0 {
		t.Fatalf("fresh row rechecked: %+v", sum)
	}
	if sum, _ := e.s.CheckWorkspace(jctx, 0); sum.Checked != 1 || sum.Changed != 0 || transitions() != 1 {
		t.Fatalf("live -> live wrote a transition: %+v, %d", sum, transitions())
	}
	// live -> error is one more.
	bad := serveFixture(t, loadFixture(t, "llm", "unauthorized"))
	e.s.SetBase("llm", bad.URL)
	if sum, _ := e.s.CheckWorkspace(jctx, 0); sum.Changed != 1 || transitions() != 2 {
		t.Fatalf("live -> error: %+v, %d", sum, transitions())
	}
	if sum, _ := e.s.CheckWorkspace(jctx, 0); sum.Changed != 0 || transitions() != 2 {
		t.Fatalf("error -> error wrote a transition: %+v", sum)
	}
	// The queue handler runs one workspace, and the schedule exists once.
	out, err := e.s.Handler()(context.Background(), map[string]interface{}{"workspace_id": a.ws.String()})
	if err != nil || out.(connections.JobSummary).Workspaces != 1 {
		t.Fatalf("handler %v %v", out, err)
	}
	for i := 0; i < 2; i++ {
		if err := connections.EnsureSchedule(context.Background(), e.pool, func(string) string { return "" }); err != nil {
			t.Fatal(err)
		}
	}
	if e.count(`SELECT count(*) FROM scheduled_jobs WHERE job_type = $1 AND cron_expression = '*/10 * * * *'`, connections.JobType) != 1 {
		t.Fatal("the check job isn't scheduled exactly once every 10 minutes")
	}
}

func TestCheckDedup(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.LLM.AnthropicKey = "sk-ant-dedup-00001" })
	a := e.tenant("dedup")
	f := loadFixture(t, "llm", "ok")
	f.DelayMS = 200
	srv := serveFixture(t, f)
	e.s.SetBase("llm", srv.URL)
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	var wg sync.WaitGroup
	var mu sync.Mutex
	busy := 0
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, err := e.s.CheckNow(ctx, "llm", "")
			if connections.IsBusy(err) {
				mu.Lock()
				busy++
				mu.Unlock()
			} else if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if got := srv.hits.Load(); got != 1 || busy != 5 {
		t.Fatalf("%d calls reached the provider, %d refused as busy; want 1 and 5", got, busy)
	}
	// The on-read recheck never blocks the response and is deduplicated too.
	e.exec(`UPDATE fos_connection_status SET checked_at = now() - interval '2 minutes' WHERE workspace_id = $1`, a.ws)
	e.s.SetCheckOnRead(true)
	start := time.Now()
	for i := 0; i < 3; i++ {
		want(t, e.do("GET", base, &a.member, a.ws, nil), 200)
	}
	if time.Since(start) > 150*time.Millisecond*3 {
		t.Fatalf("the reads waited on the check")
	}
	e.s.Wait()
	if got := srv.hits.Load(); got != 2 {
		t.Fatalf("on-read rechecks reached the provider %d times, want 1 more", got-1)
	}
}

func TestRequire503Shape(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("require")
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	err := e.s.Require(ctx, "zernio")
	var pe *platform.Error
	if !errors.As(err, &pe) || pe.Status != 503 || pe.Code != "not_configured" || pe.Message != "Zernio is not set up" || pe.Setup != "/connections#zernio" {
		t.Fatalf("Require: %#v", err)
	}
	if d, _ := pe.Detail.(map[string]string); d["slug"] != "zernio" {
		t.Fatalf("detail %v", pe.Detail)
	}
	// The wire shape modules return through platform.Fail.
	rec := e.failBody(err)
	if rec["error"].(map[string]any)["code"] != "not_configured" || rec["error"].(map[string]any)["setup"] != "/connections#zernio" {
		t.Fatalf("wire %v", rec)
	}
	// Aliases resolve; a key makes it usable; an unknown slug is a 404.
	if err := e.s.Require(ctx, "ghl"); err == nil {
		t.Fatal("ghl is not set up")
	}
	e.vars.set("ZERNIO_API_KEY", "zernio-key-123456")
	if err := e.s.Require(ctx, "zernio"); err != nil {
		t.Fatalf("Key saved is usable: %v", err)
	}
	if err := e.s.Require(ctx, "nope"); !errors.As(err, &pe) || pe.Status != 404 {
		t.Fatalf("unknown slug: %v", err)
	}
}

func (e *env) failBody(err error) map[string]any {
	e.t.Helper()
	g := gin.New()
	g.GET("/x", func(c *gin.Context) { platform.Fail(c, err) })
	req, _ := http.NewRequest("GET", "/x", nil)
	w := httptest.NewRecorder()
	g.ServeHTTP(w, req)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return out
}

func TestCredentialPrecedence(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.OE.URL, c.OE.BootstrapKey = "http://oe.local", "oe-install-key-1" })
	a := e.tenant("precedence")
	ctx := as(a.ws, a.admin, platform.RoleAdmin)
	if _, err := e.s.Credential(ctx, "stripe", "STRIPE_SECRET_KEY"); err == nil {
		t.Fatal("no key anywhere, yet a credential")
	}
	e.vars.set("STRIPE_SECRET_KEY", "sk_test_install_000")
	if v, _ := e.s.Credential(ctx, "stripe", "STRIPE_SECRET_KEY"); v.Reveal() != "sk_test_install_000" {
		t.Fatal("install env not used")
	}
	want(t, e.do("PUT", base+"/payments/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"STRIPE_SECRET_KEY": "sk_test_workspace_00"}}), 200)
	if v, _ := e.s.Credential(ctx, "stripe", "STRIPE_SECRET_KEY"); v.Reveal() != "sk_test_workspace_00" {
		t.Fatal("the workspace key doesn't win over the install's")
	}
	if d := e.entry(a, &a.admin, "stripe"); d.Source == nil || *d.Source != "workspace" {
		t.Fatalf("source %v", d.Source)
	}
	// Install scope: env only, even with a stray workspace row.
	e.exec(`INSERT INTO fos_workspace_secrets (workspace_id, slug, name, ciphertext, nonce) VALUES ($1, 'optimalengine', 'OPTIMAL_BOOTSTRAP_KEY', '\x00', '\x00')`, a.ws)
	if v, err := e.s.Credential(ctx, "oe", "OPTIMAL_BOOTSTRAP_KEY"); err != nil || v.Reveal() != "oe-install-key-1" {
		t.Fatalf("install scope: %v", err)
	}
	if d := e.entry(a, &a.admin, "optimalengine"); d.Source == nil || *d.Source != "install" {
		t.Fatalf("OE source %v", d.Source)
	}
	// Another workspace sees none of it.
	b := e.tenant("precedence-b")
	e.vars.set("STRIPE_SECRET_KEY", "")
	if _, err := e.s.Credential(as(b.ws, b.admin, platform.RoleAdmin), "stripe", "STRIPE_SECRET_KEY"); err == nil {
		t.Fatal("workspace B read A's key")
	}
}

func TestCapabilitySlug(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) {
		c.CINTEL.URL, c.CINTEL.InternalKey = "http://cintel.local", "cintel-internal-key-000000000000000001"
	})
	a := e.tenant("caps")
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	f := loadFixture(t, "contentlab", "ok")
	det := f.Routes["/api/v1/health/details"]
	det.Body = []byte(`{"status":"ok","checks":{"apify":{"status":"ok"},"gemini":{"status":"down","message":"GEMINI_API_KEY is not set"}}}`)
	f.Routes["/api/v1/health/details"] = det
	srv := serveFixture(t, f)
	e.s.SetBase("contentlab", srv.URL)
	if st, _, err := e.s.CheckNow(ctx, "cintel", ""); err != nil || st != connections.StateLive {
		t.Fatalf("contentlab: %s %v", st, err)
	}
	apify, _ := e.s.Status(ctx, "contentlab.apify")
	gemini, _ := e.s.Status(ctx, "contentlab.gemini")
	if apify.State != connections.StateLive || !apify.Usable || gemini.State != connections.StateError || gemini.Usable || gemini.Detail != "GEMINI_API_KEY is not set" {
		t.Fatalf("apify %+v gemini %+v", apify, gemini)
	}
	if err := e.s.Require(ctx, "contentlab.gemini"); err == nil {
		t.Fatal("Require passed a failing capability")
	}
	if err := e.s.Require(ctx, "contentlab.apify"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Status(ctx, "contentlab.nope"); err == nil {
		t.Fatal("unknown capability resolved")
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'connections.state_changed' AND data->>'capability' = 'gemini'`, a.ws) != 1 {
		t.Fatal("the capability transition wasn't recorded")
	}
}

func TestKeysStepsRegistered(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.LLM.AnthropicKey = "sk-ant-steps-00001" })
	connections.RegisterSteps(e.d)
	got := map[string]settings.Step{}
	for _, st := range settings.From(e.d).Steps() {
		got[st.ID] = st
	}
	wantSteps := map[string]bool{"keys.llm": true, "keys.optimalengine": true, "keys.miosa": false, "keys.gmail": false, "keys.stripe": false, "keys.zernio": false}
	if len(connections.StepIDs()) != len(wantSteps) {
		t.Fatalf("step ids %v", connections.StepIDs())
	}
	for id, required := range wantSteps {
		st, ok := got[id]
		if !ok || st.Required != required || st.Kind != settings.StepAuto || st.Module != "connections" || st.SetupSlug == "" {
			t.Fatalf("%s: %+v (registered %v)", id, st, ok)
		}
	}
	// It ticks itself: Key saved isn't verified; Live is.
	a := e.tenant("steps")
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	ok, detail, err := got["keys.llm"].Verify(ctx)
	if err != nil || ok || detail == "" {
		t.Fatalf("Key saved verified: %v %q %v", ok, detail, err)
	}
	srv := serveFixture(t, loadFixture(t, "llm", "ok"))
	e.s.SetBase("llm", srv.URL)
	if _, _, err := e.s.CheckNow(ctx, "llm", ""); err != nil {
		t.Fatal(err)
	}
	if ok, _, err := got["keys.llm"].Verify(ctx); err != nil || !ok {
		t.Fatalf("Live didn't verify: %v %v", ok, err)
	}
	// Settings reads M10's honest state through UseConnections.
	want(t, e.do("GET", "/api/v1/fos/settings/setup", &a.member, a.ws, nil), 200)
}

func TestConnectionsToolsReadOnly(t *testing.T) {
	e := newEnv(t)
	tools := e.s.Tools()
	names := map[string]bool{}
	for _, tl := range tools {
		names[tl.Name] = true
		if tl.Class != platform.ClassRead {
			t.Errorf("%s is %s; every M10 tool is read", tl.Name, tl.Class)
		}
	}
	if len(tools) != 3 || !names["connections_list"] || !names["connections_get"] || !names["connections_test"] {
		t.Fatalf("tools %v", names)
	}
	declared := 0
	for _, ti := range e.d.Tools.All() {
		if ti.Module == "connections" {
			declared++
			if ti.Class != platform.ClassRead {
				t.Errorf("declared %s as %s", ti.Name, ti.Class)
			}
		}
	}
	if declared != 3 {
		t.Fatalf("declared %d", declared)
	}
	// The get tool never carries fields or key endings.
	a := e.tenant("tools")
	want(t, e.do("PUT", base+"/attio/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": "attio-tool-key-123456"}}), 200)
	for _, tl := range tools {
		if tl.Name != "connections_get" {
			continue
		}
		out, err := tl.Run(as(a.ws, a.member, platform.RoleMember), json.RawMessage(`{"slug":"attio"}`))
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(out)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		if _, has := m["fields"]; has || containsAny(string(raw), "3456", "last4", "attio-tool-key") {
			t.Fatalf("connections_get leaked: %s", raw)
		}
		if m["setup_href"] != "/connections#attio" {
			t.Fatalf("no Set up href: %s", raw)
		}
	}
}

func containsAny(s string, subs ...string) bool {
	for _, x := range subs {
		if x != "" && strings.Contains(s, x) {
			return true
		}
	}
	return false
}
