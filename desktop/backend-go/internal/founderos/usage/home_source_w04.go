package usage

import (
	"context"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04's Home adapter (spec/v2/workstreams/W04-home-usage.md §6): FounderOS's
// metered model tokens and cost this month (the same read as GET
// /usage/llm), and MIOSA credits used this period (GET /usage/credits).
// Credits are nil until MIOSA is set up. W04 owns this file; nothing else in
// the package changes for it.

type homeMonth struct{ d *platform.Deps }

// HomeUsageMonth is M11's contract.UsageMonth for Home.
func HomeUsageMonth(d *platform.Deps) contract.UsageMonth { return homeMonth{d: d} }

func (h homeMonth) LLMMonth(ctx context.Context) (contract.ModelsMonth, error) {
	var out contract.ModelsMonth
	s := From(h.d)
	p, err := s.ParsePeriod(ctx, "month", "")
	if err != nil {
		return out, err
	}
	l, err := s.LLM(ctx, p, "model")
	if err != nil {
		return out, err
	}
	var tokens int64
	known := false
	for _, r := range l.Rows {
		for _, v := range []*int64{r.TokensIn, r.TokensOut} {
			if v != nil {
				tokens += *v
				known = true
			}
		}
	}
	if known || len(l.Rows) == 0 {
		out.Tokens = &tokens
	}
	out.Cents = l.Total.Cents
	return out, nil
}

func (h homeMonth) ComputeMonth(ctx context.Context) (contract.ComputeMonth, error) {
	out := contract.ComputeMonth{SetupSlug: "miosa"}
	c, err := From(h.d).Credits(ctx)
	if err != nil {
		return out, err
	}
	if c.State == "not_set_up" {
		return out, nil
	}
	out.Configured = true
	if c.Period.ComputeCredits != nil {
		out.Credits = c.Period.ComputeCredits
	} else {
		out.Credits = c.Period.TotalCredits
	}
	return out, nil
}
