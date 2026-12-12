package contentlab

import (
	"context"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04's Home adapter (spec/v2/workstreams/W04-home-usage.md §6): the owned
// accounts' audience from W10's read (W10-29). Without the Lab service it is
// not configured; a follower count the fork hasn't read stays nil. W04 owns
// this file; nothing else in the package changes for it.

// HomeSetupSlug is the connection Home's audience card sets up.
const HomeSetupSlug = "contentlab"

type homeAudience struct{ d *platform.Deps }

// HomeAudience is M03's contract.Audience for Home.
func HomeAudience(d *platform.Deps) contract.Audience { return homeAudience{d: d} }

func (h homeAudience) Accounts(ctx context.Context) (contract.AudienceRead, error) {
	out := contract.AudienceRead{SetupSlug: HomeSetupSlug, Accounts: []contract.AudienceAccount{}}
	s := From(h.d)
	sc, ok := platform.ScopeFrom(ctx)
	if s == nil || !ok {
		return out, nil
	}
	a, err := s.Audience(ctx, sc.WorkspaceID)
	if IsNotConfigured(err) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.Configured = true
	for _, r := range a.Rows {
		out.Accounts = append(out.Accounts, contract.AudienceAccount{Platform: r.Platform, Handle: r.Handle, Followers: r.Followers, Series: r.Series, DeltaPct: r.DeltaPct})
	}
	return out, nil
}
