package usage_test

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
	"gopkg.in/yaml.v3"
)

// M11 P6: the ledger views (B07), LLM (B08), owner view (B09), billing
// (B10), export, repair and retention (B11), credits, and the contract
// and permission tests for the new routes (A03, A04).

const U = "/api/v1/fos/usage"

type ev struct {
	at        time.Time
	kind      string
	cents     *float64
	agent     *string
	computer  *uuid.UUID
	person    string
	module    string
	model     string
	tokensIn  int64
	tokensOut int64
	credits   *float64
}

// put inserts one event as written (the rollup trigger keeps rollups).
func (e *env) put(x ev) {
	e.t.Helper()
	if x.kind == "" {
		x.kind = "other"
	}
	var tin, tout *int64
	if x.tokensIn > 0 {
		tin, tout = &x.tokensIn, &x.tokensOut
	}
	e.exec(`INSERT INTO fos_usage_events (workspace_id, at, kind, quantity, unit, cost_cents, credits, agent_id, computer_id, module, user_id,
		provider, model, tokens_in, tokens_out) VALUES ($1, $2, $3, 1, 'item', $4, $5, $6::uuid, $7, nullif($8, ''), nullif($9, ''), 'test', nullif($10, ''), $11, $12)`,
		e.ws, x.at, x.kind, x.cents, x.credits, x.agent, x.computer, x.module, x.person, x.model, tin, tout)
}

func (e *env) agentRow(name string) string {
	e.t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, $2, $3) RETURNING id::text`,
		e.ws, "a-"+uuid.NewString()[:8], name).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func num(v any) float64 {
	f, _ := v.(float64)
	return f
}

// ---- B07 ----

func TestPeriodBoundsDayWeekMonth(t *testing.T) {
	at := time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC) // a Sunday
	for _, c := range []struct {
		kind       string
		start, end string
	}{
		{"day", "2026-11-15", "2026-11-16"},
		{"week", "2026-11-09", "2026-11-16"},
		{"month", "2026-11-01", "2026-12-01"},
	} {
		s, e := usage.PeriodBounds(c.kind, at, time.UTC)
		if s.Format("2006-01-02") != c.start || e.Format("2006-01-02") != c.end {
			t.Errorf("%s: %s to %s", c.kind, s, e)
		}
	}
	ny, _ := time.LoadLocation("America/New_York")
	s, e := usage.PeriodBounds("day", time.Date(2026, 11, 1, 12, 0, 0, 0, ny), ny)
	if e.Sub(s) != 25*time.Hour {
		t.Errorf("the day DST ends is %v long", e.Sub(s))
	}
	env := newEnv(t)
	r := env.call(http.MethodGet, U+"/summary?period=week&at=2026-11-11", &env.owner, nil)
	p := r.body["period"].(map[string]any)
	if r.status != 200 || p["start"] != "2026-11-09T00:00:00Z" || p["label"] != "9 to 15 November 2026" || p["kind"] != "week" {
		t.Fatalf("summary period %d %s", r.status, r.raw)
	}
	if r := env.call(http.MethodGet, U+"/summary?period=year", &env.owner, nil); r.status != 400 {
		t.Fatalf("bad period %d", r.status)
	}
	if r := env.call(http.MethodGet, U+"/summary?at=11-11-2026", &env.owner, nil); r.status != 400 {
		t.Fatalf("bad at %d", r.status)
	}
}

func TestHalfHourTZEdges(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_workspace_profile (workspace_id, timezone) VALUES ($1, 'Asia/Kolkata')`, e.ws)
	for _, x := range []struct {
		at    string
		cents float64
	}{
		{"2026-11-14T18:20:00Z", 1},    // 23:50 on the 14th, local: outside
		{"2026-11-14T18:40:00Z", 10},   // 00:10 on the 15th: inside
		{"2026-11-15T09:00:00Z", 100},  // midday: inside
		{"2026-11-15T18:20:00Z", 1000}, // 23:50 on the 15th: inside
		{"2026-11-15T18:40:00Z", 5},    // 00:10 on the 16th: outside
	} {
		at, _ := time.Parse(time.RFC3339, x.at)
		e.put(ev{at: at, cents: f(x.cents)})
	}
	r := e.call(http.MethodGet, U+"/summary?period=day&at=2026-11-15", &e.owner, nil)
	if tot := r.body["total"].(map[string]any); num(tot["cents"]) != 1110 {
		t.Fatalf("day total %v (%s)", tot, r.raw)
	}
	s := e.call(http.MethodGet, U+"/series?period=day&at=2026-11-15&by=kind", &e.owner, nil)
	sum := 0.0
	for _, b := range s.body["buckets"].([]any) {
		for _, v := range b.(map[string]any)["values"].(map[string]any) {
			sum += num(v)
		}
	}
	if sum != 1110 || len(s.body["buckets"].([]any)) != 24 {
		t.Fatalf("series sum %v over %d buckets", sum, len(s.body["buckets"].([]any)))
	}
	w := e.call(http.MethodGet, U+"/breakdown?period=week&at=2026-11-15&by=kind", &e.owner, nil)
	// The local week is Monday 9 to Sunday 15 November: the 23:50 on the
	// 14th is in, the 00:10 on the 16th is out.
	if tot := w.body["total"].(map[string]any); num(tot["cents"]) != 1111 {
		t.Fatalf("week total %v", tot)
	}
}

func TestBreakdownUnknownCounted(t *testing.T) {
	e := newEnv(t)
	a, b := e.agentRow("Alpha"), e.agentRow("Beta")
	gone := uuid.NewString()
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, cents: f(100), agent: &a})
	e.put(ev{at: at, agent: &a})
	e.put(ev{at: at, agent: &b})
	e.put(ev{at: at, cents: f(50)})
	e.put(ev{at: at, cents: f(7), agent: &gone})
	r := e.call(http.MethodGet, U+"/breakdown?period=month&by=agent", &e.manager, nil)
	if r.status != 200 {
		t.Fatalf("%d %s", r.status, r.raw)
	}
	rows := map[string]map[string]any{}
	for _, x := range r.body["rows"].([]any) {
		m := x.(map[string]any)
		rows[m["label"].(string)] = m
	}
	if num(rows["Alpha"]["cents"]) != 100 || num(rows["Alpha"]["unknown_count"]) != 1 {
		t.Errorf("Alpha %v", rows["Alpha"])
	}
	if rows["Beta"]["cents"] != nil || num(rows["Beta"]["unknown_count"]) != 1 || rows["Beta"]["share_pct"] == nil {
		t.Errorf("Beta %v", rows["Beta"])
	}
	if num(rows["No agent"]["cents"]) != 50 || rows["No agent"]["key"] != nil {
		t.Errorf("no agent %v", rows["No agent"])
	}
	if rows["Deleted agent"]["deleted"] != true {
		t.Errorf("deleted agent %v", rows["Deleted agent"])
	}
	tot := r.body["total"].(map[string]any)
	if num(tot["cents"]) != 157 || num(tot["unknown_count"]) != 2 {
		t.Fatalf("total %v", tot)
	}
	// Drill into Alpha's events.
	ev := e.call(http.MethodGet, U+"/events?period=month&filter[agent]="+a, &e.manager, nil)
	if items := ev.body["items"].([]any); len(items) != 2 || items[0].(map[string]any)["labels"].(map[string]any)["agent"] != "Alpha" {
		t.Fatalf("drilldown events %s", ev.raw)
	}
	// "No agent" drills with an empty key.
	if none := e.call(http.MethodGet, U+"/events?period=month&filter[agent]=", &e.manager, nil); len(none.body["items"].([]any)) != 1 {
		t.Fatalf("no-agent events %s", none.raw)
	}
	if bad := e.call(http.MethodGet, U+"/breakdown?by=galaxy", &e.manager, nil); bad.status != 400 {
		t.Fatalf("bad by %d", bad.status)
	}
}

func TestShareNullWhenTotalUnknown(t *testing.T) {
	e := newEnv(t)
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, kind: "apify"})
	e.put(ev{at: at, kind: "llm"})
	r := e.call(http.MethodGet, U+"/breakdown?period=month&by=kind", &e.owner, nil)
	if tot := r.body["total"].(map[string]any); tot["cents"] != nil || num(tot["unknown_count"]) != 2 {
		t.Fatalf("total %v", tot)
	}
	for _, x := range r.body["rows"].([]any) {
		m := x.(map[string]any)
		if m["share_pct"] != nil || m["cents"] != nil {
			t.Errorf("row %v", m)
		}
	}
	e.put(ev{at: at, kind: "apify", cents: f(30)})
	e.put(ev{at: at, kind: "llm", cents: f(10)})
	r = e.call(http.MethodGet, U+"/breakdown?period=month&by=kind", &e.owner, nil)
	total := 0.0
	for _, x := range r.body["rows"].([]any) {
		total += num(x.(map[string]any)["share_pct"])
	}
	if total < 99.99 || total > 100.01 {
		t.Fatalf("shares sum to %v", total)
	}
	s := e.call(http.MethodGet, U+"/summary", &e.owner, nil)
	if num(s.body["total"].(map[string]any)["cents"]) != 40 || len(s.body["by_kind"].([]any)) != 2 {
		t.Fatalf("summary %s", s.raw)
	}
}

func TestMemberSeesOwnOnly(t *testing.T) {
	e := newEnv(t)
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, cents: f(5), person: e.member.ID})
	e.put(ev{at: at, cents: f(500), person: e.manager.ID})
	e.put(ev{at: at, cents: f(50)})
	m := e.call(http.MethodGet, U+"/summary", &e.member, nil)
	if m.body["scope"] != "you" || num(m.body["total"].(map[string]any)["cents"]) != 5 {
		t.Fatalf("member summary %s", m.raw)
	}
	b := e.call(http.MethodGet, U+"/breakdown?by=person", &e.member, nil)
	if rows := b.body["rows"].([]any); len(rows) != 1 {
		t.Fatalf("member breakdown %s", b.raw)
	}
	if evs := e.call(http.MethodGet, U+"/events", &e.member, nil); len(evs.body["items"].([]any)) != 1 {
		t.Fatalf("member events %s", evs.raw)
	}
	// A member's filter can't widen the scope.
	if evs := e.call(http.MethodGet, U+"/events?filter[person]="+e.manager.ID, &e.member, nil); len(evs.body["items"].([]any)) != 1 ||
		evs.body["items"].([]any)[0].(map[string]any)["user_id"] != e.member.ID {
		t.Fatalf("member widened scope %s", evs.raw)
	}
	mg := e.call(http.MethodGet, U+"/summary", &e.manager, nil)
	if mg.body["scope"] != "workspace" || num(mg.body["total"].(map[string]any)["cents"]) != 555 {
		t.Fatalf("manager summary %s", mg.raw)
	}
}

// ---- B08 ----

func TestLLMByModelAndAgent(t *testing.T) {
	e := newEnv(t)
	a, b := e.agentRow("Writer"), e.agentRow("Reader")
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, kind: "llm", cents: f(3), agent: &a, model: "claude-sonnet-5-5", tokensIn: 1000, tokensOut: 200})
	e.put(ev{at: at, kind: "llm", cents: f(2), agent: &a, model: "claude-sonnet-5-5", tokensIn: 500, tokensOut: 100})
	e.put(ev{at: at, kind: "llm", cents: f(1), agent: &b, model: "claude-haiku-5-5", tokensIn: 300, tokensOut: 30})
	e.put(ev{at: at, kind: "compute", cents: f(99)})
	r := e.call(http.MethodGet, U+"/llm?by=model", &e.owner, nil)
	rows := r.body["rows"].([]any)
	if r.status != 200 || len(rows) != 2 {
		t.Fatalf("by model %d %s", r.status, r.raw)
	}
	top := rows[0].(map[string]any)
	if top["key"] != "claude-sonnet-5-5" || num(top["calls"]) != 2 || num(top["tokens_in"]) != 1500 || num(top["tokens_out"]) != 300 || num(top["cents"]) != 5 {
		t.Fatalf("sonnet row %v", top)
	}
	if num(r.body["total"].(map[string]any)["cents"]) != 6 || !strings.Contains(r.body["note"].(string), "Claude subscription") {
		t.Fatalf("total %s", r.raw)
	}
	g := e.call(http.MethodGet, U+"/llm?by=agent", &e.owner, nil)
	labels := []string{}
	for _, x := range g.body["rows"].([]any) {
		labels = append(labels, x.(map[string]any)["label"].(string))
	}
	if strings.Join(labels, ",") != "Writer,Reader" {
		t.Fatalf("by agent %v", labels)
	}
	tokens := int64(0)
	for _, bk := range r.body["buckets"].([]any) {
		tokens += int64(num(bk.(map[string]any)["tokens_in"]))
	}
	if tokens != 1800 {
		t.Fatalf("tokens over time %d", tokens)
	}
}

func TestUnpricedModelsListed(t *testing.T) {
	e := newEnv(t)
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, kind: "llm", model: "mystery-model", tokensIn: 10, tokensOut: 10})
	e.put(ev{at: at, kind: "llm", cents: f(1), model: "claude-haiku-5-5", tokensIn: 10, tokensOut: 10})
	r := e.call(http.MethodGet, U+"/llm", &e.owner, nil)
	if um := r.body["unpriced_models"].([]any); len(um) != 1 || um[0] != "mystery-model" {
		t.Fatalf("unpriced %v", r.body["unpriced_models"])
	}
	for _, x := range r.body["rows"].([]any) {
		m := x.(map[string]any)
		if m["key"] == "mystery-model" && m["cents"] != nil {
			t.Fatalf("unpriced model has a cost: %v", m)
		}
	}
}

// ---- B09 ----

func TestOwnerViewShape(t *testing.T) {
	e := newEnv(t)
	at := e.clock().Add(-time.Hour)
	agents := []string{e.agentRow("One"), e.agentRow("Two"), e.agentRow("Three"), e.agentRow("Four")}
	for i, a := range agents {
		a := a
		e.put(ev{at: at, cents: f(float64(10 * (i + 1))), agent: &a, module: "studio", person: e.manager.ID})
	}
	c := e.computer("Box", "none", nil)
	e.put(ev{at: at, kind: "compute", cents: f(70), computer: &c})
	// Last month to the same day.
	e.put(ev{at: time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC), cents: f(9)})
	e.put(ev{at: time.Date(2026, 10, 20, 0, 0, 0, 0, time.UTC), cents: f(900)})
	e.budget("workspace", nil, 100, 80, true)
	e.budget("kind", str("apify"), 1000, 80, true)
	r := e.call(http.MethodGet, U+"/owner", &e.owner, nil)
	if r.status != 200 {
		t.Fatalf("%d %s", r.status, r.raw)
	}
	m := r.body["month"].(map[string]any)
	if num(m["spent"].(map[string]any)["cents"]) != 170 || num(m["last_month_to_date"].(map[string]any)["cents"]) != 9 || m["start"] != "2026-11-01T00:00:00Z" {
		t.Fatalf("month %v", m)
	}
	top := r.body["top"].(map[string]any)
	ag := top["agents"].([]any)
	if len(ag) != 3 || ag[0].(map[string]any)["label"] != "Four" {
		t.Fatalf("top agents %v", ag)
	}
	if cs := top["computers"].([]any); len(cs) != 1 || cs[0].(map[string]any)["label"] != "Box" {
		t.Fatalf("top computers %v", cs)
	}
	if ms := top["modules"].([]any); len(ms) == 0 || ms[0].(map[string]any)["label"] != "Studio" {
		t.Fatalf("top modules %v", ms)
	}
	if bs := r.body["budgets"].([]any); len(bs) != 1 || bs[0].(map[string]any)["level"] != "over" {
		t.Fatalf("budgets at risk %v", bs)
	}
	if cr := r.body["credits"].(map[string]any); cr["state"] != "fake" || num(cr["balance_credits"]) != 99310 {
		t.Fatalf("credits %v", cr)
	}
	if b := r.body["billing"].(map[string]any); b["state"] != "not_set_up" {
		t.Fatalf("billing %v", b)
	}
}

func TestOwnerViewBillingNullBelowAdmin(t *testing.T) {
	e := newEnv(t)
	if r := e.call(http.MethodGet, U+"/owner", &e.manager, nil); r.status != 200 || r.body["billing"] != nil {
		t.Fatalf("manager %d %s", r.status, r.raw)
	}
	if r := e.call(http.MethodGet, U+"/owner", &e.admin, nil); r.body["billing"] == nil {
		t.Fatal("admin has no billing")
	}
	if r := e.call(http.MethodGet, U+"/owner", &e.member, nil); r.status != 403 {
		t.Fatalf("member %d", r.status)
	}
}

func TestOwnerViewEmptyWorkspace(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodGet, U+"/owner", &e.owner, nil)
	spent := r.body["month"].(map[string]any)["spent"].(map[string]any)
	if r.status != 200 || spent["cents"] != nil || num(spent["unknown_count"]) != 0 {
		t.Fatalf("empty month %s", r.raw)
	}
	top := r.body["top"].(map[string]any)
	for _, k := range []string{"agents", "computers", "people", "modules"} {
		if len(top[k].([]any)) != 0 {
			t.Errorf("%s %v", k, top[k])
		}
	}
	for _, p := range []string{"/summary", "/breakdown", "/series", "/events", "/llm", "/credits", "/billing"} {
		if r := e.call(http.MethodGet, U+p, &e.owner, nil); r.status != 200 {
			t.Errorf("GET %s on a fresh workspace: %d %s", p, r.status, r.raw)
		}
	}
	if r := e.call(http.MethodGet, U+"/summary", &e.owner, nil); r.body["total"].(map[string]any)["cents"] != nil {
		t.Fatalf("fresh summary total %s", r.raw)
	}
}

// ---- credits ----

func TestCreditsSharedAndRefresh(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodGet, U+"/credits", &e.manager, nil)
	if r.status != 200 || r.body["state"] != "fake" || r.body["shared"] != true || num(r.body["balance_credits"]) != 99310 ||
		num(r.body["approx_cents"]) != 99310 || r.body["cents_per_credit_source"] != "1 credit = 1 cent (read 2026-10-25)" {
		t.Fatalf("credits %d %s", r.status, r.raw)
	}
	if r.body["unmapped_credits"] != nil {
		t.Fatal("a manager sees unmapped credits")
	}
	if o := e.call(http.MethodGet, U+"/credits", &e.owner, nil); o.body["unmapped_credits"] == nil {
		t.Fatalf("owner unmapped %s", o.raw)
	}
	if m := e.call(http.MethodGet, U+"/credits", &e.member, nil); m.status != 403 {
		t.Fatalf("member %d", m.status)
	}
	if r := e.call(http.MethodPost, U+"/credits/refresh", &e.manager, nil); r.status != 202 {
		t.Fatalf("refresh %d %s", r.status, r.raw)
	}
	if r := e.call(http.MethodPost, U+"/credits/refresh", &e.manager, nil); r.status != 429 {
		t.Fatalf("second refresh %d", r.status)
	}
	e.set(e.clock().Add(2 * time.Hour))
	if s := e.call(http.MethodGet, U+"/credits", &e.manager, nil); s.body["stale"] != true {
		t.Fatalf("stale %s", s.raw)
	}
}

func TestCreditsNotSetUp(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{"llm": true} })
	r := e.call(http.MethodGet, U+"/credits", &e.manager, nil)
	if r.status != 200 || r.body["state"] != "not_set_up" || r.body["setup"] != "/connections#miosa" || r.body["balance_credits"] != nil {
		t.Fatalf("credits %s", r.raw)
	}
	if r := e.call(http.MethodPost, U+"/credits/refresh", &e.manager, nil); r.status != 503 {
		t.Fatalf("refresh %d", r.status)
	}
}

// ---- B10 billing ----

func TestBillingNotSetUp503(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodGet, U+"/billing", &e.admin, nil)
	if r.status != 200 || r.body["state"] != "not_set_up" || r.body["setup"] != "/connections#stripe" {
		t.Fatalf("billing %s", r.raw)
	}
	for _, c := range []struct{ m, p string }{{http.MethodGet, "/billing/invoices"}, {http.MethodPost, "/billing/portal"}} {
		if r := e.call(c.m, U+c.p, &e.owner, map[string]any{}); r.status != 503 {
			t.Errorf("%s %s: %d", c.m, c.p, r.status)
		}
	}
	if r := e.checkout("pro", "", "k1"); r.status != 503 {
		t.Errorf("checkout %d", r.status)
	}
	if code := e.stripeHook([]byte(`{}`), ""); code != 400 {
		t.Errorf("unsigned hook %d", code)
	}
	if code := e.stripeHook([]byte(`{}`), "t=1,v1=x"); code != 503 {
		t.Errorf("signed hook with no secret %d", code)
	}
}

func (e *env) checkout(plan, token, key string) resp {
	body := map[string]any{"plan": plan}
	if token != "" {
		body["confirm_token"] = token
	}
	return e.callH(http.MethodPost, U+"/billing/checkout", &e.owner, body, "Idempotency-Key", key)
}

func (e *env) callH(method, path string, u *fostest.User, body any, headers ...string) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(mustJSON(body)))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = jsonUnmarshal(w.Body.Bytes(), &out.body)
	return out
}

func (e *env) stripeHook(body []byte, sig string) int {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/fos-hooks/stripe", strings.NewReader(string(body)))
	if sig != "" {
		req.Header.Set("Stripe-Signature", sig)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w.Code
}

func (e *env) later() { e.set(e.clock().Add(2 * time.Minute)) }

func TestBillingFakeScenarios(t *testing.T) {
	e := newEnv(t)
	fake := usage.NewStripeFake(false)
	e.u.SetStripe(fake, true)
	r := e.call(http.MethodGet, U+"/billing", &e.admin, nil)
	if r.body["state"] != "fake" || r.body["plan"] != "pro" || r.body["status"] != "active" || r.body["test_mode"] != true ||
		num(r.body["price"].(map[string]any)["amount"]) != 4900 || len(r.body["plans"].([]any)) != 3 {
		t.Fatalf("ok: %s", r.raw)
	}
	if inv := e.call(http.MethodGet, U+"/billing/invoices", &e.admin, nil); len(inv.body["items"].([]any)) != 3 {
		t.Fatalf("invoices %s", inv.raw)
	}
	if p := e.call(http.MethodPost, U+"/billing/portal", &e.owner, map[string]any{}); p.status != 200 || !strings.HasPrefix(p.body["url"].(string), "https://billing.stripe.test/") {
		t.Fatalf("portal %d %s", p.status, p.raw)
	}
	if p := e.call(http.MethodPost, U+"/billing/portal", &e.admin, map[string]any{}); p.status != 403 {
		t.Fatalf("admin portal %d", p.status)
	}
	if c := e.checkout("growth", "", "k-sub"); c.status != 409 || !strings.Contains(c.raw, "already_subscribed") {
		t.Fatalf("checkout while subscribed %d %s", c.status, c.raw)
	}
	fake.SetMode(usage.StripePastDue)
	e.later()
	if r := e.call(http.MethodGet, U+"/billing", &e.admin, nil); r.body["status"] != "past_due" {
		t.Fatalf("past due %s", r.raw)
	}
	// no_customer, in a workspace whose account was never made.
	e2 := newEnv(t)
	f2 := usage.NewStripeFake(false)
	f2.SetMode(usage.StripeNoCustomer)
	e2.u.SetStripe(f2, true)
	if r := e2.call(http.MethodGet, U+"/billing", &e2.admin, nil); r.body["status"] != "none" || r.body["has_customer"] != false {
		t.Fatalf("no customer %s", r.raw)
	}
	if p := e2.call(http.MethodPost, U+"/billing/portal", &e2.owner, map[string]any{}); p.status != 409 || !strings.Contains(p.raw, "no_customer") {
		t.Fatalf("portal without customer %d %s", p.status, p.raw)
	}
	first := e2.checkout("pro", "", "k-a")
	d, _ := first.body["error"].(map[string]any)
	if first.status != 412 || d == nil || !strings.Contains(first.raw, "Pro costs $49.00 a month") {
		t.Fatalf("checkout 412 %d %s", first.status, first.raw)
	}
	tok := d["detail"].(map[string]any)["confirm_token"].(string)
	if c := e2.checkout("growth", tok, "k-b"); c.status != 412 {
		t.Fatalf("a pro token bought growth: %d", c.status)
	}
	done := e2.checkout("pro", tok, "k-c")
	if done.status != 200 || !strings.HasPrefix(done.body["url"].(string), "https://checkout.stripe.test/") {
		t.Fatalf("checkout %d %s", done.status, done.raw)
	}
	if e2.count(`SELECT count(*) FROM fos_billing_accounts WHERE workspace_id = $1 AND stripe_customer_id IS NOT NULL`, e2.ws) != 1 {
		t.Fatal("no customer kept")
	}
	if e2.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'held'`, e2.ws) != 0 {
		t.Fatal("the checkout left a hold")
	}
	// error and not_configured.
	e3 := newEnv(t)
	f3 := usage.NewStripeFake(false)
	f3.Set("error")
	e3.u.SetStripe(f3, true)
	if r := e3.call(http.MethodGet, U+"/billing", &e3.admin, nil); r.body["state"] != "error" || r.body["sync_error"] == nil {
		t.Fatalf("error %s", r.raw)
	}
	f3.Set("not_configured")
	e3.later()
	if r := e3.call(http.MethodGet, U+"/billing", &e3.admin, nil); r.body["state"] != "not_set_up" {
		t.Fatalf("not configured %s", r.raw)
	}
}

func TestStripeWebhookSignatureAndDedupe(t *testing.T) {
	e := newEnv(t)
	e.u.SetStripe(usage.NewStripeFake(false), true)
	payload := []byte(`{"id":"evt_fos_1","object":"event","type":"customer.subscription.updated","api_version":"2025-03-31.basil",
		"data":{"object":{"id":"sub_1","object":"subscription","customer":"cus_x","status":"past_due","cancel_at_period_end":true,
		"metadata":{"fos_workspace_id":"` + e.ws.String() + `"},"items":{"data":[{"current_period_end":1798761600,"price":{"id":"price_fake_pro"}}]}}}}`)
	if code := e.stripeHook(payload, ""); code != 400 {
		t.Fatalf("unsigned %d", code)
	}
	if code := e.stripeHook(payload, "t=1,v1=deadbeef"); code != 400 {
		t.Fatalf("bad signature %d", code)
	}
	sig := usage.SignStripeFake(payload, time.Now())
	for i := 0; i < 2; i++ {
		if code := e.stripeHook(payload, sig); code != 204 {
			t.Fatalf("delivery %d: %d", i, code)
		}
	}
	var status, plan string
	var cancel bool
	if err := e.pool.QueryRow(context.Background(), `SELECT status, plan, cancel_at_period_end FROM fos_billing_accounts WHERE workspace_id = $1`, e.ws).Scan(&status, &plan, &cancel); err != nil {
		t.Fatal(err)
	}
	if status != "past_due" || plan != "pro" || !cancel {
		t.Fatalf("account %s %s %v", status, plan, cancel)
	}
	if n := e.count(`SELECT count(*) FROM fos_idempotency WHERE workspace_id = $1 AND key = 'stripe:evt_fos_1'`, e.ws); n != 1 {
		t.Fatalf("dedupe rows %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'billing.updated'`, e.ws); n != 1 {
		t.Fatalf("applied %d times", n)
	}
	inv := []byte(`{"id":"evt_fos_2","object":"event","type":"invoice.paid","api_version":"2025-03-31.basil","data":{"object":{"id":"in_9","object":"invoice",
		"customer":"cus_x","number":"FOS-9","status":"paid","amount_due":4900,"amount_paid":4900,"currency":"usd","created":1763164800}}}`)
	if code := e.stripeHook(inv, usage.SignStripeFake(inv, time.Now())); code != 204 {
		t.Fatalf("invoice %d", code)
	}
	e.exec(`UPDATE fos_billing_accounts SET stripe_customer_id = 'cus_x' WHERE workspace_id = $1`, e.ws)
	inv2 := []byte(strings.Replace(string(inv), "evt_fos_2", "evt_fos_3", 1))
	if code := e.stripeHook(inv2, usage.SignStripeFake(inv2, time.Now())); code != 204 {
		t.Fatalf("invoice by customer %d", code)
	}
	if n := e.count(`SELECT count(*) FROM fos_billing_invoices WHERE workspace_id = $1 AND stripe_invoice_id = 'in_9'`, e.ws); n != 1 {
		t.Fatalf("invoice rows %d", n)
	}
}

func TestCheckoutLiveSpendOff(t *testing.T) {
	e := newEnv(t)
	f := usage.NewStripeFake(true)
	f.SetMode(usage.StripeNoCustomer)
	e.u.SetStripe(f, true)
	if r := e.checkout("pro", "", "live-1"); r.status != 409 || !strings.Contains(r.raw, "live_spend_off") {
		t.Fatalf("live checkout %d %s", r.status, r.raw)
	}
	// The portal and invoices still read with a live key.
	if r := e.call(http.MethodGet, U+"/billing/invoices", &e.admin, nil); r.status != 200 {
		t.Fatalf("invoices %d", r.status)
	}
}

// ---- B11 ----

func TestExportCSVMatchesEvents(t *testing.T) {
	e := newEnv(t)
	at := e.clock().Add(-time.Hour)
	e.put(ev{at: at, cents: f(12.5), kind: "llm", model: "m1", tokensIn: 5, tokensOut: 6})
	e.put(ev{at: at.Add(time.Minute), kind: "apify"})
	if r := e.call(http.MethodGet, U+"/export", &e.manager, nil); r.status != 403 {
		t.Fatalf("manager export %d", r.status)
	}
	req := httptest.NewRequest(http.MethodGet, U+"/export?format=csv", nil)
	req.AddCookie(e.admin.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/csv") {
		t.Fatalf("export %d %v", w.Code, w.Header())
	}
	recs, err := csv.NewReader(strings.NewReader(w.Body.String())).ReadAll()
	if err != nil || len(recs) != 3 || strings.Join(recs[0], ",") != strings.Join(usage.ExportHeader, ",") {
		t.Fatalf("csv %v %v", recs, err)
	}
	if recs[1][2] != "llm" || recs[1][5] != "12.5" || recs[1][14] != "m1" || recs[2][2] != "apify" || recs[2][5] != "" {
		t.Fatalf("rows %v", recs[1:])
	}
}

func TestRollupRepairFixesDrift(t *testing.T) {
	e := newEnv(t)
	day := time.Date(2026, 11, 14, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 6; i++ {
		e.put(ev{at: day.Add(time.Duration(i*3) * time.Hour), cents: f(float64(i + 1)), kind: []string{"llm", "apify"}[i%2]})
	}
	e.put(ev{at: day.Add(5 * time.Hour), kind: "llm"})
	e.exec(`UPDATE fos_usage_rollups SET known_cents = 999 WHERE workspace_id = $1 AND hour = $2`, e.ws, day)
	e.exec(`DELETE FROM fos_usage_rollups WHERE workspace_id = $1 AND hour = $2`, e.ws, day.Add(3*time.Hour))
	n, err := e.u.RepairDay(e.job(), day)
	if err != nil || n != 2 {
		t.Fatalf("drift %d %v", n, err)
	}
	var events, rolled float64
	var eu, ru int
	_ = e.pool.QueryRow(context.Background(), `SELECT coalesce(sum(cost_cents), 0)::float8, count(*) FILTER (WHERE cost_cents IS NULL) FROM fos_usage_events
		WHERE workspace_id = $1 AND at >= $2 AND at < $3`, e.ws, day, day.AddDate(0, 0, 1)).Scan(&events, &eu)
	_ = e.pool.QueryRow(context.Background(), `SELECT coalesce(sum(known_cents), 0)::float8, coalesce(sum(unknown_count), 0)::int FROM fos_usage_rollups
		WHERE workspace_id = $1 AND hour >= $2 AND hour < $3`, e.ws, day, day.AddDate(0, 0, 1)).Scan(&rolled, &ru)
	if events != rolled || eu != ru || events != 21 {
		t.Fatalf("events %v/%d rollups %v/%d", events, eu, rolled, ru)
	}
	if n, _ := e.u.RepairDay(e.job(), day); n != 0 {
		t.Fatalf("second repair found %d", n)
	}
}

func TestSnapshotRetention90d(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_credit_snapshots (workspace_id, polled_at, state) VALUES ($1, $2, 'live'), ($1, $3, 'live')`,
		e.ws, e.clock().Add(-91*24*time.Hour), e.clock().Add(-10*24*time.Hour))
	e.u.RetentionOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_credit_snapshots WHERE workspace_id = $1`, e.ws); n != 1 {
		t.Fatalf("snapshots left %d", n)
	}
}

// ---- A03, A04: contract and permissions ----

func contractOps(t *testing.T) map[string]struct {
	Class string `yaml:"x-action-class"`
	Role  string `yaml:"x-min-role"`
} {
	t.Helper()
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
	out := map[string]struct {
		Class string `yaml:"x-action-class"`
		Role  string `yaml:"x-min-role"`
	}{}
	for p, ops := range doc.Paths {
		for m, op := range ops {
			out[strings.ToUpper(m)+" "+p] = op
		}
	}
	return out
}

func checkContract(t *testing.T, e *env, match func(path string) bool, min int) {
	t.Helper()
	ops := contractOps(t)
	param := regexp.MustCompile(`:([A-Za-z_]+)`)
	ours := map[string]bool{}
	for _, r := range e.d.Routes.All() {
		if r.Module != usage.Module || !match(r.Path) {
			continue
		}
		k := r.Method + " " + param.ReplaceAllString(r.Path, "{$1}")
		ours[k] = true
		op, ok := ops[k]
		if !ok {
			t.Errorf("%s isn't in the contract", k)
			continue
		}
		if op.Class != string(r.Class) {
			t.Errorf("%s: class %q, route %q", k, op.Class, r.Class)
		}
		if r.Kind == platform.KindSession && op.Role != r.MinRole.String() {
			t.Errorf("%s: role %q, route %q", k, op.Role, r.MinRole)
		}
	}
	for k := range ops {
		p := k[strings.Index(k, " ")+1:]
		if match(p) && strings.HasPrefix(p, "/api/v1/fos") && !ours[k] {
			t.Errorf("the contract documents %s, which doesn't exist", k)
		}
	}
	if len(ours) < min {
		t.Fatalf("only %d routes", len(ours))
	}
}

// TestUsageRoutesMatchContract (M11-A03): ledger, models, credits, owner
// and export routes.
func TestUsageRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	checkContract(t, e, func(p string) bool {
		return strings.HasPrefix(p, "/api/v1/fos/usage") && !strings.HasPrefix(p, "/api/v1/fos/usage/billing")
	}, 13)
}

// TestBillingRoutesMatchContract (M11-A04): billing and the Stripe hook.
func TestBillingRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	checkContract(t, e, func(p string) bool {
		return strings.HasPrefix(p, "/api/v1/fos/usage/billing") || p == "/api/v1/fos-hooks/stripe"
	}, 5)
}

// TestUsageP6PermissionMatrix: every P6 route by every role (§5.1).
func TestUsageP6PermissionMatrix(t *testing.T) {
	e := newEnv(t)
	e.u.SetStripe(usage.NewStripeFake(false), true)
	cells := []struct {
		m, p string
		want [4]int // member, manager, admin, owner
	}{
		{http.MethodGet, "/summary", [4]int{200, 200, 200, 200}},
		{http.MethodGet, "/breakdown", [4]int{200, 200, 200, 200}},
		{http.MethodGet, "/series", [4]int{200, 200, 200, 200}},
		{http.MethodGet, "/events", [4]int{200, 200, 200, 200}},
		{http.MethodGet, "/llm", [4]int{200, 200, 200, 200}},
		{http.MethodGet, "/export", [4]int{403, 403, 200, 200}},
		{http.MethodGet, "/credits", [4]int{403, 200, 200, 200}},
		{http.MethodGet, "/owner", [4]int{403, 200, 200, 200}},
		{http.MethodGet, "/billing", [4]int{403, 403, 200, 200}},
		{http.MethodGet, "/billing/invoices", [4]int{403, 403, 200, 200}},
		{http.MethodPost, "/billing/portal", [4]int{403, 403, 403, 200}},
	}
	for _, c := range cells {
		for i, u := range []*fostest.User{&e.member, &e.manager, &e.admin, &e.owner} {
			if r := e.call(c.m, U+c.p, u, map[string]any{}); r.status != c.want[i] {
				t.Errorf("%s %s as %d: %d, want %d (%s)", c.m, c.p, i, r.status, c.want[i], r.raw)
			}
		}
	}
	for i, u := range []*fostest.User{&e.member, &e.manager, &e.admin} {
		if r := e.callH(http.MethodPost, U+"/billing/checkout", u, map[string]any{"plan": "pro"}, "Idempotency-Key", uuid.NewString()); r.status != 403 {
			t.Errorf("checkout as %d: %d", i, r.status)
		}
		if i == 0 {
			if r := e.call(http.MethodPost, U+"/credits/refresh", u, nil); r.status != 403 {
				t.Errorf("member refresh %d", r.status)
			}
		}
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

var jsonUnmarshal = json.Unmarshal
