package home

import (
	"context"
	"encoding/json"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04 (W04-21 to W04-24, W04-29): Home's business sections on fakes.

type w04fakes struct {
	*fakes
	rev       contract.Revenue
	in        contract.Inbound
	revFrom   time.Time
	revTo     time.Time
	aud       contract.AudienceRead
	fresh     contract.Freshness
	live      contract.Live
	runs      []contract.AgentRun
	conn      contract.ConnCounts
	connErr   error
	year      any
	models    contract.ModelsMonth
	compute   contract.ComputeMonth
	panicBusy bool
}

func (w *w04fakes) Revenue(ctx context.Context, from, to time.Time) (contract.Revenue, error) {
	w.revFrom, w.revTo = from, to
	if w.panicBusy {
		panic("funnel exploded")
	}
	return w.rev, w.hit("revenue")
}
func (w *w04fakes) Inbound(ctx context.Context, from, to time.Time) (contract.Inbound, error) {
	return w.in, w.hit("inbound")
}
func (w *w04fakes) Accounts(ctx context.Context) (contract.AudienceRead, error) {
	return w.aud, w.hit("audience")
}
func (w *w04fakes) Freshness(ctx context.Context) (contract.Freshness, error) {
	return w.fresh, w.hit("brain")
}
func (w *w04fakes) Live(ctx context.Context) (contract.Live, error) { return w.live, w.hit("live") }
func (w *w04fakes) RecentRuns(ctx context.Context, n int) ([]contract.AgentRun, error) {
	if len(w.runs) > n {
		return w.runs[:n], w.hit("runs")
	}
	return w.runs, w.hit("runs")
}
func (w *w04fakes) Counts(ctx context.Context) (contract.ConnCounts, error) {
	return w.conn, w.connErr
}
func (w *w04fakes) Year(ctx context.Context) (any, error) { return w.year, w.hit("burn") }
func (w *w04fakes) LLMMonth(ctx context.Context) (contract.ModelsMonth, error) {
	return w.models, w.hit("models")
}
func (w *w04fakes) ComputeMonth(ctx context.Context) (contract.ComputeMonth, error) {
	return w.compute, w.hit("compute_month")
}

type yearStub struct{ State string }

func (y yearStub) GridState() string { return y.State }

func i64p(v int64) *int64 { return &v }
func intp(v int) *int     { return &v }

func newW04Service(t *testing.T, w *w04fakes) *Service {
	t.Helper()
	if w.fakes == nil {
		w.fakes = &fakes{}
	}
	s := newFakeService(t, w.fakes)
	Provide(s.d, Provider{ConnSummary: w})
	Provide(s.d, Provider{Module: "funnel", Business: w})
	Provide(s.d, Provider{Module: "contentlab", Audience: w})
	Provide(s.d, Provider{Module: "brain", Brain: w})
	Provide(s.d, Provider{Module: "agents", AgentsLive: w})
	Provide(s.d, Provider{Module: "usage", Burn: w, UsageMonth: w})
	return s
}

func readyBusiness() *w04fakes {
	return &w04fakes{
		rev: contract.Revenue{Configured: true, Currency: "USD", BySource: []contract.SourceCents{
			{Source: "organic", Label: "Organic", Cents: i64p(34_710_000)}, {Source: "ads", Label: "Ads", Cents: i64p(17_350_000)}, {Source: "crm_inbound", Label: "CRM inbound", Cents: i64p(11_040_000)}}},
		in: contract.Inbound{Configured: true, Resolution: "day", Days: []contract.ChannelDay{
			{Day: "2026-11-24", ByChannel: map[string]int{"email": 2}}, {Day: "2026-11-25", ByChannel: map[string]int{"instagram": 15, "email": 7}}}},
		live: contract.Live{Live: intp(14), Total: intp(17), Runs7d: intp(212), Rows: []contract.LiveAgent{{ID: "a1", Name: "Daily Briefing", State: "running"}, {ID: "a2", Name: "Drake", State: "idle"},
			{ID: "a3", Name: "Archivist", State: "idle"}, {ID: "a4", Name: "Kanye", State: "idle"}, {ID: "a5", Name: "Five", State: "idle"}, {ID: "a6", Name: "Six", State: "idle"}}},
		fresh: contract.Freshness{Configured: true, Fresh: intp(286), Aging: intp(0), Stale: intp(0), Pages: intp(286)},
		conn:  contract.ConnCounts{Live: 17, Total: 17},
		year:  yearStub{State: "ready"},
	}
}

// W04-22: revenue YTD is M04's split summed, over 1 Jan to tomorrow in the
// workspace timezone.
func TestRevenueYTDFromFunnel(t *testing.T) {
	w := readyBusiness()
	w.fakes = &fakes{basics: contract.Basics{Timezone: "America/Chicago"}}
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	sec := p.Sections[SecRevenue]
	d, ok := sec.Data.(RevenueData)
	if sec.State != StateReady || !ok || d.YTDCents == nil || *d.YTDCents != 63_100_000 {
		t.Fatalf("revenue = %+v", sec)
	}
	chi, _ := time.LoadLocation("America/Chicago")
	if !w.revFrom.Equal(time.Date(t0.In(chi).Year(), 1, 1, 0, 0, 0, 0, chi)) || w.revTo.Before(t0) {
		t.Fatalf("range %s to %s", w.revFrom, w.revTo)
	}
}

// W04-22: no CRM or Trakyo keyed keeps the tile's face, not configured with
// its Set up link, never $0.
func TestRevenueNotConfiguredWithoutSource(t *testing.T) {
	w := readyBusiness()
	w.rev = contract.Revenue{SetupSlug: "attio", BySource: []contract.SourceCents{{Source: "organic"}, {Source: "ads"}, {Source: "crm_inbound"}}}
	w.in = contract.Inbound{SetupSlug: "attio", Resolution: "day"}
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	for _, name := range []string{SecRevenue, SecByCategory, SecInbound} {
		sec := p.Sections[name]
		if sec.State != StateNotConfigured || sec.Setup == nil || sec.Setup.Href != "/connections#attio" || sec.Data != nil {
			t.Fatalf("%s = %+v", name, sec)
		}
	}
	for _, pill := range p.StatusPills {
		if pill.Kind == "inbound" {
			t.Fatal("an inbound pill without a source")
		}
	}
}

// W04-22: a live source that reports zero shows a real 0.
func TestRevenueRealZeroShowsZero(t *testing.T) {
	w := readyBusiness()
	zero := func() *int64 { v := int64(0); return &v }
	w.rev = contract.Revenue{Configured: true, Currency: "USD", BySource: []contract.SourceCents{{Source: "organic", Cents: zero()}, {Source: "ads", Cents: zero()}, {Source: "crm_inbound", Cents: zero()}}}
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecRevenue].Data.(RevenueData)
	if d.YTDCents == nil || *d.YTDCents != 0 {
		t.Fatalf("a live zero must read 0: %+v", d)
	}
}

// W04-22: inbound today from day-resolution CRMs, the daily chart by
// channel, and hourly honestly unknown.
func TestInbound24h(t *testing.T) {
	p := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecInbound].Data.(InboundData)
	if d.Today == nil || *d.Today != 22 || d.Last24h != nil || d.Resolution != "day" {
		t.Fatalf("inbound = %+v (day resolution: today's count, last_24h unknown)", d)
	}
	if len(d.Hourly) != 24 || d.Hourly[0] != nil {
		t.Fatal("hourly ticks must be unknown at day resolution")
	}
	if strings.Join(d.Channels, ",") != "email,instagram" || len(d.Daily) != 2 {
		t.Fatalf("daily %+v channels %v", d.Daily, d.Channels)
	}
	found := false
	for _, pill := range p.StatusPills {
		found = found || (pill.Kind == "inbound" && pill.Text == "22 inbound today")
	}
	if !found {
		t.Fatalf("pills %+v", p.StatusPills)
	}
}

// W04-22: revenue by source rows, in source order.
func TestRevenueBySource(t *testing.T) {
	p := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecByCategory].Data.(ByCategoryData)
	if len(d.Rows) != 3 || d.Rows[0].Source != "organic" || *d.Rows[1].Cents != 17_350_000 || d.Rows[2].Label != "CRM inbound" {
		t.Fatalf("by category %+v", d)
	}
	// Managers see the business; members don't (W04 §3.6).
	pm := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleMember), Options{})
	for _, name := range []string{SecRevenue, SecInbound, SecByCategory, SecUsage} {
		if _, ok := pm.Sections[name]; ok {
			t.Errorf("a member sees %s", name)
		}
	}
	pg := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleManager), Options{})
	if _, ok := pg.Sections[SecRevenue]; !ok {
		t.Error("a manager doesn't see revenue")
	}
	if _, ok := pg.Sections[SecUsage]; ok {
		t.Error("a manager sees burn (owners and admins only)")
	}
}

// W04-23: a KPI whose source can't answer is null, never 0.
func TestKPIsAbsentNotZero(t *testing.T) {
	w := readyBusiness()
	w.fresh = contract.Freshness{SetupSlug: "optimalengine"}
	w.connErr = context.DeadlineExceeded
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecKPIs].Data.(KPIData)
	if d.BrainPages != nil || d.ConnectionsLive != nil || d.ConnectionsTotal != nil {
		t.Fatalf("absent sources read as numbers: %+v", d)
	}
	if d.AgentsLive == nil || *d.AgentsLive != 14 || *d.Runs7d != 212 {
		t.Fatalf("agents KPIs %+v", d)
	}
	// Every KPI zero or unknown: the card is empty, not ready.
	w2 := &w04fakes{live: contract.Live{Live: intp(0), Total: intp(3), Runs7d: intp(0)}, conn: contract.ConnCounts{Total: 21}, year: yearStub{State: "not_configured"}}
	p2 := newW04Service(t, w2).Get(scoped(platform.RoleOwner), Options{})
	if p2.Sections[SecKPIs].State != StateEmpty {
		t.Fatalf("kpis %+v", p2.Sections[SecKPIs])
	}
}

// W04-23: pills come only from ready sources.
func TestStatusPillsReadyOnly(t *testing.T) {
	w := readyBusiness()
	w.fakes = &fakes{errOn: "failing"}
	w.connErr = context.DeadlineExceeded
	w.live = contract.Live{}
	w.errOn = "live"
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	kinds := []string{}
	for _, pill := range p.StatusPills {
		kinds = append(kinds, pill.Kind)
	}
	sort.Strings(kinds)
	// needs_you errored (failing machines), connections didn't answer, the
	// roster errored: only spend (ready) and inbound can speak.
	if strings.Contains(strings.Join(kinds, ","), "agents") {
		t.Fatalf("an agents pill from an errored roster: %v", p.StatusPills)
	}
	full := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleOwner), Options{})
	got := map[string]string{}
	for _, pill := range full.StatusPills {
		got[pill.Kind] = pill.Text
	}
	if got["health"] != "All nominal" || got["agents"] != "14/17 agents live" || got["inbound"] != "22 inbound today" {
		t.Fatalf("pills %v", got)
	}
}

// W04-23: health counts connection errors, failing machines and a budget
// over its cap.
func TestHealthPillCounts(t *testing.T) {
	w := readyBusiness()
	w.fakes = &fakes{failing: []contract.FailingMachine{{ID: "m1", Name: "Edit desk", Reason: "no heartbeat", FailedSince: t0.Add(-time.Hour)}},
		period: contract.Period{Budget: &contract.Budget{CapCents: 1000, AlertPct: 80, Level: "over"}, Credits: contract.Credits{State: "not_set_up"}}}
	w.conn = contract.ConnCounts{Live: 15, Total: 17, Errors: 1}
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	var health StatusPill
	for _, pill := range p.StatusPills {
		if pill.Kind == "health" {
			health = pill
		}
	}
	if health.Text != "3 need attention" || health.Tone != "warn" {
		t.Fatalf("health = %+v, want 3 (a connection error, a failing machine, a budget over)", health)
	}
}

// W04-24: agents live counts and the "+N more".
func TestAgentsLiveCount(t *testing.T) {
	p := newW04Service(t, readyBusiness()).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecAgentsLive].Data.(AgentsLiveData)
	if d.Live != 14 || d.Total != 17 || len(d.Rows) != AgentsLiveRows || d.More != 2 || d.Rows[0].Name != "Daily Briefing" {
		t.Fatalf("agents live %+v", d)
	}
}

// W04-24: recent runs newest first, with avatars and the all-ok flag.
func TestRecentRunsNewestFirst(t *testing.T) {
	w := readyBusiness()
	w.runs = []contract.AgentRun{
		{AgentID: "a1", Name: "inbound-watcher", Summary: "Announced 159 inbound", OK: true, At: t0.Add(-time.Minute), Avatar: contract.AgentAvatar{Character: "orbit", Palette: "cat-3"}},
		{AgentID: "a2", Name: "conductor", Summary: "Fanned the directive", OK: false, At: t0.Add(-time.Hour)},
	}
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	d := p.Sections[SecAgents].Data.(AgentsData)
	if len(d.Rows) != 2 || d.Rows[0].Name != "inbound-watcher" || d.Rows[0].Avatar.Character != "orbit" || d.AllOK || *d.Runs7d != 212 || d.Rows[0].Age == "" {
		t.Fatalf("agents %+v", d)
	}
	w.runs = nil
	if st := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecAgents].State; st != StateEmpty {
		t.Fatalf("no runs is %s, want empty", st)
	}
}

// W04-24: without OptimalEngine the brain card is not configured; with it,
// the fresh share and the three bands.
func TestBrainFreshnessNotConfigured(t *testing.T) {
	w := readyBusiness()
	w.fresh = contract.Freshness{SetupSlug: "optimalengine"}
	sec := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecBrain]
	if sec.State != StateNotConfigured || sec.Setup == nil || sec.Setup.Href != "/connections#optimalengine" || sec.Data != nil {
		t.Fatalf("brain %+v", sec)
	}
	w.fresh = contract.Freshness{Configured: true, Fresh: intp(30), Aging: intp(5), Stale: intp(5), Pages: intp(40)}
	d := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecBrain].Data.(BrainData)
	if d.FreshPct == nil || *d.FreshPct != 75 {
		t.Fatalf("fresh pct %+v", d)
	}
	// A snapshot: pages known, bands unknown, so no percent.
	w.fresh = contract.Freshness{Configured: true, Pages: intp(120)}
	d = newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecBrain].Data.(BrainData)
	if d.FreshPct != nil || d.Fresh != nil || *d.Pages != 120 {
		t.Fatalf("snapshot bands %+v", d)
	}
}

// W04-24: one row per owned account; no Lab is not configured.
func TestAudienceFromOwnedAccounts(t *testing.T) {
	w := readyBusiness()
	w.aud = contract.AudienceRead{Configured: true, Accounts: []contract.AudienceAccount{{Platform: "instagram", Handle: "@brodyautomates", Followers: i64p(48_200)}, {Platform: "youtube", Handle: "@brody"}}}
	d := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecAudience].Data.(AudienceData)
	if len(d.Rows) != 2 || *d.Rows[0].Followers != 48_200 || d.Rows[1].Followers != nil || d.Rows[1].Series == nil {
		t.Fatalf("audience %+v", d)
	}
	w.aud = contract.AudienceRead{SetupSlug: "contentlab"}
	sec := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{}).Sections[SecAudience]
	if sec.State != StateNotConfigured || sec.Setup.Href != "/connections#contentlab" {
		t.Fatalf("no lab %+v", sec)
	}
}

// W04-21: a failing business source is only its own sections' error.
func TestBusinessSectionsIsolated(t *testing.T) {
	w := readyBusiness()
	w.panicBusy = true
	p := newW04Service(t, w).Get(scoped(platform.RoleOwner), Options{})
	if st := p.Sections[SecRevenue].State; st != StateError {
		t.Fatalf("revenue %s", st)
	}
	for _, name := range []string{SecInbound, SecAgentsLive, SecBrain, SecKPIs, SecUsage, SecNeedsYou} {
		if st := p.Sections[name].State; st == StateError || st == StateTimeout {
			t.Errorf("%s is %s after revenue panicked", name, st)
		}
	}
	// The usage card keeps its year in every state, with a Set up link to
	// Raw reading when nothing has reported.
	w2 := readyBusiness()
	w2.year = yearStub{State: "not_configured"}
	sec := newW04Service(t, w2).Get(scoped(platform.RoleOwner), Options{}).Sections[SecUsage]
	if sec.State != StateNotConfigured || sec.Setup == nil || sec.Setup.Href != BurnSetupHref || sec.Data == nil {
		t.Fatalf("usage %+v", sec)
	}
	b, _ := json.Marshal(sec)
	if !strings.Contains(string(b), `"compute_month":{"state":"not_configured"`) {
		t.Fatalf("compute strip %s", b)
	}
}

// W04-29: the aggregate answers in under 300 ms at p95 on fakes with every
// section, the new ones included.
func TestHomeAggregateP95(t *testing.T) {
	s := newW04Service(t, readyBusiness())
	ctx := scoped(platform.RoleOwner)
	for i := 0; i < 5; i++ {
		s.Get(ctx, Options{})
	}
	var ds []time.Duration
	for i := 0; i < 40; i++ {
		start := time.Now()
		p := s.Get(ctx, Options{})
		ds = append(ds, time.Since(start))
		for _, name := range []string{SecRevenue, SecInbound, SecByCategory, SecKPIs, SecAgents, SecAgentsLive, SecBrain, SecAudience, SecUsage} {
			if _, ok := p.Sections[name]; !ok {
				t.Fatalf("no %s", name)
			}
		}
	}
	sort.Slice(ds, func(i, j int) bool { return ds[i] < ds[j] })
	p95 := ds[len(ds)*95/100-1]
	budget := 300 * time.Millisecond
	if os.Getenv("FOS_PERF_STRICT") != "1" {
		budget = 600 * time.Millisecond
	}
	if p95 > budget {
		t.Fatalf("p95 %s, want under %s", p95, budget)
	}
	t.Logf("home aggregate p95 %s over %d samples", p95, len(ds))
}
