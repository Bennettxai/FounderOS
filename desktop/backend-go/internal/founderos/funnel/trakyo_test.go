package funnel

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func trakyoFixtures(t *testing.T) TrakyoRaw {
	raw := TrakyoRaw{Funnel: rawFixture(t, "trakyo_funnel.json"), Metrics: rawFixture(t, "trakyo_metrics.json"),
		Content: rawFixture(t, "trakyo_content.json"), Sources: rawFixture(t, "trakyo_sources.json"),
		Leads: rawFixture(t, "trakyo_leads.json"), Series: map[string]json.RawMessage{}}
	for _, m := range SeriesMetrics {
		raw.Series[m] = rawFixture(t, "trakyo_timeseries.json")
	}
	return raw
}

func TestTrakyoAttribution(t *testing.T) {
	a := BuildAttribution(trakyoFixtures(t), "30d", "first")
	if len(a.Steps) != 5 || a.Steps[0].Value != 1000 || a.Steps[4].Value != 5000 || a.Steps[0].RateFrom != nil {
		t.Fatalf("steps = %+v", a.Steps)
	}
	if r := a.Steps[1].RateFrom; r == nil || r.Value == nil || *r.Value != 0.8 || r.Label != "visit" {
		t.Errorf("click to visit = %+v, want 0.8", r)
	}
	// Trakyo held the close rate back: low sample, never a number.
	if r := a.Steps[4].RateFrom; r.Value != nil || !r.LowSample {
		t.Errorf("booking to close = %+v, want low_sample", r)
	}
	if a.Headline.DaysToClose.Value != nil || !a.Headline.DaysToClose.LowSample || *a.Headline.DollarsPerClick.Value != 5 {
		t.Errorf("headline = %+v", a.Headline)
	}
	if len(a.Leaderboard) != 9 {
		t.Fatalf("leaderboard = %d rows, want 9 (a row with no name is dropped)", len(a.Leaderboard))
	}
	if a.Leaderboard[0].Key != "ci_1" || a.Leaderboard[3].Key != "ci_10" || a.Leaderboard[4].Key != "Referrer::news.example" {
		t.Errorf("first-touch order = %v", keys(a.Leaderboard))
	}
	if len(a.Content) != TopContent+1 {
		t.Fatalf("content share = %d items, want the top 7 and the remainder", len(a.Content))
	}
	rest := a.Content[TopContent]
	if !rest.Remainder || rest.Name != "Everything else, 2 more" || rest.Clicks != 275 || rest.Revenue != 300 {
		t.Errorf("remainder = %+v", rest)
	}
	if *rest.Share != 0.06 || *a.Content[0].Share != 0.6 {
		t.Errorf("shares: rest %v, first %v", *rest.Share, *a.Content[0].Share)
	}
	// The touch model re-ranks the leaderboard.
	last := BuildAttribution(trakyoFixtures(t), "30d", "last")
	if last.Leaderboard[0].Key != "ci_2" || last.Leaderboard[0].Revenue != 3500 {
		t.Errorf("last-touch leader = %+v, want ci_2 at 3500", last.Leaderboard[0])
	}
	if a.Channels[0].Name != "YouTube" || last.Channels[0].Name != "Instagram" {
		t.Errorf("channels by revenue: first %s, last %s", a.Channels[0].Name, last.Channels[0].Name)
	}
	if r := a.Channels[0].DollarsPerClick; r.Value == nil || *r.Value != 7 {
		t.Errorf("YouTube dollars per click = %+v, want 7", r)
	}
	if pod := a.Channels[2]; pod.DollarsPerClick.Value != nil || !pod.DollarsPerClick.LowSample {
		t.Errorf("Podcasts with 3 clicks = %+v, want low sample", pod.DollarsPerClick)
	}
	if got := a.Timeseries.Metrics["clicks"]; len(got) != 7 || got[2] != 12 {
		t.Errorf("series = %v (a money string is parsed once)", got)
	}
	if d := a.Deltas["clicks"]; d == nil || *d != 12.5 {
		t.Errorf("clicks delta = %v", d)
	}
	if a.Deltas["forms"] != nil {
		t.Error("a null pct stays null")
	}

	// The remainder is never negative, and "Untracked" when only
	// unattributed traffic is left.
	over := TrakyoRaw{Funnel: json.RawMessage(`{"counts":{"clicks":100,"visits":50,"form_submissions":5,"bookings":1},"revenue":"100"}`),
		Content: json.RawMessage(`{"data":[{"id":"a","name":"A","source":"YouTube","clicks":90,"visits":60,"form_submissions":5,"bookings":1,"revenue":{"first_touch":"150","last_touch":"0"}}]}`)}
	o := BuildAttribution(over, "7d", "first")
	if len(o.Content) != 2 || o.Content[1].Name != "Untracked" || o.Content[1].Clicks != 10 || o.Content[1].Visits != 0 || o.Content[1].Revenue != 0 {
		t.Errorf("over-attributed = %+v", o.Content)
	}
	exact := TrakyoRaw{Funnel: json.RawMessage(`{"counts":{"clicks":90},"revenue":"0"}`),
		Content: json.RawMessage(`{"data":[{"id":"a","name":"A","source":"YouTube","clicks":90}]}`)}
	if e := BuildAttribution(exact, "7d", "first"); len(e.Content) != 1 {
		t.Errorf("nothing left: the remainder is absent, got %+v", e.Content)
	}
	if z := BuildAttribution(TrakyoRaw{Funnel: json.RawMessage(`{}`)}, "7d", "first"); !z.NoClicks || len(z.Content) != 0 {
		t.Errorf("no clicks = %+v", z)
	}
}

func keys(items []ContentItem) []string {
	out := []string{}
	for _, it := range items {
		out = append(out, it.Key)
	}
	return out
}

func TestTrakyoMerge(t *testing.T) {
	leads := ParseLeads(rawFixture(t, "trakyo_leads.json"))
	if len(leads) != 4 || leads[0].ID != "ld_dana" || leads[1].ID != "ld_marco" || leads[2].ID != "ld_cold" || leads[3].ID != "ld_deal" {
		t.Fatalf("leads by warmth = %+v", leads)
	}
	js := MapAttio(loadAttio(t), mapConfig{fields: AttioDefaultFields}, testNow).Journeys
	merged := MergeTrakyo(js, leads, testNow)
	by := map[string]Journey{}
	for _, j := range merged {
		by[j.ID] = j
	}
	dana := by["attio:rec_a1"] // by email (case and spacing ignored)
	if dana.TrakyoLeadID == nil || *dana.TrakyoLeadID != "ld_dana" || dana.Touches[0].Source != SourceTrakyo ||
		dana.Touches[0].Label != "YouTube: Video one" || dana.Touches[0].At != "2026-11-02" || dana.Lane != LaneOrganic {
		t.Errorf("email match: %+v", dana.Touches[0])
	}
	if dana.Stage != StageOptedIn || dana.DaysQuiet != 3 || dana.Touches[3].Label != "Attio stage: Proposal Sent" {
		t.Error("the merge only replaces the first touch; stage history and stall math stay")
	}
	marco := by["attio:rec_a2"] // email differs: the person's name matches
	if marco.TrakyoLeadID == nil || *marco.TrakyoLeadID != "ld_marco" || marco.Lane != LaneAds {
		t.Errorf("name match: %+v", marco)
	}
	orbit := by["attio:rec_a4"] // no person: the deal name matches
	if orbit.TrakyoLeadID == nil || *orbit.TrakyoLeadID != "ld_deal" || orbit.Touches[0].Label != "Instagram" || orbit.Touches[0].At != "2026-11-20" {
		t.Errorf("deal-name match: %+v", orbit.Touches)
	}
	if v := by["attio:rec_a5"]; v.TrakyoLeadID != nil || v.Touches[0].Source != SourceAttio {
		t.Error("an unmatched journey keeps its CRM touches")
	}
	if got := MergeTrakyo(js, nil, testNow); len(got) != len(js) || got[0].TrakyoLeadID != nil {
		t.Error("no leads: no change")
	}
	evs := ParseEvents(rawFixture(t, "trakyo_events.json"))
	if len(evs) != 4 || evs[0].ID != "e4" || evs[0].Amount == nil || evs[0].Amount.Amount != 12000 || evs[3].ID != "e1" {
		t.Errorf("events newest first = %+v", evs)
	}
	if f := evs[1]; f.FormName == nil || len(f.Answers) != 2 || f.Answers[0] != [2]string{"budget", "10k"} || f.Answers[1] != [2]string{"team", "4"} {
		t.Errorf("form answers = %+v (nested values are folded out)", f.Answers)
	}
}

func TestCapturesHostPath(t *testing.T) {
	leads := ParseLeads(rawFixture(t, "trakyo_leads.json"))
	since := time.Date(2026, 10, 24, 0, 0, 0, 0, time.UTC)
	if n, ok := CountCaptures(leads, "https://brody.example/kit", since); !ok || n != 2 {
		t.Errorf("kit = %d (%v), want 2: host case and the trailing slash ignored, the September lead outside the window", n, ok)
	}
	if n, ok := CountCaptures(leads, "https://brody.example/kit/?ref=x", since); !ok || n != 2 {
		t.Errorf("the magnet's own query and slash are ignored too: %d", n)
	}
	if n, ok := CountCaptures(leads, "https://brody.example/offers", since); !ok || n != 1 {
		t.Errorf("offers = %d, want 1 (the lead's query is ignored)", n)
	}
	if n, ok := CountCaptures(leads, "https://other.example/kit", since); !ok || n != 0 {
		t.Errorf("another host = %d, want a tracked 0", n)
	}
	bare := ParseLeads(json.RawMessage(`{"data":[{"id":"x","identifiers":{"names":["A"]},"first_touch":{"type":"youtube","occurred_at":"2026-11-01T00:00:00Z"}}]}`))
	if _, ok := CountCaptures(bare, "https://brody.example/kit", since); ok {
		t.Error("leads with no landing page: not tracked, never 0")
	}
}

// ---- the read cache (M04-B09) ----

func TestFunnelCacheSWR(t *testing.T) {
	var mu sync.Mutex
	now := time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	advance := func(d time.Duration) { mu.Lock(); now = now.Add(d); mu.Unlock() }
	var bg sync.WaitGroup
	c := newReadCache(clock, nil, &bg)
	var n atomic.Int32
	fail := atomic.Bool{}
	fetch := func(context.Context) (int, error) {
		if fail.Load() {
			return 0, errors.New("provider down")
		}
		return int(n.Add(1)), nil
	}
	ctx := context.Background()
	get := func() (int, error) { return cached(ctx, c, "ws|attio|tag|pipeline", fetch) }
	if v, _ := get(); v != 1 {
		t.Fatalf("first read = %d", v)
	}
	advance(59 * time.Second)
	if v, _ := get(); v != 1 || n.Load() != 1 {
		t.Fatalf("fresh (59 s): got %d after %d pulls, want the cached 1", v, n.Load())
	}
	advance(2 * time.Second) // 61 s: stale, served, refreshed in the background
	if v, _ := get(); v != 1 {
		t.Fatalf("stale read = %d, want the stale 1 served at once", v)
	}
	bg.Wait()
	if n.Load() != 2 {
		t.Fatalf("pulls = %d, want a background refresh", n.Load())
	}
	if v, _ := get(); v != 2 {
		t.Fatalf("after the refresh = %d, want 2", v)
	}
	advance(11 * time.Minute) // past 10 min: wait for a fresh pull
	if v, _ := get(); v != 3 {
		t.Fatalf("expired read = %d, want a fresh 3", v)
	}
	fail.Store(true)
	advance(11 * time.Minute)
	if _, err := get(); err == nil {
		t.Fatal("a failed pull past 10 min must fail, not serve the old value")
	}
	fail.Store(false)
	if v, _ := get(); v != 4 {
		t.Fatalf("a failure is never stored: got %d, want 4", v)
	}
	c.bust(ctx, "ws")
	if v, _ := get(); v != 5 {
		t.Fatalf("after bust = %d, want 5", v)
	}
	if c.fetchCount("ws|attio|tag|pipeline") != 6 {
		t.Errorf("fetches = %d", c.fetchCount("ws|attio|tag|pipeline"))
	}
}

// TestErrorMapping: 429 with retry seconds, 403 naming the scope (as 502),
// 401 and 5xx as 502 with the real error, a timeout as 502.
func TestErrorMapping(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/limited":
			w.Header().Set("Retry-After", "17")
			w.WriteHeader(429)
		case "/v1/scoped":
			w.WriteHeader(403)
		case "/v1/key":
			w.WriteHeader(401)
		case "/v1/boom":
			w.WriteHeader(500)
			_, _ = w.Write([]byte(`{"message":"database on fire"}`))
		case "/v1/notjson":
			_, _ = w.Write([]byte(`<html>`))
		case "/v1/slow":
			<-r.Context().Done()
		}
	}))
	defer srv.Close()
	c := &client{slug: SourceTrakyo, base: srv.URL + "/v1", key: "k", hc: srv.Client()}
	call := func(path, scope string) *platform.Error {
		var out json.RawMessage
		err := c.do(context.Background(), http.MethodGet, path, nil, scope, &out)
		if err == nil {
			t.Fatalf("%s: want an error", path)
		}
		return apiError(err)
	}
	if e := call("/limited", ScopeMetrics); e.Status != 429 || e.Message != "Trakyo is rate limiting. Retrying in 17 s." || e.Detail.(map[string]any)["retry_after"] != 17 {
		t.Errorf("429 = %+v", e)
	}
	if e := call("/scoped", ScopeLeads); e.Status != 502 || !strings.Contains(e.Message, "leads:read") || e.Detail.(map[string]any)["scope"] != "leads:read" {
		t.Errorf("403 = %+v", e)
	}
	if e := call("/key", ""); e.Status != 502 || !strings.Contains(e.Message, "rejected the API key") {
		t.Errorf("401 = %+v", e)
	}
	if e := call("/boom", ""); e.Status != 502 || e.Message != "Trakyo returned HTTP 500. database on fire" {
		t.Errorf("500 = %+v", e)
	}
	if e := call("/notjson", ""); e.Status != 502 {
		t.Errorf("not JSON = %+v", e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	var out json.RawMessage
	err := c.do(ctx, http.MethodGet, "/slow", nil, "", &out)
	if e := apiError(err); e.Status != 502 {
		t.Errorf("timeout = %+v", e)
	}
	if got := retryAfter("", time.Now()); got != 30 {
		t.Errorf("no Retry-After = %d, want 30", got)
	}
}
