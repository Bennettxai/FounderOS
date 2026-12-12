package demo_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// TestDemoStatesPresent (W12-23, W12-24, master §12 CR28): in the demo
// workspace the server reports the world's integrations as connected and
// each module's data as present, so the web (which never special-cases the
// demo) has no empty or not-set-up state to draw on a screen the world
// covers. Read back through the routes the screens call.
func TestDemoStatesPresent(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()

	// Connections: only the world's services, all Live; the sheet names no
	// provider call (a demo check calls nothing).
	c := e.call(http.MethodGet, "/api/v1/fos/connections", e.owner, d, nil)
	sm, _ := c.body["summary"].(map[string]any)
	if c.code != 200 || sm["live"].(float64) < 10 || sm["key_saved"].(float64) != 0 || sm["error"].(float64) != 0 || sm["not_set_up"].(float64) != 0 {
		t.Fatalf("connections summary %d %v", c.code, sm)
	}
	for _, it := range c.body["items"].([]any) {
		if st := it.(map[string]any)["state"]; st != "live" {
			t.Errorf("%v is %v on the board", it.(map[string]any)["slug"], st)
		}
	}
	if s := e.call(http.MethodGet, "/api/v1/fos/connections/slack", e.owner, d, nil); s.code != 200 || s.body["check_call"] != "" || s.body["state"] != "live" {
		t.Errorf("slack sheet %d %v %v", s.code, s.body["state"], s.body["check_call"])
	}

	// Brain: the ingest log that put the world's documents there.
	if b := e.call(http.MethodGet, "/api/v1/fos/brain/ingests", e.owner, d, nil); b.code != 200 || len(b.body["items"].([]any)) == 0 {
		t.Errorf("brain ingests %d %s", b.code, b.raw)
	}

	// Usage: the burn card has the official gauges the reporters read.
	if u := e.call(http.MethodGet, "/api/v1/fos/usage/burn", e.owner, d, nil); u.code != 200 || len(u.body["limits"].([]any)) == 0 {
		t.Errorf("burn limits %d %v", u.code, u.body["limits"])
	}

	// Home (CR28): this install has no MIOSA key and no fakes, as the media
	// pack's server had; the world's credits still read as connected, with
	// the world's own balance, on the spend card, the usage card's strip and
	// Usage's credits. The setup checklist's backup step is the world's: done.
	h := e.call(http.MethodGet, "/api/v1/fos/home?sections=spend,usage,checklist", e.owner, d, nil)
	if h.code != 200 {
		t.Fatalf("home %d %s", h.code, h.raw)
	}
	secs, _ := h.body["sections"].(map[string]any)
	section := func(name string) map[string]any {
		s, _ := secs[name].(map[string]any)
		data, _ := s["data"].(map[string]any)
		if data == nil {
			t.Fatalf("home %s: %v", name, s)
		}
		return data
	}
	spend := section("spend")
	credits, _ := spend["credits"].(map[string]any)
	if spend["credits_state"] != "ready" || credits == nil || credits["balance"] == nil || spend["credits_setup"] != nil {
		t.Errorf("home spend credits %v %v setup %v", spend["credits_state"], credits, spend["credits_setup"])
	}
	var seeded float64
	if err := e.pool.QueryRow(context.Background(), `SELECT balance_credits::float8 FROM fos_credit_snapshots WHERE workspace_id = $1
		ORDER BY polled_at DESC LIMIT 1`, d).Scan(&seeded); err != nil {
		t.Fatal(err)
	}
	if b, _ := credits["balance"].(float64); b != seeded || b <= 0 {
		t.Errorf("home credits balance %v, the world's latest snapshot %v", credits["balance"], seeded)
	}
	if cm, _ := section("usage")["compute_month"].(map[string]any); cm["state"] != "ready" || cm["credits"] == nil {
		t.Errorf("home usage compute_month %v", cm)
	}
	if u := e.call(http.MethodGet, "/api/v1/fos/usage/credits", e.owner, d, nil); u.code != 200 || u.body["state"] != "live" || u.body["balance_credits"] != seeded || u.body["setup"] != nil {
		t.Errorf("usage credits %d %v balance %v setup %v", u.code, u.body["state"], u.body["balance_credits"], u.body["setup"])
	}
	if r := e.call(http.MethodPost, "/api/v1/fos/usage/credits/refresh", e.owner, d, nil); r.code >= 300 {
		t.Errorf("credits refresh %d %s", r.code, r.raw)
	}
	// The setup steps (CR28; W12 §9 Q4: no people besides the owner): the
	// world's backups, its stored encryption key and its OAuth apps read
	// done (marked, as the owner marked them), and "A second person
	// joined" stays open, as for a solo founder, with no setup wording and
	// no Set up link: its action is People's invite. Settings' checklist
	// lists them all; Home's lists any it still shows, and with every
	// required step done Home drops the card, as for any finished business.
	want := map[string]string{"manual.backup": "marked", "manual.recovery": "marked", "manual.oauth_apps": "marked", "team.second_member": "open"}
	st := e.call(http.MethodGet, "/api/v1/fos/settings/setup", e.owner, d, nil)
	if st.code != 200 {
		t.Fatalf("settings setup %d %s", st.code, st.raw)
	}
	seen := map[string]bool{}
	for _, ph := range st.body["phases"].([]any) {
		for _, x := range ph.(map[string]any)["steps"].([]any) {
			s := x.(map[string]any)
			id, _ := s["id"].(string)
			w, ok := want[id]
			if !ok {
				continue
			}
			seen[id] = true
			if s["status"] != w {
				t.Errorf("settings setup %s is %v, want %s (%v)", id, s["status"], w, s["check"])
			}
			if id == "team.second_member" {
				words := strings.ToLower(fmt.Sprint(s["title"], " ", s["detail"], " ", s["why"], " ", s["check"]))
				if s["setup_slug"] != nil || strings.Contains(words, "set up") || strings.Contains(words, "not configured") || s["href"] != "/settings/people" {
					t.Errorf("the second-person step reads as setup: %v", s)
				}
			}
		}
	}
	for id := range want {
		if !seen[id] {
			t.Errorf("settings setup has no %s step", id)
		}
	}
	if cl, ok := secs["checklist"].(map[string]any); ok && cl != nil {
		data, _ := cl["data"].(map[string]any)
		steps, _ := data["steps"].([]any)
		for _, x := range steps {
			s := x.(map[string]any)
			if w, ok := want[s["id"].(string)]; ok && s["status"] != w {
				t.Errorf("home checklist %v is %v, want %s", s["id"], s["status"], w)
			}
			if s["setup"] != nil && s["id"] == "team.second_member" {
				t.Errorf("home's second-person step has a Set up link: %v", s)
			}
		}
	}

	// People: only the owner (W12 §9 Q4).
	if n := e.count(`SELECT count(*) FROM workspace_members WHERE workspace_id = $1`, d); n != 1 {
		t.Errorf("demo workspace members %d, want the owner only", n)
	}

	// The model: the install has no key, and the demo's calls go to the
	// scripted model (D25), so no agent needs setup and Blueprint can ask.
	a := e.call(http.MethodGet, "/api/v1/fos/agents?limit=100", e.owner, d, nil)
	items, _ := a.body["items"].([]any)
	if a.code != 200 || len(items) < 10 {
		t.Fatalf("agents %d %s", a.code, a.raw)
	}
	for _, it := range items {
		if m := it.(map[string]any); m["status"] == "needs_setup" {
			t.Errorf("agent %v needs setup", m["name"])
		}
	}

	// Agents: this week is busy, and no run finished in the future.
	week := e.count(`SELECT count(*) FROM fos_agent_runs WHERE workspace_id = $1 AND finished_at > now() - interval '7 days'`, d)
	future := e.count(`SELECT count(*) FROM fos_agent_runs WHERE workspace_id = $1 AND (finished_at > now() + interval '1 minute' OR started_at > now())`, d)
	if week < 50 || future != 0 {
		t.Errorf("runs in the last 7 days %d (want 50 or more), in the future %d", week, future)
	}
}
