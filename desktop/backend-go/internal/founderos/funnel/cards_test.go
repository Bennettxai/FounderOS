package funnel

import (
	"reflect"
	"strings"
	"testing"
)

// W11-17: the new card numbers, computed in Go from the same live reads.

func TestWeekdayCounts(t *testing.T) {
	// 2026-11-23 is a Monday, 2026-11-29 a Sunday.
	got := WeekdayCounts([]string{"2026-11-23", "2026-11-23", "2026-11-25", "2026-11-29", "not a day", "2026-11-30T10:00:00Z"})
	if want := []int{3, 0, 1, 0, 0, 0, 1}; !reflect.DeepEqual(got, want) {
		t.Fatalf("weekday counts %v, want %v (Monday first)", got, want)
	}
	if got := WeekdayCounts(nil); !reflect.DeepEqual(got, []int{0, 0, 0, 0, 0, 0, 0}) {
		t.Fatalf("no days %v", got)
	}
}

func TestPeakDay(t *testing.T) {
	if p := PeakDay([]int{1, 4, 2, 4, 0, 0, 0}); p == nil || p.Weekday != 1 || p.Count != 4 {
		t.Fatalf("peak %+v, want Tuesday (the earliest of a tie) with 4", p)
	}
	if p := PeakDay([]int{0, 0, 0, 0, 0, 0, 0}); p != nil {
		t.Fatalf("all zero has no peak, got %+v", p)
	}
}

func touches(days ...string) []Touch {
	out := []Touch{}
	for i, d := range days {
		out = append(out, Touch{Seq: i + 1, Stage: Stages[min(i, 4)], At: d})
	}
	return out
}

func TestTouchesSeries(t *testing.T) {
	js := []Journey{
		{ID: "a", Touches: touches("2026-11-02", "2026-11-03", "2026-11-23")},
		{ID: "b", Touches: touches("2026-06-01", "2026-04-01")}, // the second is older than 6 months
	}
	weekly := TouchesSeries(js, "weekly", "2026-11-23")
	if weekly[0].At != "2026-05-18" || weekly[len(weekly)-1].At != "2026-11-23" {
		t.Fatalf("weekly buckets %s to %s", weekly[0].At, weekly[len(weekly)-1].At)
	}
	sum := map[string]int{}
	for _, p := range weekly {
		sum[p.At] = *p.Count
	}
	if sum["2026-11-02"] != 2 || sum["2026-11-23"] != 1 || sum["2026-06-01"] != 1 {
		t.Fatalf("weekly counts %v", sum)
	}
	monthly := TouchesSeries(js, "monthly", "2026-11-23")
	if len(monthly) != 6 || monthly[0].At != "2026-06-01" || *monthly[5].Count != 3 || *monthly[0].Count != 1 {
		t.Fatalf("monthly %+v", monthly)
	}
	for _, p := range emptyTouches("monthly", "2026-11-23") {
		if p.Count != nil {
			t.Fatalf("no source: a bucket's count is null, got %d", *p.Count)
		}
	}
}

func fp(v float64) *float64 { return &v }

func TestLeakStage(t *testing.T) {
	rows := []StageRow{{Stage: StageFirstTouch, Label: "First touch", Count: 10}, {Stage: StageEngaged, Label: "Engaged", Count: 8, ConvFromPrev: fp(80)},
		{Stage: StageNurtured, Label: "Nurtured", Count: 4, ConvFromPrev: fp(50)}, {Stage: StageOptedIn, Label: "Opted in", Count: 2, ConvFromPrev: fp(50)},
		{Stage: StageConverted, Label: "Converted", Count: 2, ConvFromPrev: fp(100)}}
	l := LeakStage(rows)
	if l == nil || *l != StageNurtured {
		t.Fatalf("leak %v, want nurtured (the earliest of a tie)", l)
	}
	txt := LeakText(rows, l, 3)
	if txt == nil || *txt != "The leak is Engaged → Nurtured: 50% convert. 3 journeys are waiting there." {
		t.Fatalf("leak text %v", txt)
	}
	if LeakStage([]StageRow{{Stage: StageFirstTouch}, {Stage: StageEngaged}}) != nil {
		t.Fatal("no conversion figures: no leak")
	}
}

func TestInsightConverted(t *testing.T) {
	if v := InsightConverted(4, 25); v == nil || *v != 0.16 {
		t.Fatalf("converted share %v, want 0.16", v)
	}
	if v := InsightConverted(0, 0); v != nil {
		t.Fatalf("no journeys: no share, got %v", *v)
	}
	if v := InsightConverted(0, 5); v == nil || *v != 0 {
		t.Fatalf("a live zero is 0, got %v", v)
	}
}

func TestLinksTopFive(t *testing.T) {
	var items []ContentItem
	for i, c := range []float64{10, 50, 30, 70, 20, 60} {
		items = append(items, ContentItem{Name: strings.Repeat("x", i+1), Clicks: c, Bookings: float64(i), Revenue: 12.34})
	}
	items = append(items, ContentItem{Name: "Everything else", Clicks: 999, Remainder: true})
	got := LinksTopFive(items)
	if len(got) != 5 {
		t.Fatalf("top five, got %d", len(got))
	}
	var clicks []int
	for _, l := range got {
		clicks = append(clicks, l.Clicks)
	}
	if !reflect.DeepEqual(clicks, []int{70, 60, 50, 30, 20}) || *got[0].RevenueCents != 1234 {
		t.Fatalf("links by clicks %v (the remainder is never a link) cents %d", clicks, *got[0].RevenueCents)
	}
}

func TestChannelsCRMOnly(t *testing.T) {
	js := []Journey{{FirstChannel: ChannelOrganic}, {FirstChannel: ChannelAds}, {FirstChannel: ChannelOrganic}, {FirstChannel: ChannelDM}}
	got := ChannelsCRMOnly(js)
	if len(got) != 3 || got[0].Channel != "Organic" || got[0].Leads != 2 || got[1].Channel != "Ads" || got[2].Channel != "DM" {
		t.Fatalf("channels %+v", got)
	}
	for _, c := range got {
		if c.Bookings != nil || c.RevenueCents != nil {
			t.Fatalf("CRM only: bookings and revenue aren't tracked, got %+v", c)
		}
	}
}

// W11-16's not-configured grid: every card in place, no number.
func TestNotConfiguredCardsHaveNoNumbers(t *testing.T) {
	c := NotConfiguredCards(OverviewParams{Period: "90d", Grain: "weekly", Lane: "all"}, "2026-11-23")
	if c.NewLeads.Count != nil || c.Converted.Count != nil || c.Revenue.Total.AmountCents != nil || c.Pipeline.Active != nil || c.Insight.ConvertedPct != nil {
		t.Fatalf("a number without a source: %+v", c)
	}
	if len(c.Pipeline.Stages) != 5 || len(c.NewLeads.ByWeekday) != 7 || c.Pipeline.Stages[2].Count != nil {
		t.Fatalf("the slots stay: %+v", c.Pipeline.Stages)
	}
	if *c.Pipeline.Meta.Setup != "/connections#attio" || *c.Links.Meta.Setup != "/connections#trakyo" {
		t.Fatalf("set up links %v %v", *c.Pipeline.Meta.Setup, *c.Links.Meta.Setup)
	}
}
