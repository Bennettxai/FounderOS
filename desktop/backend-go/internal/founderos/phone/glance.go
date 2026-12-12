// Package phone is W14's one lean read for the phone's Home at a glance:
// GET /api/v1/fos/phone/glance (spec/v2/workstreams/W14-mobile.md §4.3, §6).
//
// It reads the sources Home reads (home.Source, so a module switched off is
// off here too, and the same role rules hold), and never guesses: a number
// whose source isn't set up, or that the caller's role can't see, is null.
// Each card carries its own state, so the phone keeps its layout.
package phone

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/home"
	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// Card states (the contract's GlanceState).
const (
	StateOK       = "ok"
	StateNotSetUp = "not_set_up"
	StateError    = "error"
)

// Revenue is the revenue card.
type Revenue struct {
	State      string  `json:"state"`
	TodayCents *int64  `json:"today_cents"`
	MonthCents *int64  `json:"month_cents"`
	Currency   *string `json:"currency"`
}

// Usage is the usage card. Week is tokens per day, oldest first, today last.
type Usage struct {
	State          string   `json:"state"`
	TodayCostCents *int64   `json:"today_cost_cents"`
	TodayTokens    *int64   `json:"today_tokens"`
	Week           []*int64 `json:"week"`
}

// NeedsYou is the Needs you card.
type NeedsYou struct {
	Approvals  int  `json:"approvals"`
	Reviews    *int `json:"reviews"`
	FailedRuns *int `json:"failed_runs"`
}

// Compute is the Compute card.
type Compute struct {
	State            string `json:"state"`
	Running          int    `json:"running"`
	BurnCentsPerHour *int64 `json:"burn_cents_per_hour"`
	UnknownRateCount int    `json:"unknown_rate_count"`
}

// Glance is GET /phone/glance.
type Glance struct {
	AsOf     time.Time `json:"as_of"`
	Revenue  Revenue   `json:"revenue"`
	Usage    Usage     `json:"usage"`
	NeedsYou NeedsYou  `json:"needs_you"`
	Compute  Compute   `json:"compute"`
}

// Register mounts the glance on the session group.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	d.Routes.Route(r, platform.R{Method: http.MethodGet, Path: "/phone/glance", Perm: "phone.glance.read", Module: "phone",
		Min: platform.RoleMember, Class: platform.ClassRead}, func(c *gin.Context) {
		c.JSON(http.StatusOK, Build(c.Request.Context(), d))
	})
}

// may reports whether the caller may read a route (its role and its module).
func may(ctx context.Context, d *platform.Deps, method, path string) bool {
	ri, ok := d.Routes.Lookup(method, platform.PrefixSession+path)
	if !ok {
		return false
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !sc.Role.AtLeast(ri.MinRole) {
		return false
	}
	on, err := d.ModuleEnabled(ctx, ri.Module)
	return err == nil && on
}

// location is the workspace's timezone (Settings' profile), else UTC.
func location(ctx context.Context, d *platform.Deps) *time.Location {
	if p, ok := home.Source[contract.Profile](ctx, d, home.SrcProfile); ok {
		if b, err := p.Basics(ctx); err == nil && b.Timezone != "" {
			if loc, err := time.LoadLocation(b.Timezone); err == nil {
				return loc
			}
		}
	}
	return time.UTC
}

// Build assembles the glance for ctx's caller. It never fails: each card
// carries its own state.
func Build(ctx context.Context, d *platform.Deps) Glance {
	now := d.Now().UTC()
	loc := location(ctx, d)
	l := now.In(loc)
	midnight := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, loc)
	monthStart := time.Date(l.Year(), l.Month(), 1, 0, 0, 0, 0, loc)
	return Glance{
		AsOf:     now,
		Revenue:  revenue(ctx, d, midnight, monthStart, now),
		Usage:    usageCard(ctx, d),
		NeedsYou: needsYou(ctx, d, midnight),
		Compute:  computeCard(ctx, d),
	}
}

func sumCents(r contract.Revenue) *int64 {
	var sum int64
	known := false
	for _, s := range r.BySource {
		if s.Cents != nil {
			sum += *s.Cents
			known = true
		}
	}
	if !known {
		return nil
	}
	return &sum
}

// revenue follows Home's revenue card: Funnel's business source, managers
// and up. Below manager the numbers are null (state ok: the source is set
// up, the caller just can't see it), as Home leaves the card out for them.
func revenue(ctx context.Context, d *platform.Deps, midnight, monthStart, now time.Time) Revenue {
	out := Revenue{State: StateNotSetUp}
	b, ok := home.Source[contract.Business](ctx, d, home.SrcBusiness)
	if !ok {
		return out
	}
	sc, _ := platform.ScopeFrom(ctx)
	today, err := b.Revenue(ctx, midnight, now)
	if err != nil {
		return Revenue{State: StateError}
	}
	if !today.Configured {
		return out
	}
	if !sc.Role.AtLeast(platform.RoleManager) {
		return Revenue{State: StateOK}
	}
	month, err := b.Revenue(ctx, monthStart, now)
	if err != nil {
		return Revenue{State: StateError}
	}
	out = Revenue{State: StateOK, TodayCents: sumCents(today), MonthCents: sumCents(month)}
	if today.Currency != "" {
		c := today.Currency
		out.Currency = &c
	}
	return out
}

func roundCents(f *float64) *int64 {
	if f == nil {
		return nil
	}
	v := int64(*f + 0.5)
	if *f < 0 {
		v = int64(*f - 0.5)
	}
	return &v
}

// usageCard is today's spend from the ledger (M11) and today's tokens with
// a 7-day strip from the year grid (D13). The tokens are null where the
// grid recorded nothing, and when token burn isn't set up.
func usageCard(ctx context.Context, d *platform.Deps) Usage {
	out := Usage{State: StateNotSetUp, Week: make([]*int64, 7)}
	u := usage.From(d)
	if u == nil || !may(ctx, d, http.MethodGet, "/usage/summary") {
		return out
	}
	m, err := u.TodaySpend(ctx)
	if err != nil {
		out.State = StateError
		return out
	}
	out.State = StateOK
	out.TodayCostCents = roundCents(m.Cents)
	if src, ok := home.Source[contract.Burn](ctx, d, home.SrcBurn); ok {
		if v, err := src.Year(ctx); err == nil {
			if y, ok := v.(burn.Year); ok && y.State != burn.StateNotConfigured {
				days := y.Days
				if len(days) > 7 {
					days = days[len(days)-7:]
				}
				off := 7 - len(days)
				for i, day := range days {
					out.Week[off+i] = day.Burn
				}
				out.TodayTokens = out.Week[6]
			}
		}
	}
	return out
}

// needsYou counts what waits on the caller: pending approvals they can
// decide, edits waiting for review (Studio's To review), and agent runs
// that failed today. A count whose module is off, or whose list the caller
// can't read, is null.
func needsYou(ctx context.Context, d *platform.Deps, midnight time.Time) NeedsYou {
	var out NeedsYou
	sc, _ := platform.ScopeFrom(ctx)
	if _, total, err := d.Approvals.PendingFor(ctx, sc.Role, 1); err == nil {
		out.Approvals = total
	}
	if s := studio.From(d); s != nil && may(ctx, d, http.MethodGet, "/studio/queue") {
		if q, err := s.Queue(ctx); err == nil {
			n := len(q.Review)
			out.Reviews = &n
		}
	}
	if runs, ok := home.Source[contract.Runs](ctx, d, home.SrcRuns); ok && may(ctx, d, http.MethodGet, "/agents/activity") {
		if _, _, failed, err := runs.FinishedSince(ctx, midnight, 0); err == nil {
			out.FailedRuns = &failed
		}
	}
	return out
}

// computeCard is Home's computers source (M06's running machines): the
// running count, the known burn per hour, and how many run with no rate
// given (left out of the burn, never priced at 0).
func computeCard(ctx context.Context, d *platform.Deps) Compute {
	out := Compute{State: StateNotSetUp}
	src, ok := home.Source[contract.Compute](ctx, d, home.SrcCompute)
	if !ok || !may(ctx, d, http.MethodGet, "/compute/summary") {
		return out
	}
	r, err := src.Running(ctx)
	if err != nil {
		return Compute{State: StateError}
	}
	out = Compute{State: StateOK, Running: len(r.Rows)}
	var sum float64
	known := false
	for _, m := range r.Rows {
		if m.CostPerHourCents == nil {
			out.UnknownRateCount++
			continue
		}
		sum += *m.CostPerHourCents
		known = true
	}
	if known || len(r.Rows) == 0 { // nothing running is a real zero
		out.BurnCentsPerHour = roundCents(&sum)
	}
	return out
}
