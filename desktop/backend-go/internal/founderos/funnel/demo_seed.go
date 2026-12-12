package funnel

// The demo workspace's Funnel (W12 §3.7, §3.8): the source fakes a demo
// workspace reads (DemoFake) serve that workspace's world, shaped exactly
// like Attio and Trakyo, so the real clients, parsers and the journey merge
// run unchanged. The 38 won deals are Attio's Closed Won records with their
// values; each deal's contact is a Trakyo lead whose first touch is the
// world's channel (a posted video for organic, the paid campaign for ads),
// so Home's revenue split (RevenueSplit, the same journeys) and the Funnel's
// lanes agree with the world's deals. Trakyo's links, clicks, visits, forms,
// bookings and revenue are the world's posts. GoHighLevel answers an empty
// pipeline: Pinecrest's CRM is Attio.
//
// The fakes are install-wide objects shared by every demo workspace, so the
// handler picks the world by the request's own scope (each source request is
// made with the caller's context): one demo workspace never reads another's.

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	dworld "github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var (
	demoMu     sync.RWMutex
	demoWorlds = map[uuid.UUID]*demoBook{}
	// DemoWorldFor finds a demo workspace's world when this process hasn't
	// seeded its fakes yet (the demo package sets it at boot).
	DemoWorldFor func(ctx context.Context, ws uuid.UUID) (*dworld.World, error)
)

// demoBook is one workspace's world, cut the way the sources serve it.
type demoBook struct {
	w        *dworld.World
	deals    []demoDeal
	people   map[string][3]string // id -> name, email, role
	company  map[string]string    // id -> name
	leads    []demoLead
	clientOf map[string]dworld.Client
}

type demoDeal struct {
	id, name, stage   string
	created, activeAt time.Time
	valueUSD          float64
	fields            []string
	person, company   string
}

type demoLead struct {
	id, name, email, warmth string
	score                   float64
	typ, touch, source      string
	landing                 string
	at                      time.Time
	booking, paid           bool
	post                    string
}

func demoRefuseReal(ctx context.Context, d *platform.Deps) error {
	if _, ok := platform.ScopeFrom(ctx); !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "This is written only into the demo workspace.")
	}
	return nil
}

var demoBudgets = []string{"$2k to $5k a month", "$5k to $10k a month", "Under $2k a month"}
var demoPains = []string{"Missed calls after hours", "Quotes that go cold", "No time to post content", "Leads sit in the inbox"}
var demoTimelines = []string{"This month", "Next quarter", "Within six weeks"}
var demoProjects = []string{"Lead follow-up and a booking page", "A month of short videos", "Missed-call text and review requests"}

func demoFieldValue(f string, i int) string {
	switch f {
	case "budget_range":
		return demoBudgets[i%len(demoBudgets)]
	case "pain_points":
		return demoPains[i%len(demoPains)]
	case "timeline":
		return demoTimelines[i%len(demoTimelines)]
	default:
		return demoProjects[i%len(demoProjects)]
	}
}

func demoPlatform(p string) (typ, source string) {
	switch p {
	case "youtube":
		return "youtube", "YouTube"
	case "tiktok":
		return "tiktok", "TikTok"
	default:
		return "instagram", "Instagram"
	}
}

// bookFor cuts w into the sources' records.
func demoBookOf(w *dworld.World) *demoBook {
	b := &demoBook{w: w, people: map[string][3]string{}, company: map[string]string{}, clientOf: map[string]dworld.Client{}}
	for _, c := range w.Clients {
		b.clientOf[c.Key] = c
		b.company["co_"+c.Key] = c.Name
	}
	contacts := map[string][]dworld.Contact{}
	for _, c := range w.Contacts {
		contacts[c.Client] = append(contacts[c.Client], c)
	}
	// Won deals. Each deal has its own buyer (a journey is matched to its
	// Trakyo lead by email): the client's contacts in turn, then its
	// accounts inbox for a later expansion.
	used := map[string]int{}
	taken := map[string]bool{} // won buyers' names and emails: no pipeline lead may share one
	for i, d := range w.Deals {
		n := used[d.Client]
		used[d.Client]++
		var ct dworld.Contact
		if cs := contacts[d.Client]; n < len(cs) {
			ct = cs[n]
		} else {
			c := b.clientOf[d.Client]
			ct = dworld.Contact{Key: fmt.Sprintf("%s-acct-%d", d.Client, n), Client: d.Client, First: "Accounts", Last: "at " + c.Name, Title: "Accounts", Email: "accounts@" + c.Domain}
		}
		pid := "pp_" + ct.Key
		taken[norm(ct.First+" "+ct.Last)], taken[norm(ct.Email)] = true, true
		b.people[pid] = [3]string{ct.First + " " + ct.Last, ct.Email, ct.Title}
		b.deals = append(b.deals, demoDeal{id: fmt.Sprintf("dl_won_%02d", i+1), name: d.Title, stage: "Closed Won",
			created: d.Won.AddDate(0, 0, -21), activeAt: d.Won, valueUSD: float64(d.ValueCents) / 100,
			fields: []string{"budget_range", "pain_points", "timeline", "project_description"}, person: pid, company: "co_" + d.Client})
		if d.Channel == "crm" || d.Won.After(w.AsOf) {
			continue
		}
		l := demoLead{id: fmt.Sprintf("ld_won_%02d", i+1), name: ct.First + " " + ct.Last, email: ct.Email, warmth: "hot", score: 90,
			landing: "https://pinecrest.studio/book", at: d.Won.AddDate(0, 0, -25), booking: true, paid: true}
		if d.Channel == "ads" {
			l.typ, l.touch, l.source = "meta_ad", "Paid social: free booking audit", "Paid social"
		} else {
			p, ok := w.PostByKey(d.Video)
			if !ok && len(w.Posts) > 0 {
				p = w.Posts[i%len(w.Posts)]
			}
			l.typ, l.source = demoPlatform(p.Platform)
			l.touch, l.post = p.Title, p.Key
		}
		b.leads = append(b.leads, l)
	}
	// The open pipeline and the lost deals: the newest leads.
	leads := append([]dworld.Lead(nil), w.Leads...)
	sort.Slice(leads, func(i, j int) bool { return leads[i].At.After(leads[j].At) })
	open, lost := 0, 0
	for i, l := range leads {
		var stage string
		switch l.Stage {
		case "new":
			stage = "New Lead"
		case "engaged":
			stage = []string{"Contacted", "Nurture"}[i%2]
		case "booked":
			stage = []string{"Discovery", "Technical Scoping", "Generating Proposal", "Proposal Sent"}[i%4]
		case "lost":
			if lost >= 15 {
				continue
			}
			stage = "Closed Lost"
			lost++
		default:
			continue // won leads are the won deals above
		}
		if stage != "Closed Lost" {
			if open >= 60 {
				continue
			}
			open++
		}
		if taken[norm(l.Name)] || taken[norm(l.Email)] {
			continue
		}
		pid := "pp_" + l.Key
		b.people[pid] = [3]string{l.Name, l.Email, "Owner"}
		active := l.At.AddDate(0, 0, i%6)
		if active.After(w.AsOf) {
			active = w.AsOf
		}
		var val float64
		if stage != "New Lead" && stage != "Contacted" {
			val = float64(18+i%30) * 100
		}
		nf := (i % 4) + 1
		if stage == "New Lead" {
			nf = 0
		}
		fields := []string{"budget_range", "pain_points", "timeline", "project_description"}[:nf]
		b.deals = append(b.deals, demoDeal{id: "dl_" + l.Key, name: l.Name + ": " + []string{"Lead follow-up build", "Content retainer", "Booking funnel"}[i%3],
			stage: stage, created: l.At, activeAt: active, valueUSD: val, fields: fields, person: pid})
		if l.Channel == "crm" {
			continue
		}
		dl := demoLead{id: "ld_" + l.Key, name: l.Name, email: l.Email, at: l.At, landing: "https://pinecrest.studio/audit",
			warmth: map[string]string{"booked": "hot", "engaged": "warm"}[l.Stage], booking: l.Stage == "booked"}
		if dl.warmth == "" {
			dl.warmth = "cold"
		}
		dl.score = map[string]float64{"hot": 84, "warm": 57, "cold": 24}[dl.warmth] + float64(i%9)
		if l.Channel == "ads" {
			dl.typ, dl.touch, dl.source = "meta_ad", "Paid social: free booking audit", "Paid social"
		} else if p, ok := w.PostByKey(l.Video); ok {
			dl.typ, dl.source = demoPlatform(p.Platform)
			dl.touch, dl.post = p.Title, p.Key
		} else {
			dl.typ, dl.touch, dl.source = "instagram", "Instagram profile", "Instagram"
		}
		b.leads = append(b.leads, dl)
	}
	return b
}

// DemoSeedFakes points the demo source fakes at w for ctx's demo workspace
// (in memory; safe to rerun at every boot).
func DemoSeedFakes(ctx context.Context, d *platform.Deps, w *dworld.World) error {
	if err := demoRefuseReal(ctx, d); err != nil {
		return err
	}
	s := From(d)
	if s == nil {
		return nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	demoMu.Lock()
	demoWorlds[sc.WorkspaceID] = demoBookOf(w)
	demoMu.Unlock()
	s.installDemoHandlers()
	s.cache.bust(ctx, sc.WorkspaceID.String())
	return nil
}

var demoHandlersOnce sync.Map // *Service -> struct{}

func (s *Service) installDemoHandlers() {
	if _, done := demoHandlersOnce.LoadOrStore(s, struct{}{}); done {
		return
	}
	for slug, f := range s.demoFakes {
		f.handler = demoHandler(slug, s.now)
	}
}

// DemoDrop forgets ws's world in the source fakes (teardown).
func DemoDrop(ws uuid.UUID) {
	demoMu.Lock()
	delete(demoWorlds, ws)
	demoMu.Unlock()
}

// demoBookFor is the world of the request's workspace.
func demoBookFor(r *http.Request) *demoBook {
	sc, ok := platform.ScopeFrom(r.Context())
	if !ok {
		return nil
	}
	demoMu.RLock()
	b := demoWorlds[sc.WorkspaceID]
	demoMu.RUnlock()
	if b == nil && DemoWorldFor != nil {
		if w, err := DemoWorldFor(r.Context(), sc.WorkspaceID); err == nil && w != nil {
			b = demoBookOf(w)
			demoMu.Lock()
			demoWorlds[sc.WorkspaceID] = b
			demoMu.Unlock()
		}
	}
	return b
}

func demoRFC(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func demoHandler(slug string, clock func() time.Time) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := func(v any) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(v)
		}
		b := demoBookFor(r)
		// The demo source client's base is http://127.0.0.1/funnel (service.go).
		p := strings.TrimPrefix(r.URL.Path, "/funnel")
		switch slug {
		case SourceAttio:
			switch {
			case p == "/v2/objects/deals/attributes/stage/statuses":
				var data []any
				for _, st := range sampleStatuses {
					data = append(data, map[string]any{"id": map[string]any{"status_id": "st_" + strings.ReplaceAll(strings.ToLower(st), " ", "_")}, "title": st, "is_archived": false})
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/deals/records/query":
				var q struct{ Limit, Offset int }
				_ = json.NewDecoder(r.Body).Decode(&q)
				data := []any{}
				if b != nil {
					for i, dl := range b.deals {
						if i >= q.Offset && len(data) < max(q.Limit, 1) {
							data = append(data, b.attioDeal(i, dl))
						}
					}
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/people/records/query":
				data := []any{}
				for _, id := range inFilter(r) {
					if b == nil {
						break
					}
					if pp, ok := b.people[id]; ok {
						data = append(data, map[string]any{"id": map[string]any{"record_id": id}, "values": map[string]any{
							"name": []any{map[string]any{"full_name": pp[0]}}, "email_addresses": []any{map[string]any{"email_address": pp[1]}},
							"job_title": []any{map[string]any{"value": pp[2]}}, "phone_numbers": []any{}, "linkedin": []any{}}})
					}
				}
				write(map[string]any{"data": data})
			case p == "/v2/objects/companies/records/query":
				data := []any{}
				for _, id := range inFilter(r) {
					if b == nil {
						break
					}
					if n, ok := b.company[id]; ok {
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
				write(map[string]any{"pipelines": []any{map[string]any{"id": "pl1", "name": "Pipeline", "stages": []any{}}}})
			case "/opportunities/search":
				write(map[string]any{"opportunities": []any{}, "meta": map[string]any{"total": 0}})
			default:
				http.NotFound(w, r)
			}
		case SourceTrakyo:
			p = strings.TrimPrefix(p, "/v1")
			period := r.URL.Query().Get("period")
			if _, ok := periodScale[period]; !ok {
				period = "30d"
			}
			now := clock().UTC()
			if b == nil {
				write(map[string]any{"data": []any{}})
				return
			}
			switch {
			case p == "/funnel":
				write(b.trakyoFunnel(now, period))
			case p == "/metrics":
				write(b.trakyoMetrics(now, period))
			case p == "/metrics/timeseries":
				write(b.trakyoSeries(now, period, r.URL.Query().Get("metric")))
			case p == "/content":
				write(b.trakyoContent(now, period))
			case p == "/sources":
				write(b.trakyoSources(now, period))
			case p == "/leads":
				write(b.trakyoLeads())
			case strings.HasPrefix(p, "/leads/") && strings.HasSuffix(p, "/events"):
				id := strings.TrimSuffix(strings.TrimPrefix(p, "/leads/"), "/events")
				if v, ok := b.trakyoEvents(id); ok {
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

func (b *demoBook) attioDeal(i int, d demoDeal) map[string]any {
	vals := map[string]any{
		"name":  []any{map[string]any{"value": d.name}},
		"stage": []any{map[string]any{"status": map[string]any{"title": d.stage}, "active_from": demoRFC(d.activeAt)}},
	}
	if d.valueUSD > 0 {
		vals["value"] = []any{map[string]any{"currency_value": d.valueUSD, "currency_code": "USD"}}
	}
	for _, f := range d.fields {
		vals[f] = []any{map[string]any{"value": demoFieldValue(f, i)}}
	}
	if d.person != "" {
		vals["associated_people"] = []any{map[string]any{"target_object": "people", "target_record_id": d.person}}
	}
	if d.company != "" {
		vals["associated_company"] = []any{map[string]any{"target_object": "companies", "target_record_id": d.company}}
	}
	return map[string]any{
		"id":         map[string]any{"workspace_id": "pinecrest", "object_id": "deals", "record_id": d.id},
		"created_at": demoRFC(d.created),
		"web_url":    "https://app.attio.com/pinecrest/deals/" + d.id,
		"values":     vals,
	}
}

// ---- Trakyo: the world's posts as content items ----

type demoPostWindow struct {
	clicks, visits, forms, bookings, revenue float64
}

func demoPeriodDays(period string) int {
	switch period {
	case "7d":
		return 7
	case "90d":
		return 90
	}
	return 30
}

// share is the part of a post's lifetime counts that falls in [from, to):
// most of a short video's traffic comes in its first two weeks.
func demoShare(posted, from, to time.Time) float64 {
	f := func(t time.Time) float64 {
		d := t.Sub(posted).Hours() / 24
		if d <= 0 {
			return 0
		}
		return 1 - math.Exp(-d/9)
	}
	return math.Max(0, f(to)-f(from))
}

func (b *demoBook) windowOf(p dworld.Post, now time.Time, period string) demoPostWindow {
	from := now.AddDate(0, 0, -demoPeriodDays(period))
	k := demoShare(p.At, from, now)
	return demoPostWindow{clicks: math.Round(float64(p.Clicks) * k), visits: math.Round(float64(p.Visits) * k),
		forms: math.Round(float64(p.Forms) * k), bookings: math.Round(float64(p.Bookings) * k), revenue: math.Round(float64(p.RevenueCents) / 100 * k)}
}

func (b *demoBook) trakyoContent(now time.Time, period string) map[string]any {
	rows := []any{}
	for _, p := range b.w.Posts {
		pw := b.windowOf(p, now, period)
		if pw.clicks == 0 && pw.visits == 0 {
			continue
		}
		typ, src := demoPlatform(p.Platform)
		rev := strconv.FormatFloat(pw.revenue, 'f', 2, 64)
		rows = append(rows, map[string]any{
			"id": "ci_" + p.Link, "type": typ, "name": p.Title, "source": src, "published_at": demoRFC(p.At),
			"clicks": pw.clicks, "visits": pw.visits, "form_submissions": pw.forms, "bookings": pw.bookings,
			"rates":   map[string]any{"optin": rateJSON(pw.forms, pw.visits), "booking": rateJSON(pw.bookings, pw.forms), "click_to_cash": rateJSON(pw.revenue, pw.clicks)},
			"revenue": map[string]any{"first_touch": rev, "last_touch": rev},
		})
	}
	return map[string]any{"data": rows, "has_more": false}
}

func (b *demoBook) totals(now time.Time, period string) (c, v, f, bk, rev float64) {
	for _, p := range b.w.Posts {
		pw := b.windowOf(p, now, period)
		c, v, f, bk, rev = c+pw.clicks, v+pw.visits, f+pw.forms, bk+pw.bookings, rev+pw.revenue
	}
	return
}

func (b *demoBook) trakyoFunnel(now time.Time, period string) map[string]any {
	c, v, f, bk, rev := b.totals(now, period)
	closes := math.Round(bk * 0.34)
	ctc := map[string]any{"value": nil, "low_sample": true}
	if c > 0 {
		ctc = map[string]any{"value": math.Round(rev/c*100) / 100, "low_sample": false}
	}
	ttc := map[string]any{"value": 18.6, "low_sample": false}
	if closes < 5 {
		ttc = map[string]any{"value": nil, "low_sample": true}
	}
	return map[string]any{
		"period": period, "currency": "USD",
		"counts":  map[string]any{"clicks": c, "visits": v, "form_submissions": f, "bookings": bk, "closes": closes},
		"revenue": strconv.FormatFloat(rev, 'f', 2, 64),
		"stages": map[string]any{"click_to_optin": rateJSON(f, c), "optin_to_booking": rateJSON(bk, f),
			"booking_to_close": rateJSON(closes, bk), "click_to_close": rateJSON(closes, c)},
		"click_to_cash": ctc,
		"timing":        map[string]any{"time_to_book_days": map[string]any{"value": 5.4, "low_sample": false}, "time_to_close_days": ttc},
	}
}

func (b *demoBook) trakyoMetrics(now time.Time, period string) map[string]any {
	n := demoPeriodDays(period)
	c1, v1, f1, b1, r1 := b.totals(now, period)
	c0, v0, f0, b0, r0 := b.totals(now.AddDate(0, 0, -n), period)
	pct := func(a, z float64) map[string]any {
		if z == 0 {
			return map[string]any{"pct": nil}
		}
		return map[string]any{"pct": math.Round((a-z)/z*1000) / 10}
	}
	d := map[string]any{"clicks": pct(c1, c0), "visits": pct(v1, v0), "form_submissions": pct(f1, f0), "bookings": pct(b1, b0), "revenue": pct(r1, r0)}
	return map[string]any{"period": period, "comparison": map[string]any{"previous_period": true, "deltas": d}}
}

func (b *demoBook) trakyoSeries(now time.Time, period, metric string) map[string]any {
	n, step := 7, 1
	switch period {
	case "30d":
		n = 30
	case "90d":
		n, step = 13, 7
	}
	pts := []any{}
	for i := 0; i < n; i++ {
		end := now.AddDate(0, 0, -(n-1-i)*step)
		start := end.AddDate(0, 0, -step)
		var v float64
		for _, p := range b.w.Posts {
			k := demoShare(p.At, start, end)
			switch metric {
			case "visits":
				v += float64(p.Visits) * k
			case "forms":
				v += float64(p.Forms) * k
			case "bookings":
				v += float64(p.Bookings) * k
			case "revenue":
				v += float64(p.RevenueCents) / 100 * k
			default:
				v += float64(p.Clicks) * k
			}
		}
		pts = append(pts, map[string]any{"date": end.Format("2006-01-02"), "value": math.Round(v)})
	}
	return map[string]any{"metric": metric, "interval": seriesInterval[period], "points": pts}
}

func (b *demoBook) trakyoSources(now time.Time, period string) map[string]any {
	type agg struct{ c, v, f, bk, rev, n float64 }
	by := map[string]*agg{}
	order := []string{"instagram", "tiktok", "youtube"}
	for _, p := range b.w.Posts {
		pw := b.windowOf(p, now, period)
		typ, _ := demoPlatform(p.Platform)
		a := by[typ]
		if a == nil {
			a = &agg{}
			by[typ] = a
		}
		a.c, a.v, a.f, a.bk, a.rev = a.c+pw.clicks, a.v+pw.visits, a.f+pw.forms, a.bk+pw.bookings, a.rev+pw.revenue
		if pw.clicks > 0 {
			a.n++
		}
	}
	rows := []any{}
	for _, typ := range order {
		a := by[typ]
		if a == nil {
			continue
		}
		_, name := demoPlatform(typ)
		rev := strconv.FormatFloat(a.rev, 'f', 2, 64)
		rows = append(rows, map[string]any{
			"id": "src_" + typ, "type": typ, "name": name, "content_count": a.n, "unique_leads": math.Round(a.f * 0.9),
			"clicks": a.c, "visits": a.v, "form_submissions": a.f, "bookings": a.bk,
			"rates":   map[string]any{"optin": rateJSON(a.f, a.v), "booking": rateJSON(a.bk, a.f), "click_to_cash": rateJSON(a.rev, a.c)},
			"revenue": map[string]any{"first_touch": rev, "last_touch": rev},
		})
	}
	return map[string]any{"data": rows}
}

func (b *demoBook) trakyoLeads() map[string]any {
	rows := []any{}
	for i, l := range b.leads {
		rows = append(rows, map[string]any{
			"id": l.id, "created_at": demoRFC(l.at),
			"identifiers": map[string]any{"emails": []any{l.email}, "names": []any{l.name}, "phones": []any{}},
			"warmth":      map[string]any{"level": l.warmth, "score": l.score},
			"has_booking": l.booking, "has_transaction": l.paid,
			"first_touch": map[string]any{"type": l.typ, "name": l.touch, "source_name": l.source, "occurred_at": demoRFC(l.at), "landing_url": l.landing},
			"last_touch":  map[string]any{"type": l.typ, "name": l.touch, "source_name": l.source, "occurred_at": demoRFC(l.at.AddDate(0, 0, 2))},
			"touchpoints": map[string]any{"content_count": 1 + i%3},
		})
	}
	return map[string]any{"data": rows, "next_cursor": nil}
}

func (b *demoBook) trakyoEvents(id string) (map[string]any, bool) {
	for _, l := range b.leads {
		if l.id != id {
			continue
		}
		ev := []any{
			map[string]any{"id": id + "_e1", "type": "click", "occurred_at": demoRFC(l.at), "content": map[string]any{"title": l.touch, "source": l.source, "url": l.landing}},
			map[string]any{"id": id + "_e2", "type": "visit", "occurred_at": demoRFC(l.at.Add(2 * time.Minute)), "content": map[string]any{"title": "Booking page", "url": l.landing}},
			map[string]any{"id": id + "_e3", "type": "form", "occurred_at": demoRFC(l.at.Add(6 * time.Minute)), "form_name": "Book a call",
				"data": map[string]any{"budget": demoBudgets[len(l.id)%len(demoBudgets)], "team_size": 4 + len(l.id)%9}},
		}
		if l.booking {
			ev = append(ev, map[string]any{"id": id + "_e4", "type": "booking", "occurred_at": demoRFC(l.at.AddDate(0, 0, 1)), "content": map[string]any{"title": "Discovery call"}})
		}
		if l.paid {
			ev = append(ev, map[string]any{"id": id + "_e5", "type": "payment", "occurred_at": demoRFC(l.at.AddDate(0, 0, 20)), "amount_usd": "1800.00"})
		}
		return map[string]any{"data": ev}, true
	}
	return nil, false
}

// ---- rows in the module's own tables ----

var demoMagnets = []struct {
	name, offer, path, dest, campaign, status string
	liveDays                                  int
}{
	{"Free booking audit", "A 30-minute look at how your booking page loses people", "/audit", "booking", "Paid social", "live", 120},
	{"Missed-call text kit", "The exact text we send when a call goes unanswered", "/missed-call-kit", "email", "Instagram", "live", 75},
	{"Follow-up script pack", "Five follow-up messages for quotes that went quiet", "/follow-up-pack", "email", "TikTok", "live", 40},
	{"Review request templates", "Three review requests that get answered", "/reviews", "email", "YouTube", "paused", 160},
	{"Content day checklist", "How we film a month of content in one morning", "/content-day", "email", "Instagram", "archived", 300},
	{"Growth report sample page", "", "", "email", "", "draft", -1},
}

// DemoSeed writes the demo workspace's lead magnets and 120 days of daily
// funnel snapshots, and points the source fakes at w.
func DemoSeed(ctx context.Context, d *platform.Deps, w *dworld.World) error {
	if err := demoRefuseReal(ctx, d); err != nil {
		return err
	}
	if err := DemoSeedFakes(ctx, d, w); err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	rows := demoDaily(w)
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, m := range demoMagnets {
			lm := LeadMagnet{Name: m.name, Offer: m.offer, Destination: m.dest, Status: m.status}
			if m.name == "Growth report sample page" {
				lm.Name, lm.Offer = "Growth report preview", "One page of a real monthly client report"
			}
			if m.path != "" {
				u := "https://pinecrest.studio" + m.path
				lm.LiveURL = &u
			}
			if m.campaign != "" {
				c := m.campaign
				lm.Campaign = &c
			}
			if m.liveDays >= 0 {
				t := w.AsOf.AddDate(0, 0, -m.liveDays).Add(10 * time.Hour)
				lm.WentLiveAt = &t
			}
			by := sc.UserID
			if by == "" {
				by = "demo.generate"
			}
			lm.CreatedBy = &by
			out, err := insertMagnet(ctx, tx, sc.WorkspaceID, lm)
			if err != nil {
				return fmt.Errorf("magnet %s: %w", lm.Name, err)
			}
			created := w.AsOf.AddDate(0, 0, -max(m.liveDays, 0)-6)
			if _, err := tx.Exec(ctx, `UPDATE fos_lead_magnets SET created_at = $2, updated_at = $3 WHERE id = $1`, out.ID, created, created.AddDate(0, 0, 6)); err != nil {
				return err
			}
		}
		return upsertDaily(ctx, tx, rows)
	})
}

// demoDaily is 120 days of stage counts by lane: the leads open at each day,
// by how far they had got, and each day's won deal value.
func demoDaily(w *dworld.World) []dailyRow {
	var rows []dailyRow
	stageIdx := map[string]int{"new": 0, "engaged": 1, "booked": 3, "won": 4, "lost": -1}
	for dd := 120; dd >= 0; dd-- {
		day := w.AsOf.AddDate(0, 0, -dd)
		counts := map[string]map[Stage]int{LaneOrganic: {}, LaneAds: {}, LaneCRM: {}}
		for _, l := range w.Leads {
			if l.At.After(day.Add(24*time.Hour)) || day.Sub(l.At) > 60*24*time.Hour {
				continue
			}
			idx := stageIdx[l.Stage]
			if idx < 0 {
				continue
			}
			// Where it had got by that day: a step every eight days.
			reached := min(idx, int(day.Sub(l.At).Hours()/24/8))
			lane := map[string]string{"organic": LaneOrganic, "ads": LaneAds}[l.Channel]
			if lane == "" {
				lane = LaneCRM
			}
			counts[lane][Stages[reached]]++
		}
		var won int64
		for _, dl := range w.Deals {
			if dl.Won.Format("2006-01-02") == day.Format("2006-01-02") {
				won += dl.ValueCents
			}
		}
		for _, lane := range []string{LaneOrganic, LaneAds, LaneCRM} {
			for _, st := range Stages {
				r := dailyRow{Day: day.Format("2006-01-02"), Source: SourceAttio, Stage: st, Lane: lane, Count: counts[lane][st]}
				if st == StageConverted && lane == LaneCRM && won > 0 {
					v := won
					r.ValueCents = &v
				}
				rows = append(rows, r)
			}
		}
	}
	return rows
}
