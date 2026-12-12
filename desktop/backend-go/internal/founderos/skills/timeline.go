package skills

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W07 (spec/v2/workstreams/W07-skills.md): the "Watch it grow" timeline
// (W07-12) and each member's own tree view prefs (W07-14).

// parseTimeParam reads an optional ISO date-time query value; empty is nil.
func parseTimeParam(name, v string) (*time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		return nil, platform.BadRequest("invalid_"+name, name+" isn't an ISO date and time (for example 2026-11-24T08:00:00Z).")
	}
	t = t.UTC()
	return &t, nil
}

// Timeline is GET /skills/timeline: every skill in the workspace, archived
// ones included, with when it appeared (coalesce(origin_created_at,
// created_at)) and when it was archived, ordered by appeared_at then slug,
// at most TimelineMax items. from and to bound appeared_at (inclusive).
func (s *Service) Timeline(ctx context.Context, from, to *time.Time) (Timeline, error) {
	if from != nil && to != nil && from.After(*to) {
		return Timeline{}, platform.BadRequest("invalid_range", "from is after to.")
	}
	var items []TimelineItem
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		items, err = timelineRows(ctx, tx, from, to, TimelineMax+1)
		return err
	}); err != nil {
		return Timeline{}, err
	}
	out := Timeline{Items: items, Now: s.now()}
	if len(out.Items) > TimelineMax {
		out.Items, out.Truncated = out.Items[:TimelineMax], true
	}
	if len(out.Items) > 0 {
		f := out.Items[0].AppearedAt
		out.FirstAt = &f
	}
	return out, nil
}

// viewPrefsUser is the session user the prefs belong to. Prefs are a
// person's; an agent or a machine has none.
func viewPrefsUser(ctx context.Context) (platform.Scope, error) {
	sc := scopeOf(ctx)
	if sc.Actor != platform.ActorUser || sc.UserID == "" {
		return sc, platform.Forbidden("user_required", "View preferences belong to a signed-in person.")
	}
	return sc, nil
}

// ViewPrefs is GET /skills/view-prefs: the caller's own row, or the
// defaults (auto, domain) when there is none.
func (s *Service) ViewPrefs(ctx context.Context) (ViewPrefs, error) {
	sc, err := viewPrefsUser(ctx)
	if err != nil {
		return ViewPrefs{}, err
	}
	out := ViewPrefs{Layout: defaultLayout, GroupBy: defaultGroupBy}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, found, err := getViewPrefs(ctx, tx, sc.UserID)
		if found {
			out = p
		}
		return err
	})
	return out, err
}

func validLayout(v string) bool {
	return v == LayoutAuto || v == LayoutRadial || v == LayoutColumns
}

func validGroupBy(v string) bool {
	return v == GroupByDomain || v == GroupByDept || v == GroupByAgent
}

// PutViewPrefs is PUT /skills/view-prefs: it upserts only the caller's own
// row (RLS refuses any other). An absent field keeps its stored value.
func (s *Service) PutViewPrefs(ctx context.Context, in ViewPrefsInput) (ViewPrefs, error) {
	sc, err := viewPrefsUser(ctx)
	if err != nil {
		return ViewPrefs{}, err
	}
	if in.Layout != nil && !validLayout(*in.Layout) {
		return ViewPrefs{}, platform.BadRequest("invalid_layout", "layout is auto, radial or columns.")
	}
	if in.GroupBy != nil && !validGroupBy(*in.GroupBy) {
		return ViewPrefs{}, platform.BadRequest("invalid_group_by", "group_by is domain, department or agent.")
	}
	var out ViewPrefs
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = putViewPrefs(ctx, tx, sc.WorkspaceID, sc.UserID, in.Layout, in.GroupBy, s.now())
		return err
	})
	return out, err
}
