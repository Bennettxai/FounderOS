package funnel

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SetupTrakyo is the Attribution tab's Set up link.
var SetupTrakyo = connections.SetupHref(SourceTrakyo)

func notConfiguredTrakyo(st SourceStatus) error {
	return (&platform.Error{Status: 503, Code: "not_configured", Message: "Key Trakyo to see which content makes the money.",
		Setup: SetupTrakyo}).WithDetail(map[string]any{"sources": []SourceStatus{st}})
}

// trakyo resolves Trakyo (the sample world when sampling); 503 when it
// can't be read.
func (s *Service) trakyo(ctx context.Context, sample bool) (source, error) {
	src, err := s.resolve(ctx, SourceTrakyo)
	if err != nil {
		return src, err
	}
	if sample {
		return s.sampleSource(SourceTrakyo, src.status), nil
	}
	if src.c == nil {
		return src, notConfiguredTrakyo(src.status)
	}
	return src, nil
}

// Attribution is content to cash for one period and touch model (§3.5).
// A 403 names the missing scope; a 429 says when it retries.
func (s *Service) Attribution(ctx context.Context, period, touch string, sample bool) (Attribution, error) {
	if !slices.Contains(AttributionPeriods, period) {
		return Attribution{}, platform.BadRequest("invalid_period", "Attribution's period is 7d, 30d or 90d.")
	}
	if touch != "first" && touch != "last" {
		return Attribution{}, platform.BadRequest("invalid_touch", "touch is first or last.")
	}
	src, err := s.trakyo(ctx, sample)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "not_configured" {
			return NotConfiguredAttribution(period, touch, src.status), nil
		}
		return Attribution{}, err
	}
	var raw TrakyoRaw
	if src.sample {
		raw, err = pullTrakyo(ctx, src.c, period)
	} else {
		raw, err = cached(ctx, s.cache, cacheKey(ctx, SourceTrakyo, src.c.tag, "attribution:"+period), func(ctx context.Context) (TrakyoRaw, error) {
			return pullTrakyo(ctx, src.c, period)
		})
	}
	st := src.status
	if err != nil {
		if !sample {
			failed(&st, err)
			s.observe(ctx, []SourceStatus{st})
		}
		return Attribution{}, apiError(err).WithDetail(mergeDetail(apiError(err).Detail, map[string]any{"sources": []SourceStatus{st}}))
	}
	if !sample {
		s.observe(ctx, []SourceStatus{st})
	}
	a := BuildAttribution(raw, period, touch)
	a.Sample, a.Sources = sample, []SourceStatus{st}
	return a, nil
}

func mergeDetail(d any, extra map[string]any) map[string]any {
	out := map[string]any{}
	if m, ok := d.(map[string]any); ok {
		for k, v := range m {
			out[k] = v
		}
	}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

// LeadList is GET /funnel/attribution/leads.
type LeadList struct {
	Items      []LeadRow `json:"items"`
	NextCursor *string   `json:"next_cursor"`
	Sample     bool      `json:"sample"`
}

// AttributionLeads is Trakyo's leads by warmth (hot, warm, cold).
func (s *Service) AttributionLeads(ctx context.Context, limit int, cursor string, sample bool) (LeadList, error) {
	src, err := s.trakyo(ctx, sample)
	if err != nil {
		return LeadList{}, err
	}
	rows, err := s.leads(ctx, src)
	if err != nil {
		return LeadList{}, apiError(err)
	}
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	off := 0
	if cursor != "" {
		var c offsetCursor
		if err := platform.DecodeCursor(cursor, &c); err != nil {
			return LeadList{}, err
		}
		off = max(0, c.Offset)
	}
	out := LeadList{Items: []LeadRow{}, Sample: sample}
	if off < len(rows) {
		end := min(len(rows), off+limit)
		out.Items = rows[off:end]
		if end < len(rows) {
			n := platform.EncodeCursor(offsetCursor{Offset: end})
			out.NextCursor = &n
		}
	}
	return out, nil
}

// LeadEvents is one Trakyo lead's events, newest first. A lead Trakyo
// doesn't know (or Trakyo isn't set up) is 404.
func (s *Service) LeadEvents(ctx context.Context, id string, sample bool) ([]Event, error) {
	if id == "" || len(id) > 200 {
		return nil, platform.NotFound()
	}
	src, err := s.trakyo(ctx, sample)
	if err != nil {
		return nil, platform.NotFound()
	}
	var raw json.RawMessage
	if src.sample {
		raw, err = pullEvents(ctx, src.c, id)
	} else {
		raw, err = cached(ctx, s.cache, cacheKey(ctx, SourceTrakyo, src.c.tag, "events:"+id), func(ctx context.Context) (json.RawMessage, error) {
			return pullEvents(ctx, src.c, id)
		})
	}
	if err != nil {
		if pe, ok := err.(*providerError); ok && pe.status == 404 {
			return nil, platform.NotFound()
		}
		return nil, apiError(err)
	}
	return ParseEvents(raw), nil
}
