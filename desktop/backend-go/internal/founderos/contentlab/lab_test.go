package contentlab_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestPagesProxyTheForkAndSample(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	r := e.do("GET", api+"/pages/today", &a.member, a.ws, nil)
	if r.code != 200 || !strings.Contains(string(r.body), `"text":"1.4x"`) {
		t.Fatalf("today %d %.300s", r.code, r.body)
	}
	if e.fake.LastCall.Acting != e.acting(a) || e.fake.LastCall.FOS != a.ws {
		t.Fatalf("mapped workspace %+v", e.fake.LastCall)
	}
	s := e.do("GET", api+"/pages/ledger?sample=1", &a.member, a.ws, nil)
	if s.code != 200 || !strings.Contains(string(s.body), `"sample":true`) {
		t.Fatalf("sample %d %.200s", s.code, s.body)
	}
	if e.do("GET", api+"/pages/nope", &a.member, a.ws, nil).code != 404 {
		t.Fatal("bad page is 404")
	}
}

// M03-B04: an unlisted path is never forwarded.
func TestProxyAllowList(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	before := len(e.fake.Calls())
	for _, p := range []string{"/sheets/post/..%2F..%2Fhealth", "/sheets/nope/x", "/sheets/post/not-a-uuid"} {
		if r := e.do("GET", api+p, &a.member, a.ws, nil); r.code != 404 {
			t.Fatalf("%s: %d", p, r.code)
		}
	}
	for _, c := range e.fake.Calls()[before:] {
		if strings.Contains(c.Op, "sheets") {
			t.Fatalf("forwarded %+v", c)
		}
	}
	if _, err := cintel.From(e.d).Do(context.Background(), cintel.Call{Method: "GET", Path: "/api/v1/scrape"}); err != cintel.ErrNotAllowed {
		t.Fatalf("client allowed %v", err)
	}
}

// M03-B04: fork 404, 409, 422 pass through; 5xx and refused connections are 502; unset is 503 (pages: the shell, W10-21).
func TestErrorMapping(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	r := e.do("POST", api+"/ideas", &a.manager, a.ws, map[string]any{"action": "from_event", "event_id": "00000000-0000-4000-8007-000000000004", "angle": "drama"})
	if code, msg := r.err(t); r.code != 422 || code != "not_grounded" || msg != "Found 0 breakouts on this angle. An idea needs 2 to be grounded." {
		t.Fatalf("422 %d %s %s", r.code, code, msg)
	}
	e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "instagram", "handle": "me", "kind": "owned"})
	if r := e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "instagram", "handle": "@me", "kind": "owned"}); r.code != 409 {
		t.Fatalf("409 %d", r.code)
	}
	if r := e.do("GET", api+"/sheets/post/"+uuid.NewString(), &a.member, a.ws, nil); r.code != 404 {
		t.Fatalf("404 %d", r.code)
	}
	e.fake.Set(fakes.ScenarioError)
	if r := e.do("GET", api+"/pages/today", &a.member, a.ws, nil); r.code != 502 {
		t.Fatalf("502 %d", r.code)
	}
	e2 := newEnv(t, noCintel)
	b := e2.tenant("b")
	// Pages answer their shell (W10-21, TestPageShellWhenNotConfigured); the reads that need the service are 503.
	r = e2.do("GET", api+"/setup", &b.member, b.ws, nil)
	if code, _ := r.err(t); r.code != 503 || code != "not_configured" || !strings.Contains(string(r.body), `"setup":"/connections#contentlab"`) {
		t.Fatalf("503 %d %s", r.code, r.body)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/v1/workspaces" {
			_, _ = io.WriteString(w, `{"cintel_workspace_id":"`+uuid.NewString()+`","created":true}`)
			return
		}
		w.WriteHeader(500)
		_, _ = io.WriteString(w, `{"error":{"code":"database_error","message":"The Content Lab database refused the request.","ref":"x"}}`)
	}))
	defer srv.Close()
	e3 := newEnv(t, withClient(srv.URL, strings.Repeat("k", 40)))
	c := e3.tenant("c")
	r = e3.do("GET", api+"/pages/today", &c.member, c.ws, nil)
	if _, msg := r.err(t); r.code != 502 || !strings.Contains(msg, "database refused") {
		t.Fatalf("5xx %d %s", r.code, r.body)
	}
	e4 := newEnv(t, withClient("http://127.0.0.1:1", strings.Repeat("k", 40)))
	d := e4.tenant("d")
	if r := e4.do("GET", api+"/pages/today", &d.member, d.ws, nil); r.code != 503 && r.code != 502 {
		t.Fatalf("refused connection %d %s", r.code, r.body)
	}
}

// M03-B04: a write with ?sample=1 is 409.
func TestSampleReadOnly(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	for _, w := range []struct{ m, p string }{{"POST", "/sources"}, {"POST", "/runs"}, {"POST", "/ideas"}, {"PUT", "/spend/lines/apify.sync"}} {
		r := e.do(w.m, api+w.p+"?sample=1", &a.admin, a.ws, map[string]any{})
		if code, msg := r.err(t); r.code != 409 || code != "sample_read_only" || msg != contentlab.ReadOnly {
			t.Fatalf("%s %s: %d %s", w.m, w.p, r.code, code)
		}
	}
}

func setLine(t *testing.T, e *env, tn tenant, line string, cents int) {
	t.Helper()
	r := e.do("PUT", api+"/spend/lines/"+line, &tn.admin, tn.ws, map[string]any{"cap_cents": cents, "enabled": true})
	if r.code != 200 {
		t.Fatalf("put line %d %s", r.code, r.body)
	}
}

func run(t *testing.T, e *env, tn tenant, confirm bool, key string) resp {
	t.Helper()
	h := map[string]string{}
	if key != "" {
		h[platform.IdempotencyHeader] = key
	}
	return e.do("POST", api+"/runs", &tn.manager, tn.ws, map[string]any{"kind": "sync", "confirm": confirm}, h)
}

func poll(t *testing.T, e *env, tn tenant, id string) contentlab.RunProgress {
	t.Helper()
	var p contentlab.RunProgress
	for i := 0; i < 5; i++ {
		r := e.do("GET", api+"/runs/"+id, &tn.member, tn.ws, nil)
		if r.code != 200 {
			t.Fatalf("progress %d %s", r.code, r.body)
		}
		r.json(t, &p)
		if p.State == "done" || p.State == "failed" {
			break
		}
	}
	return p
}

// M03-B05: 412 then confirm runs once; 409 at the line cap; settle uses the
// outbox actual; unknown settles at the estimate; live spend off never calls the fork.
func TestRunSpendFlow(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	r := run(t, e, a, false, "")
	if code, msg := r.err(t); r.code != 412 || code != "confirm_required" || msg != "This run reads about 40 posts for $0.11 to $0.18." {
		t.Fatalf("412 %d %s %s", r.code, code, msg)
	}
	if n := len(e.fake.Runs(e.acting(a))); n != 0 {
		t.Fatalf("a 412 started %d runs", n)
	}
	r = run(t, e, a, true, "key-1")
	if r.code != 202 {
		t.Fatalf("202 %d %s", r.code, r.body)
	}
	var started contentlab.RunStarted
	r.json(t, &started)
	if again := run(t, e, a, true, "key-1"); again.code != 202 || len(e.fake.Runs(e.acting(a))) != 1 {
		t.Fatalf("idempotent start: %d runs", len(e.fake.Runs(e.acting(a))))
	}
	// The outbox carries the run's real charge: 5 cents.
	cid := e.scalar(a.ws, `SELECT cintel_run_id::text FROM fos_lab_runs WHERE id = $1`, started.RunID).(string)
	e.fake.Usage(e.acting(a), map[string]any{"run_id": cid, "kind": "apify", "provider": "apify", "model": nil, "quantity": 40, "unit": "item", "cost_usd": 0.05, "tokens_in": nil, "tokens_out": nil, "provider_ref": "apify:x"})
	p := poll(t, e, a, started.RunID.String())
	if p.State != "done" || p.SettledCents == nil || *p.SettledCents != 5 || p.CostUnknown {
		t.Fatalf("settled %+v", p)
	}
	if st := e.scalar(a.ws, `SELECT state || ':' || coalesce(settled_cents::int::text, '') FROM fos_spend_reservations WHERE id = (SELECT reservation_id FROM fos_lab_runs WHERE id = $1)`, started.RunID); st != "settled:5" {
		t.Fatalf("reservation %v", st)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE module = 'contentlab' AND job_id = $1`, started.RunID.String()); n.(int32) != 2 {
		t.Fatalf("ledger rows %v", n)
	}

	// Unknown actual: the ledger keeps null; the run is cost_unknown at its estimate.
	r = run(t, e, a, true, "key-2")
	r.json(t, &started)
	cid = e.scalar(a.ws, `SELECT cintel_run_id::text FROM fos_lab_runs WHERE id = $1`, started.RunID).(string)
	e.fake.Usage(e.acting(a), map[string]any{"run_id": cid, "kind": "apify", "provider": "apify", "model": nil, "quantity": 40, "unit": "item", "cost_usd": nil, "tokens_in": nil, "tokens_out": nil, "provider_ref": "apify:y"})
	p = poll(t, e, a, started.RunID.String())
	if !p.CostUnknown || p.SettledCents == nil || *p.SettledCents != p.EstimateCents {
		t.Fatalf("unknown %+v", p)
	}

	// The line cap: 5 settled plus 18 held at the estimate (unknown) is $0.23 used.
	setLine(t, e, a, "apify.sync", 30)
	r = run(t, e, a, true, "key-3")
	if code, msg := r.err(t); r.code != 409 || code != "line_capped" || msg != "The apify.sync line has $0.07 left of $0.30 this month." {
		t.Fatalf("capped %d %s %s", r.code, code, msg)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_activity WHERE type = 'spend.line_capped'`); n.(int32) < 1 {
		t.Fatal("no spend.line_capped event")
	}

	// Live spend off: a real (non-fake) fork is never called.
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		switch r.URL.Path {
		case "/internal/v1/workspaces":
			_, _ = io.WriteString(w, `{"cintel_workspace_id":"`+uuid.NewString()+`","created":true}`)
		case "/internal/v1/runs/plan":
			_, _ = io.WriteString(w, `{"line":"apify.sync","kind":"sync","items":30,"est_usd":{"low":0.07,"point":0.08,"high":0.1},"thinned":false,"skipped":[],"price_source":"x","calibration":1}`)
		case "/internal/v1/runs":
			t.Error("the fork was called with live spend off")
		}
	}))
	defer srv.Close()
	e2 := newEnv(t, withClient(srv.URL, strings.Repeat("k", 40)))
	b := e2.tenant("b")
	r = run(t, e2, b, true, "")
	if code, _ := r.err(t); r.code != 409 || code != "live_spend_off" {
		t.Fatalf("live off %d %s", r.code, r.body)
	}
}

// M03-B06: a duplicate pull and a crash before the ack leave one ledger row per outbox row.
func TestUsageSyncExactlyOnce(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	ctx := scope(a.ws, a.owner, platform.RoleOwner)
	act := e.acting(a)
	for i := 0; i < 3; i++ {
		e.fake.Usage(act, map[string]any{"run_id": nil, "kind": "llm", "provider": "gemini", "model": "gemini-2.0-flash", "quantity": 100, "unit": "token", "cost_usd": nil, "tokens_in": 80, "tokens_out": 20, "provider_ref": "analysis:p"})
	}
	if n, err := e.s.SyncUsage(ctx); err != nil || n != 3 {
		t.Fatalf("first pull %d %v", n, err)
	}
	// A crash before the ack: rewind the cursor, pull again.
	_ = platform.WithWorkspaceTx(ctx, e.pool, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_lab_sync SET usage_cursor = 0`)
		return err
	})
	if n, err := e.s.SyncUsage(ctx); err != nil || n != 0 {
		t.Fatalf("replay recorded %d %v", n, err)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE provider_ref LIKE 'cintel:%'`); n.(int32) != 3 {
		t.Fatalf("ledger rows %v", n)
	}
	if v := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE provider_ref LIKE 'cintel:%' AND cost_cents IS NULL AND model = 'gemini-2.0-flash' AND tokens_in = 80 AND module = 'contentlab'`); v.(int32) != 3 {
		t.Fatalf("row shape %v", v)
	}
}

// M03-B07: the scheduler reserves before the run; at the cap it records a refusal, no 412.
func TestSchedulerReservesBeforeRun(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "instagram", "handle": "me", "kind": "owned"})
	ctx := platform.JobScope(context.Background(), a.ws, contentlab.SchedulerJob)
	runs, err := e.s.Tick(ctx)
	if err != nil || len(runs) != 1 || runs[0].State != "queued" || runs[0].ReservationID == nil || !runs[0].Scheduled {
		t.Fatalf("tick %+v %v", runs, err)
	}
	if st := e.scalar(a.ws, `SELECT state FROM fos_spend_reservations WHERE id = $1`, *runs[0].ReservationID); st != "held" {
		t.Fatalf("hold %v", st)
	}
}

func TestSchedulerRefusesAtCap(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "instagram", "handle": "me", "kind": "owned"})
	setLine(t, e, a, "apify.sync", 1)
	ctx := platform.JobScope(context.Background(), a.ws, contentlab.SchedulerJob)
	runs, err := e.s.Tick(ctx)
	if err != nil || len(runs) != 1 || runs[0].State != "refused" || runs[0].RefusedReason == nil || !strings.Contains(*runs[0].RefusedReason, "left of $0.01") {
		t.Fatalf("refused %+v %v", runs, err)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_activity WHERE type = 'run.refused'`); n.(int32) != 1 {
		t.Fatalf("run.refused events %v", n)
	}
	if n := len(e.fake.Runs(e.acting(a))); n != 0 {
		t.Fatalf("the fork got %d runs", n)
	}
}

// M03-B08: prepare, 3 stub calls, commit, 3 usage rows with module contentlab; a 422 makes no llm call.
func TestGenerateIdeasBridge(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	r := e.do("POST", api+"/ideas", &a.manager, a.ws, map[string]any{"action": "generate", "confirm": true})
	if r.code != 202 {
		t.Fatalf("generate %d %s", r.code, r.body)
	}
	var g contentlab.GenerateResult
	r.json(t, &g)
	if len(g.Kept) != 10 || g.Candidates != 24 {
		t.Fatalf("kept %+v", g)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE kind = 'llm' AND module = 'contentlab' AND job_id = $1`, g.RunID.String()); n.(int32) != 3 {
		t.Fatalf("llm rows %v", n)
	}
	if st := e.scalar(a.ws, `SELECT state FROM fos_lab_runs WHERE id = $1`, g.RunID); st != "done" {
		t.Fatalf("batch %v", st)
	}
	before := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE kind = 'llm'`)
	r = e.do("POST", api+"/ideas", &a.manager, a.ws, map[string]any{"action": "from_event", "event_id": "00000000-0000-4000-8007-000000000004", "angle": "how_to"})
	if r.code != 422 {
		t.Fatalf("grounding %d %s", r.code, r.body)
	}
	if after := e.scalar(a.ws, `SELECT count(*)::int FROM fos_usage_events WHERE kind = 'llm'`); after != before {
		t.Fatalf("a 422 called the model: %v then %v", before, after)
	}
}

type fakeStudio struct {
	calls int
	last  contentlab.StudioIdeaInput
}

func (f *fakeStudio) CreateIdeaTx(ctx context.Context, tx pgx.Tx, in contentlab.StudioIdeaInput) (uuid.UUID, error) {
	f.calls++
	f.last = in
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte(in.Title)), nil
}

// M03-B09.
func TestSendToStudioOnce(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	st := &fakeStudio{}
	e.s.UseStudio(st)
	idea := "a5b1d6f2-9c3e-5e0a-8f1b-000000000000"
	w, _ := cintel.LoadWorld("full")
	for id := range w.Sheets["idea"] {
		idea = id
		break
	}
	r1 := e.do("POST", api+"/ideas/"+idea+"/send-to-studio", &a.manager, a.ws, nil)
	r2 := e.do("POST", api+"/ideas/"+idea+"/send-to-studio", &a.manager, a.ws, nil)
	var s1, s2 contentlab.Sent
	r1.json(t, &s1)
	r2.json(t, &s2)
	if r1.code != 201 || r2.code != 200 || s1.StudioIdeaID != s2.StudioIdeaID || st.calls != 1 || !s2.Existing {
		t.Fatalf("once: %d %d %v %v calls %d", r1.code, r2.code, s1, s2, st.calls)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_activity WHERE type IN ('handoff.sent', 'idea.from_lab')`); n.(int32) != 2 {
		t.Fatalf("one activity row per module: %v", n)
	}
	page := e.do("GET", api+"/sheets/idea/"+idea, &a.member, a.ws, nil)
	if !strings.Contains(string(page.body), `"state":"sent"`) {
		t.Fatalf("sheet shows sent: %.300s", page.body)
	}
}

// M03-B09 through Studio's own service (no fake): the idea lands in
// fos_studio_ideas in the sender's workspace only, and Studio's list shows it.
func TestSendToStudioRealStudio(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("a"), e.tenant("b")
	w, _ := cintel.LoadWorld("full")
	var idea string
	for id := range w.Sheets["idea"] {
		idea = id
		break
	}
	r := e.do("POST", api+"/ideas/"+idea+"/send-to-studio", &a.manager, a.ws, nil)
	var sent contentlab.Sent
	r.json(t, &sent)
	if r.code != 201 || sent.StudioIdeaID == uuid.Nil || sent.Existing {
		t.Fatalf("send %d %s", r.code, r.body)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_studio_ideas WHERE id = $1 AND created_by IS NOT NULL AND length(notes) > 0`, sent.StudioIdeaID); n.(int32) != 1 {
		t.Fatalf("studio idea row in A: %v", n)
	}
	if n := e.scalar(b.ws, `SELECT count(*)::int FROM fos_studio_ideas WHERE id = $1`, sent.StudioIdeaID); n.(int32) != 0 {
		t.Fatalf("B sees A's studio idea: %v", n)
	}
	list := e.do("GET", "/api/v1/fos/studio/ideas", &a.member, a.ws, nil)
	if list.code != 200 || !strings.Contains(string(list.body), sent.StudioIdeaID.String()) {
		t.Fatalf("studio list %d %.300s", list.code, list.body)
	}
	again := e.do("POST", api+"/ideas/"+idea+"/send-to-studio", &a.manager, a.ws, nil)
	var s2 contentlab.Sent
	again.json(t, &s2)
	if again.code != 200 || !s2.Existing || s2.StudioIdeaID != sent.StudioIdeaID {
		t.Fatalf("second send %d %s", again.code, again.body)
	}
	if n := e.scalar(a.ws, `SELECT count(*)::int FROM fos_studio_ideas`); n.(int32) != 1 {
		t.Fatalf("one studio idea: %v", n)
	}
}

func TestSendToStudioMapping(t *testing.T) {
	long := strings.Repeat("word ", 1000)
	f := "Screen recording " + strings.Repeat("x", 100)
	pl := "instagram"
	dur := 45
	url := "https://example.invalid/p/1"
	h := contentlab.Handoff{Title: strings.Repeat("T", 250), Angle: "how_to", HookRecs: []string{strings.Repeat("h", 600)}, Format: &f, Platform: &pl, DurationS: &dur, LabURL: "http://127.0.0.1:5300/lab/ideas?idea=x",
		Tension: &contentlab.Tension{Belief: "You need a team", Reframe: "One agent does it"}}
	h.Grounding = append(h.Grounding, struct {
		PostURL   *string `json:"post_url"`
		Creator   string  `json:"creator"`
		RatioText string  `json:"ratio_text"`
	}{PostURL: &url, Creator: "c", RatioText: "4.4x"})
	in := contentlab.MapHandoff(h)
	if len([]rune(in.Title)) != 200 || len([]rune(in.Hook)) != 500 || len([]rune(in.Format)) > 80 || in.Type != "other" || in.Platforms[0] != "instagram" || *in.LengthS != 45 {
		t.Fatalf("limits %d %d %d %+v", len(in.Title), len(in.Hook), len(in.Format), in)
	}
	if in.Body != "You need a team, then One agent does it" {
		t.Fatalf("body %q", in.Body)
	}
	if in.Notes != "From Content Lab: http://127.0.0.1:5300/lab/ideas?idea=x. Angle: how_to. Grounded in: https://example.invalid/p/1 (4.4x)." {
		t.Fatalf("notes %q", in.Notes)
	}
	h.Script = &struct {
		ScriptID string `json:"script_id"`
		Version  int    `json:"version"`
		Sections []struct {
			Type   string `json:"type"`
			Spoken string `json:"spoken"`
		} `json:"sections"`
	}{ScriptID: "s", Version: 2}
	h.Script.Sections = append(h.Script.Sections, struct {
		Type   string `json:"type"`
		Spoken string `json:"spoken"`
	}{"hook", "Hook line"}, struct {
		Type   string `json:"type"`
		Spoken string `json:"spoken"`
	}{"body", long}, struct {
		Type   string `json:"type"`
		Spoken string `json:"spoken"`
	}{"cta", strings.Repeat("c", 200)})
	in = contentlab.MapHandoff(h)
	if in.Hook != "Hook line" || len([]rune(in.Body)) > 2000 || len([]rune(in.CTA)) != 120 {
		t.Fatalf("script map %q %d %d", in.Hook, len(in.Body), len(in.CTA))
	}
}

func TestSendToStudioModuleOff(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	e.s.UseStudio(&fakeStudio{})
	if r := e.do("PUT", "/api/v1/fos/settings/modules/studio", &a.owner, a.ws, map[string]any{"enabled": false}); r.code >= 300 {
		t.Fatalf("switch studio off %d %s", r.code, r.body)
	}
	r := e.do("POST", api+"/ideas/"+uuid.NewString()+"/send-to-studio", &a.manager, a.ws, nil)
	if code, msg := r.err(t); r.code != 409 || code != "module_off" || msg != "Studio is switched off in Settings." {
		t.Fatalf("module off %d %s %s", r.code, code, msg)
	}
}

// M03-B10: queued, progress, finished in order; Last-Event-ID resumes.
func TestRunStreamEvents(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	e.s.SetStreamEvery(5 * time.Millisecond)
	r := run(t, e, a, true, "")
	var started contentlab.RunStarted
	r.json(t, &started)
	s := e.do("GET", api+"/runs/"+started.RunID.String()+"/stream", &a.member, a.ws, nil)
	var types []string
	var ids []string
	for _, line := range strings.Split(string(s.body), "\n") {
		if strings.HasPrefix(line, "event: ") {
			types = append(types, strings.TrimPrefix(line, "event: "))
		}
		if strings.HasPrefix(line, "id: ") {
			ids = append(ids, strings.TrimPrefix(line, "id: "))
		}
	}
	if strings.Join(types, ",") != "run.queued,run.started,run.progress,run.finished" {
		t.Fatalf("events %v\n%s", types, s.body)
	}
	resumed := e.do("GET", api+"/runs/"+started.RunID.String()+"/stream", &a.member, a.ws, nil, map[string]string{"Last-Event-ID": ids[1]})
	if strings.Contains(string(resumed.body), "event: run.queued") || strings.Contains(string(resumed.body), "event: run.started") || !strings.Contains(string(resumed.body), "event: run.finished") {
		t.Fatalf("resume %s", resumed.body)
	}
}

// M03-B11.
func TestLabToolClasses(t *testing.T) {
	e := newEnv(t)
	want := map[string]platform.ActionClass{
		"lab_today": "read", "lab_breakouts": "read", "lab_post": "read", "lab_radar": "read", "lab_playbook": "read", "lab_ledger": "read", "lab_ask": "read",
		"lab_add_source": "write", "lab_plan_run": "read", "lab_run": "spend", "lab_generate_ideas": "spend", "lab_create_idea": "write", "lab_write_script": "spend",
		"lab_freeze_prediction": "write", "lab_dismiss_idea": "write", "lab_send_to_studio": "write", "lab_remove_source": "destroy",
	}
	for name, class := range want {
		tl, ok := agents.LookupTool(e.d, name)
		if !ok || tl.Class != class {
			t.Fatalf("%s: %v %s", name, ok, tl.Class)
		}
		if class == platform.ClassSpend && tl.Estimate == nil {
			t.Fatalf("%s has no estimate", name)
		}
		if class == platform.ClassDestroy && tl.Loss == nil {
			t.Fatalf("%s has no loss sentence", name)
		}
		if class == platform.ClassSend {
			t.Fatalf("%s is a send tool", name)
		}
	}
	if len(contentlab.Tools(e.s)) != len(want) {
		t.Fatalf("%d tools", len(contentlab.Tools(e.s)))
	}
}

// M03-B11: lab_run over the auto-approve budget waits for an approval.
func TestLabRunToolNeedsApproval(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	tl, _ := agents.LookupTool(e.d, "lab_run")
	est, err := tl.Estimate(agents.ToolCtx{Ctx: scope(a.ws, a.owner, platform.RoleOwner), Deps: e.d}, json.RawMessage(`{"kind":"sync"}`))
	if err != nil || est.Cents == nil || *est.Cents != 18 || est.Kind != platform.UsageApify {
		t.Fatalf("estimate %+v %v", est, err)
	}
	if err := agents.From(e.d).EnsureBuiltins(scope(a.ws, a.owner, platform.RoleOwner)); err != nil {
		t.Fatal(err)
	}
	var auto bool
	_ = platform.WithWorkspaceTx(scope(a.ws, a.owner, platform.RoleOwner), e.pool, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT g.auto_approve FROM fos_agent_tools g JOIN fos_agents ag ON ag.id = g.agent_id WHERE ag.builtin_key = 'contentlab' AND g.tool_name = 'lab_run'`).Scan(&auto)
	})
	if auto {
		t.Fatal("lab_run is auto-approved on the Content Lab agent; spend must wait for an approval")
	}
}

// M03-B12.
func TestLabCapabilities(t *testing.T) {
	details := `{"ok":true,"version":"1.0.0","source_sha":"abc","capabilities":{"apify":{"state":"live","checked_at":"x"},"gemini":{"state":"error","checked_at":"x","error":"Gemini answered 401"},"stt":{"state":"not_set_up","checked_at":"x"}}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = io.WriteString(w, `{"status":"ok"}`)
		case "/api/v1/health/details":
			_, _ = io.WriteString(w, details)
		case "/internal/v1/workspaces":
			_, _ = io.WriteString(w, `{"cintel_workspace_id":"`+uuid.NewString()+`","created":true}`)
		}
	}))
	defer srv.Close()
	e := newEnv(t, withClient(srv.URL, strings.Repeat("k", 40)))
	a := e.tenant("a")
	caps, err := e.s.Capabilities(scope(a.ws, a.owner, platform.RoleOwner))
	if err != nil || caps["service"] != "live" || caps["apify"] != "live" || caps["gemini"] != "error" || caps["stt"] != "not_set_up" {
		t.Fatalf("caps %v %v", caps, err)
	}
	if h := cintel.From(e.d).Health(context.Background()); h.State != platform.StateLive {
		t.Fatalf("health %+v", h)
	}
}

// M03-B12: the workspace's Apify key goes to the fork for that run, never stored.
func TestApifyKeyPerRun(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	ctx := scope(a.ws, a.owner, platform.RoleOwner)
	key := "apify_api_WORKSPACE_ONLY_123456"
	if _, err := e.d.Secrets.Put(ctx, "apify", "APIFY_TOKEN", key); err != nil {
		t.Fatal(err)
	}
	r := run(t, e, a, true, "")
	if r.code != 202 {
		t.Fatalf("run %d %s", r.code, r.body)
	}
	if !e.fake.RunCredentialSeen(e.acting(a)) {
		t.Fatal("the run did not carry the workspace key")
	}
	if !strings.Contains(e.fake.LastCall.Secrets[0], "WORKSPACE_ONLY") {
		t.Fatal("the key isn't marked for redaction")
	}
	var leaked int
	_ = platform.WithWorkspaceTx(ctx, e.pool, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_activity WHERE data::text LIKE '%WORKSPACE_ONLY%'`).Scan(&leaked)
	})
	var idem int
	_ = platform.WithWorkspaceTx(ctx, e.pool, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_lab_runs WHERE scope::text LIKE '%WORKSPACE_ONLY%' OR coalesce(error, '') LIKE '%WORKSPACE_ONLY%'`).Scan(&idem)
	})
	if leaked+idem != 0 {
		t.Fatalf("the key reached rows: %d %d", leaked, idem)
	}
}

// M03-B02: workspace create makes the CINTEL workspace; repair re-creates a missing one.
func TestLabLinkCreateAndRepair(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	ctx := scope(a.ws, a.owner, platform.RoleOwner)
	l, err := links.From(e.d).Ensure(ctx, false)
	if err != nil || l.CintelWorkspaceID == nil || *l.CintelWorkspaceID != e.acting(a) {
		t.Fatalf("link %+v %v", l, err)
	}
	e.fake.Forget(a.ws)
	before := len(e.fake.Calls())
	if _, err := links.From(e.d).Ensure(ctx, true); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, c := range e.fake.Calls()[before:] {
		if c.Op == "EnsureWorkspace" {
			found = true
		}
	}
	if !found {
		t.Fatal("repair did not re-create the CINTEL workspace")
	}
}

// §5.1 roles: a member gets 403 on manager routes; A gets 404 on B's runs.
func TestLabRolesAndTenancy(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("a"), e.tenant("b")
	if r := e.do("POST", api+"/runs", &a.member, a.ws, map[string]any{"kind": "sync"}); r.code != 403 {
		t.Fatalf("member run %d", r.code)
	}
	if r := e.do("PUT", api+"/spend/lines/apify.sync", &a.manager, a.ws, map[string]any{"cap_cents": 1}); r.code != 403 {
		t.Fatalf("manager line %d", r.code)
	}
	r := run(t, e, b, true, "")
	var started contentlab.RunStarted
	r.json(t, &started)
	if r := e.do("GET", api+"/runs/"+started.RunID.String(), &a.owner, a.ws, nil); r.code != 404 {
		t.Fatalf("A reads B's run: %d", r.code)
	}
	if r := e.do("GET", api+"/pages/today", &a.member, b.ws, nil); r.code != 404 {
		t.Fatalf("A member on B workspace: %d", r.code)
	}
	if r := e.do("PUT", api+"/spend/lines/apify.sync", &a.admin, a.ws, map[string]any{"cap_cents": -1}); r.code != 400 {
		t.Fatalf("negative cap %d", r.code)
	}
}

// M03-S13: the Radar's money jobs are Go jobs on their own apify.radar_* lines,
// planned by the fork, reserved before they start, refused at the cap.
func TestSchedulerRadarJobs(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "instagram", "handle": "me", "kind": "owned"})
	at := time.Date(2026, 11, 23, 9, 5, 0, 0, time.UTC)
	e.d.Now = func() time.Time { return at }
	ctx := platform.JobScope(context.Background(), a.ws, contentlab.SchedulerJob)
	kinds := func(runs []contentlab.Run) map[string]contentlab.Run {
		out := map[string]contentlab.Run{}
		for _, r := range runs {
			out[r.Kind] = r
		}
		return out
	}
	// No X account watched yet: TikTok Creative Center and Product Hunt at 09:00, no X.
	runs, err := e.s.Tick(ctx)
	if err != nil {
		t.Fatal(err)
	}
	got := kinds(runs)
	if _, ok := got["radar_x"]; ok {
		t.Fatalf("radar_x ran without a watch list: %+v", runs)
	}
	for kind, line := range map[string]string{"radar_tiktok": "apify.radar_tiktok", "radar_producthunt": "apify.radar_producthunt"} {
		r, ok := got[kind]
		if !ok || r.Line != line || !r.Scheduled || r.ReservationID == nil || r.State != "queued" {
			t.Fatalf("%s: %+v", kind, r)
		}
		if st := e.scalar(a.ws, `SELECT state FROM fos_spend_reservations WHERE id = $1`, *r.ReservationID); st != "held" {
			t.Fatalf("%s hold %v", kind, st)
		}
	}
	// Watch an X account: radar.x runs hourly; the daily ones wait for 09:00.
	e.do("POST", api+"/sources", &a.manager, a.ws, map[string]any{"platform": "twitter", "handle": "OpenAI", "kind": "watch"})
	at = time.Date(2026, 11, 23, 10, 5, 0, 0, time.UTC)
	runs, _ = e.s.Tick(ctx)
	got = kinds(runs)
	if r, ok := got["radar_x"]; !ok || r.Line != "apify.radar_x" || r.ReservationID == nil {
		t.Fatalf("radar_x: %+v", runs)
	}
	if _, ok := got["radar_tiktok"]; ok {
		t.Fatalf("radar_tiktok ran at 10:05: %+v", runs)
	}
	forked := 0
	for _, k := range e.fake.RunKinds(e.acting(a)) {
		if strings.HasPrefix(k, "radar_") {
			forked++
		}
	}
	if forked != 3 {
		t.Fatalf("the fork got %d radar runs", forked)
	}
	// At the line's cap the scheduled X run is refused, never sent to the fork.
	setLine(t, e, a, "apify.radar_x", 1)
	at = time.Date(2026, 11, 23, 11, 5, 0, 0, time.UTC)
	runs, _ = e.s.Tick(ctx)
	if r := kinds(runs)["radar_x"]; r.State != "refused" || r.RefusedReason == nil || !strings.Contains(*r.RefusedReason, "left of $0.01") {
		t.Fatalf("refused %+v", r)
	}
	xs := 0
	for _, k := range e.fake.RunKinds(e.acting(a)) {
		if k == "radar_x" {
			xs++
		}
	}
	if xs != 1 {
		t.Fatalf("the fork got %d radar_x runs", xs)
	}
}

// M03-S13: a manual radar run is planned on its line (no 409), confirmed once, and reports per-kind rows.
func TestRadarRunManual(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	r := e.do("POST", api+"/runs", &a.manager, a.ws, map[string]any{"kind": "radar_tiktok", "confirm": false})
	if code, msg := r.err(t); r.code != 412 || code != "confirm_required" || msg != "This run reads about 50 trending TikTok hashtags for $0.06 to $0.09." {
		t.Fatalf("412 %d %s %s", r.code, code, msg)
	}
	r = e.do("POST", api+"/runs", &a.manager, a.ws, map[string]any{"kind": "radar_tiktok", "confirm": true}, map[string]string{platform.IdempotencyHeader: "radar-1"})
	if r.code != 202 {
		t.Fatalf("202 %d %s", r.code, r.body)
	}
	var started contentlab.RunStarted
	r.json(t, &started)
	if line := e.scalar(a.ws, `SELECT line FROM fos_lab_runs WHERE id = $1`, started.RunID); line != "apify.radar_tiktok" {
		t.Fatalf("line %v", line)
	}
	p := poll(t, e, a, started.RunID.String())
	if p.State != "done" || p.Kind != "radar_tiktok" {
		t.Fatalf("progress %+v", p)
	}
	rows, _ := json.Marshal(p.Rows)
	if !strings.Contains(string(rows), `"platform":"tiktok"`) {
		t.Fatalf("rows %s", rows)
	}
	plan := e.do("POST", api+"/runs/plan", &a.manager, a.ws, map[string]any{"kind": "radar_x"})
	var pl contentlab.Plan
	plan.json(t, &pl)
	if pl.Items != 0 || pl.Line != "apify.radar_x" {
		t.Fatalf("x plan without a watch list %+v", pl)
	}
}
