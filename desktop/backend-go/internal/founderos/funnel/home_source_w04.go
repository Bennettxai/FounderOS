package funnel

import (
	"context"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04's Home adapter (spec/v2/workstreams/W04-home-usage.md §6): revenue and
// inbound from W11's service methods (W11-27). A source that isn't live
// stays nil, never 0. W04 owns this file; nothing else in the package
// changes for it.

type homeBusiness struct{ d *platform.Deps }

// HomeBusiness is M04's contract.Business for Home.
func HomeBusiness(d *platform.Deps) contract.Business { return homeBusiness{d: d} }

func (h homeBusiness) svc() *Service {
	if s := From(h.d); s != nil {
		return s
	}
	return nil
}

func (h homeBusiness) Revenue(ctx context.Context, from, to time.Time) (contract.Revenue, error) {
	out := contract.Revenue{SetupSlug: SourceAttio, Currency: "USD"}
	s := h.svc()
	if s == nil {
		return out, nil
	}
	rs, err := s.RevenueSplit(ctx, from, to)
	if err != nil {
		return out, err
	}
	out.Currency = rs.Currency
	out.BySource = []contract.SourceCents{
		{Source: "organic", Label: "Organic", Cents: rs.Organic},
		{Source: "ads", Label: "Ads", Cents: rs.Ads},
		{Source: "crm_inbound", Label: "CRM inbound", Cents: rs.CRMInbound},
	}
	out.TrakyoCents = rs.TrakyoBookings
	if rs.TrakyoWindow != nil {
		out.TrakyoWindow = *rs.TrakyoWindow
	}
	out.Configured = rs.Organic != nil || rs.TrakyoBookings != nil
	if rs.Organic == nil && rs.TrakyoBookings != nil {
		out.SetupSlug = SourceAttio
	}
	return out, nil
}

func (h homeBusiness) Inbound(ctx context.Context, from, to time.Time) (contract.Inbound, error) {
	out := contract.Inbound{SetupSlug: SourceAttio, Resolution: "day"}
	s := h.svc()
	if s == nil {
		return out, nil
	}
	in, err := s.InboundByChannel(ctx, from, to, "day")
	if err != nil {
		return out, err
	}
	out.Resolution = in.Resolution
	if in.Points == nil {
		return out, nil
	}
	out.Configured = true
	for _, p := range in.Points {
		out.Days = append(out.Days, contract.ChannelDay{Day: p.At, ByChannel: p.Counts})
	}
	return out, nil
}
