package agents

import (
	"context"
	"sort"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W04's Home adapter (spec/v2/workstreams/W04-home-usage.md §6): the live
// agents with their W05 avatars, and recent runs, from the roster's own
// service calls (GET /agents, /agents/stats, /agents/activity). A count the
// roster can't read stays nil. W04 owns this file; nothing else in the
// package changes for it.

type homeAgents struct{ d *platform.Deps }

// HomeAgents is M05's contract.AgentsLive for Home.
func HomeAgents(d *platform.Deps) contract.AgentsLive { return homeAgents{d: d} }

func homeAvatar(a AgentAvatar) contract.AgentAvatar {
	return contract.AgentAvatar{Character: a.Character, Palette: a.Palette, Accessory: a.Accessory, Chosen: a.Chosen, CatalogVersion: a.CatalogVersion}
}

func homeAgentHref(id uuid.UUID) string { return "/agents?agent=" + id.String() }

// live is an agent that can run right now: running or idle. Paused,
// archived, needs-setup and failing agents aren't live.
func live(status string) bool { return status == StatusRunning || status == StatusIdle }

func (h homeAgents) roster(ctx context.Context) ([]AgentSummary, error) {
	s := From(h.d)
	var all []AgentSummary
	p := platform.Page{Limit: 200}
	for i := 0; i < 10; i++ {
		items, next, err := s.ListAgents(ctx, AgentFilter{}, p)
		if err != nil {
			return nil, err
		}
		all = append(all, items...)
		if next == nil {
			break
		}
		p.Cursor = *next
	}
	return all, nil
}

func (h homeAgents) Live(ctx context.Context) (contract.Live, error) {
	var out contract.Live
	s := From(h.d)
	st, err := s.Stats(ctx)
	if err != nil {
		return out, err
	}
	out.Runs7d = st.Runs7d
	all, err := h.roster(ctx)
	if err != nil {
		return out, err
	}
	n, total := 0, 0
	rows := []contract.LiveAgent{}
	for _, a := range all {
		if a.Status == StatusArchived {
			continue
		}
		total++
		if !live(a.Status) {
			continue
		}
		n++
		rows = append(rows, contract.LiveAgent{ID: a.ID.String(), Name: a.Name, Avatar: homeAvatar(a.Avatar), State: a.Status, Href: homeAgentHref(a.ID)})
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].State == StatusRunning && rows[j].State != StatusRunning })
	out.Live, out.Total, out.Rows = &n, &total, rows
	return out, nil
}

func (h homeAgents) RecentRuns(ctx context.Context, n int) ([]contract.AgentRun, error) {
	s := From(h.d)
	all, err := h.roster(ctx)
	if err != nil {
		return nil, err
	}
	byID := map[uuid.UUID]AgentSummary{}
	for _, a := range all {
		byID[a.ID] = a
	}
	out := []contract.AgentRun{}
	p := platform.Page{Limit: 100}
	for i := 0; i < 5 && len(out) < n; i++ {
		items, next, err := s.Activity(ctx, nil, p)
		if err != nil {
			return nil, err
		}
		for _, it := range items {
			if it.Kind != "run" || it.OK == nil || it.AgentID == nil {
				continue
			}
			a, ok := byID[*it.AgentID]
			if !ok {
				continue
			}
			href := homeAgentHref(a.ID)
			if it.RunID != nil {
				href += "&run=" + it.RunID.String()
			}
			out = append(out, contract.AgentRun{AgentID: a.ID.String(), Name: a.Name, Avatar: homeAvatar(a.Avatar), Summary: it.Summary, OK: *it.OK, At: it.At, Href: href})
			if len(out) >= n {
				break
			}
		}
		if next == nil {
			break
		}
		p.Cursor = *next
	}
	return out, nil
}
