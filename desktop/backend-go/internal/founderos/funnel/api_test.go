package funnel_test

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const F = api + "/funnel"

// M04-B01: the register refuses http, userinfo and an empty host at the
// database, not only in the service.
func TestLeadMagnetURLCheck(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("urlcheck")
	ctx := context.Background()
	insert := func(u string) error {
		_, err := e.pool.Exec(ctx, `INSERT INTO fos_lead_magnets (workspace_id, name, offer, live_url, destination) VALUES ($1, 'n', 'o', $2, 'email')`, tn.ws, u)
		return err
	}
	for _, bad := range []string{"http://brody.example/kit", "https://user:pw@brody.example/kit", "https://@brody.example", "https:///kit", "ftp://x", "https://"} {
		if err := insert(bad); err == nil || !strings.Contains(err.Error(), "check") {
			t.Errorf("%q: the database must refuse it, got %v", bad, err)
		}
	}
	for _, good := range []string{"https://brody.example", "https://brody.example/kit?x=a@b", "https://brody.example:8443/a"} {
		if err := insert(good); err != nil {
			t.Errorf("%q refused: %v", good, err)
		}
	}
	// live without went_live_at is refused too.
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_lead_magnets (workspace_id, name, offer, destination, status) VALUES ($1, 'n', 'o', 'email', 'live')`, tn.ws); err == nil {
		t.Error("a live row needs went_live_at")
	}
	// The API answers the sentence.
	for _, bad := range []string{"http://brody.example/kit", "https://user:pw@brody.example", "https://@brody.example", "brody.example/kit"} {
		r := e.do(http.MethodPost, F+"/lead-magnets", &tn.manager, tn.ws, map[string]any{"name": "Kit", "offer": "A kit", "destination": "email", "live_url": bad})
		er := wantErr(t, r, 400, "invalid_url")
		if er.Message != funnel.InvalidURLMessage {
			t.Errorf("message %q", er.Message)
		}
	}
}

type magnet struct {
	ID         uuid.UUID        `json:"id"`
	Name       string           `json:"name"`
	LiveURL    *string          `json:"live_url"`
	Status     string           `json:"status"`
	WentLiveAt *string          `json:"went_live_at"`
	Campaign   *string          `json:"campaign"`
	Captures   *funnel.Captures `json:"captures"`
}

func TestLeadMagnetCRUD(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("crud-a"), e.tenant("crud-b")
	in := map[string]any{"name": "AI agency kit", "offer": "A 12-page kit", "destination": "email", "live_url": "HTTPS://brody.example/kit", "campaign": "YouTube"}
	wantErr(t, e.do(http.MethodPost, F+"/lead-magnets", &a.member, a.ws, in), 403, "role_required")
	r := e.do(http.MethodPost, F+"/lead-magnets", &a.manager, a.ws, in, map[string]string{"Idempotency-Key": "k-1"})
	want(t, r, http.StatusCreated)
	var m magnet
	r.json(t, &m)
	if m.Status != "draft" || m.WentLiveAt != nil || m.LiveURL == nil || *m.LiveURL != "https://brody.example/kit" {
		t.Fatalf("created %+v", m)
	}
	// The same Idempotency-Key replays, not a second row.
	r = e.do(http.MethodPost, F+"/lead-magnets", &a.manager, a.ws, in, map[string]string{"Idempotency-Key": "k-1"})
	want(t, r, http.StatusCreated)
	if n := e.count(`SELECT count(*) FROM fos_lead_magnets WHERE workspace_id = $1`, a.ws); n != 1 {
		t.Fatalf("rows = %d after a replay", n)
	}
	wantErr(t, e.do(http.MethodPost, F+"/lead-magnets", &a.manager, a.ws, map[string]any{"name": strings.Repeat("x", 121), "offer": "o", "destination": "email"}), 400, "invalid_name")
	wantErr(t, e.do(http.MethodPost, F+"/lead-magnets", &a.manager, a.ws, map[string]any{"name": "n", "offer": "o", "destination": "sms"}), 400, "invalid_destination")

	path := F + "/lead-magnets/" + m.ID.String()
	wantErr(t, e.do(http.MethodPatch, path, &a.member, a.ws, map[string]any{"status": "live"}), 403, "role_required")
	wantErr(t, e.do(http.MethodPatch, path, &b.owner, b.ws, map[string]any{"status": "live"}), 404, "not_found")
	r = e.do(http.MethodPatch, path, &a.manager, a.ws, map[string]any{"status": "live"})
	want(t, r, http.StatusOK)
	r.json(t, &m)
	if m.Status != "live" || m.WentLiveAt == nil {
		t.Fatalf("live: %+v", m)
	}
	first := *m.WentLiveAt
	e.advance(48 * 3600e9)
	r = e.do(http.MethodPatch, path, &a.manager, a.ws, map[string]any{"status": "paused", "campaign": nil})
	want(t, r, http.StatusOK)
	r.json(t, &m)
	if m.WentLiveAt == nil || *m.WentLiveAt != first || m.Campaign != nil {
		t.Fatalf("paused keeps went_live_at and null clears campaign: %+v", m)
	}
	r = e.do(http.MethodPatch, path, &a.manager, a.ws, map[string]any{"status": "live"})
	r.json(t, &m)
	if *m.WentLiveAt != first {
		t.Fatal("went_live_at is set the first time only")
	}
	wantErr(t, e.do(http.MethodPatch, path, &a.manager, a.ws, map[string]any{"live_url": "http://x.example"}), 400, "invalid_url")

	// List, filter, B can't see A.
	r = e.do(http.MethodGet, F+"/lead-magnets?status=live", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items []magnet `json:"items"`
	}
	r.json(t, &list)
	if len(list.Items) != 1 || list.Items[0].ID != m.ID {
		t.Fatalf("list %+v", list)
	}
	r = e.do(http.MethodGet, F+"/lead-magnets", &b.member, b.ws, nil)
	r.json(t, &list)
	if len(list.Items) != 0 {
		t.Fatal("workspace B sees A's register")
	}
	r = e.do(http.MethodGet, F+"/lead-magnets/charts", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	var ch funnel.LeadMagnetCharts
	r.json(t, &ch)
	total := 0
	for _, w := range ch.WentLiveByWeek {
		total += w.Count
	}
	if len(ch.WentLiveByWeek) != 12 || total != 1 || ch.Lands["email"] != 1 || ch.Lands["booking"] != 0 {
		t.Fatalf("charts %+v", ch)
	}

	// Delete: confirm first, with the loss sentence; then an approved row.
	er := wantErr(t, e.do(http.MethodDelete, path, &a.manager, a.ws, nil), 412, "confirm_required")
	if er.Message != funnel.DeleteStatement {
		t.Fatalf("statement %q", er.Message)
	}
	wantErr(t, e.do(http.MethodDelete, path+"?confirm=1", &b.owner, b.ws, nil), 404, "not_found")
	wantErr(t, e.do(http.MethodDelete, path+"?confirm=1", &a.member, a.ws, nil), 403, "role_required")
	want(t, e.do(http.MethodDelete, path+"?confirm=1", &a.manager, a.ws, nil), http.StatusNoContent)
	wantErr(t, e.do(http.MethodDelete, path+"?confirm=1", &a.manager, a.ws, nil), 404, "not_found")
	if n := e.count(`SELECT count(*) FROM fos_approvals WHERE workspace_id = $1 AND kind = $2 AND status = 'approved' AND executed_at IS NOT NULL AND statement LIKE '%The page itself is not touched.'`, a.ws, funnel.DeleteKind); n != 1 {
		t.Fatalf("approved delete rows = %d", n)
	}
	wantErr(t, e.do(http.MethodPatch, F+"/lead-magnets/not-a-uuid", &a.manager, a.ws, map[string]any{}), 404, "not_found")
}

// M04-B06: without Trakyo every live row's captures are Not tracked with a
// Set up link, never 0; with Trakyo (the fake) live rows count the leads
// that landed on their URL.
func TestCapturesNotTracked(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("captures")
	for _, st := range []string{"live", "draft"} {
		r := e.do(http.MethodPost, F+"/lead-magnets", &tn.manager, tn.ws, map[string]any{"name": "Offers " + st, "offer": "o", "destination": "email",
			"live_url": "https://brody.example/offers", "status": st})
		want(t, r, http.StatusCreated)
	}
	r := e.do(http.MethodGet, F+"/lead-magnets", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if strings.Contains(string(r.body), `"count":`) {
		t.Fatalf("a count rendered without Trakyo: %s", r.body)
	}
	var list struct {
		Items []magnet `json:"items"`
	}
	r.json(t, &list)
	for _, m := range list.Items {
		if m.Captures == nil || m.Captures.State != "not_tracked" || m.Captures.Count != nil || m.Captures.Setup == nil || *m.Captures.Setup != "/connections#trakyo" {
			t.Fatalf("%s captures %+v", m.Name, m.Captures)
		}
	}

	f := newEnv(t, withFakes("trakyo"))
	tf := f.tenant("captures-fake")
	for _, st := range []string{"live", "paused"} {
		want(t, f.do(http.MethodPost, F+"/lead-magnets", &tf.manager, tf.ws, map[string]any{"name": "Offers " + st, "offer": "o", "destination": "email",
			"live_url": "https://brody.example/offers/", "status": st}), http.StatusCreated)
	}
	r = f.do(http.MethodGet, F+"/lead-magnets", &tf.member, tf.ws, nil)
	r.json(t, &list)
	for _, m := range list.Items {
		switch m.Status {
		case "live":
			// Sample leads on /offers within 30 days: ld_02 (27 d), ld_06 (3 d), ld_08 (4 d).
			if m.Captures.State != "tracked" || m.Captures.Count == nil || *m.Captures.Count != 3 || m.Captures.Period != "30d" {
				t.Fatalf("live captures %+v", m.Captures)
			}
		default:
			if m.Captures.State != "not_tracked" || m.Captures.Count != nil {
				t.Fatalf("a paused page is not counted: %+v", m.Captures)
			}
		}
	}
	// A failing Trakyo is Not tracked with its real error, never 0.
	f.s.FakeFor("trakyo").Set(fakes.ScenarioError)
	f.s.Refresh(scope(tf.ws, tf.manager, platform.RoleManager))
	r = f.do(http.MethodGet, F+"/lead-magnets?status=live", &tf.member, tf.ws, nil)
	r.json(t, &list)
	if c := list.Items[0].Captures; c.State != "not_tracked" || !strings.Contains(c.Reason, "HTTP 500") {
		t.Fatalf("failing Trakyo captures %+v", c)
	}
}

type overview struct {
	Sample    bool                   `json:"sample"`
	Stages    []funnel.StageRow      `json:"stages"`
	Stats     funnel.Stats           `json:"stats"`
	Trend     funnel.Trend           `json:"trend"`
	Sources   []funnel.SourceStatus  `json:"sources"`
	Partial   []funnel.SourceFailure `json:"partial"`
	Attention struct {
		PushNow []funnel.AttentionItem `json:"push_now"`
		SaveNow []funnel.AttentionItem `json:"save_now"`
	} `json:"attention"`
	DecayMap   funnel.DecayMap `json:"decay_map"`
	ClosedLost int             `json:"closed_lost"`
	Merged     bool            `json:"trakyo_merged"`
}

func source(sts []funnel.SourceStatus, slug string) funnel.SourceStatus {
	for _, s := range sts {
		if s.Slug == slug {
			return s
		}
	}
	return funnel.SourceStatus{}
}

// M04-B09: a failing source never blocks the others (partial); every keyed
// source failing is that source's error; a 429 says when it retries. No key
// is 200 with the not_configured shape and the Set up link (W11-16 retired
// the 503).
func TestPartialSources(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("partial")
	r0 := e.do(http.MethodGet, F+"/overview", &tn.member, tn.ws, nil)
	want(t, r0, http.StatusOK)
	var o0 funnel.Overview
	r0.json(t, &o0)
	if o0.State != funnel.CardNotConfigured || o0.Cards.Pipeline.Meta.Setup == nil || *o0.Cards.Pipeline.Meta.Setup != "/connections#attio" {
		t.Fatalf("not configured %+v", o0.Cards.Pipeline.Meta)
	}
	ra := e.do(http.MethodGet, F+"/attribution", &tn.member, tn.ws, nil)
	want(t, ra, http.StatusOK)
	var a0 funnel.Attribution
	ra.json(t, &a0)
	if a0.Meta.State != funnel.CardNotConfigured {
		t.Fatalf("attribution not configured %+v", a0.Meta)
	}
	p := newProvider(t)
	e.keyed(p, "attio", "gohighlevel", "trakyo")
	p.fail.Store("gohighlevel", 500)
	r := e.do(http.MethodGet, F+"/overview?period=all", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var o overview
	r.json(t, &o)
	if len(o.Partial) != 1 || o.Partial[0].Slug != "gohighlevel" || !strings.Contains(o.Partial[0].Message, "GoHighLevel returned HTTP 500") {
		t.Fatalf("partial %+v", o.Partial)
	}
	if g := source(o.Sources, "gohighlevel"); g.State != "error" || g.Error == nil {
		t.Fatalf("GHL chip %+v", g)
	}
	if a := source(o.Sources, "attio"); a.State != "key_saved" || a.Fake {
		t.Fatalf("Attio chip %+v (a key never verified is Key saved, never live)", a)
	}
	if o.Stages[0].Count != 5 || o.ClosedLost != 1 || !o.Merged {
		t.Fatalf("Attio stages %+v closed lost %d merged %v", o.Stages, o.ClosedLost, o.Merged)
	}
	// Both CRMs failing: the first source's real error.
	e.s.Refresh(scope(tn.ws, tn.manager, platform.RoleManager))
	p.fail.Store("attio", 502)
	er := wantErr(t, e.do(http.MethodGet, F+"/overview", &tn.member, tn.ws, nil), 502, "upstream_failed")
	if !strings.Contains(er.Message, "Attio returned HTTP 502") {
		t.Fatalf("all failing %+v", er)
	}
	// Rate limited.
	p.fail.Store("attio", 429)
	p.fail.Store("gohighlevel", 429)
	er = wantErr(t, e.do(http.MethodGet, F+"/journeys", &tn.member, tn.ws, nil), 429, "rate_limited")
	if er.Message != "Attio is rate limiting. Retrying in 12 s." || er.Detail["retry_after"] != float64(12) {
		t.Fatalf("429 %+v", er)
	}
	// Trakyo 403 names the scope.
	p.fail.Store("trakyo", 403)
	er = wantErr(t, e.do(http.MethodGet, F+"/attribution", &tn.member, tn.ws, nil), 502, "upstream_failed")
	if er.Detail["scope"] == nil || !strings.Contains(er.Message, ":read") {
		t.Fatalf("403 %+v", er)
	}
	// A journey that isn't in the sources is 404; a member can't refresh.
	p.fail.Delete("attio")
	p.fail.Delete("gohighlevel")
	p.fail.Delete("trakyo")
	wantErr(t, e.do(http.MethodGet, F+"/journeys/attio:nope", &tn.member, tn.ws, nil), 404, "not_found")
	wantErr(t, e.do(http.MethodGet, F+"/journeys/other:rec_a1", &tn.member, tn.ws, nil), 404, "not_found")
	wantErr(t, e.do(http.MethodPost, F+"/refresh", &tn.member, tn.ws, nil), 403, "role_required")
	want(t, e.do(http.MethodPost, F+"/refresh", &tn.manager, tn.ws, nil), http.StatusAccepted)
	r = e.do(http.MethodGet, F+"/journeys/attio:rec_a1", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var j funnel.Journey
	r.json(t, &j)
	if j.TrakyoLeadID == nil || len(j.Events) != 4 || j.Events[0].Type != "payment" {
		t.Fatalf("journey sheet %+v", j)
	}
}

// M04-B10: the sample world runs through the same clients and parsers as a
// keyed source (the fakes serve it): keying swaps data and nothing else.
// The sample is never cached and never written.
func TestSampleSameParsers(t *testing.T) {
	e := newEnv(t, withFakes("attio", "gohighlevel", "trakyo"))
	tn := e.tenant("sample")
	strip := func(b []byte) map[string]any {
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		delete(m, "sample")
		delete(m, "sources")
		// The sample world carries its own trend history (fos_funnel_daily
		// is never written from it), so the trend and its deltas differ.
		delete(m, "trend")
		if st, ok := m["stats"].(map[string]any); ok {
			delete(st, "deltas")
		}
		// The cards read the same trend (Touches · Stages) and deltas (vs previous).
		if cards, ok := m["cards"].(map[string]any); ok {
			if t, ok := cards["touches"].(map[string]any); ok {
				delete(t, "recorded")
				delete(t, "stage_points")
			}
			if c, ok := cards["converted"].(map[string]any); ok {
				delete(c, "vs_previous")
			}
		}
		return m
	}
	for _, path := range []string{"/overview?period=all", "/journeys?limit=200", "/archive", "/attribution?period=90d&touch=last", "/attribution/leads"} {
		live := e.do(http.MethodGet, F+path, &tn.member, tn.ws, nil)
		want(t, live, http.StatusOK)
		sample := e.do(http.MethodGet, F+path+map[bool]string{true: "&", false: "?"}[strings.Contains(path, "?")]+"sample=1", &tn.member, tn.ws, nil)
		want(t, sample, http.StatusOK)
		if !strings.Contains(string(sample.body), `"sample":true`) {
			t.Fatalf("%s: sample not flagged", path)
		}
		if l, s := strip(live.body), strip(sample.body); !reflect.DeepEqual(l, s) {
			for k := range l {
				if !reflect.DeepEqual(l[k], s[k]) {
					t.Errorf("%s: %s differs:\n fake   %v\n sample %v", path, k, l[k], s[k])
				}
			}
			t.Fatalf("%s: the fake (sample world through the real client) and ?sample=1 differ", path)
		}
	}
	// The fakes never show as live.
	r := e.do(http.MethodGet, F+"/status", &tn.member, tn.ws, nil)
	var st funnel.Status
	r.json(t, &st)
	for _, s := range st.Sources {
		if s.State == "live" || !s.Fake {
			t.Fatalf("fake chip %+v", s)
		}
	}
	// The sample overview: five steps, a 4-item Push now and Save now.
	var o overview
	e.do(http.MethodGet, F+"/overview?sample=1", &tn.member, tn.ws, nil).json(t, &o)
	if len(o.Stages) != 5 || len(o.Attention.PushNow) != 4 || len(o.Attention.SaveNow) != 4 || !o.Trend.Recorded || o.ClosedLost != 5 {
		t.Fatalf("sample overview: %d stages, %d push, %d save, trend %v, closed lost %d", len(o.Stages), len(o.Attention.PushNow), len(o.Attention.SaveNow), o.Trend.Recorded, o.ClosedLost)
	}
	if o.Attention.PushNow[0].Reason == "" || o.Attention.PushNow[0].Likelihood == nil || *o.Attention.PushNow[0].Likelihood < 70 {
		t.Fatalf("push item %+v", o.Attention.PushNow[0])
	}
	var js funnel.JourneyList
	e.do(http.MethodGet, F+"/journeys?sample=1&limit=200", &tn.member, tn.ws, nil).json(t, &js)
	eur := false
	for _, j := range js.Items {
		if j.Value != nil && j.Value.Currency == "EUR" {
			eur = true
		}
	}
	if !eur {
		t.Fatal("the sample keeps its EUR deal in EUR")
	}
	// Sample reads don't touch the cache (a live read after a sample read
	// still pulls once), and nothing was written.
	if n := e.count(`SELECT count(*) FROM fos_funnel_daily WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatalf("daily rows written by reads: %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_lead_magnets WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatal("sample magnets were written")
	}
}

// M04-B10: every write with ?sample=1 answers 409; sample reads answer the
// badged sample register.
func TestSampleReadOnly(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("readonly")
	id := uuid.NewString()
	for _, c := range []struct {
		method, path string
		u            any
	}{
		{http.MethodPost, F + "/lead-magnets?sample=1", map[string]any{"name": "n", "offer": "o", "destination": "email"}},
		{http.MethodPatch, F + "/lead-magnets/" + id + "?sample=1", map[string]any{"status": "live"}},
		{http.MethodDelete, F + "/lead-magnets/" + id + "?sample=1&confirm=1", nil},
		{http.MethodPut, F + "/settings?sample=1", map[string]any{"source_order": []string{"attio"}}},
	} {
		u := &tn.admin
		er := wantErr(t, e.do(c.method, c.path, u, tn.ws, c.u), 409, "sample_read_only")
		if !strings.Contains(er.Message, "read-only") {
			t.Fatalf("%s %s: %q", c.method, c.path, er.Message)
		}
	}
	r := e.do(http.MethodGet, F+"/lead-magnets?sample=1", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list funnel.LeadMagnetList
	r.json(t, &list)
	if !list.Sample || len(list.Items) != 6 {
		t.Fatalf("sample register %+v", list)
	}
	for _, m := range list.Items {
		if m.Status == "live" && (m.Captures == nil || m.Captures.State != "tracked") {
			t.Fatalf("sample captures %+v", m.Captures)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_lead_magnets WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatal("rows written")
	}
	// The sample attribution works with no Trakyo key at all.
	r = e.do(http.MethodGet, F+"/attribution?sample=1&period=7d", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
}

// M04-B08: the daily table holds counts only, and a dead source writes
// nothing (the gap stays a gap).
func TestDailyWritesNoPII(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("daily")
	rows, err := e.pool.Query(context.Background(), `SELECT column_name FROM information_schema.columns WHERE table_name = 'fos_funnel_daily' ORDER BY column_name`)
	if err != nil {
		t.Fatal(err)
	}
	var cols []string
	for rows.Next() {
		var c string
		_ = rows.Scan(&c)
		cols = append(cols, c)
	}
	rows.Close()
	wantCols := []string{"converted_value_cents", "count", "day", "lane", "source", "stage", "workspace_id"}
	if !reflect.DeepEqual(cols, wantCols) {
		t.Fatalf("columns %v, want %v (no names, emails or record ids)", cols, wantCols)
	}
	p := newProvider(t)
	e.keyed(p, "attio")
	n, err := e.s.DailyOnce(platform.JobScope(context.Background(), tn.ws, funnel.DailyJob))
	if err != nil || n != 15 {
		t.Fatalf("daily wrote %d rows, %v; want 5 stages by 3 lanes", n, err)
	}
	// Attio fixture: 5 live journeys (one decayed), 2 converted? (rec_a5 is
	// converted, USD 26,000).
	if c := e.count(`SELECT coalesce(sum(count), 0) FROM fos_funnel_daily WHERE workspace_id = $1 AND day = '2026-11-23'`, tn.ws); c != 5 {
		t.Fatalf("counted %d journeys, want 5 (decayed left out)", c)
	}
	var cents int64
	if err := e.pool.QueryRow(context.Background(), `SELECT converted_value_cents FROM fos_funnel_daily WHERE workspace_id = $1 AND stage = 'converted' AND lane = 'crm'`, tn.ws).Scan(&cents); err != nil || cents != 2600000 {
		t.Fatalf("converted value %d %v", cents, err)
	}
	if c := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'funnel' AND type = 'daily.written'`, tn.ws); c != 1 {
		t.Fatalf("daily.written events %d", c)
	}
	// The trend now has a point, and the overview's deltas read "Not
	// recorded" until a snapshot exists at the compare window.
	var o overview
	e.do(http.MethodGet, F+"/overview?period=30d", &tn.member, tn.ws, nil).json(t, &o)
	if !o.Trend.Recorded || len(o.Trend.Points) != 1 || o.Stats.Deltas["active"].Recorded {
		t.Fatalf("trend %+v deltas %+v", o.Trend, o.Stats.Deltas)
	}
}

func TestDailySkipsDeadSource(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dead")
	p := newProvider(t)
	e.keyed(p, "attio", "gohighlevel")
	p.fail.Store("gohighlevel", 500)
	ctx := platform.JobScope(context.Background(), tn.ws, funnel.DailyJob)
	if _, err := e.s.DailyOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if c := e.count(`SELECT count(*) FROM fos_funnel_daily WHERE workspace_id = $1 AND source = 'gohighlevel'`, tn.ws); c != 0 {
		t.Fatalf("a failing source wrote %d rows", c)
	}
	if c := e.count(`SELECT count(*) FROM fos_funnel_daily WHERE workspace_id = $1 AND source = 'attio'`, tn.ws); c != 15 {
		t.Fatalf("the live source wrote %d rows", c)
	}
	// A fake is never live: it writes nothing.
	f := newEnv(t, withFakes("attio", "gohighlevel"))
	tf := f.tenant("dead-fake")
	if n, err := f.s.DailyOnce(platform.JobScope(context.Background(), tf.ws, funnel.DailyJob)); err != nil || n != 0 {
		t.Fatalf("fakes wrote %d rows (%v)", n, err)
	}
}

// M04-B11: the tools and their classes.
func TestFunnelToolClasses(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("tools")
	classes := map[string]platform.ActionClass{
		"funnel_overview": platform.ClassRead, "funnel_attention": platform.ClassRead, "funnel_journeys": platform.ClassRead,
		"funnel_journey": platform.ClassRead, "funnel_attribution": platform.ClassRead, "funnel_lead_magnets_list": platform.ClassRead,
		"funnel_lead_magnet_register": platform.ClassWrite, "funnel_lead_magnet_update": platform.ClassWrite, "funnel_lead_magnet_delete": platform.ClassDestroy,
	}
	var got []string
	for _, tool := range agents.Tools(e.d) {
		if tool.Module == funnel.Module {
			got = append(got, tool.Name)
			if classes[tool.Name] != tool.Class {
				t.Errorf("%s: class %s, want %s", tool.Name, tool.Class, classes[tool.Name])
			}
		}
	}
	sort.Strings(got)
	if len(got) != len(classes) {
		t.Fatalf("funnel tools %v", got)
	}
	tc := agents.ToolCtx{Ctx: scope(tn.ws, tn.member, platform.RoleMember), WorkspaceID: tn.ws.String(), Deps: e.d}
	ov, _ := agents.LookupTool(e.d, "funnel_overview")
	if ok, href := ov.Configured(tc); ok || href != "/connections#attio" {
		t.Fatalf("overview configured %v %q with no CRM", ok, href)
	}
	at, _ := agents.LookupTool(e.d, "funnel_attribution")
	if ok, href := at.Configured(tc); ok || href != "/connections#trakyo" {
		t.Fatalf("attribution configured %v %q with no Trakyo", ok, href)
	}
	// The register tool takes the same LeadMagnetInput as the API.
	reg, _ := agents.LookupTool(e.d, "funnel_lead_magnet_register")
	if _, ok := reg.Args.(funnel.LeadMagnetInput); !ok {
		t.Fatal("the register tool's args are not LeadMagnetInput")
	}
	res, err := reg.Run(agents.ToolCtx{Ctx: scope(tn.ws, tn.manager, platform.RoleManager), WorkspaceID: tn.ws.String(), Deps: e.d},
		json.RawMessage(`{"name":"Tool kit","offer":"x","destination":"booking","live_url":"https://brody.example/tool"}`))
	if err != nil || !strings.Contains(res.Summary, "Tool kit") {
		t.Fatalf("register run %v %+v", err, res)
	}
}

// M04-B11: an agent's delete waits for approval stating the loss, and
// nothing is deleted until a person approves.
func TestLeadMagnetDeleteNeedsApproval(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("approve")
	r := e.do(http.MethodPost, F+"/lead-magnets", &tn.manager, tn.ws, map[string]any{"name": "Old kit", "offer": "o", "destination": "email"})
	want(t, r, http.StatusCreated)
	var m magnet
	r.json(t, &m)
	if err := agents.From(e.d).EnsureBuiltins(scope(tn.ws, tn.owner, platform.RoleOwner)); err != nil {
		t.Fatal(err)
	}
	r = e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "Marketer", "role": "Keeps the register"})
	want(t, r, http.StatusCreated)
	var ag agents.Agent
	r.json(t, &ag)
	r = e.do(http.MethodPut, api+"/agents/"+ag.ID.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []map[string]any{{"tool_name": "funnel_lead_magnet_delete"}}})
	want(t, r, http.StatusOK)
	// W01-SEC-09d: an agent's destroy call needs an admin to decide it, so
	// the admin's own chat asks.
	r = e.do(http.MethodPost, api+"/threads", &tn.admin, tn.ws, map[string]any{"kind": "direct", "agent_id": ag.ID})
	if r.code != http.StatusOK && r.code != http.StatusCreated {
		t.Fatalf("thread %d %s", r.code, r.body)
	}
	var th agents.Thread
	r.json(t, &th)
	r = e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.admin, tn.ws, map[string]any{"content": `tidy up [[tool:funnel_lead_magnet_delete {"id":"` + m.ID.String() + `"}]]`})
	want(t, r, http.StatusAccepted)
	var post agents.PostResult
	r.json(t, &post)
	var ap uuid.UUID
	e.waitFor("the pending approval", func() bool {
		return e.pool.QueryRow(context.Background(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, *post.RunID).Scan(&ap) == nil
	})
	var class, statement string
	if err := e.pool.QueryRow(context.Background(), `SELECT action_class, statement FROM fos_approvals WHERE id = $1`, ap).Scan(&class, &statement); err != nil {
		t.Fatal(err)
	}
	if class != "destroy" || statement != "Deletes the register entry for Old kit. The page itself is not touched." {
		t.Fatalf("approval %s %q", class, statement)
	}
	if n := e.count(`SELECT count(*) FROM fos_lead_magnets WHERE id = $1`, m.ID); n != 1 {
		t.Fatal("deleted before approval")
	}
	r = e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.admin, tn.ws, map[string]any{})
	want(t, r, http.StatusOK)
	e.waitFor("the approved delete", func() bool { return e.count(`SELECT count(*) FROM fos_lead_magnets WHERE id = $1`, m.ID) == 0 })
}

// M04-B12: lead magnet changes, source state changes and the daily job
// write fos_activity rows on topic funnel (and so emit their events).
func TestFunnelEvents(t *testing.T) {
	e := newEnv(t, withFakes("attio"))
	tn := e.tenant("events")
	sub := e.d.Events.Subscribe(tn.ws)
	defer sub.Close()
	r := e.do(http.MethodPost, F+"/lead-magnets", &tn.manager, tn.ws, map[string]any{"name": "Evented", "offer": "o", "destination": "email"})
	want(t, r, http.StatusCreated)
	var m magnet
	r.json(t, &m)
	want(t, e.do(http.MethodPatch, F+"/lead-magnets/"+m.ID.String(), &tn.manager, tn.ws, map[string]any{"name": "Evented 2"}), http.StatusOK)
	want(t, e.do(http.MethodDelete, F+"/lead-magnets/"+m.ID.String()+"?confirm=1", &tn.manager, tn.ws, nil), http.StatusNoContent)
	// sources.state_changed: the first read sets the baseline, a change emits.
	want(t, e.do(http.MethodGet, F+"/overview", &tn.member, tn.ws, nil), http.StatusOK)
	e.s.FakeFor("attio").Set(fakes.ScenarioError)
	e.s.Refresh(scope(tn.ws, tn.manager, platform.RoleManager))
	wantErr(t, e.do(http.MethodGet, F+"/overview", &tn.member, tn.ws, nil), 502, "upstream_failed")
	for _, typ := range []string{"lead_magnet.created", "lead_magnet.updated", "lead_magnet.deleted", "sources.state_changed"} {
		if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'funnel' AND type = $2`, tn.ws, typ); n != 1 {
			t.Errorf("%s rows = %d, want 1", typ, n)
		}
	}
	seen := map[string]bool{}
	timeout := time.After(5 * time.Second)
	for len(seen) < 4 {
		select {
		case ev := <-sub.C:
			if ev.Topic == platform.TopicFunnel {
				seen[ev.Type] = true
			}
		case <-timeout:
			t.Fatalf("funnel events seen: %v", seen)
		}
	}
}
