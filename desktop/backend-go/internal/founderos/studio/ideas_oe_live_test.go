package studio_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W09-14's live run: TestIdeaOESweep's behaviour (ingest, change, archive)
// and semantic search, against a real OptimalEngine instead of the fake.
// Opt-in like the other live OE tests: it skips unless OPTIMAL_ENGINE_URL
// and OPTIMAL_BOOTSTRAP_KEY reach an engine with auth on
// (FOS_TEST_REQUIRE_OE=1 turns the skip into a failure). Run it against a
// scratch engine, never the dev stack's:
//
//	node scripts/fos/oe-scratch.mjs --port 8990 --root <dir>   # key in <dir>/bootstrap_key
//	OPTIMAL_ENGINE_URL=http://127.0.0.1:8990 OPTIMAL_BOOTSTRAP_KEY=$(cat <dir>/bootstrap_key) \
//	  FOS_TEST_REQUIRE_OE=1 go test ./internal/founderos/studio -run TestIdeaOEAgainstLiveOE -v
func TestIdeaOEAgainstLiveOE(t *testing.T) {
	url, key := fostest.LiveOE(t)
	e := newEnv(t, func(c *platform.Config) {
		delete(c.Fakes, "oe")
		c.OE.URL, c.OE.BootstrapKey = url, key
	})
	t.Cleanup(func() {
		if id := e.scalar(`SELECT coalesce(max(oe_workspace_id), '') FROM fos_service_links WHERE workspace_id = $1`, e.ws); id != "" {
			fostest.ArchiveOEWorkspace(url, key, id)
		}
	})
	// A word no other document holds, so every hit below is this run's.
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	tok := "zq" + hex.EncodeToString(b)

	// Ingest: one row per idea, ingested with the engine's signal id.
	tour := ideaID(t, e.capture(map[string]any{"title": "Studio tour " + tok, "hook": "My whole setup"}))
	espresso := ideaID(t, e.capture(map[string]any{"title": "Morning espresso routine", "body": "How I pull a shot of espresso before filming, and the grinder I use."}))
	if n, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil || n != 2 {
		t.Fatalf("first sweep %d %v (rows %s)", n, err, e.scalar(`SELECT string_agg(state || ' ' || coalesce(error, ''), '; ') FROM fos_studio_idea_oe WHERE workspace_id = $1`, e.ws))
	}
	for _, id := range []string{tour, espresso} {
		if st := e.scalar(`SELECT state || ':' || (oe_signal_id IS NOT NULL)::text FROM fos_studio_idea_oe WHERE idea_id = $1`, id); st != "ingested:true" {
			t.Fatalf("row %s: %s", id, st)
		}
	}
	if n, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil || n != 0 {
		t.Fatalf("an unchanged idea was ingested again: %d %v", n, err)
	}
	api, oeWS, err := links.From(e.d).OE(e.jobCtx())
	if err != nil || api.Fake() {
		t.Fatalf("the sweep's engine: fake %v, %v", api != nil && api.Fake(), err)
	}
	t.Logf("engine %s, OE workspace %s, ideas %s and %s, token %s", url, oeWS, tour, espresso, tok)

	// The engine holds them under the idea's source id and node.
	hits := waitHits(t, api, oeWS, tok, func(h []oe.Hit) bool { return len(h) > 0 })
	t.Logf("OE hits for %q: %s", tok, describeHits(hits))

	// Semantic search: Postgres and the engine, fused, and the answer names both.
	r := waitSearch(t, e, "/ideas?mode=semantic&q="+tok, func(r resp) bool { return contains(fmt.Sprint(ids(r)), tour) })
	if r.body["index"] != "postgres+optimal_engine" || r.body["oe"].(map[string]any)["state"] != "live" {
		t.Fatalf("index %v oe %v", r.body["index"], r.body["oe"])
	}
	if got := ids(r); got[0] != tour {
		t.Fatalf("the token's idea isn't first: %v", titles(r))
	}
	// A hit only the engine finds: no word of "coffee" is in any idea, so
	// Postgres has nothing, and the engine's hybrid search finds the espresso idea.
	if got := titles(e.call("GET", "/ideas?q=coffee", e.member, nil)); len(got) != 0 {
		t.Fatalf("keyword found %v for coffee", got)
	}
	r = waitSearch(t, e, "/ideas?mode=semantic&q=coffee", func(r resp) bool { return contains(fmt.Sprint(ids(r)), espresso) })
	if ids(r)[0] != espresso {
		t.Fatalf("coffee: the espresso idea isn't first: %v", titles(r))
	}
	t.Logf("semantic coffee: %v (scores %v)", titles(r), scores(r))

	// Change: the content sha moves, the sweep ingests again, and the new
	// words are found through the engine.
	tok2 := tok + "b"
	want(t, e.call("PATCH", "/ideas/"+tour, e.manager, map[string]any{"body": "Desk, lights, two cameras " + tok2}), 200)
	before := e.scalar(`SELECT content_sha FROM fos_studio_idea_oe WHERE idea_id = $1`, tour)
	if n, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil || n != 1 {
		t.Fatalf("a changed idea wasn't ingested again: %d %v", n, err)
	}
	if after := e.scalar(`SELECT state || ':' || content_sha FROM fos_studio_idea_oe WHERE idea_id = $1`, tour); after == "ingested:"+before || !strings.HasPrefix(after, "ingested:") {
		t.Fatalf("row after the change %s (was %s)", after, before)
	}
	hits = waitHits(t, api, oeWS, tok2, func(h []oe.Hit) bool { return len(h) > 0 })
	t.Logf("OE hits for %q after the change: %s", tok2, describeHits(hits))
	waitSearch(t, e, "/ideas?mode=semantic&q="+tok2, func(r resp) bool { return len(ids(r)) > 0 && ids(r)[0] == tour })

	// Archive: the mirror row goes, and semantic search drops the idea even
	// though the engine, which has no delete, still holds its document.
	want(t, e.call("DELETE", "/ideas/"+tour, e.manager, nil), 200)
	if _, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil {
		t.Fatal(err)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_oe WHERE idea_id = $1`, tour); n != "0" {
		t.Fatal("an archived idea stayed in the OE mirror")
	}
	r = e.call("GET", "/ideas?mode=semantic&q="+tok, e.member, nil)
	want(t, r, 200)
	if contains(fmt.Sprint(ids(r)), tour) || r.body["index"] != "postgres+optimal_engine" {
		t.Fatalf("archived idea still found: %v (index %v)", titles(r), r.body["index"])
	}
	stillThere, err := api.Search(e.jobCtx(), oeWS, oe.SearchQuery{Q: tok})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("OE hits for %q after the archive (the engine keeps them; FounderOS filters): %s", tok, describeHits(stillThere.Results))
}

func ids(r resp) []string {
	var out []string
	for _, x := range items(r) {
		out = append(out, fmt.Sprint(x["id"]))
	}
	return out
}

func scores(r resp) []any {
	var out []any
	for _, x := range items(r) {
		out = append(out, x["score"])
	}
	return out
}

func describeHits(hits []oe.Hit) string {
	var parts []string
	for _, h := range hits {
		parts = append(parts, fmt.Sprintf("%q node %s", h.Title, h.Node))
	}
	return fmt.Sprintf("%d [%s]", len(hits), strings.Join(parts, ", "))
}

// The engine indexes after it answers the ingest; poll for up to 60 s.
func waitHits(t *testing.T, api oe.API, ws, q string, ok func([]oe.Hit) bool) []oe.Hit {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for {
		res, err := api.Search(context.Background(), ws, oe.SearchQuery{Q: q})
		if err == nil && ok(res.Results) {
			return res.Results
		}
		if time.Now().After(deadline) {
			t.Fatalf("OE search %q: %v, %s", q, err, describeHits(res.Results))
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func waitSearch(t *testing.T, e *env, path string, ok func(resp) bool) resp {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for {
		r := e.call("GET", path, e.member, nil)
		want(t, r, 200)
		if ok(r) {
			return r
		}
		if time.Now().After(deadline) {
			t.Fatalf("GET %s: %v (index %v, oe %v)", path, titles(r), r.body["index"], r.body["oe"])
		}
		time.Sleep(500 * time.Millisecond)
	}
}
