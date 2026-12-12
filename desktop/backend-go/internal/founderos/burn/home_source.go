package burn

import (
	"context"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type homeBurn struct{ d *platform.Deps }

// HomeBurn is burn's contract.Burn for Home's usage card: the same year as
// GET /usage/burn/year.
func HomeBurn(d *platform.Deps) contract.Burn { return homeBurn{d: d} }

func (h homeBurn) Year(ctx context.Context) (any, error) {
	s := From(h.d)
	if s == nil {
		s = Attach(h.d)
	}
	return s.Year(ctx, "")
}
