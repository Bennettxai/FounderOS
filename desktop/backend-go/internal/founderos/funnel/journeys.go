package funnel

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// world is every CRM source read once for one request: the chips, the
// journeys (decayed ones included), what was excluded and what failed.
type world struct {
	sample   bool
	sources  []SourceStatus
	failures []SourceFailure
	journeys []Journey
	excluded map[string]int
	stages   map[string][]string
	merged   bool
}

// SetupCRM is where the Funnel's Set up link points when no CRM is keyed.
var SetupCRM = connections.SetupHref(SourceAttio)

func notConfiguredCRM(sources []SourceStatus) error {
	return (&platform.Error{Status: 503, Code: "not_configured", Message: "Connect Attio or GoHighLevel to see your journeys.",
		Setup: SetupCRM}).WithDetail(map[string]any{"sources": sources})
}

// pullSource reads one CRM source through the cache (the sample world never
// goes through it) and maps it with the workspace's settings.
func (s *Service) pullSource(ctx context.Context, src source, cfg mapConfig) (SourceResult, error) {
	now := s.now()
	switch src.status.Slug {
	case SourceAttio:
		var raw AttioRaw
		var err error
		if src.sample {
			raw, err = pullAttio(ctx, src.c)
		} else {
			raw, err = cached(ctx, s.cache, cacheKey(ctx, SourceAttio, src.c.tag, "pipeline"), func(ctx context.Context) (AttioRaw, error) { return pullAttio(ctx, src.c) })
		}
		if err != nil {
			return SourceResult{}, err
		}
		return MapAttio(raw, cfg, now), nil
	case SourceGHL:
		var raw GHLRaw
		var err error
		if src.sample {
			raw, err = pullGHL(ctx, src.c)
		} else {
			raw, err = cached(ctx, s.cache, cacheKey(ctx, SourceGHL, src.c.tag, "pipeline"), func(ctx context.Context) (GHLRaw, error) { return pullGHL(ctx, src.c) })
		}
		if err != nil {
			return SourceResult{}, err
		}
		return MapGHL(raw, cfg, now), nil
	}
	return SourceResult{}, nil
}

// leads is the Trakyo leads read (the CRM merge and captures).
func (s *Service) leads(ctx context.Context, src source) ([]LeadRow, error) {
	var raw json.RawMessage
	var err error
	if src.sample {
		raw, err = pullLeads(ctx, src.c)
	} else {
		raw, err = cached(ctx, s.cache, cacheKey(ctx, SourceTrakyo, src.c.tag, "leads"), func(ctx context.Context) (json.RawMessage, error) { return pullLeads(ctx, src.c) })
	}
	if err != nil {
		return nil, err
	}
	return ParseLeads(raw), nil
}

// world reads every CRM source in parallel (10 s each) and merges Trakyo's
// first touches in. A failing source never blocks the others; with no CRM
// usable it is 503 not_configured; when every usable one fails it is that
// source's error.
func (s *Service) world(ctx context.Context, sample bool) (*world, error) {
	w := &world{sample: sample, excluded: map[string]int{}, stages: map[string][]string{}}
	cfg, err := s.mapConfigs(ctx, sample)
	if err != nil {
		return nil, err
	}
	slugs := append(append([]string(nil), CRMSources...), SourceTrakyo)
	srcs := make([]source, len(slugs))
	for i, slug := range slugs {
		if srcs[i], err = s.resolve(ctx, slug); err != nil {
			return nil, err
		}
		if sample {
			srcs[i] = s.sampleSource(slug, srcs[i].status)
		}
	}
	type result struct {
		res SourceResult
		err error
	}
	results := make([]result, len(CRMSources))
	var wg sync.WaitGroup
	usable := 0
	for i := range CRMSources {
		if srcs[i].c == nil {
			continue
		}
		usable++
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r, err := s.pullSource(ctx, srcs[i], cfg[CRMSources[i]])
			results[i] = result{r, err}
		}(i)
	}
	var leads []LeadRow
	var leadsErr error
	trakyo := srcs[len(srcs)-1]
	if trakyo.c != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			leads, leadsErr = s.leads(ctx, trakyo)
		}()
	}
	wg.Wait()
	if !sample {
		defer func() { s.observe(ctx, w.sources) }()
	}
	var firstErr error
	for i, slug := range CRMSources {
		st := srcs[i].status
		if srcs[i].c != nil {
			if err := results[i].err; err != nil {
				failed(&st, err)
				w.failures = append(w.failures, failureOf(slug, err))
				if firstErr == nil {
					firstErr = err
				}
			} else {
				st.Truncated = results[i].res.Truncated
				w.journeys = append(w.journeys, results[i].res.Journeys...)
				w.excluded[slug] = results[i].res.Excluded
				w.stages[slug] = results[i].res.Stages
			}
		}
		w.sources = append(w.sources, st)
	}
	tst := trakyo.status
	if trakyo.c != nil && leadsErr != nil {
		failed(&tst, leadsErr)
	}
	w.sources = append(w.sources, tst)
	if usable == 0 {
		return w, notConfiguredCRM(w.sources)
	}
	if len(w.failures) == usable {
		e := apiError(firstErr)
		return w, e.WithDetail(mergeDetail(e.Detail, map[string]any{"sources": w.sources, "failures": w.failures}))
	}
	if leadsErr == nil && len(leads) > 0 {
		w.journeys = MergeTrakyo(w.journeys, leads, s.now())
		w.merged = true
	}
	sortFreshest(w.journeys)
	return w, nil
}

// ---- overview (§3.4) ----

// OverviewParams are the Overview's typed params.
type OverviewParams struct {
	Period, Grain, Compare, Lane string
}

// StageRow is one funnel step: journeys that reached the stage.
type StageRow struct {
	Stage        Stage    `json:"stage"`
	Label        string   `json:"label"`
	Count        int      `json:"count"`
	Organic      int      `json:"organic"`
	Ads          int      `json:"ads"`
	CRM          int      `json:"crm"`
	ConvFromPrev *float64 `json:"conv_from_prev"`
}

// Delta is a stat's change against the compare window, from daily counts.
type Delta struct {
	Value    *int `json:"value"`
	Recorded bool `json:"recorded"`
}

// Stats are the four headline numbers.
type Stats struct {
	Active              int              `json:"active"`
	Converted           int              `json:"converted"`
	Stalled             int              `json:"stalled"`
	MedianDaysToConvert *float64         `json:"median_days_to_convert"`
	Deltas              map[string]Delta `json:"deltas"`
}

// AttentionItem is one Push now or Save now row.
type AttentionItem struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Source     string  `json:"source"`
	Stage      Stage   `json:"stage"`
	DaysQuiet  int     `json:"days_quiet"`
	Likelihood *int    `json:"likelihood"`
	Decay      float64 `json:"decay"`
	Reason     string  `json:"reason"`
	CRMURL     *string `json:"crm_url"`
}

// DecayMap is stage rows by quiet buckets.
type DecayMap struct {
	Buckets []string      `json:"buckets"`
	Rows    []DecayMapRow `json:"rows"`
}

// DecayMapRow is one stage's journeys per bucket.
type DecayMapRow struct {
	Stage Stage  `json:"stage"`
	Label string `json:"label"`
	Cells []int  `json:"cells"`
}

// Overview is GET /funnel/overview. It answers 200 in every state but a
// total failure: with no CRM keyed every card is in place with its own
// not_configured meta and null numbers (W11-16).
type Overview struct {
	State     string        `json:"state"` // ready, empty, not_configured, partial
	Cards     OverviewCards `json:"cards"`
	Sample    bool          `json:"sample"`
	Empty     bool          `json:"empty"`
	Period    string        `json:"period"`
	Grain     string        `json:"grain"`
	Compare   string        `json:"compare"`
	Lane      string        `json:"lane"`
	Stages    []StageRow    `json:"stages"`
	Stats     Stats         `json:"stats"`
	Trend     Trend         `json:"trend"`
	Attention struct {
		PushNow []AttentionItem `json:"push_now"`
		SaveNow []AttentionItem `json:"save_now"`
	} `json:"attention"`
	DecayMap   DecayMap        `json:"decay_map"`
	ClosedLost int             `json:"closed_lost"`
	Sources    []SourceStatus  `json:"sources"`
	Partial    []SourceFailure `json:"partial"`
	Merged     bool            `json:"trakyo_merged"`
}

var periodDays = map[string]int{"7d": 7, "30d": 30, "90d": 90, "365d": 365, "all": 0}

// inPeriod: the journey moved (its last touch) within the period.
func inPeriod(j Journey, period string) bool {
	days := periodDays[period]
	return days == 0 || j.DaysQuiet <= days
}

func attentionItem(j Journey) AttentionItem {
	return AttentionItem{ID: j.ID, Name: j.Name, Source: j.Source, Stage: j.Stage, DaysQuiet: j.DaysQuiet, Likelihood: j.Likelihood,
		Decay: j.Decay, Reason: AttentionReason(j), CRMURL: j.CRMURL}
}

// DecayBuckets are the decay map's quiet buckets (days).
var DecayBuckets = [][2]int{{0, 7}, {8, 21}, {22, 45}, {46, 90}}

// Summarise is the Overview's numbers from journeys (pure; the trend and
// deltas come from daily rows separately). Stage counts are "reached": a
// journey at opted in counts at every earlier stage too. Journeys count
// when they moved in the period; the attention rail and the decay map are
// about today and use every journey that hasn't decayed.
func Summarise(js []Journey, p OverviewParams) Overview {
	var o Overview
	o.Period, o.Grain, o.Compare, o.Lane = p.Period, p.Grain, p.Compare, p.Lane
	var live, inP []Journey
	for _, j := range js {
		if j.State == StateDecayed {
			continue
		}
		if p.Lane != "" && p.Lane != "all" && j.Lane != p.Lane {
			continue
		}
		live = append(live, j)
		if inPeriod(j, p.Period) {
			inP = append(inP, j)
		}
	}
	for i, st := range Stages {
		row := StageRow{Stage: st, Label: StageLabels[st]}
		for _, j := range inP {
			if j.Stage.Index() >= i {
				row.Count++
				switch j.Lane {
				case LaneOrganic:
					row.Organic++
				case LaneAds:
					row.Ads++
				default:
					row.CRM++
				}
			}
		}
		if i > 0 && o.Stages[i-1].Count > 0 {
			v := float64(int(float64(row.Count)/float64(o.Stages[i-1].Count)*1000+0.5)) / 10
			row.ConvFromPrev = &v
		}
		o.Stages = append(o.Stages, row)
	}
	var toConvert []float64
	for _, j := range inP {
		switch j.State {
		case StateConverted:
			o.Stats.Converted++
			if n := len(j.Touches); n > 0 {
				toConvert = append(toConvert, float64(DaysQuiet(j.CreatedAt, "", parseDay(j.Touches[n-1].At))))
			}
		case StateStalled:
			o.Stats.Stalled++
			o.Stats.Active++
		default:
			o.Stats.Active++
		}
	}
	if len(toConvert) > 0 {
		sort.Float64s(toConvert)
		n := len(toConvert)
		m := toConvert[n/2]
		if n%2 == 0 {
			m = (toConvert[n/2-1] + toConvert[n/2]) / 2
		}
		o.Stats.MedianDaysToConvert = &m
	}
	push, save := AttentionQueue(live)
	o.Attention.PushNow, o.Attention.SaveNow = []AttentionItem{}, []AttentionItem{}
	for _, j := range push {
		o.Attention.PushNow = append(o.Attention.PushNow, attentionItem(j))
	}
	for _, j := range save {
		o.Attention.SaveNow = append(o.Attention.SaveNow, attentionItem(j))
	}
	o.DecayMap.Buckets = []string{"0 to 7 days", "8 to 21 days", "22 to 45 days", "46 to 90 days"}
	for _, st := range Stages[:4] {
		row := DecayMapRow{Stage: st, Label: StageLabels[st], Cells: make([]int, len(DecayBuckets))}
		for _, j := range live {
			if j.Stage != st {
				continue
			}
			for b, r := range DecayBuckets {
				if j.DaysQuiet >= r[0] && j.DaysQuiet <= r[1] {
					row.Cells[b]++
				}
			}
		}
		o.DecayMap.Rows = append(o.DecayMap.Rows, row)
	}
	o.Empty = len(inP) == 0
	return o
}

// isNotConfigured is the world's "no CRM keyed" answer.
func isNotConfigured(err error) bool {
	var pe *platform.Error
	return errors.As(err, &pe) && pe.Code == "not_configured"
}

// notConfiguredOverview is the grid with no CRM keyed (W11-09, W11-10).
func notConfiguredOverview(p OverviewParams, sources []SourceStatus, sample bool, today string) Overview {
	o := Overview{State: CardNotConfigured, Sample: sample, Period: p.Period, Grain: p.Grain, Compare: p.Compare, Lane: p.Lane,
		Sources: sources, Partial: []SourceFailure{}, Cards: NotConfiguredCards(p, today)}
	o.Stages = []StageRow{}
	o.Trend = Trend{Grain: p.Grain, Points: []TrendPoint{}}
	o.Stats.Deltas = map[string]Delta{"active": {}, "converted": {}}
	o.Attention.PushNow, o.Attention.SaveNow = []AttentionItem{}, []AttentionItem{}
	o.DecayMap = DecayMap{Buckets: []string{}, Rows: []DecayMapRow{}}
	return o
}

// overviewTrakyo fills Links and Channels from Trakyo's window for the
// period: Not configured inside the cards without a key (Channels keeps the
// CRM's leads by first touch then), the source's error when the read fails.
func (s *Service) overviewTrakyo(ctx context.Context, c *OverviewCards, p OverviewParams, sample, crmLive bool) (failure *SourceFailure) {
	a, err := s.Attribution(ctx, trakyoWindow(p.Period), "first", sample)
	switch {
	case err != nil:
		e := apiError(err)
		c.Links = LinksCard{Meta: errorMeta(e.Message), Items: []LinkItem{}}
		if crmLive {
			c.Channels.Meta = errorMeta(e.Message)
		} else {
			c.Channels = ChannelsCard{Meta: errorMeta(e.Message), Items: []ChannelItem{}}
		}
		f := failureOf(SourceTrakyo, err)
		return &f
	case a.Meta.State == CardNotConfigured:
		c.Links = LinksCard{Meta: notConfiguredMeta(SetupTrakyo), Items: []LinkItem{}}
		if crmLive {
			// W11-04 and W11-12: the CRM's leads by first touch stay, and Trakyo's
			// Not configured sits inside the card for bookings and revenue.
			c.Channels.Meta = CardMeta{State: CardPartial, Setup: sp(SetupTrakyo)}
		} else {
			c.Channels = ChannelsCard{Meta: notConfiguredMeta(SetupTrakyo), Items: []ChannelItem{}}
		}
	default:
		c.applyTrakyo(a)
	}
	return nil
}

// Overview is the Overview for p.
func (s *Service) Overview(ctx context.Context, p OverviewParams, sample bool) (Overview, error) {
	today := s.now().UTC().Format("2006-01-02")
	w, err := s.world(ctx, sample)
	if err != nil {
		if isNotConfigured(err) {
			o := notConfiguredOverview(p, w.sources, sample, today)
			if f := s.overviewTrakyo(ctx, &o.Cards, p, sample, false); f != nil {
				o.Partial = append(o.Partial, *f)
			}
			return o, nil
		}
		return Overview{}, err
	}
	o := Summarise(w.journeys, p)
	o.Sample, o.Sources, o.Partial, o.Merged = sample, w.sources, w.failures, w.merged
	if o.Partial == nil {
		o.Partial = []SourceFailure{}
	}
	for _, n := range w.excluded {
		o.ClosedLost += n
	}
	rows, err := s.dailyRows(ctx, sample)
	if err != nil {
		return Overview{}, err
	}
	o.Trend = BuildTrend(rows, p, today)
	o.Stats.Deltas = Deltas(rows, o.Stats, p, today)
	o.Cards = BuildCards(w.journeys, o, p, today)
	if f := s.overviewTrakyo(ctx, &o.Cards, p, sample, true); f != nil {
		o.Partial = append(o.Partial, *f)
	}
	o.State = CardReady
	switch {
	case len(o.Partial) > 0:
		o.State = CardPartial
		for _, f := range w.failures {
			// A failing CRM: the CRM cards say so (the live source's numbers stay).
			msg := f.Message
			for _, m := range []*CardMeta{&o.Cards.Touches.Meta, &o.Cards.NewLeads.Meta, &o.Cards.Converted.Meta, &o.Cards.Revenue.Meta, &o.Cards.Pipeline.Meta, &o.Cards.Insight.Meta} {
				m.State, m.Error = CardPartial, &msg
			}
		}
	case o.Empty:
		o.State = CardEmpty
	}
	return o, nil
}

// Attention is the two queues with their reasons (funnel_attention).
func (s *Service) Attention(ctx context.Context, sample bool) (push, save []AttentionItem, err error) {
	o, err := s.Overview(ctx, OverviewParams{Period: "all", Grain: "weekly", Compare: "none", Lane: "all"}, sample)
	if err != nil {
		return nil, nil, err
	}
	if o.State == CardNotConfigured {
		return nil, nil, notConfiguredCRM(o.Sources)
	}
	return o.Attention.PushNow, o.Attention.SaveNow, nil
}

// AttentionPage is GET /funnel/attention: one full queue (the Push now or
// Save now tab), in the 2.0 rule's order, paged. No CRM keyed is 200 with
// no items, a null total and the not_configured meta.
type AttentionPage struct {
	Kind       string          `json:"kind"`
	Items      []AttentionItem `json:"items"`
	NextCursor *string         `json:"next_cursor"`
	Total      *int            `json:"total"`
	Meta       CardMeta        `json:"meta"`
	Sample     bool            `json:"sample"`
	Sources    []SourceStatus  `json:"sources"`
	Partial    []SourceFailure `json:"partial"`
}

// AttentionList pages the full Push now or Save now queue.
func (s *Service) AttentionList(ctx context.Context, kind string, limit int, cursor string, sample bool) (AttentionPage, error) {
	if kind != "push" && kind != "save" {
		return AttentionPage{}, platform.BadRequest("invalid_kind", "kind is push or save.")
	}
	w, err := s.world(ctx, sample)
	if err != nil {
		if isNotConfigured(err) {
			return AttentionPage{Kind: kind, Items: []AttentionItem{}, Meta: notConfiguredMeta(SetupCRM), Sample: sample, Sources: w.sources, Partial: []SourceFailure{}}, nil
		}
		return AttentionPage{}, err
	}
	var live []Journey
	for _, j := range w.journeys {
		if j.State != StateDecayed {
			live = append(live, j)
		}
	}
	push, save := AttentionFull(live)
	q := push
	if kind == "save" {
		q = save
	}
	items, next, err := page(q, limit, cursor)
	if err != nil {
		return AttentionPage{}, err
	}
	out := AttentionPage{Kind: kind, Items: []AttentionItem{}, NextCursor: next, Total: ip(len(q)), Meta: metaOf(CardReady), Sample: sample, Sources: w.sources, Partial: w.failures}
	if len(q) == 0 {
		out.Meta = metaOf(CardEmpty)
	}
	if out.Partial == nil {
		out.Partial = []SourceFailure{}
	}
	for _, j := range items {
		out.Items = append(out.Items, attentionItem(j))
	}
	return out, nil
}

// ---- journeys (§3.6) ----

// JourneyFilter is GET /funnel/journeys.
type JourneyFilter struct {
	Stage, State, Lane, Source, Q, Period string
	// Quiet is a decay map bucket: 0-7, 8-21, 22-45 or 46-90 days quiet.
	Quiet  string
	Limit  int
	Cursor string
}

// JourneyList is a page of journeys.
type JourneyList struct {
	Meta       CardMeta        `json:"meta"`
	DecayMap   DecayMap        `json:"decay_map"`
	Items      []Journey       `json:"items"`
	NextCursor *string         `json:"next_cursor"`
	Total      int             `json:"total"`
	Sample     bool            `json:"sample"`
	Sources    []SourceStatus  `json:"sources"`
	Partial    []SourceFailure `json:"partial"`
}

type offsetCursor struct {
	Offset int `json:"o"`
}

func page(js []Journey, limit int, cursor string) ([]Journey, *string, error) {
	off := 0
	if cursor != "" {
		var c offsetCursor
		if err := platform.DecodeCursor(cursor, &c); err != nil {
			return nil, nil, err
		}
		off = max(0, c.Offset)
	}
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	if off >= len(js) {
		return []Journey{}, nil, nil
	}
	end := min(len(js), off+limit)
	var next *string
	if end < len(js) {
		n := platform.EncodeCursor(offsetCursor{Offset: end})
		next = &n
	}
	return js[off:end], next, nil
}

// FilterJourneys applies the Journeys filters (pure).
func FilterJourneys(js []Journey, f JourneyFilter) []Journey {
	q := norm(f.Q)
	out := []Journey{}
	for _, j := range js {
		if j.State == StateDecayed {
			continue
		}
		if f.Stage != "" && string(j.Stage) != f.Stage {
			continue
		}
		if f.State != "" && string(j.State) != f.State {
			continue
		}
		if f.Lane != "" && f.Lane != "all" && j.Lane != f.Lane {
			continue
		}
		if f.Source != "" && j.Source != f.Source {
			continue
		}
		if f.Period != "" && !inPeriod(j, f.Period) {
			continue
		}
		if r, ok := QuietBucket(f.Quiet); ok && (j.DaysQuiet < r[0] || j.DaysQuiet > r[1]) {
			continue
		}
		if q != "" {
			hay := norm(j.Name)
			for _, p := range []*string{j.Person, j.Email, j.Company} {
				if p != nil {
					hay += " " + norm(*p)
				}
			}
			if !strings.Contains(hay, q) {
				continue
			}
		}
		out = append(out, j)
	}
	return out
}

// QuietBuckets are the decay map's bucket keys, as the quiet filter takes them.
var QuietBuckets = []string{"0-7", "8-21", "22-45", "46-90"}

// QuietBucket is a quiet filter's day range.
func QuietBucket(key string) ([2]int, bool) {
	for i, k := range QuietBuckets {
		if k == key {
			return DecayBuckets[i], true
		}
	}
	return [2]int{}, false
}

// emptyDecayMap is the decay map's rows and buckets with every cell empty
// (the layout without a CRM).
func emptyDecayMap() DecayMap {
	m := Summarise(nil, OverviewParams{Period: "all", Lane: "all"}).DecayMap
	return m
}

// Journeys lists journeys that haven't decayed, freshest first, with the
// decay map over every journey that hasn't (W11-07). With no CRM keyed it is
// 200 with no items and the not_configured meta (W11-16).
func (s *Service) Journeys(ctx context.Context, f JourneyFilter, sample bool) (JourneyList, error) {
	w, err := s.world(ctx, sample)
	if err != nil {
		if isNotConfigured(err) {
			return JourneyList{Meta: notConfiguredMeta(SetupCRM), DecayMap: emptyDecayMap(), Items: []Journey{}, Sample: sample, Sources: w.sources, Partial: []SourceFailure{}}, nil
		}
		return JourneyList{}, err
	}
	all := FilterJourneys(w.journeys, f)
	items, next, err := page(all, f.Limit, f.Cursor)
	if err != nil {
		return JourneyList{}, err
	}
	meta := metaOf(CardReady)
	if len(all) == 0 {
		meta = metaOf(CardEmpty)
	}
	if len(w.failures) > 0 {
		meta = CardMeta{State: CardPartial, Error: &w.failures[0].Message}
	}
	dm := Summarise(w.journeys, OverviewParams{Period: "all", Lane: f.Lane}).DecayMap
	out := JourneyList{Meta: meta, DecayMap: dm, Items: items, NextCursor: next, Total: len(all), Sample: sample, Sources: w.sources, Partial: w.failures}
	if out.Partial == nil {
		out.Partial = []SourceFailure{}
	}
	return out, nil
}

// Journey is one journey with its touches and, when merged, its Trakyo
// events (newest first). Not in the workspace's sources (or the source
// isn't set up): 404.
func (s *Service) Journey(ctx context.Context, id string, sample bool) (Journey, error) {
	src, _, ok := strings.Cut(id, ":")
	if !ok || (src != SourceAttio && src != SourceGHL) {
		return Journey{}, platform.NotFound()
	}
	w, err := s.world(ctx, sample)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "not_configured" {
			return Journey{}, platform.NotFound()
		}
		return Journey{}, err
	}
	for _, j := range w.journeys {
		if j.ID != id {
			continue
		}
		j.Events = []Event{}
		if j.TrakyoLeadID != nil {
			if evs, err := s.LeadEvents(ctx, *j.TrakyoLeadID, sample); err == nil {
				j.Events = evs
			}
		}
		return j, nil
	}
	return Journey{}, platform.NotFound()
}

// Archive is GET /funnel/archive: journeys past 90 quiet days, and what was
// excluded (Closed Lost) with its count.
type Archive struct {
	Meta       CardMeta        `json:"meta"`
	Items      []Journey       `json:"items"`
	NextCursor *string         `json:"next_cursor"`
	ClosedLost *int            `json:"closed_lost"`
	Sample     bool            `json:"sample"`
	Sources    []SourceStatus  `json:"sources"`
	Partial    []SourceFailure `json:"partial"`
}

// ArchiveList lists decayed journeys, quietest first.
func (s *Service) ArchiveList(ctx context.Context, limit int, cursor string, sample bool) (Archive, error) {
	w, err := s.world(ctx, sample)
	if err != nil {
		if isNotConfigured(err) {
			return Archive{Meta: notConfiguredMeta(SetupCRM), Items: []Journey{}, Sample: sample, Sources: w.sources, Partial: []SourceFailure{}}, nil
		}
		return Archive{}, err
	}
	var dec []Journey
	for _, j := range w.journeys {
		if j.State == StateDecayed {
			dec = append(dec, j)
		}
	}
	sort.SliceStable(dec, func(a, b int) bool { return dec[a].DaysQuiet < dec[b].DaysQuiet })
	items, next, err := page(dec, limit, cursor)
	if err != nil {
		return Archive{}, err
	}
	meta := metaOf(CardReady)
	if len(dec) == 0 {
		meta = metaOf(CardEmpty)
	}
	out := Archive{Meta: meta, Items: items, NextCursor: next, Sample: sample, Sources: w.sources, Partial: w.failures}
	if out.Partial == nil {
		out.Partial = []SourceFailure{}
	}
	lost := 0
	for _, n := range w.excluded {
		lost += n
	}
	out.ClosedLost = &lost
	return out, nil
}

// stageCountsText is the Overview's stage counts as one line (screen
// context and the overview tool).
func stageCountsText(rows []StageRow) string {
	parts := make([]string, 0, len(rows))
	for _, r := range rows {
		parts = append(parts, r.Label+" "+strconv.Itoa(r.Count))
	}
	return strings.Join(parts, ", ")
}
