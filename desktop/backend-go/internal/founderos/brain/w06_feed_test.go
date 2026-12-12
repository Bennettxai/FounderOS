package brain_test

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type focusBody struct {
	DepartmentID string    `json:"department_id"`
	Agents       []payNode `json:"agents"`
	Skills       []payNode `json:"skills"`
	Files        []payNode `json:"files"`
	FilesTotal   *int      `json:"files_total"`
	Edges        []struct {
		Source string `json:"source"`
		Target string `json:"target"`
		Kind   string `json:"kind"`
	} `json:"edges"`
}

type payNode struct {
	ID       string         `json:"id"`
	Kind     string         `json:"kind"`
	ParentID *string        `json:"parent_id"`
	Data     map[string]any `json:"data"`
}

func (e *env) focus(tn tenant, dept uuid.UUID) focusBody {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/focus/"+dept.String(), &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b focusBody
	r.json(e.t, &b)
	return b
}

// W06-19: focus shows 12 agents, every skill they use and 60 files, with
// files_total the true count.
func TestFocusExtrasCaps(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("focus")
	sales := e.dept(tn, "Sales", 0)
	lead := e.agentRow(tn, "Lead", &sales, "lead", nil)
	agents := []uuid.UUID{lead}
	for i := 0; i < 13; i++ {
		agents = append(agents, e.agentRow(tn, fmt.Sprintf("Agent %02d", i), &sales, "worker", nil))
	}
	for i := 0; i < 6; i++ {
		e.link(tn, lead, e.skill(tn, fmt.Sprintf("focus-%d", i)))
	}
	shared := e.skill(tn, "focus-shared")
	e.link(tn, agents[1], shared)
	e.link(tn, agents[2], shared)
	ws := e.oeWS(tn)
	for i := 0; i < 70; i++ {
		e.fake.Seed(ws, "Sales "+itoa(i), "Text.", "sales")
	}
	b := e.focus(tn, sales)
	if len(b.Agents) != 12 || b.Agents[0].ID != "agent:"+lead.String() {
		t.Fatalf("%d agents, first %s", len(b.Agents), b.Agents[0].ID)
	}
	for i, a := range b.Agents[1:] {
		if a.ID != "agent:"+agents[i+1].String() {
			t.Fatalf("agent %d is %s, want Agent %02d", i+1, a.ID, i)
		}
	}
	if len(b.Skills) != 7 {
		t.Fatalf("%d skills, want all 7", len(b.Skills))
	}
	uses := 0
	for _, ed := range b.Edges {
		if ed.Kind == "uses_skill" {
			uses++
		}
	}
	if uses != 8 {
		t.Fatalf("%d uses_skill edges, want 8", uses)
	}
	if len(b.Files) != 60 || b.FilesTotal == nil || *b.FilesTotal != 70 {
		t.Fatalf("%d files, total %v", len(b.Files), b.FilesTotal)
	}
	for i, f := range b.Files {
		want := "canopy"
		if i >= 24 {
			want = "core"
		}
		if f.Data["placement"] != want || f.Data["department_id"] != sales.String() {
			t.Fatalf("file %d %v", i, f.Data)
		}
	}
	// A department with no node: files_total is null, not 0.
	legal := e.dept(tn, "Legal", 1)
	if b := e.focus(tn, legal); b.FilesTotal != nil || len(b.Files) != 0 || len(b.Agents) != 0 {
		t.Fatalf("unmapped focus %+v", b)
	}
	other := e.tenant("focus-other")
	foreign := e.dept(other, "Foreign", 0)
	wantErr(t, e.do(http.MethodGet, api+"/brain/focus/"+foreign.String(), &tn.member, tn.ws, nil), http.StatusNotFound, "not_found")
	wantErr(t, e.do(http.MethodGet, api+"/brain/focus/not-a-uuid", &tn.member, tn.ws, nil), http.StatusNotFound, "not_found")
}

// W06-19: focus is built from the read the page already made: the OE fake
// sees no call, even once the read is past its TTL.
func TestFocusUsesCachedSource(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cached")
	o := e.org(tn)
	e.seed(tn, 5, "sales")
	e.view(tn, "brain")
	calls := func() int {
		n := 0
		for _, p := range []string{"/api/graph", "/api/workspace", "/api/health", "/api/version", "/api/stats", "/api/memory-core/claim-review"} {
			n += e.fake.Calls(p)
		}
		return n
	}
	before := calls()
	b := e.focus(tn, o.sales)
	if calls() != before {
		t.Fatalf("focus called OE: %d calls", calls()-before)
	}
	if b.FilesTotal == nil || *b.FilesTotal != 5 || len(b.Agents) != 2 {
		t.Fatalf("focus %+v", b)
	}
	e.advance(brain.ViewTTL + time.Second)
	e.focus(tn, o.sales)
	if calls() != before {
		t.Fatalf("focus past the TTL called OE: %d calls", calls()-before)
	}
}

type learnedBody struct {
	Items []struct {
		ID           string  `json:"id"`
		Title        string  `json:"title"`
		URI          *string `json:"uri"`
		DepartmentID *string `json:"department_id"`
		Source       string  `json:"source"`
		IngestID     *string `json:"ingest_id"`
		Status       string  `json:"status"`
		Error        *string `json:"error"`
		LearnedAt    string  `json:"learned_at"`
	} `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

func (e *env) learned(tn tenant, query string) learnedBody {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/learned"+query, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b learnedBody
	r.json(e.t, &b)
	return b
}

// W06-20: Recently learned merges FounderOS ingests with the engine's
// contexts, newest first; an indexed ingest and its context are one item.
func TestLearnedMergesIngestsAndEngine(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("merge")
	sales := e.dept(tn, "Sales", 0)
	ws := e.oeWS(tn)
	var engine []string
	for i := 0; i < 3; i++ {
		engine = append(engine, e.fake.Seed(ws, "Engine "+itoa(i), "Text.", "sales"))
	}
	e.fake.Seed(ws, "Inbox note", "Text.", "inbox")
	e.advance(time.Hour) // the ingest lands after the engine's contexts
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "From FounderOS", "text": "Hello.", "node": "sales"})
	want(t, r, http.StatusCreated)
	var in struct {
		ID         string  `json:"id"`
		OESignalID *string `json:"oe_signal_id"`
	}
	r.json(t, &in)
	b := e.learned(tn, "")
	if len(b.Items) != 5 {
		t.Fatalf("%d items, want 5 (4 contexts and the ingest, once)", len(b.Items))
	}
	first := b.Items[0]
	if first.ID != "kp:"+*in.OESignalID || first.Source != brain.SourceFounderOS || s(first.IngestID) != in.ID || first.Status != "indexed" ||
		s(first.DepartmentID) != sales.String() || first.URI == nil || first.Title != "From FounderOS" {
		t.Fatalf("first item %+v", first)
	}
	var last time.Time
	for i, it := range b.Items {
		at, err := time.Parse(time.RFC3339Nano, it.LearnedAt)
		if err != nil {
			t.Fatal(err)
		}
		if i > 0 && at.After(last) {
			t.Fatalf("not newest first at %d", i)
		}
		last = at
		if i > 0 && (it.Source != brain.SourceEngine || it.IngestID != nil || it.Status != "indexed" || it.URI == nil) {
			t.Fatalf("engine item %+v", it)
		}
	}
	// Filtered to Sales: the ingest and the three Sales contexts.
	if got := e.learned(tn, "?department_id="+sales.String()); len(got.Items) != 4 {
		t.Fatalf("Sales has %d items", len(got.Items))
	}
	// Pages of two, then the rest.
	p1 := e.learned(tn, "?limit=2")
	if len(p1.Items) != 2 || p1.NextCursor == nil {
		t.Fatalf("page 1 %+v", p1)
	}
	p2 := e.learned(tn, "?limit=2&cursor="+*p1.NextCursor)
	p3 := e.learned(tn, "?limit=2&cursor="+*p2.NextCursor)
	var ids []string
	for _, pg := range []learnedBody{p1, p2, p3} {
		for _, it := range pg.Items {
			ids = append(ids, it.ID)
		}
	}
	if len(ids) != 5 || p3.NextCursor != nil {
		t.Fatalf("paged ids %v next %v", ids, p3.NextCursor)
	}
	for i := range ids {
		if ids[i] != b.Items[i].ID {
			t.Fatalf("paged order %v differs from %v", ids, b.Items)
		}
	}
	for _, q := range []string{"?limit=0", "?limit=51", "?department_id=nope", "?cursor=not-a-cursor"} {
		r := e.do(http.MethodGet, api+"/brain/learned"+q, &tn.member, tn.ws, nil)
		want(t, r, http.StatusBadRequest)
	}
	// With no engine at all, FounderOS's own ingests still list.
	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("merge-none")
	e2.exec(`INSERT INTO fos_brain_ingests (workspace_id, kind, title, status, error_code, error_message) VALUES ($1, 'text', 'Offline', 'failed', 'not_configured', 'The brain (OptimalEngine) is not set up.')`, tn2.ws)
	if got := e2.learned(tn2, ""); len(got.Items) != 1 || got.Items[0].Status != "failed" {
		t.Fatalf("offline items %+v", got.Items)
	}
}

// W06-20 (a): a FounderOS ingest reaching indexed sends brain.learned with
// kp:<context id>, its department and title; the next refresh doesn't
// announce it again.
func TestLearnedEventOnIndexed(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("indexed")
	inbox := e.dept(tn, "Inbox", 0)
	e.seed(tn, 1, "inbox")
	_ = e.state(tn) // the page's read: the inbox folder is known
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Pricing call notes", "text": "We agreed the retainer."})
	want(t, r, http.StatusCreated)
	var in struct {
		OESignalID *string `json:"oe_signal_id"`
	}
	r.json(t, &in)
	evs := e.activities(tn, "brain.learned")
	if len(evs) != 1 {
		t.Fatalf("%d brain.learned events, want 1", len(evs))
	}
	items, _ := evs[0]["items"].([]any)
	if len(items) != 1 || num(evs[0]["total_new"]) != 1 {
		t.Fatalf("event %v", evs[0])
	}
	it := items[0].(map[string]any)
	if it["id"] != "kp:"+*in.OESignalID || it["department_id"] != inbox.String() || it["title"] != "Pricing call notes" {
		t.Fatalf("item %v", it)
	}
	e.advance(brain.ViewTTL + time.Second)
	_ = e.state(tn)
	if n := len(e.activities(tn, "brain.learned")); n != 1 {
		t.Fatalf("the refresh announced the ingest again: %d events", n)
	}
}

// W06-20 (b): the 60 s refresh announces contexts it hasn't seen; the first
// read after a start only sets the baseline.
func TestLearnedEventOnRefreshDiff(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("refresh")
	sales := e.dept(tn, "Sales", 0)
	e.seed(tn, 2, "sales")
	_ = e.state(tn)
	if n := len(e.activities(tn, "brain.learned")); n != 0 {
		t.Fatalf("the baseline read announced %d events", n)
	}
	ws := e.oeWS(tn)
	var fresh []string
	for i := 0; i < 3; i++ {
		fresh = append(fresh, e.fake.Seed(ws, "Out of band "+itoa(i), "From a connector.", "sales"))
	}
	_ = e.state(tn) // inside the TTL: no read, no event
	if n := len(e.activities(tn, "brain.learned")); n != 0 {
		t.Fatalf("an event inside the TTL: %d", n)
	}
	e.advance(brain.ViewTTL + time.Second)
	_ = e.state(tn)
	evs := e.activities(tn, "brain.learned")
	if len(evs) != 1 || num(evs[0]["total_new"]) != 3 {
		t.Fatalf("events %v", evs)
	}
	var got []string
	for _, x := range evs[0]["items"].([]any) {
		it := x.(map[string]any)
		got = append(got, it["id"].(string))
		if it["department_id"] != sales.String() {
			t.Fatalf("item department %v", it["department_id"])
		}
	}
	sort.Strings(got)
	var wantIDs []string
	for _, id := range fresh {
		wantIDs = append(wantIDs, "kp:"+id)
	}
	sort.Strings(wantIDs)
	if strings.Join(got, ",") != strings.Join(wantIDs, ",") {
		t.Fatalf("items %v, want %v", got, wantIDs)
	}
	var actor string
	if err := e.pool.QueryRow(t.Context(), `SELECT actor_kind FROM fos_activity WHERE workspace_id = $1 AND type = 'brain.learned'`, tn.ws).Scan(&actor); err != nil || actor != string(platform.ActorSystem) {
		t.Fatalf("actor %q (%v)", actor, err)
	}
	// Nothing new: no event.
	e.advance(brain.ViewTTL + time.Second)
	_ = e.state(tn)
	if n := len(e.activities(tn, "brain.learned")); n != 1 {
		t.Fatalf("%d events after a quiet refresh", n)
	}
}

// W06-20: at most 20 items per event; total_new counts them all.
func TestLearnedEventCap20(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cap20")
	e.seed(tn, 1, "inbox")
	_ = e.state(tn)
	e.seed(tn, 25, "inbox")
	e.advance(brain.ViewTTL + time.Second)
	_ = e.state(tn)
	evs := e.activities(tn, "brain.learned")
	if len(evs) != 1 {
		t.Fatalf("%d events", len(evs))
	}
	if items := evs[0]["items"].([]any); len(items) != 20 || num(evs[0]["total_new"]) != 25 {
		t.Fatalf("%d items, total_new %v", len(items), evs[0]["total_new"])
	}
}

// W06-20: a failed ingest lists as failed with OE's real error.
func TestLearnedFailedKeepsRealError(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("failed")
	e.seed(tn, 1, "inbox")
	e.fake.FailRoute("/api/ingest", 500)
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Will fail", "text": "Nope."})
	want(t, r, http.StatusBadGateway)
	e.fake.FailRoute("/api/ingest", 0)
	b := e.learned(tn, "")
	var found bool
	for _, it := range b.Items {
		if it.Title == "Will fail" {
			found = true
			if it.Status != "failed" || it.Error == nil || !strings.Contains(*it.Error, "fake failure on /api/ingest") ||
				!strings.HasPrefix(it.ID, "ingest:") || it.Source != brain.SourceFounderOS || it.URI != nil {
				t.Fatalf("failed item %+v (error %s)", it, s(it.Error))
			}
		}
	}
	if !found {
		t.Fatal("the failed ingest isn't listed")
	}
	if n := len(e.activities(tn, "brain.learned")); n != 0 {
		t.Fatalf("a failed ingest announced %d events", n)
	}
}

type coverageBody struct {
	Items []struct {
		DepartmentID  string  `json:"department_id"`
		Name          string  `json:"name"`
		OENode        *string `json:"oe_node"`
		Mapping       string  `json:"mapping"`
		FilesTotal    *int    `json:"files_total"`
		FilesRecent7d *int    `json:"files_recent_7d"`
		Agents        int     `json:"agents"`
		Skills        int     `json:"skills"`
		Reads         []struct {
			OENode  string `json:"oe_node"`
			Runs30d int    `json:"runs_30d"`
		} `json:"reads"`
	} `json:"items"`
}

func (e *env) coverage(tn tenant) coverageBody {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/coverage", &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b coverageBody
	r.json(e.t, &b)
	return b
}

func ip(p *int) string {
	if p == nil {
		return "null"
	}
	return fmt.Sprint(*p)
}

// W06-21: per department, its node and how it matched, files and recent
// files, agents, skills, and the top 5 folders its skills read in 30 days.
func TestCoverageShape(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cover")
	o := e.org(tn)
	a := e.skill(tn, "cover-a", "playbooks")
	b := e.skill(tn, "cover-b")
	c := e.skill(tn, "cover-c")
	e.link(tn, o.lead, a)
	e.link(tn, o.worker, a)
	e.link(tn, o.worker, b)
	e.link(tn, o.fin, c)
	now := time.Now()
	e.skillRun(tn, o.lead, a, now.Add(-time.Hour), "sales", "pricing")
	e.skillRun(tn, o.worker, b, now.Add(-2*time.Hour), "sales")
	for i := 0; i < 5; i++ {
		e.skillRun(tn, o.worker, b, now.Add(-time.Duration(i+3)*time.Hour), "n"+itoa(i))
	}
	e.skillRun(tn, o.lead, a, now.Add(-40*24*time.Hour), "old") // outside 30 days
	e.seed(tn, 4, "sales")
	cv := e.coverage(tn)
	if len(cv.Items) != 3 {
		t.Fatalf("%d rows", len(cv.Items))
	}
	sales := cv.Items[0]
	if sales.DepartmentID != o.sales.String() || sales.Name != "Sales" || s(sales.OENode) != "sales" || sales.Mapping != brain.MapName ||
		ip(sales.FilesTotal) != "4" || ip(sales.FilesRecent7d) != "4" || sales.Agents != 2 || sales.Skills != 2 {
		t.Fatalf("Sales row %+v (files %s, recent %s)", sales, ip(sales.FilesTotal), ip(sales.FilesRecent7d))
	}
	if len(sales.Reads) != 5 || sales.Reads[0].OENode != "sales" || sales.Reads[0].Runs30d != 2 {
		t.Fatalf("Sales reads %+v", sales.Reads)
	}
	for _, r := range sales.Reads {
		if r.OENode == "old" {
			t.Fatal("a read older than 30 days counted")
		}
	}
	fin := cv.Items[1]
	if fin.Agents != 1 || fin.Skills != 1 || len(fin.Reads) != 0 {
		t.Fatalf("Finance row %+v", fin)
	}
	// Declared reads count with 0 runs when nothing observed them.
	e.link(tn, o.fin, a)
	cv = e.coverage(tn)
	if r := cv.Items[1].Reads; len(r) != 1 || r[0].OENode != "playbooks" || r[0].Runs30d != 0 {
		t.Fatalf("Finance reads %+v", r)
	}
	// Eight days on, nothing is recent.
	e.advance(8 * 24 * time.Hour)
	if got := e.coverage(tn).Items[0]; ip(got.FilesRecent7d) != "0" || ip(got.FilesTotal) != "4" {
		t.Fatalf("after 8 days: files %s recent %s", ip(got.FilesTotal), ip(got.FilesRecent7d))
	}
}

// W06-21: an unmapped department has no node and null file counts.
func TestCoverageUnmapped(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("unmapped")
	legal := e.dept(tn, "Legal", 0)
	e.seed(tn, 3, "sales")
	it := e.coverage(tn).Items[0]
	if it.DepartmentID != legal.String() || it.OENode != nil || it.Mapping != brain.MapNone || it.FilesTotal != nil || it.FilesRecent7d != nil {
		t.Fatalf("unmapped row %+v", it)
	}
}

// W06-21: a failed read is null, never 0: with no read at all both counts
// are null; on a snapshot the total survives and the recent count is null.
func TestCoverageNullOnFailedRead(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("nullread")
	sales := e.dept(tn, "Sales", 0)
	e.seed(tn, 3, "sales")
	if it := e.coverage(tn).Items[0]; ip(it.FilesTotal) != "3" || ip(it.FilesRecent7d) != "3" {
		t.Fatalf("live row %+v", it)
	}
	e.fake.Set(fakes.ScenarioError)
	e.advance(brain.ViewTTL + time.Second)
	it := e.coverage(tn).Items[0]
	if e.state(tn).State != brain.StateSnapshot || ip(it.FilesTotal) != "3" || it.FilesRecent7d != nil || s(it.OENode) != "sales" {
		t.Fatalf("snapshot row %+v (files %s)", it, ip(it.FilesTotal))
	}

	e2 := newEnv(t)
	tn2 := e2.tenant("nullread-down")
	d2 := e2.dept(tn2, "Sales", 0)
	_ = e2.oeWS(tn2)
	e2.fake.Set(fakes.ScenarioError)
	it = e2.coverage(tn2).Items[0]
	if it.DepartmentID != d2.String() || it.FilesTotal != nil || it.FilesRecent7d != nil {
		t.Fatalf("down row %+v", it)
	}
	_ = sales
}

type stateDetail struct {
	State  string `json:"state"`
	Engine *struct {
		Kind    string  `json:"kind"`
		Version *string `json:"version"`
	} `json:"engine"`
	Probe struct {
		LatencyMSP50 *int    `json:"latency_ms_p50"`
		LastAt       *string `json:"last_at"`
	} `json:"probe"`
}

func (e *env) stateDetail(tn tenant) stateDetail {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/state", &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b stateDetail
	r.json(e.t, &b)
	return b
}

// W06-22: /brain/state names the engine: fake, dev (a loopback URL),
// bundled (the packaged app's flag on a loopback URL) or external; null
// when none is set up. None of these reach a live engine.
func TestStateReportsEngineKind(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("kind-fake")
	e.seed(tn, 1, "inbox")
	st := e.stateDetail(tn)
	if st.Engine == nil || st.Engine.Kind != brain.EngineFake || st.Engine.Version == nil || *st.Engine.Version == "" {
		t.Fatalf("fake engine %+v", st.Engine)
	}

	none := newEnv(t, noOE)
	if st := none.stateDetail(none.tenant("kind-none")); st.Engine != nil || st.State != brain.StateNone {
		t.Fatalf("no engine: %+v", st)
	}

	at := func(url string) opt {
		return func(c *platform.Config) {
			delete(c.Fakes, "oe")
			c.OE.URL, c.OE.BootstrapKey = url, "oe_test_key_never_sent_anywhere_live"
		}
	}
	// Port 1 on loopback refuses at once; .invalid never resolves.
	dev := newEnv(t, at("http://127.0.0.1:1"))
	tnd := dev.tenant("kind-dev")
	if st := dev.stateDetail(tnd); st.Engine == nil || st.Engine.Kind != brain.EngineDev || st.State != brain.StateDown {
		t.Fatalf("dev engine %+v state %s", st.Engine, st.State)
	}
	cfg := brain.ConfigFrom(func(k string) string {
		if k == "FOUNDEROS_ENABLE_LOCAL_BACKEND" {
			return "1"
		}
		return ""
	})
	if !cfg.Bundled {
		t.Fatal("FOUNDEROS_ENABLE_LOCAL_BACKEND=1 isn't the bundled flag")
	}
	dev.s.SetConfig(cfg)
	if st := dev.stateDetail(tnd); st.Engine == nil || st.Engine.Kind != brain.EngineBundled {
		t.Fatalf("bundled engine %+v", st.Engine)
	}
	ext := newEnv(t, at("http://oe.invalid:1"))
	ext.s.SetConfig(cfg) // the flag doesn't make a remote engine bundled
	if st := ext.stateDetail(ext.tenant("kind-ext")); st.Engine == nil || st.Engine.Kind != brain.EngineExternal {
		t.Fatalf("external engine %+v", st.Engine)
	}
	for url, want := range map[string]string{
		"http://localhost:4200": brain.EngineDev, "http://[::1]:4200": brain.EngineDev, "http://127.0.0.1:4200": brain.EngineDev,
		"https://oe.example.com": brain.EngineExternal, "": brain.EngineExternal,
	} {
		if got := brain.EngineKindFor(url, false, false); got != want {
			t.Errorf("%q: %s, want %s", url, got, want)
		}
	}
	if brain.EngineKindFor("http://localhost:4200", true, true) != brain.EngineFake || brain.EngineKindFor("http://localhost:51000", false, true) != brain.EngineBundled {
		t.Error("fake or bundled not named")
	}
}

// W06-22: latency_ms_p50 is the median over the last 20 health checks.
func TestProbeLatencyWindow20(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("latency")
	e.seed(tn, 1, "inbox")
	if st := e.stateDetail(tn); st.Probe.LatencyMSP50 == nil || st.Probe.LastAt == nil {
		t.Fatalf("after one probe %+v", st.Probe)
	}
	n := 0
	e.fake.SetObserver(func(r *http.Request, _ []byte) {
		if r.URL.Path == "/api/health" {
			n++
			e.advance(time.Duration(n) * time.Millisecond)
		}
	})
	for i := 0; i < 25; i++ {
		e.advance(brain.ViewTTL + time.Second)
		_ = e.stateDetail(tn)
	}
	e.fake.SetObserver(nil)
	st := e.stateDetail(tn)
	// The window holds probes 6 to 25 ms; the lower middle of 20 is 15.
	if n != 25 || st.Probe.LatencyMSP50 == nil || *st.Probe.LatencyMSP50 != 15 {
		t.Fatalf("%d probes, p50 %v", n, ip(st.Probe.LatencyMSP50))
	}
	last, err := time.Parse(time.RFC3339Nano, *st.Probe.LastAt)
	e.mu.Lock()
	now := e.now
	e.mu.Unlock()
	if err != nil || !last.Equal(now.UTC()) {
		t.Fatalf("last_at %s, want %s (%v)", *st.Probe.LastAt, now.UTC(), err)
	}

	none := newEnv(t, noOE)
	if st := none.stateDetail(none.tenant("latency-none")); st.Probe.LatencyMSP50 != nil || st.Probe.LastAt != nil {
		t.Fatalf("no engine, probe %+v", st.Probe)
	}
}
