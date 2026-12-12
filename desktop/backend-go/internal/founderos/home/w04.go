package home

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04 (spec/v2/workstreams/W04-home-usage.md §3.5, §6): Home shows the
// business. Each section reads one contract, keeps M01's Section<T> rules
// (its own budget, an isolated failure, honest states) and is omitted when
// its module is off or the viewer's role can't see it. A number a source
// can't give is null, never 0.

// StatusPill is one header pill.
type StatusPill struct {
	Kind string `json:"kind"` // health | inbound | agents
	Text string `json:"text"`
	Tone string `json:"tone"` // ok | warn | bad
}

// RevenueSource is one source's YTD cents.
type RevenueSource struct {
	Source string `json:"source"`
	Label  string `json:"label"`
	Cents  *int64 `json:"cents"`
}

// RevenueData is revenue's data: YTD in the workspace timezone.
type RevenueData struct {
	YTDCents     *int64          `json:"ytd_cents"`
	Currency     string          `json:"currency"`
	From         string          `json:"from"`
	BySource     []RevenueSource `json:"by_source"`
	DeltaPct     *float64        `json:"delta_pct"`
	TrakyoCents  *int64          `json:"trakyo_cents"`
	TrakyoWindow *string         `json:"trakyo_window"`
}

// InboundDay is one day's new first touches by channel.
type InboundDay struct {
	Day       string         `json:"day"`
	ByChannel map[string]int `json:"by_channel"`
}

// InboundData is inbound's data. The CRMs date touches by day, so
// resolution is "day", hourly is 24 nulls, and last_24h is today's count
// (labelled today, not 24 hours).
type InboundData struct {
	Last24h    *int         `json:"last_24h"`
	Today      *int         `json:"today"`
	Resolution string       `json:"resolution"`
	Hourly     []*int       `json:"hourly"`
	Daily      []InboundDay `json:"daily"`
	Channels   []string     `json:"channels"`
}

// ByCategoryData is revenue YTD by source.
type ByCategoryData struct {
	Rows []RevenueSource `json:"rows"`
}

// KPIData is the four dot-digit KPIs.
type KPIData struct {
	ConnectionsLive  *int `json:"connections_live"`
	ConnectionsTotal *int `json:"connections_total"`
	AgentsLive       *int `json:"agents_live"`
	AgentsTotal      *int `json:"agents_total"`
	Runs7d           *int `json:"runs_7d"`
	BrainPages       *int `json:"brain_pages"`
}

// AgentRunRow is one recent run.
type AgentRunRow struct {
	AgentID string               `json:"agent_id"`
	Name    string               `json:"name"`
	Avatar  contract.AgentAvatar `json:"avatar"`
	Summary string               `json:"summary"`
	OK      bool                 `json:"ok"`
	At      time.Time            `json:"at"`
	Age     string               `json:"age"`
	Href    string               `json:"href"`
}

// AgentsData is the Agents card.
type AgentsData struct {
	Runs7d *int          `json:"runs_7d"`
	AllOK  bool          `json:"all_ok"`
	Rows   []AgentRunRow `json:"rows"`
}

// LiveRow is one live agent.
type LiveRow struct {
	AgentID string               `json:"agent_id"`
	Name    string               `json:"name"`
	Avatar  contract.AgentAvatar `json:"avatar"`
	State   string               `json:"state"`
	Href    string               `json:"href"`
}

// AgentsLiveData is the Agents live card.
type AgentsLiveData struct {
	Live  int       `json:"live"`
	Total int       `json:"total"`
	Rows  []LiveRow `json:"rows"`
	More  int       `json:"more"`
}

// BrainData is Brain freshness.
type BrainData struct {
	FreshPct *float64 `json:"fresh_pct"`
	Fresh    *int     `json:"fresh"`
	Aging    *int     `json:"aging"`
	Stale    *int     `json:"stale"`
	Pages    *int     `json:"pages"`
}

// AudienceRow is one owned account.
type AudienceRow struct {
	Platform  string   `json:"platform"`
	Handle    string   `json:"handle"`
	Followers *int64   `json:"followers"`
	Series    []*int64 `json:"series"`
	DeltaPct  *float64 `json:"delta_pct"`
}

// AudienceData is the Audience card.
type AudienceData struct {
	Rows []AudienceRow `json:"rows"`
}

// ModelsMonth and ComputeMonth are the usage card's strip.
type ModelsMonth struct {
	Tokens *int64   `json:"tokens"`
	Cents  *float64 `json:"cents"`
}

// ComputeMonth is MIOSA credits this month.
type ComputeMonth struct {
	State   string   `json:"state"` // ready | not_configured | error
	Credits *float64 `json:"credits"`
	Setup   *Setup   `json:"setup,omitempty"`
}

// UsageData is the Home usage card: the year grid and the month strip.
type UsageData struct {
	Year         any          `json:"year"`
	ModelsMonth  ModelsMonth  `json:"models_month"`
	ComputeMonth ComputeMonth `json:"compute_month"`
}

// Card limits.
const (
	AgentRunsShown = 5
	AgentsLiveRows = 4
)

// The roles each new section needs (W04 §3.6).
func (r *run) atLeast(min platform.Role) bool { return r.sc.Role.AtLeast(min) }

func (r *run) loc(ctx context.Context) *time.Location {
	hi, ok := r.basics.wait(ctx)
	if !ok || hi.loc == nil {
		return time.UTC
	}
	return hi.loc
}

func ready(data any) Section { return Section{State: StateReady, Data: data} }

func (r *run) notConfigured(slug string) Section {
	return Section{State: StateNotConfigured, Setup: r.setup(slug)}
}

// ytd is [1 Jan this year, tomorrow) in loc.
func (r *run) ytd(ctx context.Context) (time.Time, time.Time) {
	l := r.now.In(r.loc(ctx))
	start := time.Date(l.Year(), 1, 1, 0, 0, 0, 0, l.Location())
	end := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, l.Location()).AddDate(0, 0, 1)
	return start, end
}

func (r *run) revenueRead(ctx context.Context) (contract.Revenue, bool, error) {
	b, ok := source[contract.Business](r, SrcBusiness)
	if !ok || !r.atLeast(platform.RoleManager) {
		return contract.Revenue{}, false, nil
	}
	from, to := r.ytd(ctx)
	rev, err := b.Revenue(ctx, from, to)
	return rev, true, wrap("funnel", err)
}

func (r *run) revenue(ctx context.Context) (Section, bool, error) {
	rev, present, err := r.revenueRead(ctx)
	if !present || err != nil {
		return Section{}, present, err
	}
	if !rev.Configured {
		return r.notConfigured(rev.SetupSlug), true, nil
	}
	from, _ := r.ytd(ctx)
	d := RevenueData{Currency: rev.Currency, From: from.Format("2006-01-02"), BySource: []RevenueSource{}, TrakyoCents: rev.TrakyoCents}
	if rev.TrakyoWindow != "" {
		w := rev.TrakyoWindow
		d.TrakyoWindow = &w
	}
	var sum int64
	known := false
	for _, s := range rev.BySource {
		d.BySource = append(d.BySource, RevenueSource(s))
		if s.Cents != nil {
			sum += *s.Cents
			known = true
		}
	}
	if known {
		d.YTDCents = &sum
	}
	return ready(d), true, nil
}

func (r *run) byCategory(ctx context.Context) (Section, bool, error) {
	rev, present, err := r.revenueRead(ctx)
	if !present || err != nil {
		return Section{}, present, err
	}
	if !rev.Configured {
		return r.notConfigured(rev.SetupSlug), true, nil
	}
	d := ByCategoryData{Rows: []RevenueSource{}}
	for _, s := range rev.BySource {
		d.Rows = append(d.Rows, RevenueSource(s))
	}
	return ready(d), true, nil
}

// InboundDays is the inbound chart's span.
const InboundDays = 14

func (r *run) inbound(ctx context.Context) (Section, bool, error) {
	b, ok := source[contract.Business](r, SrcBusiness)
	if !ok || !r.atLeast(platform.RoleManager) {
		return Section{}, false, nil
	}
	loc := r.loc(ctx)
	l := r.now.In(loc)
	end := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, 1)
	in, err := b.Inbound(ctx, end.AddDate(0, 0, -InboundDays), end)
	if err != nil {
		return Section{}, true, wrap("funnel", err)
	}
	if !in.Configured {
		return r.notConfigured(in.SetupSlug), true, nil
	}
	d := InboundData{Resolution: in.Resolution, Hourly: make([]*int, 24), Daily: []InboundDay{}, Channels: []string{}}
	chans := map[string]bool{}
	for _, day := range in.Days {
		bc := map[string]int{}
		for k, v := range day.ByChannel {
			bc[k] = v
			chans[k] = true
		}
		d.Daily = append(d.Daily, InboundDay{Day: day.Day, ByChannel: bc})
	}
	for c := range chans {
		d.Channels = append(d.Channels, c)
	}
	sort.Strings(d.Channels)
	if n := len(d.Daily); n > 0 {
		t := 0
		for _, v := range d.Daily[n-1].ByChannel {
			t += v
		}
		d.Today = &t
		if in.Resolution == "hour" {
			d.Last24h = &t
		}
	}
	return ready(d), true, nil
}

func (r *run) kpis(ctx context.Context) (Section, bool, error) {
	var d KPIData
	var fns []func() error
	cs, okC := source[contract.ConnectionsSummary](r, SrcConnSummary)
	ag, okA := source[contract.AgentsLive](r, SrcAgentsLive)
	br, okB := source[contract.Brain](r, SrcBrain)
	if !okC && !okA && !okB {
		return Section{}, false, nil
	}
	if okC {
		fns = append(fns, func() error {
			c, err := cs.Counts(ctx)
			if err != nil {
				return nil // the KPI stays null
			}
			d.ConnectionsLive, d.ConnectionsTotal = &c.Live, &c.Total
			return nil
		})
	}
	if okA {
		fns = append(fns, func() error {
			l, err := ag.Live(ctx)
			if err != nil {
				return nil
			}
			d.AgentsLive, d.AgentsTotal, d.Runs7d = l.Live, l.Total, l.Runs7d
			return nil
		})
	}
	if okB {
		fns = append(fns, func() error {
			f, err := br.Freshness(ctx)
			if err != nil || !f.Configured {
				return nil
			}
			d.BrainPages = f.Pages
			return nil
		})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	for _, v := range []*int{d.ConnectionsLive, d.AgentsLive, d.Runs7d, d.BrainPages} {
		if v != nil && *v > 0 {
			return ready(d), true, nil
		}
	}
	return Section{State: StateEmpty, Data: d}, true, nil
}

func (r *run) agents(ctx context.Context) (Section, bool, error) {
	ag, ok := source[contract.AgentsLive](r, SrcAgentsLive)
	if !ok {
		return Section{}, false, nil
	}
	var runs []contract.AgentRun
	var live contract.Live
	err := parallel(
		func() error {
			var err error
			runs, err = ag.RecentRuns(ctx, AgentRunsShown)
			return wrap("agents", err)
		},
		func() error { var err error; live, err = ag.Live(ctx); return wrap("agents", err) },
	)
	if err != nil {
		return Section{}, true, err
	}
	d := AgentsData{Runs7d: live.Runs7d, AllOK: true, Rows: []AgentRunRow{}}
	for _, x := range runs {
		d.Rows = append(d.Rows, AgentRunRow{AgentID: x.AgentID, Name: x.Name, Avatar: x.Avatar, Summary: x.Summary, OK: x.OK, At: x.At, Age: Age(r.now, x.At), Href: x.Href})
		if !x.OK {
			d.AllOK = false
		}
	}
	if len(d.Rows) == 0 {
		return Section{State: StateEmpty, Data: d}, true, nil
	}
	return ready(d), true, nil
}

func (r *run) agentsLive(ctx context.Context) (Section, bool, error) {
	ag, ok := source[contract.AgentsLive](r, SrcAgentsLive)
	if !ok {
		return Section{}, false, nil
	}
	l, err := ag.Live(ctx)
	if err != nil {
		return Section{}, true, wrap("agents", err)
	}
	if l.Live == nil || l.Total == nil {
		return Section{}, true, wrap("agents", fmt.Errorf("the roster couldn't be counted"))
	}
	d := AgentsLiveData{Live: *l.Live, Total: *l.Total, Rows: []LiveRow{}}
	for i, a := range l.Rows {
		if i >= AgentsLiveRows {
			d.More = len(l.Rows) - AgentsLiveRows
			break
		}
		d.Rows = append(d.Rows, LiveRow{AgentID: a.ID, Name: a.Name, Avatar: a.Avatar, State: a.State, Href: a.Href})
	}
	if d.Live == 0 {
		return Section{State: StateEmpty, Data: d}, true, nil
	}
	return ready(d), true, nil
}

func (r *run) brain(ctx context.Context) (Section, bool, error) {
	br, ok := source[contract.Brain](r, SrcBrain)
	if !ok {
		return Section{}, false, nil
	}
	f, err := br.Freshness(ctx)
	if err != nil {
		return Section{}, true, wrap("brain", err)
	}
	if !f.Configured {
		return r.notConfigured(f.SetupSlug), true, nil
	}
	d := BrainData{Fresh: f.Fresh, Aging: f.Aging, Stale: f.Stale, Pages: f.Pages}
	if f.Fresh != nil && f.Aging != nil && f.Stale != nil {
		if n := *f.Fresh + *f.Aging + *f.Stale; n > 0 {
			v := float64(int(float64(*f.Fresh)/float64(n)*1000+0.5)) / 10
			d.FreshPct = &v
		}
	}
	if f.Pages != nil && *f.Pages == 0 {
		return Section{State: StateEmpty, Data: d}, true, nil
	}
	return ready(d), true, nil
}

func (r *run) audience(ctx context.Context) (Section, bool, error) {
	a, ok := source[contract.Audience](r, SrcAudience)
	if !ok {
		return Section{}, false, nil
	}
	rd, err := a.Accounts(ctx)
	if err != nil {
		return Section{}, true, wrap("contentlab", err)
	}
	if !rd.Configured {
		return r.notConfigured(rd.SetupSlug), true, nil
	}
	d := AudienceData{Rows: []AudienceRow{}}
	for _, x := range rd.Accounts {
		series := x.Series
		if series == nil {
			series = []*int64{}
		}
		d.Rows = append(d.Rows, AudienceRow{Platform: x.Platform, Handle: x.Handle, Followers: x.Followers, Series: series, DeltaPct: x.DeltaPct})
	}
	if len(d.Rows) == 0 {
		return Section{State: StateEmpty, Data: d}, true, nil
	}
	return ready(d), true, nil
}

func (r *run) usage(ctx context.Context) (Section, bool, error) {
	bu, ok := source[contract.Burn](r, SrcBurn)
	if !ok || !r.atLeast(platform.RoleAdmin) {
		return Section{}, false, nil
	}
	um, okU := source[contract.UsageMonth](r, SrcUsageMonth)
	var d UsageData
	d.ComputeMonth = ComputeMonth{State: StateNotConfigured, Setup: r.setup("miosa")}
	fns := []func() error{func() error {
		y, err := bu.Year(ctx)
		d.Year = y
		return wrap("burn", err)
	}}
	if okU {
		fns = append(fns,
			func() error {
				m, err := um.LLMMonth(ctx)
				if err != nil {
					return nil // the strip's figure stays null
				}
				d.ModelsMonth = ModelsMonth{Tokens: m.Tokens, Cents: m.Cents}
				return nil
			},
			func() error {
				c, err := um.ComputeMonth(ctx)
				switch {
				case err != nil:
					d.ComputeMonth = ComputeMonth{State: StateError}
				case !c.Configured:
					d.ComputeMonth = ComputeMonth{State: StateNotConfigured, Setup: r.setup(c.SetupSlug)}
				default:
					d.ComputeMonth = ComputeMonth{State: StateReady, Credits: c.Credits}
				}
				return nil
			})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	// The card keeps its layout in every state (the grid draws hollow); its
	// Set up link opens Raw reading at Sources checked (W04 §3.4).
	if y, ok := d.Year.(interface{ GridState() string }); ok {
		switch y.GridState() {
		case "not_configured":
			return Section{State: StateNotConfigured, Data: d, Setup: &Setup{Slug: "burn", Href: BurnSetupHref}}, true, nil
		case "empty":
			return Section{State: StateEmpty, Data: d}, true, nil
		}
	}
	return ready(d), true, nil
}

// BurnSetupHref opens Usage's Raw reading at Sources checked.
const BurnSetupHref = "/usage?raw=sources"

// pills are the header pills, from ready sections only (W04-23): health
// ("All nominal" or "2 need attention": connection errors, failing
// machines, a budget over its cap), inbound and agents live.
func (r *run) pills(ctx context.Context, secs map[string]Section) []StatusPill {
	out := []StatusPill{}
	attention, known := 0, false
	if cs, ok := source[contract.ConnectionsSummary](r, SrcConnSummary); ok {
		hctx, cancel := context.WithTimeout(ctx, r.budget())
		c, err := cs.Counts(hctx)
		cancel()
		if err == nil {
			known = true
			attention += c.Errors
		}
	}
	if s, ok := secs[SecNeedsYou]; ok && (s.State == StateReady || s.State == StateEmpty) {
		if n, ok := s.Data.(NeedsYou); ok {
			known = true
			for _, row := range n.Rows {
				if row.Kind == "machine" {
					attention++
				}
			}
		}
	}
	if s, ok := secs[SecSpend]; ok && (s.State == StateReady || s.State == StateEmpty) {
		if sp, ok := s.Data.(SpendPeriod); ok {
			known = true
			if sp.Budget != nil && (sp.Budget.State == "over" || sp.Budget.State == "hard_stop") {
				attention++
			}
		}
	}
	if known {
		if attention == 0 {
			out = append(out, StatusPill{Kind: "health", Text: "All nominal", Tone: "ok"})
		} else {
			text := fmt.Sprintf("%d need attention", attention)
			if attention == 1 {
				text = "1 needs attention"
			}
			out = append(out, StatusPill{Kind: "health", Text: text, Tone: "warn"})
		}
	}
	if s, ok := secs[SecInbound]; ok && s.State == StateReady {
		if d, ok := s.Data.(InboundData); ok {
			switch {
			case d.Last24h != nil:
				out = append(out, StatusPill{Kind: "inbound", Text: fmt.Sprintf("%d inbound · 24h", *d.Last24h), Tone: "ok"})
			case d.Today != nil:
				out = append(out, StatusPill{Kind: "inbound", Text: fmt.Sprintf("%d inbound today", *d.Today), Tone: "ok"})
			}
		}
	}
	if s, ok := secs[SecAgentsLive]; ok && (s.State == StateReady || s.State == StateEmpty) {
		if d, ok := s.Data.(AgentsLiveData); ok && d.Total > 0 {
			out = append(out, StatusPill{Kind: "agents", Text: fmt.Sprintf("%d/%d agents live", d.Live, d.Total), Tone: "ok"})
		}
	}
	return out
}
