package home

import (
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
)

// sampleW04 is ?sample=1's W04 sections: invented, badged sample, and read
// from nowhere (TestHomeSampleNeverWritten).
func sampleW04(now time.Time) map[string]Section {
	i := func(v int) *int { return &v }
	i64 := func(v int64) *int64 { return &v }
	f := func(v float64) *float64 { return &v }
	av := func(c, p string) contract.AgentAvatar {
		return contract.AgentAvatar{Character: c, Palette: p, CatalogVersion: 1}
	}
	src := []RevenueSource{{Source: "organic", Label: "Organic", Cents: i64(34_710_000)}, {Source: "ads", Label: "Ads", Cents: i64(17_350_000)}, {Source: "crm_inbound", Label: "CRM inbound", Cents: i64(11_040_000)}}
	var daily []InboundDay
	for k := InboundDays - 1; k >= 0; k-- {
		n := 9 + (k*7)%13
		daily = append(daily, InboundDay{Day: now.AddDate(0, 0, -k).Format("2006-01-02"), ByChannel: map[string]int{"instagram": n, "youtube": n / 2, "email": n / 3}})
	}
	today := burn.DayIn(now, time.UTC)
	by := map[string]int64{}
	seed := uint64(7)
	for d := burn.YearStart(today); d <= today; d = burn.AddDays(d, 1) {
		seed = seed*6364136223846793005 + 1442695040888963407
		r := float64(seed>>33) / float64(1<<31)
		if r < 0.25 {
			continue
		}
		by[d] = int64((0.2 + r*r*3) * 4_000_000)
	}
	from := burn.AddDays(today, -300)
	g := burn.BuildYear(today, &from, by)
	year := burn.Year{End: today, Start: burn.YearStart(today), WeekStart: "monday", Days: g.Days, Thresholds: g.Thresholds, Stats: g.Stats,
		Machines: 2, Plans: []string{"claude", "codex"}, State: "ready", Footnote: burn.Footnote([]string{"claude", "codex"}, 2)}
	ago := func(m int) time.Time { return now.Add(-time.Duration(m) * time.Minute) }
	return map[string]Section{
		SecRevenue:    {State: StateReady, Data: RevenueData{YTDCents: i64(63_100_000), Currency: "USD", From: time.Date(now.Year(), 1, 1, 0, 0, 0, 0, time.UTC).Format("2006-01-02"), BySource: src}},
		SecInbound:    {State: StateReady, Data: InboundData{Today: i(22), Resolution: "day", Hourly: make([]*int, 24), Daily: daily, Channels: []string{"email", "instagram", "youtube"}}},
		SecByCategory: {State: StateReady, Data: ByCategoryData{Rows: src}},
		SecKPIs:       {State: StateReady, Data: KPIData{ConnectionsLive: i(11), ConnectionsTotal: i(17), AgentsLive: i(5), AgentsTotal: i(7), Runs7d: i(214), BrainPages: i(286)}},
		SecAgents: {State: StateReady, Data: AgentsData{Runs7d: i(214), AllOK: true, Rows: []AgentRunRow{
			{AgentID: "sample-1", Name: "Inbound watcher", Avatar: av("orbit", "cat-3"), Summary: "Sorted 31 new leads by channel", OK: true, At: ago(12), Age: Age(now, ago(12)), Href: "/agents"},
			{AgentID: "sample-2", Name: "Draft approver", Avatar: av("juno", "cat-5"), Summary: "Sent 6 drafts for approval", OK: true, At: ago(40), Age: Age(now, ago(40)), Href: "/agents"},
			{AgentID: "sample-3", Name: "Conductor", Avatar: av("quill", "cat-9"), Summary: "Handed the week's brief to 4 agents", OK: true, At: ago(95), Age: Age(now, ago(95)), Href: "/agents"},
		}}},
		SecAgentsLive: {State: StateReady, Data: AgentsLiveData{Live: 5, Total: 7, More: 1, Rows: []LiveRow{
			{AgentID: "sample-1", Name: "Inbound watcher", Avatar: av("orbit", "cat-3"), State: "running", Href: "/agents"},
			{AgentID: "sample-2", Name: "Draft approver", Avatar: av("juno", "cat-5"), State: "idle", Href: "/agents"},
			{AgentID: "sample-3", Name: "Conductor", Avatar: av("quill", "cat-9"), State: "idle", Href: "/agents"},
			{AgentID: "sample-4", Name: "Content Lab", Avatar: av("orbit", "cat-7"), State: "idle", Href: "/agents"},
		}}},
		SecBrain:    {State: StateReady, Data: BrainData{FreshPct: f(81.5), Fresh: i(233), Aging: i(38), Stale: i(15), Pages: i(286)}},
		SecAudience: {State: StateReady, Data: AudienceData{Rows: []AudienceRow{{Platform: "instagram", Handle: "@sample", Followers: i64(48_200), Series: []*int64{}, DeltaPct: f(2.4)}}}},
		SecUsage:    {State: StateReady, Data: UsageData{Year: year, ModelsMonth: ModelsMonth{Tokens: i64(1_840_000), Cents: f(2_310)}, ComputeMonth: ComputeMonth{State: StateReady, Credits: f(1_200)}}},
	}
}
