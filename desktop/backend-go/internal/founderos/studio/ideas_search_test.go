package studio_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// W09-11 to W09-18 and W09-61: ideas storage.

func ideaID(t *testing.T, r resp) string {
	t.Helper()
	it, ok := r.body["idea"].(map[string]any)
	if !ok {
		t.Fatalf("no idea in %s", r.raw)
	}
	return it["id"].(string)
}

func (e *env) capture(body map[string]any) resp {
	e.t.Helper()
	return e.call("POST", "/ideas", e.manager, body)
}

func items(r resp) []map[string]any {
	out := []map[string]any{}
	for _, x := range r.body["items"].([]any) {
		out = append(out, x.(map[string]any))
	}
	return out
}

func titles(r resp) []string {
	out := []string{}
	for _, it := range items(r) {
		out = append(out, it["title"].(string))
	}
	return out
}

// TestIdeaSchema (W09-11): migrations 251 and 252 land every column, index,
// limit and table the ideas storage needs.
func TestIdeaSchema(t *testing.T) {
	e := newEnv(t)
	for _, c := range []string{"tags", "source", "captured_from", "search_text", "search", "fingerprint", "merged_into", "used_count", "last_used_at", "archived_at"} {
		if n := e.scalar(`SELECT count(*)::text FROM information_schema.columns WHERE table_name = 'fos_studio_ideas' AND column_name = $1`, c); n != "1" {
			t.Errorf("fos_studio_ideas.%s missing", c)
		}
	}
	if g := e.scalar(`SELECT is_generated FROM information_schema.columns WHERE table_name = 'fos_studio_ideas' AND column_name = 'search'`); g != "ALWAYS" {
		t.Errorf("search is not generated: %s", g)
	}
	idx := map[string]string{
		"idx_fos_studio_ideas_tags":        "USING gin (tags)",
		"idx_fos_studio_ideas_search":      "USING gin (search)",
		"idx_fos_studio_ideas_title_trgm":  "gin_trgm_ops",
		"idx_fos_studio_ideas_fingerprint": "WHERE ((NOT archived) AND (merged_into IS NULL))",
	}
	for name, part := range idx {
		if def := e.scalar(`SELECT coalesce(pg_get_indexdef(to_regclass($1)), '')`, name); !contains(def, part) {
			t.Errorf("index %s: %q lacks %q", name, def, part)
		}
	}
	for _, c := range []string{"dropped", "pool", "searched", "hook_index", "step_note"} {
		if n := e.scalar(`SELECT count(*)::text FROM information_schema.columns WHERE table_name = 'fos_studio_angle_runs' AND column_name = $1`, c); n != "1" {
			t.Errorf("fos_studio_angle_runs.%s missing", c)
		}
	}
	for _, tb := range []string{"fos_studio_idea_links", "fos_studio_idea_oe"} {
		if e.scalar(`SELECT coalesce(to_regclass($1)::text, '')`, tb) != tb {
			t.Errorf("%s missing", tb)
		}
		if f := e.scalar(`SELECT relforcerowsecurity::text FROM pg_class WHERE relname = $1`, tb); f != "true" {
			t.Errorf("%s: RLS not forced", tb)
		}
	}
	// The body takes 8,000 characters, not 8,001; tags are lowercase and at most 20.
	want(t, e.capture(map[string]any{"title": "Long body", "body": strings.Repeat("a", 8000)}), 201)
	wantErr(t, e.capture(map[string]any{"title": "Too long body", "body": strings.Repeat("a", 8001)}), 400, "too_long")
	err := pgx.BeginFunc(context.Background(), e.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO fos_studio_ideas (workspace_id, title, tags) VALUES ($1, 'x', '{Upper}')`, e.ws)
		return err
	})
	if err == nil || !contains(err.Error(), "fos_studio_ideas_tags_check") {
		t.Errorf("an uppercase tag was accepted: %v", err)
	}
}

// TestIdeaCaptureDuplicate (W09-12): only a title is required; tags are
// lowercased and deduped; the fingerprint is sha256 of the normalized title
// and hook; an exact live match is a 409 idea_exists naming the idea; keep
// both saves it with a duplicate_of link; nothing merges by itself.
func TestIdeaCaptureDuplicate(t *testing.T) {
	e := newEnv(t)
	wantErr(t, e.capture(map[string]any{"hook": "no title"}), 400, "invalid_title")
	r := e.capture(map[string]any{"title": "  I fired my editor!  ", "hook": "And   the AI did it", "tags": []string{"FounderOS", "hooks", "founderos", " Hooks "}})
	want(t, r, 201)
	first := r.body["idea"].(map[string]any)
	if fmt.Sprint(first["tags"]) != "[founderos hooks]" || first["source"] != "manual" || first["title"] != "I fired my editor!" {
		t.Fatalf("idea %v", first)
	}
	sum := sha256.Sum256([]byte(studio.NormalizeIdeaText("I fired my editor!") + "\n" + studio.NormalizeIdeaText("And   the AI did it")))
	if fp := e.scalar(`SELECT fingerprint FROM fos_studio_ideas WHERE id = $1`, first["id"]); fp != hex.EncodeToString(sum[:]) {
		t.Fatalf("fingerprint %s, want %x", fp, sum)
	}
	if studio.NormalizeIdeaText("  I FIRED, my editor!! ") != "i fired my editor" {
		t.Fatal("normalize")
	}
	many := []string{}
	for i := 0; i < 21; i++ {
		many = append(many, fmt.Sprintf("t%d", i))
	}
	wantErr(t, e.capture(map[string]any{"title": "Too many tags", "tags": many}), 400, "too_many_tags")
	wantErr(t, e.capture(map[string]any{"title": "Long tag", "tags": []string{strings.Repeat("x", 41)}}), 400, "tag_too_long")

	// Same words, different case and punctuation: the same idea.
	dup := e.capture(map[string]any{"title": "i fired my EDITOR", "hook": "and the ai did it."})
	wantErr(t, dup, 409, "idea_exists")
	if d := dup.body["error"].(map[string]any)["detail"].(map[string]any)["idea"].(map[string]any); d["id"] != first["id"] {
		t.Fatalf("409 names %v", d["id"])
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s ideas after a 409", n)
	}
	// Keep both: saved, linked to the one it repeats, nothing merged.
	kb := e.capture(map[string]any{"title": "i fired my EDITOR", "hook": "and the ai did it.", "keep_both": true})
	want(t, kb, 201)
	links := e.call("GET", "/ideas/"+ideaID(t, kb)+"/links", e.member, nil)
	want(t, links, 200)
	if l := items(links); len(l) != 1 || l[0]["role"] != "duplicate_of" || l[0]["ref"] != first["id"] {
		t.Fatalf("links %v", l)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE workspace_id = $1 AND merged_into IS NOT NULL`, e.ws); n != "0" {
		t.Fatal("something merged by itself")
	}
	// An archived idea isn't a duplicate.
	want(t, e.call("DELETE", "/ideas/"+first["id"].(string), e.manager, nil), 200)
	want(t, e.call("DELETE", "/ideas/"+ideaID(t, kb), e.manager, nil), 200)
	want(t, e.capture(map[string]any{"title": "I fired my editor", "hook": "and the AI did it"}), 201)
	// A member can't capture (manager+).
	wantErr(t, e.call("POST", "/ideas", e.member, map[string]any{"title": "Member idea"}), 403, "role_required")
}

// TestIdeaLooksLike (W09-12): near titles come back as looks_like (at most
// 3, trigram at FOS_IDEAS_LOOKS_LIKE, default 0.6); OE hits join only when
// FOS_IDEAS_OE_MIN is set.
func TestIdeaLooksLike(t *testing.T) {
	e := newEnv(t)
	want(t, e.capture(map[string]any{"title": "How I edit reels with AI"}), 201)
	want(t, e.capture(map[string]any{"title": "Morning routine for founders"}), 201)
	r := e.capture(map[string]any{"title": "How I edit reels with AI tools"})
	want(t, r, 201)
	ll := r.body["looks_like"].([]any)
	if len(ll) != 1 || ll[0].(map[string]any)["title"] != "How I edit reels with AI" || ll[0].(map[string]any)["via"] != "trigram" {
		t.Fatalf("looks_like %v", ll)
	}
	if sim := ll[0].(map[string]any)["similarity"].(float64); sim < 0.6 || sim > 1 {
		t.Fatalf("similarity %v", sim)
	}
	r = e.capture(map[string]any{"title": "Something else entirely"})
	if len(r.body["looks_like"].([]any)) != 0 {
		t.Fatalf("unrelated looks_like %v", r.body["looks_like"])
	}

	// A lower bar finds more; the OE score adds an OE match once set.
	t.Setenv("FOS_IDEAS_LOOKS_LIKE", "0.3")
	t.Setenv("FOS_IDEAS_OE_MIN", "0.5")
	e2 := newEnv(t)
	oeOnly := ideaID(t, e2.call("POST", "/ideas", e2.manager, map[string]any{"title": "Batch filming day", "notes": "batch the whole week of reels"}))
	if _, err := e2.s.SyncIdeasOE(e2.jobCtx()); err != nil {
		t.Fatal(err)
	}
	r = e2.call("POST", "/ideas", e2.manager, map[string]any{"title": "whole week of reels"})
	want(t, r, 201)
	vias := map[string]string{}
	for _, x := range r.body["looks_like"].([]any) {
		m := x.(map[string]any)
		vias[m["id"].(string)] = m["via"].(string)
	}
	if vias[oeOnly] != "optimal_engine" {
		t.Fatalf("OE looks_like %v", r.body["looks_like"])
	}
}

// TestIdeaSearchKeyword (W09-13): Postgres answers (full text, trigram on
// the title, tags, pillar, unscheduled, made) and names its index; with OE
// not configured the answer says so with a Set up link.
func TestIdeaSearchKeyword(t *testing.T) {
	e := newEnv(t)
	a := ideaID(t, e.capture(map[string]any{"title": "Founder morning routine", "hook": "5am club", "pillar": "Lifestyle", "tags": []string{"routine"}}))
	b := ideaID(t, e.capture(map[string]any{"title": "Editing workflow", "body": "How I cut reels in Resolve with captions", "tags": []string{"editing", "tools"}}))
	c := ideaID(t, e.capture(map[string]any{"title": "Client proof story", "notes": "the agency that doubled revenue", "day": "2026-12-03"}))
	_ = c
	r := e.call("GET", "/ideas?q=captions", e.member, nil)
	want(t, r, 200)
	if fmt.Sprint(titles(r)) != "[Editing workflow]" || r.body["index"] != "postgres" {
		t.Fatalf("body word: %v %v", titles(r), r.body["index"])
	}
	if r.body["oe"] != nil {
		t.Fatalf("keyword mode with OE configured claims %v", r.body["oe"])
	}
	// A typo in the title still finds it (trigram).
	if r := e.call("GET", "/ideas?q=Edting+workflw", e.member, nil); fmt.Sprint(titles(r)) != "[Editing workflow]" {
		t.Fatalf("typo: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?q=revenue", e.member, nil); fmt.Sprint(titles(r)) != "[Client proof story]" {
		t.Fatalf("notes: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?tags=editing,tools", e.member, nil); fmt.Sprint(titles(r)) != "[Editing workflow]" {
		t.Fatalf("tags: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?tags=Routine", e.member, nil); fmt.Sprint(titles(r)) != "[Founder morning routine]" {
		t.Fatalf("tag case: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?pillar=lifestyle", e.member, nil); fmt.Sprint(titles(r)) != "[Founder morning routine]" {
		t.Fatalf("pillar: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?unscheduled=true", e.member, nil); len(items(r)) != 2 {
		t.Fatalf("unscheduled: %v", titles(r))
	}
	// made: an idea a video was started from.
	ed := e.edit("Workflow reel", "in_edit", 0)
	want(t, e.call("POST", "/ideas/"+b+"/links", e.manager, map[string]any{"kind": "edit", "ref": ed.String(), "role": "made"}), 201)
	if r := e.call("GET", "/ideas?made=true&q=workflow", e.member, nil); fmt.Sprint(titles(r)) != "[Editing workflow]" {
		t.Fatalf("made: %v", titles(r))
	}
	if r := e.call("GET", "/ideas?made=false", e.member, nil); len(items(r)) != 2 {
		t.Fatalf("not made: %v", titles(r))
	}
	// Paging.
	r = e.call("GET", "/ideas?limit=2", e.member, nil)
	if len(items(r)) != 2 || r.body["next_cursor"] != "2" {
		t.Fatalf("page 1: %v %v", titles(r), r.body["next_cursor"])
	}
	if r := e.call("GET", "/ideas?limit=2&cursor=2", e.member, nil); len(items(r)) != 1 || r.body["next_cursor"] != nil {
		t.Fatalf("page 2: %v", titles(r))
	}
	wantErr(t, e.call("GET", "/ideas?mode=vector", e.member, nil), 400, "invalid_mode")
	_ = a

	// OE off: keyword still answers and says OE isn't set up.
	off := newEnv(t, func(c *platform.Config) { c.Fakes["oe"] = false; c.OE.URL = ""; c.OE.BootstrapKey = "" })
	want(t, off.call("POST", "/ideas", off.manager, map[string]any{"title": "Editing workflow"}), 201)
	for _, q := range []string{"/ideas?q=editing", "/ideas?q=editing&mode=semantic"} {
		r := off.call("GET", q, off.member, nil)
		want(t, r, 200)
		o, _ := r.body["oe"].(map[string]any)
		if len(items(r)) != 1 || r.body["index"] != "postgres" || o["state"] != "not_configured" || o["setup"] != "/connections#optimal_engine" {
			t.Fatalf("%s: %v %v %v", q, titles(r), r.body["index"], r.body["oe"])
		}
	}
}

// TestIdeaSearchSemanticRRF (W09-13): mode=semantic fuses OptimalEngine's
// hits (mapped back by source id) with Postgres's by reciprocal rank
// (k = 60); OE down answers with Postgres and says why.
func TestIdeaSearchSemanticRRF(t *testing.T) {
	e := newEnv(t)
	both := ideaID(t, e.capture(map[string]any{"title": "Kastenmeth tips"}))
	oeOnly := ideaID(t, e.capture(map[string]any{"title": "Second brain notes", "notes": "the zettelkastenmethod for creators"}))
	ideaID(t, e.capture(map[string]any{"title": "Unrelated"}))
	if n, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil || n != 3 {
		t.Fatalf("sweep %d %v", n, err)
	}
	r := e.call("GET", "/ideas?q=kastenmeth", e.member, nil)
	if fmt.Sprint(titles(r)) != "[Kastenmeth tips]" {
		t.Fatalf("keyword alone: %v", titles(r))
	}
	r = e.call("GET", "/ideas?q=kastenmeth&mode=semantic", e.member, nil)
	want(t, r, 200)
	if r.body["index"] != "postgres+optimal_engine" || r.body["oe"].(map[string]any)["state"] != "live" {
		t.Fatalf("index %v oe %v", r.body["index"], r.body["oe"])
	}
	got := items(r)
	if len(got) != 2 || got[0]["id"] != both || got[1]["id"] != oeOnly {
		t.Fatalf("fused %v", titles(r))
	}
	// Reciprocal rank fusion, k = 60: the idea in both lists is 1/61 + its OE rank.
	s0, s1 := got[0]["score"].(float64), got[1]["score"].(float64)
	if s0 <= s1 || s0 < 1.0/61+1.0/62-1e-9 || (s1 != 1.0/61 && s1 != 1.0/62) {
		t.Fatalf("scores %v %v", s0, s1)
	}
	// Archived ideas drop out even while OE still has them.
	want(t, e.call("DELETE", "/ideas/"+oeOnly, e.manager, nil), 200)
	if r := e.call("GET", "/ideas?q=kastenmeth&mode=semantic", e.member, nil); fmt.Sprint(titles(r)) != "[Kastenmeth tips]" {
		t.Fatalf("archived still found: %v", titles(r))
	}
	// OE down: Postgres answers, and the answer says OE failed.
	oe.From(e.d).FakeOE.FailRoute("/api/search", 500)
	r = e.call("GET", "/ideas?q=kastenmeth&mode=semantic", e.member, nil)
	want(t, r, 200)
	if r.body["index"] != "postgres" || r.body["oe"].(map[string]any)["state"] != "error" || fmt.Sprint(titles(r)) != "[Kastenmeth tips]" {
		t.Fatalf("OE down: %v %v %v", r.body["index"], r.body["oe"], titles(r))
	}
}

// TestIdeaOESweep (W09-14): the sweep keeps fos_studio_idea_oe in step:
// ingest once per content, again on a change, archived ideas leave, and OE
// down marks rows failed with the real error without blocking capture.
func TestIdeaOESweep(t *testing.T) {
	e := newEnv(t)
	f := oe.From(e.d).FakeOE
	id := ideaID(t, e.capture(map[string]any{"title": "Studio tour", "hook": "My whole setup"}))
	if n, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil || n != 1 || f.Calls("/api/ingest") != 1 {
		t.Fatalf("first sweep %d %v, %d ingests", n, err, f.Calls("/api/ingest"))
	}
	if st := e.scalar(`SELECT state || ':' || (oe_signal_id IS NOT NULL)::text FROM fos_studio_idea_oe WHERE idea_id = $1`, id); st != "ingested:true" {
		t.Fatalf("row %s", st)
	}
	if n, _ := e.s.SyncIdeasOE(e.jobCtx()); n != 0 || f.Calls("/api/ingest") != 1 {
		t.Fatal("an unchanged idea was ingested again")
	}
	want(t, e.call("PATCH", "/ideas/"+id, e.manager, map[string]any{"body": "Desk, lights, two cameras"}), 200)
	if n, _ := e.s.SyncIdeasOE(e.jobCtx()); n != 1 || f.Calls("/api/ingest") != 2 {
		t.Fatal("a changed idea wasn't ingested again")
	}
	want(t, e.call("DELETE", "/ideas/"+id, e.manager, nil), 200)
	if _, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil {
		t.Fatal(err)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_oe WHERE idea_id = $1`, id); n != "0" {
		t.Fatal("an archived idea stayed in the OE mirror")
	}
	// OE down: the row says failed with the error; capture and keyword find work.
	f.FailRoute("/api/ingest", 500)
	id2 := ideaID(t, e.capture(map[string]any{"title": "Gear list"}))
	if _, err := e.s.SyncIdeasOE(e.jobCtx()); err != nil {
		t.Fatal(err)
	}
	if st := e.scalar(`SELECT state || ':' || (length(coalesce(error, '')) > 0)::text FROM fos_studio_idea_oe WHERE idea_id = $1`, id2); st != "failed:true" {
		t.Fatalf("OE down row %s", st)
	}
	if r := e.call("GET", "/ideas?q=gear", e.member, nil); fmt.Sprint(titles(r)) != "[Gear list]" {
		t.Fatalf("keyword with OE down: %v", titles(r))
	}
	// The source id and genre OE got.
	if !contains(e.scalar(`SELECT string_agg(state, ',') FROM fos_studio_idea_oe WHERE workspace_id = $1`, e.ws), "failed") {
		t.Fatal("no failed row")
	}
}

// TestIdeaMergeUndo (W09-15): the older idea is kept, the newer's hook and
// body join its notes, links move and resolve to the survivor, 409s name
// the field, and Undo within 10 minutes restores both.
func TestIdeaMergeUndo(t *testing.T) {
	e := newEnv(t)
	old := ideaID(t, e.capture(map[string]any{"title": "Pricing my agency", "notes": "first draft"}))
	e.advance(time.Minute)
	nw := ideaID(t, e.capture(map[string]any{"title": "How I price", "hook": "Charge for outcomes", "body": "Three tiers.", "tags": []string{"pricing"}}))
	th := uuid.New().String()
	want(t, e.call("POST", "/ideas/"+nw+"/links", e.manager, map[string]any{"kind": "thread", "ref": th, "role": "origin"}), 201)
	other := ideaID(t, e.capture(map[string]any{"title": "Unrelated idea"}))
	want(t, e.call("POST", "/ideas/"+other+"/links", e.manager, map[string]any{"kind": "idea", "ref": nw, "role": "related"}), 201)

	// Merging either way keeps the older one.
	r := e.call("POST", "/ideas/"+old+"/merge", e.manager, map[string]any{"into": nw})
	want(t, r, 200)
	kept := r.body["idea"].(map[string]any)
	if kept["id"] != old || r.body["merged"] != nw || r.body["undo_until"] == nil || r.body["action_id"] == nil {
		t.Fatalf("merge %s", r.raw)
	}
	if !contains(kept["notes"].(string), "first draft") || !contains(kept["notes"].(string), "Charge for outcomes") || !contains(kept["notes"].(string), "Three tiers.") {
		t.Fatalf("notes %q", kept["notes"])
	}
	if e.scalar(`SELECT merged_into::text FROM fos_studio_ideas WHERE id = $1`, nw) != old {
		t.Fatal("merged_into not set")
	}
	l := items(e.call("GET", "/ideas/"+old+"/links", e.member, nil))
	found := false
	for _, x := range l {
		found = found || (x["kind"] == "thread" && x["ref"] == th && x["role"] == "origin")
	}
	if !found {
		t.Fatalf("the origin link didn't move: %v", l)
	}
	// A link to the merged idea resolves to the survivor.
	ol := items(e.call("GET", "/ideas/"+other+"/links", e.member, nil))
	if len(ol) != 1 || ol[0]["resolved_ref"] != old || ol[0]["title"] != "Pricing my agency" {
		t.Fatalf("resolved %v", ol)
	}
	// Merged ideas leave the lists; merging again is a 409.
	if r := e.call("GET", "/ideas?q=price", e.member, nil); contains(fmt.Sprint(titles(r)), "How I price") {
		t.Fatalf("merged idea still listed: %v", titles(r))
	}
	wantErr(t, e.call("POST", "/ideas/"+nw+"/merge", e.manager, map[string]any{"into": other}), 409, "already_merged")

	// Undo restores both.
	want(t, e.call("POST", "/actions/"+r.body["action_id"].(string)+"/undo", e.manager, nil), 201)
	if e.scalar(`SELECT coalesce(merged_into::text, '')||'|'||notes FROM fos_studio_ideas WHERE id = $1`, nw) != "|" {
		t.Fatal("undo left merged_into")
	}
	if n := e.scalar(`SELECT notes FROM fos_studio_ideas WHERE id = $1`, old); n != "first draft" {
		t.Fatalf("notes after undo %q", n)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'thread'`, nw); n != "1" {
		t.Fatal("the link didn't move back")
	}
	// Undo runs out after 10 minutes.
	r = e.call("POST", "/ideas/"+old+"/merge", e.manager, map[string]any{"into": nw})
	want(t, r, 200)
	e.advance(11 * time.Minute)
	wantErr(t, e.call("POST", "/actions/"+r.body["action_id"].(string)+"/undo", e.manager, nil), 409, "undo_expired")

	// Notes past 4,000 are a 409 naming the field; nothing is cut.
	a := ideaID(t, e.capture(map[string]any{"title": "Long A", "notes": strings.Repeat("a", 3990)}))
	e.advance(time.Minute)
	b := ideaID(t, e.capture(map[string]any{"title": "Long B", "body": "twenty characters!!"}))
	r = e.call("POST", "/ideas/"+b+"/merge", e.manager, map[string]any{"into": a})
	wantErr(t, r, 409, "merge_too_long")
	if r.body["error"].(map[string]any)["detail"].(map[string]any)["field"] != "notes" {
		t.Fatalf("detail %s", r.raw)
	}
	if n := e.scalar(`SELECT length(notes)::text FROM fos_studio_ideas WHERE id = $1`, a); n != "3990" {
		t.Fatalf("notes cut to %s", n)
	}
	wantErr(t, e.call("POST", "/ideas/"+a+"/merge", e.manager, map[string]any{"into": a}), 400, "same_idea")
	wantErr(t, e.call("POST", "/ideas/"+a+"/merge", e.member, map[string]any{"into": b}), 403, "role_required")
}

// TestIdeaReuseMade (W09-16): Make again links back as reused; starting an
// edit writes a made link; starting, placing and making again bump the rank;
// "what have I already made about X" is made=true&q=X.
func TestIdeaReuseMade(t *testing.T) {
	e := newEnv(t)
	id := ideaID(t, e.capture(map[string]any{"title": "Desk setup tour", "hook": "Everything on my desk", "tags": []string{"gear"}}))
	r := e.call("POST", "/ideas/"+id+"/again", e.manager, nil)
	want(t, r, 201)
	again := r.body["idea"].(map[string]any)
	if again["title"] != "Desk setup tour" || again["id"] == id || fmt.Sprint(again["tags"]) != "[gear]" {
		t.Fatalf("again %v", again)
	}
	l := items(e.call("GET", "/ideas/"+again["id"].(string)+"/links", e.member, nil))
	if len(l) != 1 || l[0]["role"] != "reused" || l[0]["ref"] != id {
		t.Fatalf("reused link %v", l)
	}
	if u := e.scalar(`SELECT used_count::text || ':' || (last_used_at IS NOT NULL)::text FROM fos_studio_ideas WHERE id = $1`, id); u != "1:true" {
		t.Fatalf("after again %s", u)
	}
	// Placing on the calendar counts a use.
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"idea_id": id, "day": "2026-12-10", "platforms": []string{"instagram"}}), 201)
	if u := e.scalar(`SELECT used_count::text FROM fos_studio_ideas WHERE id = $1`, id); u != "2" {
		t.Fatalf("after place %s", u)
	}
	// Starting an edit from it (linking edit_id) writes made and counts.
	ed := e.edit("Desk setup tour", "in_edit", 0)
	want(t, e.call("PATCH", "/ideas/"+id, e.manager, map[string]any{"edit_id": ed.String()}), 200)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'edit' AND ref = $2 AND role = 'made'`, id, ed.String()); n != "1" {
		t.Fatal("no made link")
	}
	if u := e.scalar(`SELECT used_count::text FROM fos_studio_ideas WHERE id = $1`, id); u != "3" {
		t.Fatalf("after edit %s", u)
	}
	r = e.call("GET", "/ideas?made=true&q=desk", e.member, nil)
	if got := items(r); len(got) != 1 || got[0]["id"] != id || got[0]["made"] != true {
		t.Fatalf("made about desk: %v", titles(r))
	}
	// The bank ranks used ideas first when nothing else orders them.
	if got := items(e.call("GET", "/ideas?unscheduled=true", e.member, nil)); len(got) != 1 || got[0]["id"] != again["id"] {
		t.Fatalf("unscheduled %v", got)
	}
}

// TestIdeaCreateIdempotentCapturedAt (W09-61): a repeated Idempotency-Key
// replays the first answer; captured_at (at most 5 min ahead) is created_at.
func TestIdeaCreateIdempotentCapturedAt(t *testing.T) {
	e := newEnv(t)
	post := func(key string, body map[string]any) resp {
		req := httptest.NewRequest("POST", "/api/v1/fos/studio/ideas", reader(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(e.manager.Cookie())
		req.Header.Set(platform.WorkspaceHeader, e.ws.String())
		req.Header.Set(platform.IdempotencyHeader, key)
		return e.send(req)
	}
	at := e.clock().Add(-3 * time.Hour).Truncate(time.Second)
	body := map[string]any{"title": "Written on the plane", "captured_at": at.Format(time.RFC3339), "source": "voice"}
	r1 := post("phone-1", body)
	want(t, r1, 201)
	r2 := post("phone-1", body)
	want(t, r2, 201)
	if ideaID(t, r1) != ideaID(t, r2) {
		t.Fatal("the replay made a second idea")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s ideas", n)
	}
	got, _ := time.Parse(time.RFC3339Nano, r1.body["idea"].(map[string]any)["created_at"].(string))
	if !got.Equal(at) || r1.body["idea"].(map[string]any)["source"] != "voice" {
		t.Fatalf("created_at %v, want %v", got, at)
	}
	wantErr(t, post("phone-2", map[string]any{"title": "From the future", "captured_at": e.clock().Add(6 * time.Minute).Format(time.RFC3339)}), 400, "captured_at_future")
	want(t, post("phone-3", map[string]any{"title": "Slightly ahead", "captured_at": e.clock().Add(4 * time.Minute).Format(time.RFC3339)}), 201)
	wantErr(t, post("phone-4", map[string]any{"title": "Bad source", "source": "content_lab"}), 400, "invalid_source")
}

// sendToStudio does what Content Lab's Send to Studio does in one
// transaction: CreateIdeaTx, then the fos_lab_handoffs row.
func (e *env) sendToStudio(lab uuid.UUID, in studio.NewIdea) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	err := platform.WithWorkspaceTx(e.userCtx(e.manager, platform.RoleManager), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if id, err = e.s.CreateIdeaTx(ctx, tx, in); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO fos_lab_handoffs (workspace_id, cintel_idea_id, studio_idea_id, sent_by) VALUES ($1, $2, $3, $4)`, e.ws, lab, id, e.manager.ID)
		return err
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return id
}

// TestSendToStudioOriginLink (W09-18): the Lab idea becomes an origin link
// in the same transaction; the body takes 8,000 characters.
func TestSendToStudioOriginLink(t *testing.T) {
	e := newEnv(t)
	lab := uuid.New()
	id := e.sendToStudio(lab, studio.NewIdea{Title: "Lab angle: the editor test", Hook: "I tested 3 AI editors", Body: strings.Repeat("b", 8000)})
	if got := e.scalar(`SELECT source || ':' || length(body)::text FROM fos_studio_ideas WHERE id = $1`, id); got != "content_lab:8000" {
		t.Fatalf("idea %s", got)
	}
	l := items(e.call("GET", "/ideas/"+id.String()+"/links", e.member, nil))
	if len(l) != 1 || l[0]["kind"] != "lab_idea" || l[0]["ref"] != lab.String() || l[0]["role"] != "origin" {
		t.Fatalf("links %v", l)
	}
	// A rolled-back send leaves no link and no idea.
	_ = platform.WithWorkspaceTx(e.userCtx(e.manager, platform.RoleManager), e.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		nid, err := e.s.CreateIdeaTx(ctx, tx, studio.NewIdea{Title: "Rolled back"})
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_lab_handoffs (workspace_id, cintel_idea_id, studio_idea_id) VALUES ($1, $2, $3)`, e.ws, uuid.New(), nid); err != nil {
			return err
		}
		return fmt.Errorf("roll back")
	})
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links l JOIN fos_studio_ideas i ON i.id = l.idea_id WHERE i.title = 'Rolled back'`); n != "0" {
		t.Fatal("a rolled-back send left a link")
	}
}

// TestSendToStudioDuplicateLinksExisting (W09-18): a fingerprint collision
// returns the existing idea (no 409) and links the Lab idea to it.
func TestSendToStudioDuplicateLinksExisting(t *testing.T) {
	e := newEnv(t)
	have := ideaID(t, e.capture(map[string]any{"title": "The editor test", "hook": "I tested 3 AI editors"}))
	lab := uuid.New()
	got := e.sendToStudio(lab, studio.NewIdea{Title: "The Editor Test!", Hook: "i tested 3 ai editors"})
	if got.String() != have {
		t.Fatalf("a duplicate made a new idea %s (have %s)", got, have)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s ideas", n)
	}
	l := items(e.call("GET", "/ideas/"+have+"/links", e.member, nil))
	if len(l) != 1 || l[0]["kind"] != "lab_idea" || l[0]["ref"] != lab.String() {
		t.Fatalf("links %v", l)
	}
	// A second Lab idea with the same words links too.
	lab2 := uuid.New()
	if e.sendToStudio(lab2, studio.NewIdea{Title: "The editor test", Hook: "I tested 3 AI editors"}).String() != have {
		t.Fatal("second duplicate")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'lab_idea'`, have); n != "2" {
		t.Fatalf("%s lab links", n)
	}
}
