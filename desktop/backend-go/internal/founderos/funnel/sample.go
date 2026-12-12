package funnel

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// The sample world (§6.5): deterministic raw replies shaped exactly like the
// Attio, GoHighLevel and Trakyo APIs, dated relative to today, served by an
// in-memory handler so `?sample=1` and the fakes run the real clients and
// parsers. Keying a source swaps the data and nothing else. Sample data is
// never cached and never written.

// sampleNow pins the world to the start of today (UTC), so a day's sample
// is stable.
func sampleNow(now time.Time) time.Time {
	y, m, d := now.UTC().Date()
	return time.Date(y, m, d, 12, 0, 0, 0, time.UTC)
}

func ago(now time.Time, days int) string {
	return now.AddDate(0, 0, -days).Format(time.RFC3339)
}

type sampleDeal struct {
	id, name, stage           string
	createdAgo, activeFromAgo int
	value                     float64
	currency                  string
	fields                    []string // filled qualification fields
	person, company           string
}

// The Attio pipeline: four hot pushes, fading saves, stalls, wins, a EUR
// deal (never converted), three past 90 days and three Closed Lost.
var sampleDeals = []sampleDeal{
	{"d01", "Northwind retainer", "Proposal Sent", 40, 1, 12000, "USD", []string{"budget_range", "pain_points", "timeline", "project_description"}, "p01", "c01"},
	{"d02", "Halcyon AI pilot", "Discovery", 25, 2, 8000, "USD", []string{"budget_range", "pain_points", "timeline"}, "p02", "c02"},
	{"d03", "Brightline ops build", "Technical Scoping", 33, 3, 0, "", []string{"budget_range", "pain_points", "timeline", "project_description"}, "p03", "c03"},
	{"d04", "Mara Okafor coaching", "Contacted", 9, 4, 4500, "USD", []string{"budget_range", "pain_points"}, "p04", ""},
	{"d05", "Lumen Dental automation", "Generating Proposal", 20, 6, 15000, "USD", []string{"budget_range", "pain_points", "project_description"}, "p05", "c05"},
	{"d06", "Cobalt Legal intake", "Discovery", 61, 30, 9000, "USD", []string{"budget_range", "pain_points", "timeline"}, "p06", "c06"},
	{"d07", "Ridgeway Realty CRM", "Proposal Sent", 80, 44, 22000, "USD", []string{"budget_range", "pain_points", "timeline", "project_description"}, "p07", "c07"},
	{"d08", "Juniper Fitness funnel", "Nurture", 70, 38, 0, "", []string{"pain_points"}, "p08", "c08"},
	{"d09", "Atlas Roofing leads", "Contacted", 52, 26, 3000, "USD", []string{"budget_range"}, "p09", "c09"},
	{"d10", "Orbit Studio site", "New Lead", 3, 3, 0, "", nil, "p10", "c10"},
	{"d11", "Kestrel Capital deck", "New Lead", 12, 12, 0, "", []string{"budget_range"}, "p11", "c11"},
	{"d12", "Fable Media sprint", "Contacted", 18, 12, 2500, "USD", nil, "p12", "c12"},
	{"d13", "Pioneer Clinic agent", "Technical Scoping", 30, 11, 18000, "USD", []string{"budget_range", "timeline"}, "p13", "c13"},
	{"d14", "Harbor Accounting bot", "Onboarding", 45, 5, 14000, "USD", []string{"budget_range", "pain_points", "timeline", "project_description"}, "p14", "c14"},
	{"d15", "Vela Systems audit", "Closed Won", 75, 20, 26000, "USD", []string{"budget_range", "pain_points", "timeline"}, "p15", "c15"},
	{"d16", "Sable Partners rollout", "Closed Won", 120, 60, 31000, "EUR", []string{"budget_range", "pain_points", "timeline"}, "p16", "c16"},
	{"d17", "Quill Agency ops", "Nurture", 40, 19, 0, "", []string{"pain_points", "timeline"}, "p17", "c17"},
	{"d18", "Tidewater Group", "Discovery", 14, 9, 6000, "USD", []string{"budget_range"}, "p18", "c18"},
	{"d19", "Glacier Labs", "Contacted", 160, 120, 0, "", nil, "p19", "c19"},
	{"d20", "Meridian Ventures", "Proposal Sent", 200, 98, 40000, "USD", []string{"budget_range", "pain_points", "timeline"}, "p20", "c20"},
	{"d21", "Ash and Oak Studio", "New Lead", 140, 140, 0, "", nil, "p21", "c21"},
	{"d22", "Copperline Tech", "Closed Lost", 90, 30, 7000, "USD", nil, "p22", "c22"},
	{"d23", "Willow Consulting", "Closed Lost", 60, 20, 0, "", nil, "p23", "c23"},
	{"d24", "Redfern Solutions", "Closed Lost", 40, 10, 5000, "USD", nil, "p24", "c24"},
}

var samplePeople = map[string][3]string{ // name, email, role
	"p01": {"Dana Whitfield", "dana@northwind.example", "COO"},
	"p02": {"Marco Ruiz", "marco@halcyon.example", "Founder"},
	"p03": {"Priya Nair", "priya@brightline.example", "Head of Ops"},
	"p04": {"Mara Okafor", "mara@okafor.example", "Owner"},
	"p05": {"Tom Becker", "tom@lumendental.example", "Practice Manager"},
	"p06": {"Ines Duarte", "ines@cobaltlegal.example", "Partner"},
	"p07": {"Sam Holt", "sam@ridgeway.example", "Broker"},
	"p08": {"Leah Kim", "leah@juniperfit.example", "Founder"},
	"p09": {"Ray Atlas", "ray@atlasroofing.example", "Owner"},
	"p10": {"Nia Brooks", "nia@orbit.example", "Designer"},
	"p11": {"Oscar Lind", "oscar@kestrel.example", "Analyst"},
	"p12": {"Ava Chen", "ava@fable.example", "Producer"},
	"p13": {"Dr. Elena Park", "elena@pioneerclinic.example", "Director"},
	"p14": {"Grace Mills", "grace@harboracct.example", "Partner"},
	"p15": {"Hugo Vela", "hugo@velasystems.example", "CTO"},
	"p16": {"Lena Sable", "lena@sable.example", "Managing Partner"},
	"p17": {"Felix Quill", "felix@quill.example", "Founder"},
	"p18": {"Rosa Tide", "rosa@tidewater.example", "VP Sales"},
	"p19": {"Ben Frost", "ben@glacier.example", "CEO"},
	"p20": {"Iris Meridian", "iris@meridian.example", "Principal"},
	"p21": {"Kai Oak", "kai@ashoak.example", "Owner"},
	"p22": {"Will Copper", "will@copperline.example", "CTO"},
	"p23": {"Ella Willow", "ella@willow.example", "Founder"},
	"p24": {"Jon Redfern", "jon@redfern.example", "COO"},
}

var sampleStatuses = []string{"New Lead", "Contacted", "Nurture", "Discovery", "Technical Scoping", "Generating Proposal", "Proposal Sent", "Onboarding", "Closed Won", "Closed Lost"}

func companyName(c string) string {
	for _, d := range sampleDeals {
		if d.company == c {
			return strings.Fields(d.name)[0] + " " + map[bool]string{true: "Group", false: "Co"}[len(d.name)%2 == 0]
		}
	}
	return ""
}

func attioDealJSON(now time.Time, d sampleDeal) map[string]any {
	vals := map[string]any{
		"name":  []any{map[string]any{"value": d.name}},
		"stage": []any{map[string]any{"status": map[string]any{"title": d.stage}, "active_from": ago(now, d.activeFromAgo)}},
	}
	if d.value > 0 {
		vals["value"] = []any{map[string]any{"currency_value": d.value, "currency_code": d.currency}}
	}
	for _, f := range d.fields {
		vals[f] = []any{map[string]any{"value": "Sample " + strings.ReplaceAll(f, "_", " ")}}
	}
	if d.person != "" {
		vals["associated_people"] = []any{map[string]any{"target_object": "people", "target_record_id": d.person}}
	}
	if d.company != "" {
		vals["associated_company"] = []any{map[string]any{"target_object": "companies", "target_record_id": d.company}}
	}
	return map[string]any{
		"id":         map[string]any{"workspace_id": "sample", "object_id": "deals", "record_id": d.id},
		"created_at": ago(now, d.createdAgo),
		"web_url":    "https://app.attio.com/sample/deals/" + d.id,
		"values":     vals,
	}
}

type sampleOpp struct {
	id, name, stageID, status string
	createdAgo, changedAgo    int
	value                     float64
	email, source             string
}

var sampleGHLStages = [][2]string{{"s1", "New Lead"}, {"s2", "Contacted"}, {"s3", "Call Booked"}, {"s4", "Call Showed"}, {"s5", "Nurture 2 Weeks"}}

var sampleOpps = []sampleOpp{
	{"o01", "Jamie Fox", "s1", "open", 2, 2, 0, "jamie@fox.example", "Instagram DM"},
	{"o02", "Riley Stone", "s2", "open", 10, 5, 0, "riley@stone.example", "LC - Opt In"},
	{"o03", "Morgan Lee", "s3", "open", 15, 3, 997, "morgan@lee.example", "YouTube"},
	{"o04", "Casey Wren", "s4", "open", 28, 26, 1997, "casey@wren.example", "Webinar"},
	{"o05", "Drew Park", "s5", "open", 50, 33, 0, "drew@park.example", "Instagram DM"},
	{"o06", "Alex Moreno", "s4", "won", 35, 6, 2997, "alex@moreno.example", "YouTube"},
	{"o07", "Jordan Pike", "s2", "lost", 40, 30, 0, "jordan@pike.example", ""},
	{"o08", "Taylor Quinn", "s1", "abandoned", 70, 60, 0, "taylor@quinn.example", ""},
	{"o09", "Skyler Hart", "s3", "open", 8, 8, 0, "skyler@hart.example", "Meta ad"},
	{"o10", "Avery Cole", "s1", "open", 100, 100, 0, "avery@cole.example", ""},
}

func ghlOppJSON(now time.Time, o sampleOpp) map[string]any {
	m := map[string]any{
		"id": o.id, "name": o.name + " opportunity", "pipelineId": "pl1", "pipelineStageId": o.stageID, "status": o.status,
		"createdAt": ago(now, o.createdAgo), "updatedAt": ago(now, o.changedAgo), "lastStageChangeAt": ago(now, o.changedAgo),
		"contactId": "ct_" + o.id, "contact": map[string]any{"name": o.name, "email": o.email, "phone": "+1 555 01" + o.id[1:]},
	}
	if o.value > 0 {
		m["monetaryValue"] = o.value
	}
	if o.source != "" {
		m["source"] = o.source
	}
	return m
}

type sampleContent struct {
	id, typ, name, source           string
	clicks, visits, forms, bookings float64
	first, last                     float64
}

var sampleContentRows = []sampleContent{
	{"ci_01", "youtube", "How I built an AI agency in 90 days", "YouTube", 3120, 2410, 182, 24, 18400, 9100},
	{"ci_02", "instagram", "3 AI offers that sell themselves", "Instagram", 2210, 1650, 96, 11, 6200, 11800},
	{"ci_03", "meta_ad", "Meta ad 4: the audit offer", "Meta ads", 1980, 1320, 71, 9, 5100, 6900},
	{"ci_04", "youtube", "Claude Code for founders", "YouTube", 1450, 1100, 64, 8, 4800, 3900},
	{"ci_05", "instagram", "The overnight checklist reel", "Instagram", 980, 720, 40, 4, 2100, 2600},
	{"ci_06", "referrer", "newsletter.example", "Referrer", 610, 520, 28, 3, 1900, 1200},
	{"ci_07", "youtube", "My client onboarding system", "YouTube", 540, 410, 20, 2, 1200, 1800},
	{"ci_08", "instagram", "Carousel: five tools", "Instagram", 420, 300, 11, 1, 600, 0},
	{"ci_09", "custom", "Podcast guest spot", "Podcasts", 260, 200, 8, 1, 0, 900},
	{"ci_10", "meta_ad", "Meta ad 7: webinar", "Meta ads", 300, 180, 3, 0, 0, 0},
}

var sampleSourceRows = []struct {
	id, typ, name string
}{{"src_yt", "youtube", "YouTube"}, {"src_ig", "instagram", "Instagram"}, {"src_meta", "meta_ad", "Meta ads"}, {"src_ref", "referrer", "Referrer"}, {"src_pod", "custom", "Podcasts"}}

var periodScale = map[string]float64{"7d": 0.22, "30d": 1, "90d": 2.7}

func scaled(v float64, period string) float64 { return math.Round(v * periodScale[period]) }

func rateJSON(n, d float64) map[string]any {
	if d < 5 {
		return map[string]any{"value": nil, "low_sample": d > 0}
	}
	return map[string]any{"value": math.Round(n/d*10000) / 10000, "low_sample": false}
}

func trakyoFunnelJSON(period string) map[string]any {
	var c, v, f, b, first float64
	for _, r := range sampleContentRows {
		c, v, f, b, first = c+r.clicks, v+r.visits, f+r.forms, b+r.bookings, first+r.first
	}
	// 9 % of traffic arrives with no content item (Untracked when named items run out).
	c, v, f, b = scaled(c*1.09, period), scaled(v*1.09, period), scaled(f*1.05, period), scaled(b, period)
	rev := scaled(first*1.04, period)
	closes := math.Round(b * 0.31)
	return map[string]any{
		"period": period, "currency": "USD",
		"counts":  map[string]any{"clicks": c, "visits": v, "form_submissions": f, "bookings": b, "closes": closes},
		"revenue": strconv.FormatFloat(rev, 'f', 2, 64),
		"stages": map[string]any{"click_to_optin": rateJSON(f, c), "optin_to_booking": rateJSON(b, f),
			"booking_to_close": rateJSON(closes, b), "click_to_close": rateJSON(closes, c)},
		"click_to_cash": map[string]any{"value": math.Round(rev/c*100) / 100, "low_sample": false},
		"timing": map[string]any{"time_to_book_days": map[string]any{"value": 6.2, "low_sample": false},
			"time_to_close_days": closeDays(period)},
	}
}

// closeDays: under 5 closes Trakyo holds the value back (low_sample, value null).
func closeDays(period string) map[string]any {
	if period == "7d" {
		return map[string]any{"value": nil, "low_sample": true}
	}
	return map[string]any{"value": 19.4, "low_sample": false}
}

func trakyoContentJSON(period string) map[string]any {
	rows := []any{}
	for _, r := range sampleContentRows {
		cl, vi, fo, bo := scaled(r.clicks, period), scaled(r.visits, period), scaled(r.forms, period), scaled(r.bookings, period)
		rows = append(rows, map[string]any{
			"id": r.id, "type": r.typ, "name": r.name, "source": r.source, "published_at": "2026-09-01T00:00:00Z",
			"clicks": cl, "visits": vi, "form_submissions": fo, "bookings": bo,
			"rates":                map[string]any{"optin": rateJSON(fo, vi), "booking": rateJSON(bo, fo), "click_to_cash": rateJSON(scaled(r.first, period), cl)},
			"revenue":              map[string]any{"first_touch": strconv.FormatFloat(scaled(r.first, period), 'f', 2, 64), "last_touch": strconv.FormatFloat(scaled(r.last, period), 'f', 2, 64)},
			"ignored_future_field": true,
		})
	}
	return map[string]any{"data": rows, "has_more": false}
}

func trakyoSourcesJSON(period string) map[string]any {
	rows := []any{}
	for _, s := range sampleSourceRows {
		var cl, vi, fo, bo, first, last, n float64
		for _, r := range sampleContentRows {
			if r.source == s.name {
				cl, vi, fo, bo = cl+scaled(r.clicks, period), vi+scaled(r.visits, period), fo+scaled(r.forms, period), bo+scaled(r.bookings, period)
				first, last, n = first+scaled(r.first, period), last+scaled(r.last, period), n+1
			}
		}
		rows = append(rows, map[string]any{
			"id": s.id, "type": s.typ, "name": s.name, "content_count": n, "unique_leads": math.Round(fo * 0.9),
			"clicks": cl, "visits": vi, "form_submissions": fo, "bookings": bo,
			"rates":   map[string]any{"optin": rateJSON(fo, vi), "booking": rateJSON(bo, fo), "click_to_cash": rateJSON(first, cl)},
			"revenue": map[string]any{"first_touch": strconv.FormatFloat(first, 'f', 2, 64), "last_touch": strconv.FormatFloat(last, 'f', 2, 64)},
		})
	}
	return map[string]any{"data": rows}
}

func trakyoMetricsJSON(period string) map[string]any {
	d := map[string]any{"clicks": map[string]any{"pct": 12.4}, "visits": map[string]any{"pct": 9.8}, "form_submissions": map[string]any{"pct": -3.1},
		"bookings": map[string]any{"pct": 18.0}, "revenue": map[string]any{"pct": 22.5}}
	return map[string]any{"period": period, "comparison": map[string]any{"previous_period": true, "deltas": d}}
}

func trakyoSeriesJSON(now time.Time, period, metric string) map[string]any {
	n, step := 7, 1
	switch period {
	case "30d":
		n = 30
	case "90d":
		n, step = 13, 7
	}
	base := map[string]float64{"clicks": 400, "visits": 300, "forms": 18, "bookings": 2.4, "revenue": 1700}[metric] * float64(step)
	pts := []any{}
	for i := 0; i < n; i++ {
		wave := 1 + 0.25*math.Sin(float64(i)*0.9) + 0.01*float64(i)
		pts = append(pts, map[string]any{"date": now.AddDate(0, 0, -(n-1-i)*step).Format("2006-01-02"), "value": math.Round(base * wave)})
	}
	return map[string]any{"metric": metric, "interval": seriesInterval[period], "points": pts}
}

type sampleLead struct {
	id, name, email, warmth string
	score                   float64
	typ, touchName, source  string
	landing                 string
	firstAgo                int
}

// Leads: some share an email with the Attio people (the CRM merge), some
// land on the sample lead magnets (captures).
var sampleLeads = []sampleLead{
	{"ld_01", "Dana Whitfield", "dana@northwind.example", "hot", 92, "youtube", "How I built an AI agency in 90 days", "YouTube", "https://brody.example/ai-agency-kit", 44},
	{"ld_02", "Marco Ruiz", "marco@halcyon.example", "hot", 88, "instagram", "3 AI offers that sell themselves", "Instagram", "https://brody.example/offers", 27},
	{"ld_03", "Mara Okafor", "mara@okafor.example", "warm", 64, "meta_ad", "Meta ad 4: the audit offer", "Meta ads", "https://brody.example/audit", 11},
	{"ld_04", "Priya Nair", "priya@brightline.example", "warm", 58, "youtube", "Claude Code for founders", "YouTube", "https://brody.example/ai-agency-kit/", 35},
	{"ld_05", "Chris Vale", "chris@vale.example", "warm", 51, "instagram", "The overnight checklist reel", "Instagram", "https://brody.example/overnight?utm=ig", 6},
	{"ld_06", "Pat Sun", "pat@sun.example", "cold", 22, "referrer", "newsletter.example", "Referrer", "https://brody.example/offers", 3},
	{"ld_07", "Lee Grant", "lee@grant.example", "cold", 15, "meta_ad", "Meta ad 7: webinar", "Meta ads", "https://brody.example/webinar", 50},
	{"ld_08", "Jamie Fox", "jamie@fox.example", "hot", 81, "instagram", "3 AI offers that sell themselves", "Instagram", "https://brody.example/offers", 4},
}

func trakyoLeadsJSON(now time.Time) map[string]any {
	rows := []any{}
	for i, l := range sampleLeads {
		rows = append(rows, map[string]any{
			"id": l.id, "created_at": ago(now, l.firstAgo),
			"identifiers": map[string]any{"emails": []any{l.email}, "names": []any{l.name}, "phones": []any{}},
			"warmth":      map[string]any{"level": l.warmth, "score": l.score},
			"has_booking": l.warmth == "hot", "has_transaction": i == 0,
			"first_touch": map[string]any{"type": l.typ, "name": l.touchName, "source_name": l.source, "occurred_at": ago(now, l.firstAgo), "landing_url": l.landing},
			"last_touch":  map[string]any{"type": l.typ, "name": l.touchName, "source_name": l.source, "occurred_at": ago(now, max(0, l.firstAgo-3))},
			"touchpoints": map[string]any{"content_count": 1 + i%3},
		})
	}
	return map[string]any{"data": rows, "next_cursor": nil}
}

func trakyoEventsJSON(now time.Time, id string) (map[string]any, bool) {
	for _, l := range sampleLeads {
		if l.id != id {
			continue
		}
		ev := []any{
			map[string]any{"id": id + "_e1", "type": "click", "occurred_at": ago(now, l.firstAgo), "content": map[string]any{"title": l.touchName, "source": l.source, "url": l.landing}},
			map[string]any{"id": id + "_e2", "type": "visit", "occurred_at": ago(now, max(0, l.firstAgo-1)), "content": map[string]any{"title": "Landing page", "url": l.landing}},
			map[string]any{"id": id + "_e3", "type": "form", "occurred_at": ago(now, max(0, l.firstAgo-2)), "form_name": "Apply",
				"data": map[string]any{"budget": "$5k to $10k", "team_size": 4}},
		}
		if l.warmth == "hot" {
			ev = append(ev, map[string]any{"id": id + "_e4", "type": "booking", "occurred_at": ago(now, max(0, l.firstAgo-3)), "content": map[string]any{"title": "Strategy call"}})
		}
		if id == "ld_01" {
			ev = append(ev, map[string]any{"id": id + "_e5", "type": "payment", "occurred_at": ago(now, max(0, l.firstAgo-5)), "amount_usd": "12000.00"})
		}
		return map[string]any{"data": ev}, true
	}
	return nil, false
}

// sampleHandler serves the sample world for one source, shaped like the
// provider's API. The fakes serve it too (behind the scenario switch).
func sampleHandler(slug string, clock func() time.Time) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		now := sampleNow(clock())
		write := func(v any) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(v)
		}
		p := r.URL.Path
		switch slug {
		case SourceAttio:
			switch {
			case p == "/v2/objects/deals/attributes/stage/statuses":
				var data []any
				for _, s := range sampleStatuses {
					data = append(data, map[string]any{"id": map[string]any{"status_id": "st_" + strings.ReplaceAll(strings.ToLower(s), " ", "_")}, "title": s, "is_archived": false})
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/deals/records/query":
				var q struct{ Limit, Offset int }
				_ = json.NewDecoder(r.Body).Decode(&q)
				data := []any{}
				for i, d := range sampleDeals {
					if i >= q.Offset && len(data) < max(q.Limit, 1) {
						data = append(data, attioDealJSON(now, d))
					}
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/people/records/query":
				ids := inFilter(r)
				data := []any{}
				for _, id := range ids {
					if pp, ok := samplePeople[id]; ok {
						data = append(data, map[string]any{"id": map[string]any{"record_id": id}, "values": map[string]any{
							"name": []any{map[string]any{"full_name": pp[0]}}, "email_addresses": []any{map[string]any{"email_address": pp[1]}},
							"job_title": []any{map[string]any{"value": pp[2]}}, "phone_numbers": []any{},
							"linkedin": []any{map[string]any{"value": "https://www.linkedin.com/in/" + strings.ToLower(strings.ReplaceAll(pp[0], " ", "-"))}}}})
					}
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/companies/records/query":
				data := []any{}
				for _, id := range inFilter(r) {
					if n := companyName(id); n != "" {
						data = append(data, map[string]any{"id": map[string]any{"record_id": id}, "values": map[string]any{"name": []any{map[string]any{"value": n}}}})
					}
				}
				write(map[string]any{"data": data})
			default:
				http.NotFound(w, r)
			}
		case SourceGHL:
			switch p {
			case "/opportunities/pipelines":
				var st []any
				for i, s := range sampleGHLStages {
					st = append(st, map[string]any{"id": s[0], "name": s[1], "position": i})
				}
				write(map[string]any{"pipelines": []any{map[string]any{"id": "pl1", "name": "Offer pipeline", "stages": st}}})
			case "/opportunities/search":
				page, _ := strconv.Atoi(r.URL.Query().Get("page"))
				data := []any{}
				if page <= 1 {
					for _, o := range sampleOpps {
						data = append(data, ghlOppJSON(now, o))
					}
				}
				write(map[string]any{"opportunities": data, "meta": map[string]any{"total": len(data)}})
			default:
				http.NotFound(w, r)
			}
		case SourceTrakyo:
			p = strings.TrimPrefix(p, "/v1")
			period := r.URL.Query().Get("period")
			if _, ok := periodScale[period]; !ok {
				period = "30d"
			}
			switch {
			case p == "/funnel":
				write(trakyoFunnelJSON(period))
			case p == "/metrics":
				write(trakyoMetricsJSON(period))
			case p == "/metrics/timeseries":
				write(trakyoSeriesJSON(now, period, r.URL.Query().Get("metric")))
			case p == "/content":
				write(trakyoContentJSON(period))
			case p == "/sources":
				write(trakyoSourcesJSON(period))
			case p == "/leads":
				write(trakyoLeadsJSON(now))
			case strings.HasPrefix(p, "/leads/") && strings.HasSuffix(p, "/events"):
				id := strings.TrimSuffix(strings.TrimPrefix(p, "/leads/"), "/events")
				if v, ok := trakyoEventsJSON(now, id); ok {
					write(v)
					return
				}
				w.WriteHeader(http.StatusNotFound)
				write(map[string]any{"message": "Lead not found."})
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	})
}

func inFilter(r *http.Request) []string {
	var q struct {
		Filter struct {
			RecordID struct {
				In []string `json:"$in"`
			} `json:"record_id"`
		} `json:"filter"`
	}
	_ = json.NewDecoder(r.Body).Decode(&q)
	return q.Filter.RecordID.In
}

// sampleMagnets is the register's sample rows.
func sampleMagnets(clock time.Time) []LeadMagnet {
	now := sampleNow(clock)
	mk := func(n int, name, offer, link, dest, campaign, status string, liveAgo int) LeadMagnet {
		m := LeadMagnet{ID: uuid.NewSHA1(uuid.NameSpaceURL, []byte(fmt.Sprintf("fos-funnel-sample-magnet-%d", n))), Name: name, Offer: offer,
			Destination: dest, Status: status, CreatedAt: now.AddDate(0, 0, -liveAgo-5), UpdatedAt: now.AddDate(0, 0, -liveAgo)}
		if link != "" {
			m.LiveURL = &link
		}
		if campaign != "" {
			m.Campaign = &campaign
		}
		if liveAgo >= 0 && status != "draft" {
			t := now.AddDate(0, 0, -liveAgo)
			m.WentLiveAt = &t
		}
		return m
	}
	return []LeadMagnet{
		mk(1, "AI agency starter kit", "A 12-page kit and the offer template", "https://brody.example/ai-agency-kit", "email", "YouTube Q4", "live", 40),
		mk(2, "Three offers swipe file", "The three AI offers, written out", "https://brody.example/offers", "email", "Instagram", "live", 18),
		mk(3, "Free audit call", "A 30-minute automation audit", "https://brody.example/audit", "booking", "Meta ads", "live", 9),
		mk(4, "Overnight checklist", "The overnight agent checklist", "https://brody.example/overnight", "email", "Stories", "paused", 30),
		mk(5, "Webinar replay", "The founder webinar replay", "https://brody.example/webinar", "booking", "Meta ads", "archived", 70),
		mk(6, "Pricing calculator", "A retainer pricing sheet", "", "email", "", "draft", -1),
	}
}

// sampleDaily is the sample world's trend: daily snapshots for the last 120
// days, shaped like fos_funnel_daily rows. Never written.
func sampleDaily(clock time.Time) []dailyRow {
	now := sampleNow(clock)
	base := map[Stage]float64{StageFirstTouch: 6, StageEngaged: 5, StageNurtured: 3, StageOptedIn: 6, StageConverted: 3}
	var rows []dailyRow
	for d := 120; d >= 0; d-- {
		day := now.AddDate(0, 0, -d)
		grow := 1 - float64(d)/240
		for _, st := range Stages {
			n := int(math.Round(base[st] * grow * (1 + 0.15*math.Sin(float64(d)/9+float64(st.Index())))))
			rows = append(rows, dailyRow{Day: day.Format("2006-01-02"), Source: SourceAttio, Stage: st, Lane: LaneCRM, Count: max(0, n)})
		}
	}
	return rows
}
