package home

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// GetPrefs is GET /home/prefs: the caller's own row (defaults when none).
func (s *Service) GetPrefs(ctx context.Context) (Prefs, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || sc.UserID == "" {
		return Prefs{HiddenCards: []string{}}, platform.ErrNoScope
	}
	var p Prefs
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = loadPrefs(ctx, tx, sc.UserID)
		return err
	})
	if err != nil {
		return Prefs{HiddenCards: []string{}}, err
	}
	return p, nil
}

// PutPrefs is PUT /home/prefs. Only Team map, Latest outputs and Quick
// actions can be hidden (§3.4); tour_done stamps tour_done_at once.
func (s *Service) PutPrefs(ctx context.Context, in PrefsInput) (Prefs, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || sc.UserID == "" {
		return Prefs{}, platform.ErrNoScope
	}
	var out Prefs
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := loadPrefs(ctx, tx, sc.UserID)
		if err != nil {
			return err
		}
		hidden := cur.HiddenCards
		if in.HiddenCards != nil {
			seen := map[string]bool{}
			hidden = []string{}
			for _, c := range *in.HiddenCards {
				if !Hideable[c] {
					return platform.BadRequest("card_not_hideable", fmt.Sprintf("The %q card can't be hidden. Only team, outputs and quick_actions can.", c))
				}
				if !seen[c] {
					seen[c] = true
					hidden = append(hidden, c)
				}
			}
			sort.Strings(hidden)
		}
		tour, setTour := cur.TourDoneAt, false
		if in.TourDone != nil {
			setTour = true
			if *in.TourDone {
				if tour == nil {
					t := s.d.Now().UTC().Truncate(time.Microsecond)
					tour = &t
				}
			} else {
				tour = nil
			}
		}
		out, err = savePrefs(ctx, tx, sc.WorkspaceID, sc.UserID, hidden, tour, setTour)
		return err
	})
	return out, err
}
