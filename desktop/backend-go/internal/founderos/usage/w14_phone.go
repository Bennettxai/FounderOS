package usage

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// TodaySpend is the workspace's spend since local midnight in the
// workspace's timezone: W14's phone glance ("usage today"). Cents is null
// when every event today is unpriced.
func (s *Service) TodaySpend(ctx context.Context) (Money, error) {
	var out Money
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		now := s.now()
		l := now.In(workspaceTZ(ctx, tx))
		from := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, l.Location())
		var err error
		out, err = spentIn(ctx, tx, "workspace", "", from, now)
		return err
	})
	return out, err
}
