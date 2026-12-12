package usage

import (
	"context"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Alert delivery (§6.3) goes through FounderOS's one notifier,
// internal/founderos/notify (W14-22): it writes the upstream notification
// row (the bell lists it) on upstream's login, then routes it through
// upstream's notification_dispatcher by each person's preferences (quiet
// hours, email when RESEND_API_KEY is set, and Web Push when VAPID keys are
// set). Until the notifier is attached (it is built after usage in
// founderos.Build) the row alone is written.

type dispatchNotifier struct {
	table tableNotifier
}

// Notify hands the alert to the notifier, or writes the rows when there is none.
func (n *dispatchNotifier) Notify(ctx context.Context, ws uuid.UUID, userIDs []string, typ, title, body, link string) ([]string, error) {
	if s := notify.From(n.table.d); s != nil {
		return s.Notify(ctx, ws, userIDs, typ, title, body, link)
	}
	return n.table.Notify(ctx, ws, userIDs, typ, title, body, link)
}

// computeNotify is M06's notice delivery (hard stops, TTL warnings): the
// machine's person or maker, plus owners and admins when asked.
func computeNotify(d *platform.Deps) compute.Notify {
	return func(ctx context.Context, typ, title, body, link string, users []string, admins bool) error {
		s := From(d)
		if s == nil {
			return nil
		}
		sc, _ := platform.ScopeFrom(ctx)
		to := append([]string(nil), users...)
		if admins {
			more, err := s.recipients(ctx, "", "")
			if err != nil {
				return err
			}
			to = append(to, more...)
		}
		seen := map[string]bool{}
		uniq := to[:0]
		for _, u := range to {
			if u != "" && !seen[u] {
				seen[u] = true
				uniq = append(uniq, u)
			}
		}
		if len(uniq) == 0 {
			return nil
		}
		s.mu.Lock()
		n := s.notifier
		s.mu.Unlock()
		_, err := n.Notify(ctx, sc.WorkspaceID, uniq, typ, title, body, link)
		return err
	}
}
