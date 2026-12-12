package funnel

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The Overview's GladOS card grid (W11 §8): every card carries its own
// state, its Set up link and its error, and a number is null when its source
// can't be read (never 0). A real zero is 0 once a source is live.

// Card states.
const (
	CardReady         = "ready"
	CardEmpty         = "empty"
	CardNotConfigured = "not_configured"
	CardPartial       = "partial"
	CardError         = "error"
)

// CardMeta is one card's state: setup is "/connections#<slug>" when the
// card's source isn't set up, error the source's own message when it failed.
type CardMeta struct {
	State string  `json:"state"`
	Setup *string `json:"setup"`
	Error *string `json:"error"`
}

func metaOf(state string) CardMeta { return CardMeta{State: state} }

func notConfiguredMeta(setup string) CardMeta {
	return CardMeta{State: CardNotConfigured, Setup: &setup}
}

func errorMeta(msg string) CardMeta { return CardMeta{State: CardError, Error: &msg} }

// CountPoint is one bucket of the Touches series.
type CountPoint struct {
	At    string `json:"at"`
	Count *int   `json:"count"`
}

// StagePoint is one bucket of the stage trend (fos_funnel_daily).
type StagePoint struct {
	At     string        `json:"at"`
	Counts map[Stage]int `json:"counts"`
}

// TouchesCard is the Touches card: touches per bucket over the last 6
// months, and the 2.0 stage trend behind the Touches · Stages switch.
type TouchesCard struct {
	Meta        CardMeta     `json:"meta"`
	Series      string       `json:"series"` // touches (the default view)
	Grain       string       `json:"grain"`
	Recorded    bool         `json:"recorded"` // the stage trend has a daily row
	Points      []CountPoint `json:"points"`
	StagePoints []StagePoint `json:"stage_points"`
}

// Peak is the busiest weekday (0 is Monday).
type Peak struct {
	Weekday int `json:"weekday"`
	Count   int `json:"count"`
}

// CountCard is New leads (and the base of Converted): a count, its weekday
// counts (Monday first), the peak and the change against the compare window.
type CountCard struct {
	Meta       CardMeta `json:"meta"`
	Count      *int     `json:"count"`
	ByWeekday  []*int   `json:"by_weekday"`
	Peak       *Peak    `json:"peak"`
	VsPrevious Delta    `json:"vs_previous"`
}

// ConvertedCard is Converted: New leads' shape plus the median days to convert.
type ConvertedCard struct {
	CountCard
	MedianDaysToConvert *float64 `json:"median_days_to_convert"`
}

// MoneyCents is an amount in its own currency's minor units.
type MoneyCents struct {
	AmountCents *int64 `json:"amount_cents"`
	Currency    string `json:"currency"`
}

// CurrencyCents is a converted total in a currency other than USD (never converted).
type CurrencyCents struct {
	Currency    string `json:"currency"`
	AmountCents int64  `json:"amount_cents"`
}

// LaneCents is USD converted value by how each deal entered.
type LaneCents struct {
	Organic    *int64 `json:"organic"`
	Ads        *int64 `json:"ads"`
	CRMInbound *int64 `json:"crm_inbound"`
}

// RevenueCard is the converted value for the period.
type RevenueCard struct {
	Meta            CardMeta        `json:"meta"`
	Total           MoneyCents      `json:"total"`
	OtherCurrencies []CurrencyCents `json:"other_currencies"`
	Delta           *float64        `json:"delta"`
	Lanes           LaneCents       `json:"lanes"`
	ClosedCount     *int            `json:"closed_count"`
}

// PipelineStage is one Pipeline column.
type PipelineStage struct {
	Stage        Stage    `json:"stage"`
	Label        string   `json:"label"`
	Count        *int     `json:"count"`
	ConvFromPrev *float64 `json:"conv_from_prev"`
}

// PipelineCard is the stage columns, the lane, active and stalled, the leak
// stage (lowest conversion from the previous stage) and Closed Lost.
type PipelineCard struct {
	Meta       CardMeta        `json:"meta"`
	Lane       string          `json:"lane"`
	Active     *int            `json:"active"`
	Stalled    *int            `json:"stalled"`
	Stages     []PipelineStage `json:"stages"`
	LeakStage  *Stage          `json:"leak_stage"`
	ClosedLost *int            `json:"closed_lost"`
}

// InsightCard is "Converted, all active journeys" and the leak callout.
type InsightCard struct {
	Meta         CardMeta `json:"meta"`
	ConvertedPct *float64 `json:"converted_pct"`
	LeakText     *string  `json:"leak_text"`
	PushTotal    *int     `json:"push_total"`
	SaveTotal    *int     `json:"save_total"`
}

// LinkItem is one tracked content item (Trakyo), by clicks.
type LinkItem struct {
	Label        string  `json:"label"`
	URL          *string `json:"url"`
	Clicks       int     `json:"clicks"`
	Bookings     int     `json:"bookings"`
	RevenueCents *int64  `json:"revenue_cents"`
}

// LinksCard is the top 5 content items by clicks over Trakyo's window.
type LinksCard struct {
	Meta   CardMeta   `json:"meta"`
	Period *string    `json:"period"` // the Trakyo window read (7d, 30d or 90d)
	Items  []LinkItem `json:"items"`
}

// ChannelItem is one first-touch channel. Bookings and revenue are null when
// only a CRM is live ("Not tracked").
type ChannelItem struct {
	Channel      string `json:"channel"`
	Leads        int    `json:"leads"`
	Bookings     *int   `json:"bookings"`
	RevenueCents *int64 `json:"revenue_cents"`
}

// ChannelsCard is leads, bookings and revenue by first-touch channel.
type ChannelsCard struct {
	Meta   CardMeta      `json:"meta"`
	Source *string       `json:"source"` // trakyo or crm: where the rows came from
	Period *string       `json:"period"`
	Items  []ChannelItem `json:"items"`
}

// OverviewCards is the GladOS grid's cards.
type OverviewCards struct {
	Touches   TouchesCard   `json:"touches"`
	NewLeads  CountCard     `json:"new_leads"`
	Converted ConvertedCard `json:"converted"`
	Revenue   RevenueCard   `json:"revenue"`
	Pipeline  PipelineCard  `json:"pipeline"`
	Insight   InsightCard   `json:"insight"`
	Links     LinksCard     `json:"links"`
	Channels  ChannelsCard  `json:"channels"`
}

// ---- pure computations ----

func ip(n int) *int { return &n }

func ip64(n int64) *int64 { return &n }

func sp(s string) *string { return &s }

// weekdayIndex is 0 for Monday through 6 for Sunday.
func weekdayIndex(t time.Time) int { return (int(t.Weekday()) + 6) % 7 }

// WeekdayCounts counts YYYY-MM-DD dates by weekday, Monday first. Invalid
// dates are skipped.
func WeekdayCounts(days []string) []int {
	out := make([]int, 7)
	for _, d := range days {
		t := parseDay(d)
		if t.IsZero() {
			continue
		}
		out[weekdayIndex(t)]++
	}
	return out
}

// PeakDay is the busiest weekday; the earliest wins a tie. Null when every
// day is zero.
func PeakDay(counts []int) *Peak {
	best := -1
	for i, n := range counts {
		if n > 0 && (best < 0 || n > counts[best]) {
			best = i
		}
	}
	if best < 0 {
		return nil
	}
	return &Peak{Weekday: best, Count: counts[best]}
}

func ptrs(ns []int) []*int {
	out := make([]*int, len(ns))
	for i := range ns {
		out[i] = ip(ns[i])
	}
	return out
}

func nulls(n int) []*int { return make([]*int, n) }

// TouchesMonths is how far back the Touches card reads.
const TouchesMonths = 6

// touchBuckets are the bucket starts for the last 6 months ending today:
// month starts (monthly) or Mondays (weekly), oldest first.
func touchBuckets(grain string, today time.Time) []time.Time {
	start := today.AddDate(0, -TouchesMonths, 0)
	var out []time.Time
	if grain == "monthly" {
		first := time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC)
		for i := TouchesMonths - 1; i >= 0; i-- {
			out = append(out, first.AddDate(0, -i, 0))
		}
		return out
	}
	for b := bucketStart(today, "weekly"); !b.Before(bucketStart(start, "weekly")); b = b.AddDate(0, 0, -7) {
		out = append([]time.Time{b}, out...)
	}
	return out
}

// TouchesSeries counts every journey touch per bucket over the last 6 months
// (a journey's touches are its stage steps, the merged Trakyo touch first).
func TouchesSeries(js []Journey, grain, today string) []CountPoint {
	end := parseDay(today)
	buckets := touchBuckets(grain, end)
	idx := map[string]int{}
	pts := make([]CountPoint, len(buckets))
	for i, b := range buckets {
		k := b.Format("2006-01-02")
		idx[k] = i
		pts[i] = CountPoint{At: k, Count: ip(0)}
	}
	if len(buckets) == 0 {
		return pts
	}
	first := buckets[0]
	for _, j := range js {
		for _, t := range j.Touches {
			d := parseDay(t.At)
			if d.IsZero() || d.Before(first) || d.After(end) {
				continue
			}
			if i, ok := idx[bucketStart(d, grain).Format("2006-01-02")]; ok {
				*pts[i].Count++
			}
		}
	}
	return pts
}

// emptyTouches is the buckets with no count (the axes, no source).
func emptyTouches(grain, today string) []CountPoint {
	buckets := touchBuckets(grain, parseDay(today))
	pts := make([]CountPoint, len(buckets))
	for i, b := range buckets {
		pts[i] = CountPoint{At: b.Format("2006-01-02")}
	}
	return pts
}

// LeakStage is the stage with the lowest conversion from the previous one;
// the earliest wins a tie. Null when no stage has a conversion.
func LeakStage(rows []StageRow) *Stage {
	var leak *Stage
	best := math.Inf(1)
	for i, r := range rows {
		if i == 0 || r.ConvFromPrev == nil {
			continue
		}
		if *r.ConvFromPrev < best {
			best = *r.ConvFromPrev
			st := r.Stage
			leak = &st
		}
	}
	return leak
}

// InsightConverted is the share (0 to 1) of the period's journeys that
// converted, rounded to 3 places. Null with no journeys.
func InsightConverted(converted, total int) *float64 {
	if total <= 0 {
		return nil
	}
	v := math.Round(float64(converted)/float64(total)*1000) / 1000
	return &v
}

func pctText(v float64) string {
	s := strconv.FormatFloat(math.Round(v*10)/10, 'f', -1, 64)
	return s + "%"
}

// LeakText is the insight callout: "The leak is Nurtured → Opted in: 12.5%
// convert. 7 journeys are waiting there."
func LeakText(rows []StageRow, leak *Stage, waiting int) *string {
	if leak == nil {
		return nil
	}
	i := leak.Index()
	if i <= 0 || i >= len(rows) || rows[i].ConvFromPrev == nil {
		return nil
	}
	noun := "journeys are"
	if waiting == 1 {
		noun = "journey is"
	}
	t := fmt.Sprintf("The leak is %s → %s: %s convert. %d %s waiting there.", rows[i-1].Label, rows[i].Label, pctText(*rows[i].ConvFromPrev), waiting, noun)
	return &t
}

// LinksTopFive is the top 5 tracked content items by clicks (the remainder
// row is never a link). Revenue is in cents.
func LinksTopFive(items []ContentItem) []LinkItem {
	named := make([]ContentItem, 0, len(items))
	for _, it := range items {
		if !it.Remainder {
			named = append(named, it)
		}
	}
	sort.SliceStable(named, func(a, b int) bool { return named[a].Clicks > named[b].Clicks })
	out := []LinkItem{}
	for _, it := range named[:min(5, len(named))] {
		out = append(out, LinkItem{Label: it.Name, Clicks: int(it.Clicks), Bookings: int(it.Bookings), RevenueCents: ip64(int64(math.Round(it.Revenue * 100)))})
	}
	return out
}

// ChannelsTrakyo is Trakyo's channels by first touch.
func ChannelsTrakyo(chs []Channel) []ChannelItem {
	out := []ChannelItem{}
	for _, c := range chs {
		out = append(out, ChannelItem{Channel: c.Name, Leads: int(c.UniqueLeads), Bookings: ip(int(c.Bookings)), RevenueCents: ip64(int64(math.Round(c.Revenue * 100)))})
	}
	return out
}

var channelNames = map[string]string{ChannelOrganic: "Organic", ChannelAds: "Ads", ChannelDM: "DM", ChannelEmail: "Email",
	ChannelWebinar: "Webinar", ChannelCall: "Call", ChannelCheckout: "Checkout", ChannelCRM: "CRM"}

// ChannelName is a first-touch channel's display name.
func ChannelName(ch string) string {
	if n, ok := channelNames[ch]; ok {
		return n
	}
	if ch == "" {
		return "Unknown"
	}
	return strings.ToUpper(ch[:1]) + ch[1:]
}

// ChannelsCRMOnly is leads by first-touch channel from the journeys, most
// first; bookings and revenue aren't tracked without Trakyo.
func ChannelsCRMOnly(js []Journey) []ChannelItem {
	counts := map[string]int{}
	for _, j := range js {
		counts[j.FirstChannel]++
	}
	out := []ChannelItem{}
	for ch, n := range counts {
		out = append(out, ChannelItem{Channel: ChannelName(ch), Leads: n})
	}
	sort.SliceStable(out, func(a, b int) bool {
		if out[a].Leads != out[b].Leads {
			return out[a].Leads > out[b].Leads
		}
		return out[a].Channel < out[b].Channel
	})
	return out
}

// convertedOn is the day a converted journey converted: its last touch (the
// converted step), else its created day.
func convertedOn(j Journey) string {
	if n := len(j.Touches); n > 0 {
		return j.Touches[n-1].At
	}
	if j.LastTouchAt != "" {
		return j.LastTouchAt
	}
	return j.CreatedAt
}

func laneMatch(j Journey, lane string) bool { return lane == "" || lane == "all" || j.Lane == lane }

// window is a [from, to) day range; zero from means since the beginning.
type window struct{ from, to time.Time }

func (w window) has(day string) bool {
	d := parseDay(day)
	if d.IsZero() {
		return false
	}
	return (w.from.IsZero() || !d.Before(w.from)) && d.Before(w.to)
}

// periodWindow is the period ending today (inclusive) and the compare window
// before it; ok is false when there's no compare window (all time, or none).
func periodWindow(p OverviewParams, today string) (cur, prev window, ok bool) {
	end := parseDay(today).AddDate(0, 0, 1)
	days := periodDays[p.Period]
	if days == 0 {
		return window{to: end}, window{}, false
	}
	cur = window{from: end.AddDate(0, 0, -days), to: end}
	switch p.Compare {
	case "previous":
		return cur, window{from: cur.from.AddDate(0, 0, -days), to: cur.from}, true
	case "year":
		return cur, window{from: cur.from.AddDate(-1, 0, 0), to: cur.to.AddDate(-1, 0, 0)}, true
	}
	return cur, window{}, false
}

// converted value by currency (cents) and USD by lane for converted journeys in w.
func convertedValue(js []Journey, lane string, w window) (usd int64, other map[string]int64, lanes map[string]int64, n int) {
	other, lanes = map[string]int64{}, map[string]int64{LaneOrganic: 0, LaneAds: 0, LaneCRM: 0}
	for _, j := range js {
		if j.State != StateConverted || !laneMatch(j, lane) || !w.has(convertedOn(j)) {
			continue
		}
		n++
		if j.Value == nil {
			continue
		}
		cents := int64(math.Round(j.Value.Amount * 100))
		if j.Value.Currency == "USD" {
			usd += cents
			lanes[j.Lane] += cents
		} else {
			other[j.Value.Currency] += cents
		}
	}
	return usd, other, lanes, n
}

// BuildCards computes every CRM-fed card from the journeys and the 2.0
// Overview numbers (o already summarised for p). Links and Channels are
// filled from Trakyo by the caller; Channels falls back to the CRM here.
func BuildCards(js []Journey, o Overview, p OverviewParams, today string) OverviewCards {
	var c OverviewCards
	ready := metaOf(CardReady)
	if o.Empty {
		ready = metaOf(CardEmpty)
	}
	cur, prev, hasPrev := periodWindow(p, today)

	// Touches: the step line and the stage trend.
	grain := p.Grain
	if grain == "" {
		grain = "weekly"
	}
	var laneJs []Journey
	for _, j := range js {
		if laneMatch(j, p.Lane) {
			laneJs = append(laneJs, j)
		}
	}
	c.Touches = TouchesCard{Meta: ready, Series: "touches", Grain: grain, Recorded: o.Trend.Recorded, Points: TouchesSeries(laneJs, grain, today), StagePoints: []StagePoint{}}
	for _, pt := range o.Trend.Points {
		c.Touches.StagePoints = append(c.Touches.StagePoints, StagePoint{At: pt.At, Counts: pt.Counts})
	}
	total := 0
	for _, pt := range c.Touches.Points {
		total += *pt.Count
	}
	if total == 0 {
		c.Touches.Meta = metaOf(CardEmpty)
	}

	// New leads: journeys first touched in the period.
	var created, createdPrev []string
	for _, j := range laneJs {
		if cur.has(j.CreatedAt) {
			created = append(created, j.CreatedAt)
		}
		if hasPrev && prev.has(j.CreatedAt) {
			createdPrev = append(createdPrev, j.CreatedAt)
		}
	}
	wk := WeekdayCounts(created)
	c.NewLeads = CountCard{Meta: ready, Count: ip(len(created)), ByWeekday: ptrs(wk), Peak: PeakDay(wk)}
	if len(created) == 0 {
		c.NewLeads.Meta = metaOf(CardEmpty)
	}
	if hasPrev {
		v := len(created) - len(createdPrev)
		c.NewLeads.VsPrevious = Delta{Value: &v, Recorded: true}
	}

	// Converted: 2.0's converted in period, by the day each converted.
	var conv []string
	for _, j := range laneJs {
		if j.State == StateConverted && inPeriod(j, p.Period) {
			conv = append(conv, convertedOn(j))
		}
	}
	cw := WeekdayCounts(conv)
	c.Converted = ConvertedCard{CountCard: CountCard{Meta: ready, Count: ip(o.Stats.Converted), ByWeekday: ptrs(cw), Peak: PeakDay(cw), VsPrevious: o.Stats.Deltas["converted"]},
		MedianDaysToConvert: o.Stats.MedianDaysToConvert}
	if o.Stats.Converted == 0 {
		c.Converted.Meta = metaOf(CardEmpty)
	}

	// Revenue: the converted value in the period, never converted between currencies.
	usd, other, lanes, n := convertedValue(js, p.Lane, cur)
	c.Revenue = RevenueCard{Meta: ready, Total: MoneyCents{AmountCents: ip64(usd), Currency: "USD"}, OtherCurrencies: []CurrencyCents{},
		Lanes: LaneCents{Organic: ip64(lanes[LaneOrganic]), Ads: ip64(lanes[LaneAds]), CRMInbound: ip64(lanes[LaneCRM])}, ClosedCount: ip(n)}
	for cur, v := range other {
		c.Revenue.OtherCurrencies = append(c.Revenue.OtherCurrencies, CurrencyCents{Currency: cur, AmountCents: v})
	}
	sort.Slice(c.Revenue.OtherCurrencies, func(a, b int) bool {
		return c.Revenue.OtherCurrencies[a].Currency < c.Revenue.OtherCurrencies[b].Currency
	})
	if hasPrev {
		if before, _, _, _ := convertedValue(js, p.Lane, prev); before > 0 {
			d := math.Round(float64(usd-before)/float64(before)*1000) / 1000
			c.Revenue.Delta = &d
		}
	}
	if n == 0 {
		c.Revenue.Meta = metaOf(CardEmpty)
	}

	// Pipeline: 2.0's stage counts and conversions, the leak, active and stalled.
	c.Pipeline = PipelineCard{Meta: ready, Lane: p.Lane, Active: ip(o.Stats.Active), Stalled: ip(o.Stats.Stalled), ClosedLost: ip(o.ClosedLost)}
	if c.Pipeline.Lane == "" {
		c.Pipeline.Lane = "all"
	}
	for _, r := range o.Stages {
		c.Pipeline.Stages = append(c.Pipeline.Stages, PipelineStage{Stage: r.Stage, Label: r.Label, Count: ip(r.Count), ConvFromPrev: r.ConvFromPrev})
	}
	c.Pipeline.LeakStage = LeakStage(o.Stages)

	// Insight: converted share of the period's journeys and the leak callout.
	var live []Journey
	inP := 0
	for _, j := range laneJs {
		if j.State == StateDecayed {
			continue
		}
		live = append(live, j)
		if inPeriod(j, p.Period) {
			inP++
		}
	}
	push, save := AttentionFull(live)
	waiting := 0
	if l := c.Pipeline.LeakStage; l != nil && l.Index() > 0 {
		before := Stages[l.Index()-1]
		for _, j := range live {
			if j.Stage == before {
				waiting++
			}
		}
	}
	c.Insight = InsightCard{Meta: ready, ConvertedPct: InsightConverted(o.Stats.Converted, inP), LeakText: LeakText(o.Stages, c.Pipeline.LeakStage, waiting),
		PushTotal: ip(len(push)), SaveTotal: ip(len(save))}

	// Channels from the CRM until Trakyo answers (the caller replaces them).
	c.Channels = ChannelsCard{Meta: ready, Source: sp("crm"), Items: ChannelsCRMOnly(func() []Journey {
		var in []Journey
		for _, j := range laneJs {
			if cur.has(j.CreatedAt) {
				in = append(in, j)
			}
		}
		return in
	}())}
	if len(c.Channels.Items) == 0 {
		c.Channels.Meta = metaOf(CardEmpty)
	}
	c.Links = LinksCard{Meta: notConfiguredMeta(SetupTrakyo), Items: []LinkItem{}}
	return c
}

// NotConfiguredCards is the grid with no CRM keyed: every card in place,
// every number null, each card's own Set up.
func NotConfiguredCards(p OverviewParams, today string) OverviewCards {
	crm := notConfiguredMeta(SetupCRM)
	grain := p.Grain
	if grain == "" {
		grain = "weekly"
	}
	lane := p.Lane
	if lane == "" {
		lane = "all"
	}
	c := OverviewCards{
		Touches:   TouchesCard{Meta: crm, Series: "touches", Grain: grain, Points: emptyTouches(grain, today), StagePoints: []StagePoint{}},
		NewLeads:  CountCard{Meta: crm, ByWeekday: nulls(7)},
		Converted: ConvertedCard{CountCard: CountCard{Meta: crm, ByWeekday: nulls(7)}},
		Revenue:   RevenueCard{Meta: crm, Total: MoneyCents{Currency: "USD"}, OtherCurrencies: []CurrencyCents{}},
		Pipeline:  PipelineCard{Meta: crm, Lane: lane},
		Insight:   InsightCard{Meta: crm},
		Links:     LinksCard{Meta: notConfiguredMeta(SetupTrakyo), Items: []LinkItem{}},
		Channels:  ChannelsCard{Meta: notConfiguredMeta(SetupTrakyo), Items: []ChannelItem{}},
	}
	for _, st := range Stages {
		c.Pipeline.Stages = append(c.Pipeline.Stages, PipelineStage{Stage: st, Label: StageLabels[st]})
	}
	return c
}

// trakyoWindow is the Trakyo window the Overview's period reads (Trakyo
// answers 7, 30 or 90 days; longer periods read its longest).
func trakyoWindow(period string) string {
	if period == "30d" {
		return "30d"
	}
	return "90d"
}

// applyTrakyo fills Links and Channels from an Attribution read.
func (c *OverviewCards) applyTrakyo(a Attribution) {
	per := a.Period
	c.Links = LinksCard{Meta: metaOf(CardReady), Period: &per, Items: LinksTopFive(a.Leaderboard)}
	if len(c.Links.Items) == 0 {
		c.Links.Meta = metaOf(CardEmpty)
	}
	c.Channels = ChannelsCard{Meta: metaOf(CardReady), Source: sp(SourceTrakyo), Period: &per, Items: ChannelsTrakyo(a.Channels)}
	if len(c.Channels.Items) == 0 {
		c.Channels.Meta = metaOf(CardEmpty)
	}
}
