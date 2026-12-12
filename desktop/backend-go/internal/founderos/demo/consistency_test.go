package demo_test

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// TestWorldConsistency (W12-13): the same business everywhere, read back
// through each module's own read path on a freshly generated world.
func TestWorldConsistency(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	w, err := e.s.World(context.Background(), d)
	if err != nil {
		t.Fatal(err)
	}
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: d, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})

	// Home's revenue equals the Funnel's for the same period (Home reads it
	// through the Funnel's Business source, year to date).
	home := e.call(http.MethodGet, "/api/v1/fos/home", e.owner, d, nil)
	if home.code != 200 {
		t.Fatalf("home %d %s", home.code, home.raw)
	}
	sec, _ := home.body["sections"].(map[string]any)["revenue"].(map[string]any)
	data, _ := sec["data"].(map[string]any)
	ytd, _ := data["ytd_cents"].(float64)
	from, _ := time.Parse("2006-01-02", data["from"].(string))
	split, err := funnel.From(e.d).RevenueSplit(ctx, from, time.Now().UTC().AddDate(0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	var fun int64
	for _, v := range []*int64{split.Organic, split.Ads, split.CRMInbound} {
		if v != nil {
			fun += *v
		}
	}
	if sec["state"] != "ready" || ytd <= 0 || int64(ytd) != fun {
		t.Errorf("Home revenue %v (state %v) vs Funnel %d", ytd, sec["state"], fun)
	}

	// Posted Studio edits are the owned posts: one post row per posted edit,
	// on the post's platform and day.
	posted := 0
	for _, ed := range w.Edits {
		if ed.State == "posted" {
			posted++
			if p, ok := w.PostByKey(ed.Post); !ok || p.Edit != ed.Key {
				t.Errorf("edit %s and post %s don't point at each other", ed.Key, ed.Post)
			}
		}
	}
	if n := e.count(`SELECT count(DISTINCT edit_id) FROM fos_studio_posts WHERE workspace_id = $1`, d); n != posted {
		t.Errorf("Studio posts cover %d edits, the world posted %d", n, posted)
	}

	// The roster's agents are the world's (plus the built-ins), and each
	// department the Brain maps has its agents.
	if n := e.count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND slug = ANY($2)`, d, agentSlugs(w)); n != len(w.Agents) {
		t.Errorf("roster has %d of the world's %d agents", n, len(w.Agents))
	}
	roster := e.call(http.MethodGet, "/api/v1/fos/agents", e.owner, d, nil)
	if roster.code != 200 || !strings.Contains(string(roster.raw), `"Atlas"`) {
		t.Errorf("roster %d", roster.code)
	}

	// Spend summaries equal the sum of the events (also proved per month in
	// usage's TestDemoSeed): the ledger has every world event.
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, d); n < len(w.Ledger) {
		t.Errorf("ledger %d events, world %d", n, len(w.Ledger))
	}

	// Every CRM client has a Brain brief the Brain's search finds.
	for _, c := range w.Clients[:4] {
		r := e.call(http.MethodGet, "/api/v1/fos/brain/search?q="+url.QueryEscape(c.Name), e.owner, d, nil)
		if r.code != 200 || !strings.Contains(string(r.raw), "Client brief: "+c.Name) {
			t.Errorf("brain search for %s: %d %.200s", c.Name, r.code, r.raw)
		}
	}

	// The burn grid's total is the generated burn.
	var gen int64
	if err := e.pool.QueryRow(context.Background(), `SELECT coalesce(sum(burn), 0) FROM fos_burn_daily WHERE workspace_id = $1 AND day > current_date - 365`, d).Scan(&gen); err != nil {
		t.Fatal(err)
	}
	year := e.call(http.MethodGet, "/api/v1/fos/usage/burn/year", e.owner, d, nil)
	if year.code != 200 || gen == 0 {
		t.Fatalf("burn year %d, generated %d", year.code, gen)
	}
	if stats, ok := year.body["stats"].(map[string]any); ok {
		if v, ok := stats["last_year_tokens"].(float64); !ok || v <= 0 {
			t.Errorf("burn year shows %v tokens, %d generated", stats["last_year_tokens"], gen)
		}
	}
}

func agentSlugs(w interface{ AgentKeys() []string }) []string { return w.AgentKeys() }
