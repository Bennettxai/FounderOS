package funnel

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Trakyo (§6.1): 7 of its API v1 endpoints, all GETs. Parsers port GladOS
// lib/trakyo-attribution.ts: unknown fields are ignored, missing ones are
// null (never guessed), money strings are parsed once. Shapes pinned by
// testdata/trakyo_*.json (Trakyo's openapi.json as GladOS read it on
// 2026-10-12; unverified live, SPEC §13.1).

// TrakyoBase is the default TRAKYO_BASE_URL.
const TrakyoBase = "https://api.trakyo.io/v1"

// Trakyo scopes.
const (
	ScopeMetrics = "metrics:read"
	ScopeLeads   = "leads:read"
)

// AttributionPeriods and the series metrics.
var (
	AttributionPeriods = []string{"7d", "30d", "90d"}
	SeriesMetrics      = []string{"clicks", "visits", "forms", "bookings", "revenue"}
	seriesInterval     = map[string]string{"7d": "day", "30d": "day", "90d": "week"}
)

// TopContent is how many content items the share view names (§3.5).
const TopContent = 7

// Rate is a Trakyo rate: under 5 events Trakyo holds the value back
// (low_sample), which the UI reads as "low sample", never a number.
type Rate struct {
	Value     *float64 `json:"value"`
	LowSample bool     `json:"low_sample"`
}

// TrakyoRaw is every reply the attribution view needs, kept raw so the
// cache can hold it and the parsers run on each read.
type TrakyoRaw struct {
	Funnel  json.RawMessage            `json:"funnel"`
	Metrics json.RawMessage            `json:"metrics"`
	Content json.RawMessage            `json:"content"`
	Sources json.RawMessage            `json:"sources"`
	Leads   json.RawMessage            `json:"leads"`
	Series  map[string]json.RawMessage `json:"series"`
}

// ---- parse helpers ----

func obj(raw json.RawMessage) map[string]json.RawMessage {
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return map[string]json.RawMessage{}
	}
	return m
}

func arr(raw json.RawMessage) []json.RawMessage {
	var a []json.RawMessage
	if json.Unmarshal(raw, &a) != nil {
		return nil
	}
	return a
}

func text(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return ""
	}
	return strings.TrimSpace(s)
}

func optStr(raw json.RawMessage) *string { return opt(text(raw)) }

// num reads an integer count or a decimal money string; anything else is 0.
func num(raw json.RawMessage) float64 {
	var f float64
	if json.Unmarshal(raw, &f) == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f
	}
	if s := text(raw); s != "" {
		if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f
		}
	}
	return 0
}

func optNum(raw json.RawMessage) *float64 {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" || s == `""` {
		return nil
	}
	v := num(raw)
	return &v
}

func isTrue(raw json.RawMessage) bool { return strings.TrimSpace(string(raw)) == "true" }

// jsonNumber is a JSON number (not null, not a string), or nil.
func jsonNumber(raw json.RawMessage) *float64 {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" || strings.HasPrefix(s, `"`) {
		return nil
	}
	var f float64
	if json.Unmarshal(raw, &f) != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

// ParseRate reads {value, low_sample}.
func ParseRate(raw json.RawMessage) Rate {
	r := obj(raw)
	return Rate{Value: jsonNumber(r["value"]), LowSample: isTrue(r["low_sample"])}
}

// ratio is a step rate: nothing at the earlier stage is no rate at all (not
// a low sample); under 5 at the earlier stage is a low sample.
func ratio(n, d float64) Rate {
	switch {
	case d == 0:
		return Rate{}
	case d >= 5:
		v := n / d
		return Rate{Value: &v}
	default:
		return Rate{LowSample: true}
	}
}

// Counts are the four counted stages.
type Counts struct {
	Clicks   float64 `json:"clicks"`
	Visits   float64 `json:"visits"`
	Forms    float64 `json:"forms"`
	Bookings float64 `json:"bookings"`
}

func countsOf(r map[string]json.RawMessage) Counts {
	return Counts{Clicks: num(r["clicks"]), Visits: num(r["visits"]), Forms: num(r["form_submissions"]), Bookings: num(r["bookings"])}
}

// TouchMoney is revenue under first and last touch.
type TouchMoney struct {
	First float64 `json:"first"`
	Last  float64 `json:"last"`
}

func (m TouchMoney) under(touch string) float64 {
	if touch == "last" {
		return m.Last
	}
	return m.First
}

// ContentRates are a content item's or channel's Trakyo rates.
type ContentRates struct {
	OptIn   Rate `json:"optin"`
	Booking Rate `json:"booking"`
	Cash    Rate `json:"click_to_cash"`
}

func ratesOf(raw json.RawMessage) ContentRates {
	r := obj(raw)
	return ContentRates{OptIn: ParseRate(r["optin"]), Booking: ParseRate(r["booking"]), Cash: ParseRate(r["click_to_cash"])}
}

// ContentRow is one /v1/content row.
type ContentRow struct {
	Key         string   `json:"key"`
	ID          *string  `json:"id"`
	Type        string   `json:"type"`
	Name        string   `json:"name"`
	Source      string   `json:"source"`
	PublishedAt *string  `json:"published_at"`
	Views       *float64 `json:"views"`
	Counts
	Rates       ContentRates `json:"rates"`
	RevenueBoth TouchMoney   `json:"revenue_by_touch"`
}

// SourceRow is one /v1/sources row (a channel).
type SourceRow struct {
	Key          string  `json:"key"`
	ID           *string `json:"id"`
	Type         string  `json:"type"`
	Name         string  `json:"name"`
	ContentCount float64 `json:"content_count"`
	UniqueLeads  float64 `json:"unique_leads"`
	Counts
	Rates       ContentRates `json:"rates"`
	RevenueBoth TouchMoney   `json:"revenue_by_touch"`
}

// FunnelTotals is /v1/funnel.
type FunnelTotals struct {
	Counts
	Closes         float64 `json:"closes"`
	Revenue        float64 `json:"revenue"`
	ClickToOptIn   Rate    `json:"click_to_optin"`
	OptInToBooking Rate    `json:"optin_to_booking"`
	BookingToClose Rate    `json:"booking_to_close"`
	ClickToClose   Rate    `json:"click_to_close"`
	ClickToCash    Rate    `json:"click_to_cash"`
	DaysToBook     Rate    `json:"days_to_book"`
	DaysToClose    Rate    `json:"days_to_close"`
	Currency       string  `json:"currency"`
}

// ParseFunnel reads /v1/funnel.
func ParseFunnel(raw json.RawMessage) FunnelTotals {
	r := obj(raw)
	c, s, t := obj(r["counts"]), obj(r["stages"]), obj(r["timing"])
	cur := text(r["currency"])
	if cur == "" {
		cur = "USD"
	}
	return FunnelTotals{
		Counts: countsOf(c), Closes: num(c["closes"]), Revenue: num(r["revenue"]),
		ClickToOptIn: ParseRate(s["click_to_optin"]), OptInToBooking: ParseRate(s["optin_to_booking"]),
		BookingToClose: ParseRate(s["booking_to_close"]), ClickToClose: ParseRate(s["click_to_close"]),
		ClickToCash: ParseRate(r["click_to_cash"]), DaysToBook: ParseRate(t["time_to_book_days"]),
		DaysToClose: ParseRate(t["time_to_close_days"]), Currency: strings.ToUpper(cur),
	}
}

func money(raw json.RawMessage) TouchMoney {
	r := obj(raw)
	return TouchMoney{First: num(r["first_touch"]), Last: num(r["last_touch"])}
}

// ParseContent reads /v1/content; a row with no name is dropped.
func ParseContent(raw json.RawMessage) []ContentRow {
	var out []ContentRow
	for _, v := range arr(obj(raw)["data"]) {
		r := obj(v)
		name := text(r["name"])
		if name == "" {
			continue
		}
		src := text(r["source"])
		if src == "" {
			src = "Other"
		}
		id := optStr(r["id"])
		key := src + "::" + name
		if id != nil {
			key = *id
		}
		typ := text(r["type"])
		if typ == "" {
			typ = "other"
		}
		out = append(out, ContentRow{Key: key, ID: id, Type: typ, Name: name, Source: src, PublishedAt: optStr(r["published_at"]),
			Views: optNum(r["views"]), Counts: countsOf(r), Rates: ratesOf(r["rates"]), RevenueBoth: money(r["revenue"])})
	}
	return out
}

// ParseSources reads /v1/sources.
func ParseSources(raw json.RawMessage) []SourceRow {
	var out []SourceRow
	for _, v := range arr(obj(raw)["data"]) {
		r := obj(v)
		name := text(r["name"])
		if name == "" {
			continue
		}
		id := optStr(r["id"])
		key := name
		if id != nil {
			key = *id
		}
		typ := text(r["type"])
		if typ == "" {
			typ = "other"
		}
		out = append(out, SourceRow{Key: key, ID: id, Type: typ, Name: name, ContentCount: num(r["content_count"]),
			UniqueLeads: num(r["unique_leads"]), Counts: countsOf(r), Rates: ratesOf(r["rates"]), RevenueBoth: money(r["revenue"])})
	}
	return out
}

// ParseDeltas reads /v1/metrics?compare=previous: percent change per metric,
// null where Trakyo gave none.
func ParseDeltas(raw json.RawMessage) map[string]*float64 {
	d := obj(obj(obj(raw)["comparison"])["deltas"])
	out := map[string]*float64{}
	if len(d) == 0 {
		return out
	}
	for k, src := range map[string]string{"clicks": "clicks", "visits": "visits", "forms": "form_submissions", "bookings": "bookings", "revenue": "revenue"} {
		out[k] = jsonNumber(obj(d[src])["pct"])
	}
	return out
}

// ParseSeries reads /v1/metrics/timeseries (zero-filled by Trakyo).
func ParseSeries(raw json.RawMessage) []float64 {
	out := []float64{}
	for _, p := range arr(obj(raw)["points"]) {
		out = append(out, num(obj(p)["value"]))
	}
	return out
}

// LeadTouch is a lead's first or last touch.
type LeadTouch struct {
	Type       string  `json:"type"`
	Name       string  `json:"name"`
	Source     *string `json:"source"`
	At         string  `json:"at"`
	LandingURL *string `json:"landing_url,omitempty"`
}

func parseTouch(raw json.RawMessage) *LeadTouch {
	t := obj(raw)
	at := text(t["occurred_at"])
	if at == "" {
		return nil
	}
	typ := text(t["type"])
	if typ == "" {
		typ = "other"
	}
	return &LeadTouch{Type: typ, Name: text(t["name"]), Source: optStr(t["source_name"]), At: at, LandingURL: optStr(t["landing_url"])}
}

// LeadRow is one /v1/leads row.
type LeadRow struct {
	ID             string     `json:"id"`
	Name           string     `json:"name"`
	Email          *string    `json:"email"`
	Emails         []string   `json:"-"`
	Names          []string   `json:"-"`
	CreatedAt      string     `json:"created_at"`
	Warmth         *string    `json:"warmth"`
	Score          *float64   `json:"score"`
	HasBooking     bool       `json:"has_booking"`
	HasTransaction bool       `json:"has_transaction"`
	FirstTouch     *LeadTouch `json:"first_touch"`
	LastTouch      *LeadTouch `json:"last_touch"`
	ContentCount   float64    `json:"content_count"`
}

var warmthRank = map[string]int{"hot": 0, "warm": 1, "cold": 2}

// ParseLeads reads /v1/leads, hot first, then warm, cold and unknown, each by
// score.
func ParseLeads(raw json.RawMessage) []LeadRow {
	var out []LeadRow
	for _, v := range arr(obj(raw)["data"]) {
		r := obj(v)
		id := text(r["id"])
		if id == "" {
			continue
		}
		ids := obj(r["identifiers"])
		strs := func(k string) []string {
			var s []string
			for _, x := range arr(ids[k]) {
				if t := text(x); t != "" {
					s = append(s, t)
				}
			}
			return s
		}
		emails, names, phones := strs("emails"), strs("names"), strs("phones")
		name := ""
		switch {
		case len(names) > 0:
			name = names[0]
		case len(emails) > 0:
			name = emails[0]
		case len(phones) > 0:
			name = phones[0]
		}
		if name == "" {
			continue
		}
		row := LeadRow{ID: id, Name: name, Emails: emails, Names: names, CreatedAt: text(r["created_at"]),
			HasBooking: isTrue(r["has_booking"]), HasTransaction: isTrue(r["has_transaction"]),
			FirstTouch: parseTouch(r["first_touch"]), LastTouch: parseTouch(r["last_touch"]),
			ContentCount: num(obj(r["touchpoints"])["content_count"])}
		if len(emails) > 0 {
			row.Email = &emails[0]
		}
		w := obj(r["warmth"])
		if lv := text(w["level"]); lv != "" {
			if _, ok := warmthRank[lv]; ok {
				row.Warmth = &lv
			}
		}
		row.Score = optNum(w["score"])
		out = append(out, row)
	}
	sort.SliceStable(out, func(a, b int) bool {
		ra, rb := 3, 3
		if out[a].Warmth != nil {
			ra = warmthRank[*out[a].Warmth]
		}
		if out[b].Warmth != nil {
			rb = warmthRank[*out[b].Warmth]
		}
		if ra != rb {
			return ra < rb
		}
		sa, sb := -1.0, -1.0
		if out[a].Score != nil {
			sa = *out[a].Score
		}
		if out[b].Score != nil {
			sb = *out[b].Score
		}
		return sa > sb
	})
	return out
}

// ParseEvents reads /v1/leads/{id}/events, newest first.
func ParseEvents(raw json.RawMessage) []Event {
	out := []Event{}
	for _, v := range arr(obj(raw)["data"]) {
		r := obj(v)
		id, at := text(r["id"]), text(r["occurred_at"])
		if id == "" || at == "" {
			continue
		}
		c := obj(r["content"])
		typ := text(r["type"])
		if typ == "" {
			typ = "event"
		}
		ev := Event{ID: id, Type: typ, At: at, Title: optStr(c["title"]), Source: optStr(c["source"]), URL: optStr(c["url"]),
			FormName: optStr(r["form_name"]), Answers: [][2]string{}}
		if a := optNum(r["amount_usd"]); a != nil {
			ev.Amount = &Money{Amount: *a, Currency: "USD"}
		}
		data := obj(r["data"])
		keys := make([]string, 0, len(data))
		for k := range data {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			val := data[k]
			var s string
			var f float64
			switch {
			case json.Unmarshal(val, &s) == nil:
				ev.Answers = append(ev.Answers, [2]string{k, s})
			case json.Unmarshal(val, &f) == nil:
				ev.Answers = append(ev.Answers, [2]string{k, strconv.FormatFloat(f, 'f', -1, 64)})
			}
		}
		out = append(out, ev)
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].At > out[b].At })
	return out
}

// ---- the attribution view (§3.5) ----

// Step is one column of content to cash, with the rate from the previous.
type Step struct {
	Metric   string  `json:"metric"`
	Label    string  `json:"label"`
	Value    float64 `json:"value"`
	RateFrom *struct {
		Label string `json:"label"`
		Rate
		Money bool `json:"money"`
	} `json:"rate_from_prev"`
}

// ContentItem is one content item (or the remainder) under the active touch.
type ContentItem struct {
	Key         string       `json:"key"`
	ID          *string      `json:"id"`
	Name        string       `json:"name"`
	Type        string       `json:"type"`
	Channel     string       `json:"channel"`
	PublishedAt *string      `json:"published_at"`
	Clicks      float64      `json:"clicks"`
	Visits      float64      `json:"visits"`
	Forms       float64      `json:"forms"`
	Bookings    float64      `json:"bookings"`
	Revenue     float64      `json:"revenue"`
	Share       *float64     `json:"share"`
	Rates       ContentRates `json:"rates"`
	Remainder   bool         `json:"remainder"`
}

// Channel is one /v1/sources row under the active touch.
type Channel struct {
	Key             string  `json:"key"`
	Name            string  `json:"name"`
	Type            string  `json:"type"`
	ContentCount    float64 `json:"content_count"`
	UniqueLeads     float64 `json:"unique_leads"`
	Clicks          float64 `json:"clicks"`
	Bookings        float64 `json:"bookings"`
	Revenue         float64 `json:"revenue"`
	BookedRate      Rate    `json:"booked_rate"`
	DollarsPerClick Rate    `json:"dollars_per_click"`
}

// Attribution is GET /funnel/attribution. Without a Trakyo key it is 200
// with every region in place, the not_configured meta and no numbers (W11-13).
type Attribution struct {
	Meta     CardMeta `json:"meta"`
	Sample   bool     `json:"sample"`
	Period   string   `json:"period"`
	Touch    string   `json:"touch"`
	Currency string   `json:"currency"`
	Headline struct {
		DollarsPerClick Rate `json:"dollars_per_click"`
		DaysToBook      Rate `json:"days_to_book"`
		DaysToClose     Rate `json:"days_to_close"`
	} `json:"headline"`
	Steps       []Step              `json:"steps"`
	Deltas      map[string]*float64 `json:"deltas"`
	Content     []ContentItem       `json:"content"`
	Leaderboard []ContentItem       `json:"leaderboard"`
	MoreCount   int                 `json:"more_count"`
	Channels    []Channel           `json:"channels"`
	Timeseries  struct {
		Interval string               `json:"interval"`
		Metrics  map[string][]float64 `json:"metrics"`
	} `json:"timeseries"`
	NoClicks bool           `json:"no_clicks"`
	Sources  []SourceStatus `json:"sources"`
}

func itemOf(r ContentRow, touch string, channel string, total float64) ContentItem {
	rev := r.RevenueBoth.under(touch)
	it := ContentItem{Key: r.Key, ID: r.ID, Name: r.Name, Type: r.Type, Channel: channel, PublishedAt: r.PublishedAt,
		Clicks: r.Clicks, Visits: r.Visits, Forms: r.Forms, Bookings: r.Bookings, Revenue: rev, Rates: r.Rates}
	if total > 0 {
		s := math.Round(rev/total*10000) / 10000
		it.Share = &s
	}
	return it
}

// BuildAttribution is the view model for one period and touch model (§3.5):
// content ranked by the active touch's revenue (then how far each got), the
// top 7 named and one remainder ("Everything else, N more" when more content
// exists, "Untracked" when only unattributed traffic is left; each column
// the total less the named items, never negative; absent when nothing is
// left).
func BuildAttribution(raw TrakyoRaw, period, touch string) Attribution {
	f := ParseFunnel(raw.Funnel)
	a := Attribution{Meta: metaOf(CardReady), Period: period, Touch: touch, Currency: f.Currency, Deltas: ParseDeltas(raw.Metrics),
		Content: []ContentItem{}, Leaderboard: []ContentItem{}, Channels: []Channel{}}
	a.Headline.DollarsPerClick, a.Headline.DaysToBook, a.Headline.DaysToClose = f.ClickToCash, f.DaysToBook, f.DaysToClose
	a.NoClicks = f.Clicks == 0
	type rate = struct {
		Label string `json:"label"`
		Rate
		Money bool `json:"money"`
	}
	vals := []float64{f.Clicks, f.Visits, f.Forms, f.Bookings, f.Revenue}
	labels := []string{"Clicks", "Visits", "Forms", "Bookings", "Revenue"}
	rates := []*rate{nil, {Label: "visit", Rate: ratio(f.Visits, f.Clicks)}, {Label: "opt in", Rate: ratio(f.Forms, f.Visits)},
		{Label: "book", Rate: ratio(f.Bookings, f.Forms)}, {Label: "close", Rate: f.BookingToClose}}
	for i, m := range SeriesMetrics {
		a.Steps = append(a.Steps, Step{Metric: m, Label: labels[i], Value: vals[i], RateFrom: rates[i]})
	}
	content := ParseContent(raw.Content)
	sources := ParseSources(raw.Sources)
	channelOf := func(r ContentRow) string {
		for _, s := range sources {
			if s.Name == r.Source {
				return s.Name
			}
		}
		for _, s := range sources {
			if s.Type == r.Type {
				return s.Name
			}
		}
		return r.Source
	}
	sort.SliceStable(content, func(x, y int) bool {
		cx, cy := content[x], content[y]
		if rx, ry := cx.RevenueBoth.under(touch), cy.RevenueBoth.under(touch); rx != ry {
			return rx > ry
		}
		if cx.Bookings != cy.Bookings {
			return cx.Bookings > cy.Bookings
		}
		if cx.Forms != cy.Forms {
			return cx.Forms > cy.Forms
		}
		if cx.Visits != cy.Visits {
			return cx.Visits > cy.Visits
		}
		return cx.Clicks > cy.Clicks
	})
	for _, r := range content {
		a.Leaderboard = append(a.Leaderboard, itemOf(r, touch, channelOf(r), f.Revenue))
	}
	top := a.Leaderboard[:min(TopContent, len(a.Leaderboard))]
	a.Content = append(a.Content, top...)
	rest := ContentItem{Key: "_rest", Remainder: true,
		Clicks: f.Clicks, Visits: f.Visits, Forms: f.Forms, Bookings: f.Bookings, Revenue: f.Revenue}
	for _, it := range top {
		rest.Clicks -= it.Clicks
		rest.Visits -= it.Visits
		rest.Forms -= it.Forms
		rest.Bookings -= it.Bookings
		rest.Revenue -= it.Revenue
	}
	rest.Clicks, rest.Visits, rest.Forms = math.Max(0, rest.Clicks), math.Max(0, rest.Visits), math.Max(0, rest.Forms)
	rest.Bookings, rest.Revenue = math.Max(0, rest.Bookings), math.Max(0, rest.Revenue)
	if rest.Clicks > 0 || rest.Visits > 0 || rest.Forms > 0 || rest.Bookings > 0 || rest.Revenue > 0 {
		a.MoreCount = max(0, len(content)-TopContent)
		rest.Name = "Untracked"
		if a.MoreCount > 0 {
			rest.Name = "Everything else, " + strconv.Itoa(a.MoreCount) + " more"
		}
		if f.Revenue > 0 {
			s := math.Round(rest.Revenue/f.Revenue*10000) / 10000
			rest.Share = &s
		}
		a.Content = append(a.Content, rest)
	}
	for _, s := range sources {
		rev := s.RevenueBoth.under(touch)
		a.Channels = append(a.Channels, Channel{Key: s.Key, Name: s.Name, Type: s.Type, ContentCount: s.ContentCount,
			UniqueLeads: s.UniqueLeads, Clicks: s.Clicks, Bookings: s.Bookings, Revenue: rev,
			BookedRate: s.Rates.Booking, DollarsPerClick: ratio(rev, s.Clicks)})
	}
	sort.SliceStable(a.Channels, func(x, y int) bool { return a.Channels[x].Revenue > a.Channels[y].Revenue })
	a.Timeseries.Interval = seriesInterval[period]
	a.Timeseries.Metrics = map[string][]float64{}
	for _, m := range SeriesMetrics {
		a.Timeseries.Metrics[m] = ParseSeries(raw.Series[m])
	}
	if a.NoClicks && len(a.Leaderboard) == 0 {
		a.Meta = metaOf(CardEmpty)
	}
	return a
}

// NotConfiguredAttribution is Attribution's regions with no Trakyo key:
// no steps, no rows, no series and null rates (W11-13).
func NotConfiguredAttribution(period, touch string, st SourceStatus) Attribution {
	a := Attribution{Meta: notConfiguredMeta(SetupTrakyo), Period: period, Touch: touch, Currency: "USD", Deltas: map[string]*float64{},
		Steps: []Step{}, Content: []ContentItem{}, Leaderboard: []ContentItem{}, Channels: []Channel{}, Sources: []SourceStatus{st}}
	a.Timeseries.Interval = seriesInterval[period]
	a.Timeseries.Metrics = map[string][]float64{}
	return a
}

// ---- the CRM merge (§6.1) ----

// TrakyoTouch is one lead's first touch as a funnel touch.
type TrakyoTouch struct {
	LeadID  string
	Lead    string
	Emails  []string
	Label   string
	Channel string
	At      string
}

var touchTypeLabel = map[string]string{"youtube": "YouTube", "instagram": "Instagram", "meta_ad": "Meta ad", "referrer": "Referrer"}

// LeadTouchOf is a lead's first touch (label led by its source, so the
// channel reads from it); nothing for a lead with no dated first touch.
func LeadTouchOf(l LeadRow) (TrakyoTouch, bool) {
	t := l.FirstTouch
	if t == nil {
		return TrakyoTouch{}, false
	}
	at := dateOnly(t.At)
	if !validDate(at) {
		return TrakyoTouch{}, false
	}
	src := ""
	if t.Source != nil {
		src = *t.Source
	} else {
		src = touchTypeLabel[t.Type]
	}
	name := t.Name
	if name == "" {
		name = src
	}
	if name == "" {
		name = t.Type
	}
	label := name
	if src != "" && src != name {
		label = src + ": " + name
	}
	ch := ChannelOrganic
	if t.Type == "meta_ad" {
		ch = ChannelAds
	}
	return TrakyoTouch{LeadID: l.ID, Lead: l.Name, Emails: l.Emails, Label: label, Channel: ch, At: at}, true
}

func norm(s string) string { return strings.Join(strings.Fields(strings.ToLower(s)), " ") }

// MergeTrakyo swaps each journey's first touch for its Trakyo lead's real
// first touch. A journey finds its lead by email, then by the person's name,
// then by the deal name, each normalised. Stage history and the stall math
// stay as they were.
func MergeTrakyo(js []Journey, leads []LeadRow, now time.Time) []Journey {
	if len(leads) == 0 {
		return js
	}
	byEmail, byName := map[string]TrakyoTouch{}, map[string]TrakyoTouch{}
	for _, l := range leads {
		t, ok := LeadTouchOf(l)
		if !ok {
			continue
		}
		for _, e := range t.Emails {
			if _, dup := byEmail[norm(e)]; !dup {
				byEmail[norm(e)] = t
			}
		}
		names := l.Names
		if len(names) == 0 {
			names = []string{l.Name}
		}
		for _, n := range names {
			if _, dup := byName[norm(n)]; !dup {
				byName[norm(n)] = t
			}
		}
	}
	out := make([]Journey, len(js))
	for i, j := range js {
		out[i] = j
		var t TrakyoTouch
		var ok bool
		if j.Email != nil {
			t, ok = byEmail[norm(*j.Email)]
		}
		if !ok && j.Person != nil {
			t, ok = byName[norm(*j.Person)]
		}
		if !ok {
			t, ok = byName[norm(j.Name)]
		}
		if !ok || len(j.Touches) == 0 {
			continue
		}
		touches := append([]Touch(nil), j.Touches...)
		touches[0].Channel, touches[0].Label, touches[0].Source = t.Channel, t.Label, SourceTrakyo
		if len(touches) > 1 {
			touches[0].At = t.At
		}
		id := t.LeadID
		out[i].Touches, out[i].TrakyoLeadID = touches, &id
		out[i] = refresh(out[i], now)
	}
	return out
}

// ---- captures (§3.8) ----

// hostPath is a URL's host (lower case) plus path, trailing slash and query
// ignored.
func hostPath(raw string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return "", false
	}
	return strings.ToLower(u.Host) + strings.TrimRight(u.EscapedPath(), "/"), true
}

// CountCaptures counts the leads created in the window whose landing page
// (host plus path) is the magnet's. ok is false when Trakyo's leads carry no
// landing page at all: then captures are not tracked, never 0.
func CountCaptures(leads []LeadRow, magnetURL string, since time.Time) (int, bool) {
	want, ok := hostPath(magnetURL)
	if !ok {
		return 0, false
	}
	any := false
	n := 0
	for _, l := range leads {
		if l.FirstTouch == nil || l.FirstTouch.LandingURL == nil {
			continue
		}
		any = true
		hp, ok := hostPath(*l.FirstTouch.LandingURL)
		if !ok || hp != want {
			continue
		}
		at, err := time.Parse(time.RFC3339, l.FirstTouch.At)
		if err != nil {
			if d, err2 := time.Parse("2006-01-02", dateOnly(l.FirstTouch.At)); err2 == nil {
				at = d
			} else {
				continue
			}
		}
		if !at.Before(since) {
			n++
		}
	}
	return n, any
}

// ---- the live pull ----

// pullTrakyo runs the ten attribution GETs in parallel (funnel, metrics,
// content, sources, leads and five series). Any failure fails the pull.
func pullTrakyo(ctx context.Context, c *client, period string) (TrakyoRaw, error) {
	q := "period=" + url.QueryEscape(period)
	type job struct {
		path, scope string
		dst         *json.RawMessage
	}
	raw := TrakyoRaw{Series: map[string]json.RawMessage{}}
	series := make([]json.RawMessage, len(SeriesMetrics))
	jobs := []job{
		{"/funnel?" + q, ScopeMetrics, &raw.Funnel},
		{"/metrics?" + q + "&compare=previous", ScopeMetrics, &raw.Metrics},
		{"/content?" + q + "&sort=revenue&limit=100", ScopeMetrics, &raw.Content},
		{"/sources?" + q + "&sort=revenue&limit=50", ScopeMetrics, &raw.Sources},
		{"/leads?sort=warmth&limit=50&include_touchpoints=true", ScopeLeads, &raw.Leads},
	}
	for i, m := range SeriesMetrics {
		jobs = append(jobs, job{"/metrics/timeseries?" + q + "&metric=" + m + "&interval=" + seriesInterval[period], ScopeMetrics, &series[i]})
	}
	var wg sync.WaitGroup
	errs := make([]error, len(jobs))
	for i, j := range jobs {
		wg.Add(1)
		go func(i int, j job) {
			defer wg.Done()
			errs[i] = c.do(ctx, http.MethodGet, j.path, nil, j.scope, j.dst)
		}(i, j)
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return raw, err
		}
	}
	for i, m := range SeriesMetrics {
		raw.Series[m] = series[i]
	}
	return raw, nil
}

// pullLeads is the leads read the CRM merge and captures use.
func pullLeads(ctx context.Context, c *client) (json.RawMessage, error) {
	var raw json.RawMessage
	err := c.do(ctx, http.MethodGet, "/leads?sort=warmth&limit=50&include_touchpoints=true", nil, ScopeLeads, &raw)
	return raw, err
}

// pullEvents is one lead's journey.
func pullEvents(ctx context.Context, c *client, id string) (json.RawMessage, error) {
	var raw json.RawMessage
	err := c.do(ctx, http.MethodGet, "/leads/"+url.PathEscape(id)+"/events?currency=USD", nil, ScopeLeads, &raw)
	return raw, err
}
