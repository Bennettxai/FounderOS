package funnel

import (
	"context"
	"math"
	"sort"
	"time"
)

// W11-27: the methods W04's Home adapter (home_source_w04.go) calls. Each
// number is null when its source isn't live, never 0; a live source with
// nothing in range is a real 0.

// RevenueSplit is converted value in a range by how each deal entered, in
// USD cents (other currencies are never converted, so they add nothing),
// plus the revenue Trakyo attributes to bookings over its window.
type RevenueSplit struct {
	Organic    *int64 `json:"organic"`
	Ads        *int64 `json:"ads"`
	CRMInbound *int64 `json:"crm_inbound"`
	// TrakyoBookings is Trakyo's attributed revenue over TrakyoWindow (its
	// 7, 30 or 90 day window that covers the range), null without Trakyo.
	TrakyoBookings *int64  `json:"trakyo_bookings"`
	TrakyoWindow   *string `json:"trakyo_window"`
	Currency       string  `json:"currency"`
}

// RevenueSplitOf sums converted USD value by lane for journeys that
// converted in [from, to) (pure).
func RevenueSplitOf(js []Journey, from, to time.Time) (organic, ads, crm int64) {
	w := window{from: dayOf(from), to: dayOf(to)}
	for _, j := range js {
		if j.State != StateConverted || j.Value == nil || j.Value.Currency != "USD" || !w.has(convertedOn(j)) {
			continue
		}
		cents := int64(math.Round(j.Value.Amount * 100))
		switch j.Lane {
		case LaneOrganic:
			organic += cents
		case LaneAds:
			ads += cents
		default:
			crm += cents
		}
	}
	return organic, ads, crm
}

func dayOf(t time.Time) time.Time {
	t = t.UTC()
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// trakyoWindowFor is the shortest Trakyo window that reaches back to from.
func trakyoWindowFor(from, now time.Time) string {
	days := now.Sub(from).Hours() / 24
	switch {
	case days <= 7:
		return "7d"
	case days <= 30:
		return "30d"
	}
	return "90d"
}

// RevenueSplit is the Home revenue split for [from, to).
func (s *Service) RevenueSplit(ctx context.Context, from, to time.Time) (RevenueSplit, error) {
	out := RevenueSplit{Currency: "USD"}
	w, err := s.world(ctx, false)
	switch {
	case err == nil:
		o, a, c := RevenueSplitOf(w.journeys, from, to)
		out.Organic, out.Ads, out.CRMInbound = &o, &a, &c
	case !isNotConfigured(err):
		return out, err
	}
	win := trakyoWindowFor(from, s.now())
	at, err := s.Attribution(ctx, win, "first", false)
	if err != nil {
		return out, err
	}
	if at.Meta.State != CardNotConfigured {
		var rev float64
		for _, st := range at.Steps {
			if st.Metric == "revenue" {
				rev = st.Value
			}
		}
		v := int64(math.Round(rev * 100))
		out.TrakyoBookings, out.TrakyoWindow = &v, &win
	}
	return out, nil
}

// InboundPoint is one bucket's new first touches by channel.
type InboundPoint struct {
	At     string         `json:"at"`
	Counts map[string]int `json:"counts"`
}

// Inbound is new first touches by channel per bucket. Points is null when no
// CRM is live. The CRMs date touches by day, so an hourly ask is answered at
// day resolution and says so.
type Inbound struct {
	Bucket     string         `json:"bucket"`
	Resolution string         `json:"resolution"`
	Points     []InboundPoint `json:"points"`
}

// InboundOf buckets journeys' first touches in [from, to) by channel (pure).
// Every bucket in the range is present, so a quiet day is a real 0.
func InboundOf(js []Journey, from, to time.Time) []InboundPoint {
	start, end := dayOf(from), dayOf(to)
	idx := map[string]int{}
	pts := []InboundPoint{}
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		k := d.Format("2006-01-02")
		idx[k] = len(pts)
		pts = append(pts, InboundPoint{At: k, Counts: map[string]int{}})
	}
	for _, j := range js {
		day := j.CreatedAt
		if len(j.Touches) > 0 {
			day = j.Touches[0].At
		}
		if i, ok := idx[parseDay(day).Format("2006-01-02")]; ok {
			pts[i].Counts[j.FirstChannel]++
		}
	}
	sort.SliceStable(pts, func(a, b int) bool { return pts[a].At < pts[b].At })
	return pts
}

// InboundByChannel is the Home inbound chart for [from, to) by hour or day.
func (s *Service) InboundByChannel(ctx context.Context, from, to time.Time, bucket string) (Inbound, error) {
	if bucket != "hour" {
		bucket = "day"
	}
	out := Inbound{Bucket: bucket, Resolution: "day"}
	w, err := s.world(ctx, false)
	if err != nil {
		if isNotConfigured(err) {
			return out, nil
		}
		return out, err
	}
	out.Points = InboundOf(w.journeys, from, to)
	return out, nil
}
