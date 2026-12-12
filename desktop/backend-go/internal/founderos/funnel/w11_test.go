package funnel_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W11-16: the Funnel answers with shapes, not 503.

// noDigits fails when any card number is set: the JSON of the cards holds no
// integer or float value, only nulls (labels and dates aside).
func nullNumbers(t *testing.T, raw []byte, keys ...string) {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, y := range x {
				walk(path+"."+k, y)
			}
		case []any:
			for _, y := range x {
				walk(path+"[]", y)
			}
		case float64:
			t.Errorf("%s = %v: a number without its source", path, x)
		}
	}
	for _, k := range keys {
		walk(k, m[k])
	}
}

func TestOverviewShapeNotConfigured(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("shape-nc")
	r := e.do(http.MethodGet, F+"/overview?period=90d", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var o funnel.Overview
	r.json(t, &o)
	if o.State != funnel.CardNotConfigured {
		t.Fatalf("state %q", o.State)
	}
	nullNumbers(t, r.body, "cards")
	for name, m := range map[string]funnel.CardMeta{"touches": o.Cards.Touches.Meta, "new_leads": o.Cards.NewLeads.Meta, "converted": o.Cards.Converted.Meta,
		"revenue": o.Cards.Revenue.Meta, "pipeline": o.Cards.Pipeline.Meta, "insight": o.Cards.Insight.Meta} {
		if m.State != funnel.CardNotConfigured || m.Setup == nil || *m.Setup != "/connections#attio" {
			t.Errorf("%s meta %+v", name, m)
		}
	}
	for name, m := range map[string]funnel.CardMeta{"links": o.Cards.Links.Meta, "channels": o.Cards.Channels.Meta} {
		if m.State != funnel.CardNotConfigured || m.Setup == nil || *m.Setup != "/connections#trakyo" {
			t.Errorf("%s meta %+v", name, m)
		}
	}
	if len(o.Cards.Pipeline.Stages) != 5 || len(o.Cards.NewLeads.ByWeekday) != 7 || len(o.Cards.Touches.Points) == 0 {
		t.Fatalf("the grid's slots: %d stages, %d weekdays, %d buckets", len(o.Cards.Pipeline.Stages), len(o.Cards.NewLeads.ByWeekday), len(o.Cards.Touches.Points))
	}
	// The attention queues answer the same way.
	ra := e.do(http.MethodGet, F+"/attention?kind=push", &tn.member, tn.ws, nil)
	want(t, ra, http.StatusOK)
	var ap funnel.AttentionPage
	ra.json(t, &ap)
	if ap.Total != nil || len(ap.Items) != 0 || ap.Meta.State != funnel.CardNotConfigured {
		t.Fatalf("attention not configured %+v", ap)
	}
}

func TestOverviewShapePartial(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("shape-partial")
	p := newProvider(t)
	// A CRM live, Trakyo not set up: Links and Channels say Trakyo's Not configured inside their cards.
	e.keyed(p, "attio")
	r := e.do(http.MethodGet, F+"/overview?period=all", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var o funnel.Overview
	r.json(t, &o)
	if o.Cards.Pipeline.Meta.State != funnel.CardReady || o.Cards.NewLeads.Count == nil {
		t.Fatalf("the CRM cards are live: %+v", o.Cards.Pipeline.Meta)
	}
	if o.Cards.Links.Meta.State != funnel.CardNotConfigured || *o.Cards.Links.Meta.Setup != "/connections#trakyo" {
		t.Fatalf("links %+v", o.Cards.Links.Meta)
	}
	if o.Cards.Channels.Meta.State != funnel.CardPartial || *o.Cards.Channels.Meta.Setup != "/connections#trakyo" || len(o.Cards.Channels.Items) == 0 || o.Cards.Channels.Items[0].Bookings != nil {
		t.Fatalf("channels: the CRM's leads by first touch and Trakyo's Set up %+v", o.Cards.Channels)
	}
	// Both CRMs keyed, one failing: the partial state names it and the CRM cards carry its error.
	e.keyed(p, "attio", "gohighlevel")
	p.fail.Store("gohighlevel", 500)
	e.s.Refresh(scope(tn.ws, tn.manager, platform.RoleManager))
	r = e.do(http.MethodGet, F+"/overview?period=all", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &o)
	if o.State != funnel.CardPartial || len(o.Partial) == 0 || o.Cards.Pipeline.Meta.State != funnel.CardPartial || o.Cards.Pipeline.Meta.Error == nil {
		t.Fatalf("partial %q %+v %+v", o.State, o.Partial, o.Cards.Pipeline.Meta)
	}
	// Trakyo keyed and failing: its own cards show the error.
	e.keyed(p, "attio", "gohighlevel", "trakyo")
	p.fail.Store("trakyo", 500)
	e.s.Refresh(scope(tn.ws, tn.manager, platform.RoleManager))
	r = e.do(http.MethodGet, F+"/overview?period=all", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &o)
	if o.Cards.Links.Meta.State != funnel.CardError || o.Cards.Links.Meta.Error == nil {
		t.Fatalf("links error %+v", o.Cards.Links.Meta)
	}
}

func TestStatusCounts(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("counts")
	r := e.do(http.MethodGet, F+"/status", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var st funnel.Status
	r.json(t, &st)
	if st.Counts.PushNow != nil || st.Counts.Journeys != nil || st.Counts.Archive != nil || st.Counts.SaveNow != nil {
		t.Fatalf("no CRM live: counts are null, got %+v", st.Counts)
	}
	if strings.Contains(string(r.body), `"push_now":0`) {
		t.Fatal("a zero without a source")
	}
	p := newProvider(t)
	e.keyed(p, "attio", "gohighlevel")
	r = e.do(http.MethodGet, F+"/status", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &st)
	if st.Counts.Journeys == nil || st.Counts.Archive == nil || st.Counts.PushNow == nil || st.Counts.SaveNow == nil || *st.Counts.Journeys == 0 {
		t.Fatalf("CRM live: counts %+v", st.Counts)
	}
	// The counts match the views they label.
	rj := e.do(http.MethodGet, F+"/journeys?limit=200", &tn.member, tn.ws, nil)
	var jl funnel.JourneyList
	rj.json(t, &jl)
	if jl.Total != *st.Counts.Journeys {
		t.Fatalf("journeys tab %d, list total %d", *st.Counts.Journeys, jl.Total)
	}
}

func TestJourneysShapeNotConfigured(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("journeys-nc")
	for _, path := range []string{"/journeys", "/archive"} {
		r := e.do(http.MethodGet, F+path, &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var v struct {
			Items      []any           `json:"items"`
			Meta       funnel.CardMeta `json:"meta"`
			ClosedLost *int            `json:"closed_lost"`
			DecayMap   *funnel.DecayMap
		}
		r.json(t, &v)
		if len(v.Items) != 0 || v.Meta.State != funnel.CardNotConfigured || v.Meta.Setup == nil || *v.Meta.Setup != "/connections#attio" || v.ClosedLost != nil {
			t.Fatalf("%s %+v", path, v)
		}
	}
	r := e.do(http.MethodGet, F+"/journeys", &tn.member, tn.ws, nil)
	var jl funnel.JourneyList
	r.json(t, &jl)
	if len(jl.DecayMap.Rows) != 4 || len(jl.DecayMap.Buckets) != 4 {
		t.Fatalf("the decay map keeps its rows and buckets: %+v", jl.DecayMap)
	}
	// With a CRM the quiet filter narrows to a decay map cell.
	p := newProvider(t)
	e.keyed(p, "attio", "gohighlevel")
	r = e.do(http.MethodGet, F+"/journeys?quiet=8-21&stage=engaged&limit=200", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &jl)
	for _, j := range jl.Items {
		if j.DaysQuiet < 8 || j.DaysQuiet > 21 || j.Stage != funnel.StageEngaged {
			t.Fatalf("quiet filter let %s through (%d days, %s)", j.ID, j.DaysQuiet, j.Stage)
		}
	}
	wantErr(t, e.do(http.MethodGet, F+"/journeys?quiet=9-10", &tn.member, tn.ws, nil), 400, "invalid_quiet")
}

func TestAttributionShapeNotConfigured(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("attr-nc")
	r := e.do(http.MethodGet, F+"/attribution?period=30d", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var a funnel.Attribution
	r.json(t, &a)
	if a.Meta.State != funnel.CardNotConfigured || *a.Meta.Setup != "/connections#trakyo" || len(a.Steps) != 0 || len(a.Leaderboard) != 0 || len(a.Channels) != 0 {
		t.Fatalf("attribution not configured %+v", a)
	}
	if a.Headline.DollarsPerClick.Value != nil || a.Headline.DaysToBook.Value != nil {
		t.Fatalf("headline rates are null: %+v", a.Headline)
	}
}

// W11-06: Push now and Save now tabs page the full queue in the 2.0 order.
func TestAttentionPaged(t *testing.T) {
	e := newEnv(t, withFakes("attio", "gohighlevel"))
	tn := e.tenant("attention")
	for _, kind := range []string{"push", "save"} {
		var all []funnel.AttentionItem
		cursor := ""
		var total int
		for i := 0; i < 20; i++ {
			path := F + "/attention?kind=" + kind + "&limit=2"
			if cursor != "" {
				path += "&cursor=" + cursor
			}
			r := e.do(http.MethodGet, path, &tn.member, tn.ws, nil)
			want(t, r, http.StatusOK)
			var pg funnel.AttentionPage
			r.json(t, &pg)
			if pg.Total == nil {
				t.Fatalf("%s: total null with a CRM", kind)
			}
			total = *pg.Total
			all = append(all, pg.Items...)
			if pg.NextCursor == nil {
				break
			}
			cursor = *pg.NextCursor
		}
		if len(all) != total || total <= 4 {
			t.Fatalf("%s: paged %d of %d (the sample world has more than the rail's 4)", kind, len(all), total)
		}
		// The first four are exactly the Overview rail's (same rule, same order).
		r := e.do(http.MethodGet, F+"/overview?period=all", &tn.member, tn.ws, nil)
		var o funnel.Overview
		r.json(t, &o)
		rail := o.Attention.PushNow
		if kind == "save" {
			rail = o.Attention.SaveNow
		}
		for i := range rail {
			if rail[i].ID != all[i].ID {
				t.Fatalf("%s: tab row %d is %s, rail has %s", kind, i, all[i].ID, rail[i].ID)
			}
		}
		if kind == "push" && o.Cards.Insight.PushTotal != nil && *o.Cards.Insight.PushTotal != total {
			t.Fatalf("insight push chip %d, tab total %d", *o.Cards.Insight.PushTotal, total)
		}
	}
	wantErr(t, e.do(http.MethodGet, F+"/attention?kind=other", &tn.member, tn.ws, nil), 400, "invalid_kind")
}

// W11-27: the methods Home's adapter calls.
func TestRevenueSplitRange(t *testing.T) {
	e := newEnv(t, withFakes("attio", "gohighlevel", "trakyo"))
	tn := e.tenant("revsplit")
	ctx := scope(tn.ws, tn.member, platform.RoleMember)
	now := time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)
	all, err := e.s.RevenueSplit(ctx, now.AddDate(-5, 0, 0), now.AddDate(0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	if all.Organic == nil || all.Ads == nil || all.CRMInbound == nil || all.TrakyoBookings == nil || *all.TrakyoWindow != "90d" {
		t.Fatalf("every source live: %+v", all)
	}
	sum := *all.Organic + *all.Ads + *all.CRMInbound
	if sum <= 0 {
		t.Fatalf("converted value in range %d", sum)
	}
	// A narrower range never holds more, and an empty one is a real 0.
	week, err := e.s.RevenueSplit(ctx, now.AddDate(0, 0, -7), now.AddDate(0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	if *week.Organic+*week.Ads+*week.CRMInbound > sum || *week.TrakyoWindow != "7d" {
		t.Fatalf("week %+v", week)
	}
	none, _ := e.s.RevenueSplit(ctx, now.AddDate(-20, 0, 0), now.AddDate(-19, 0, 0))
	if *none.Organic != 0 || *none.Ads != 0 || *none.CRMInbound != 0 {
		t.Fatalf("nothing in range is 0: %+v", none)
	}
}

func TestInboundByChannelRange(t *testing.T) {
	e := newEnv(t, withFakes("attio", "gohighlevel"))
	tn := e.tenant("inbound")
	ctx := scope(tn.ws, tn.member, platform.RoleMember)
	now := time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)
	in, err := e.s.InboundByChannel(ctx, now.AddDate(0, 0, -30), now.AddDate(0, 0, 1), "day")
	if err != nil {
		t.Fatal(err)
	}
	if len(in.Points) != 31 || in.Points[0].At != "2026-10-24" || in.Points[30].At != "2026-11-23" {
		t.Fatalf("one point per day of the range: %d from %s", len(in.Points), in.Points[0].At)
	}
	n := 0
	for _, p := range in.Points {
		for _, c := range p.Counts {
			n += c
		}
	}
	if n == 0 {
		t.Fatal("the sample world has first touches in the last 30 days")
	}
	h, _ := e.s.InboundByChannel(ctx, now.AddDate(0, 0, -1), now.AddDate(0, 0, 1), "hour")
	if h.Bucket != "hour" || h.Resolution != "day" {
		t.Fatalf("the CRMs date touches by day: %+v", h)
	}
}

func TestHomeMethodsNullWhenNotConfigured(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("home-nc")
	ctx := scope(tn.ws, tn.member, platform.RoleMember)
	now := time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)
	rs, err := e.s.RevenueSplit(ctx, now.AddDate(0, -1, 0), now)
	if err != nil {
		t.Fatal(err)
	}
	if rs.Organic != nil || rs.Ads != nil || rs.CRMInbound != nil || rs.TrakyoBookings != nil {
		t.Fatalf("no source live: every part is null, never 0: %+v", rs)
	}
	in, err := e.s.InboundByChannel(ctx, now.AddDate(0, 0, -7), now, "day")
	if err != nil {
		t.Fatal(err)
	}
	if in.Points != nil {
		t.Fatalf("no CRM: no points, got %d", len(in.Points))
	}
}
