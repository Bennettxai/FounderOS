package brain

import (
	"context"
	"errors"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04's Home adapter (spec/v2/workstreams/W04-home-usage.md §6): the brain's
// freshness and page count, from the same read every brain view shares
// (W06-16). Fresh is a page changed in the last 30 days, aging 31 to 89 days,
// stale 90 or more (GladOS's bands). The bands are counted only from a whole
// live read; a snapshot holds 120 pages, so its bands stay nil. W04 owns this
// file; nothing else in the package changes for it.

// HomeSetupSlug is the connection Home's brain card sets up.
const HomeSetupSlug = "optimalengine"

type homeBrain struct{ d *platform.Deps }

// HomeBrain is the brain's contract.Brain for Home.
func HomeBrain(d *platform.Deps) contract.Brain { return homeBrain{d: d} }

func (h homeBrain) Freshness(ctx context.Context) (contract.Freshness, error) {
	out := contract.Freshness{SetupSlug: HomeSetupSlug}
	s := From(h.d)
	if s == nil || !s.oeConfigured(ctx) {
		return out, nil
	}
	r, err := s.read(ctx)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "not_configured" {
			return out, nil
		}
		return out, err
	}
	if r.state.State == StateNone {
		return out, nil
	}
	out.Configured = true
	if r.corpus != nil {
		n := r.corpus.total
		if n < len(r.corpus.pages) {
			n = len(r.corpus.pages)
		}
		out.Pages = &n
		if r.corpus.complete {
			out.Fresh, out.Aging, out.Stale = FreshnessBands(r.corpus.pages, s.d.Now())
		}
	} else if r.stats.Contexts != nil {
		n := int(*r.stats.Contexts)
		out.Pages = &n
	}
	return out, nil
}

// FreshnessBands counts pages by when they last changed. A page with no
// modified time is left out of all three, so the bands add up to the pages
// whose age is known.
func FreshnessBands(pages []cpage, now time.Time) (fresh, aging, stale *int) {
	f, a, st := 0, 0, 0
	for _, p := range pages {
		if p.mod.IsZero() {
			continue
		}
		days := now.Sub(p.mod).Hours() / 24
		switch {
		case days <= 30:
			f++
		case days < 90:
			a++
		default:
			st++
		}
	}
	return &f, &a, &st
}
