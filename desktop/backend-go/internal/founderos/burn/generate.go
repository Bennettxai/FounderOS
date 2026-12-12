package burn

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// GenerateOptions shapes the demo workspace's burn history (W12, D1).
type GenerateOptions struct {
	// Machines are the machine names (default two named like real Macs).
	Machines []string
	// Days of history ending today (default 365).
	Days int
	// Seed makes the history repeatable.
	Seed int64
}

// DefaultDemoMachines are named like real hosts: the demo never says "demo".
var DefaultDemoMachines = []string{"pinecrest-mbp", "pinecrest-studio"}

// Generate writes generated history for the demo workspace through the same
// fold the reader uses: a weekday rhythm, quiet weekends and real-looking
// streaks, across Claude Code and Codex. It refuses any scope that isn't
// the demo workspace (W04-31), so it can never touch a real one.
func (s *Service) Generate(ctx context.Context, o GenerateOptions) (int, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return 0, platform.Forbidden("demo_only", "Generated burn needs the demo workspace's scope.")
	}
	var demo bool
	var today Day
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		demo, err = IsDemo(ctx, tx, sc.WorkspaceID)
		today = DayIn(s.now(), workspaceLoc(ctx, tx))
		return err
	}); err != nil {
		return 0, err
	}
	if !demo {
		return 0, platform.Forbidden("demo_only", "Generated burn is written only to the demo workspace.")
	}
	names := o.Machines
	if len(names) == 0 {
		names = DefaultDemoMachines
	}
	days := o.Days
	if days <= 0 {
		days = 365
	}
	seed := uint64(o.Seed)
	if seed == 0 {
		seed = 0x9e3779b97f4a7c15
	}
	rnd := func() float64 {
		seed ^= seed << 13
		seed ^= seed >> 7
		seed ^= seed << 17
		return float64(seed%1_000_000) / 1_000_000
	}
	total := 0
	for mi, name := range names {
		var rows []DayRow
		busy := false
		for i := days - 1; i >= 0; i-- {
			day := AddDays(today, -i)
			wd := mondayIndex(day)
			// Streaks: busy spells last a while, quiet ones too.
			if rnd() < 0.12 {
				busy = !busy
			}
			pActive := 0.82
			if wd >= 5 {
				pActive = 0.35
			}
			if busy {
				pActive += 0.1
			}
			if rnd() > pActive {
				continue
			}
			scale := 1.0
			if wd >= 5 {
				scale = 0.4
			}
			if mi > 0 {
				scale *= 0.45
			}
			base := (0.3 + math.Pow(rnd(), 2)*3.2) * 3_200_000 * scale
			lanes := []string{parse.LaneSessions, parse.LaneTerminal, parse.LaneBoard, parse.LaneAutomation}
			shares := []float64{0.42, 0.24, 0.22, 0.12}
			for li, lane := range lanes {
				b := base * shares[li] * (0.7 + rnd()*0.6)
				in := int64(b * 0.08)
				out := int64(b * 0.12)
				cw := int64(b * 0.80)
				cr := int64(b * 6)
				model := "claude-opus-4-5"
				if li == 1 {
					model = "claude-sonnet-4-5"
				}
				rows = append(rows, Detailed(PlanClaude, day, model, lane, parse.Tokens{Input: in, Output: out, CacheWrite: cw, CacheRead: cr}))
			}
			if rnd() < 0.55 {
				b := base * 0.18 * (0.5 + rnd())
				rows = append(rows, Detailed(PlanCodex, day, PlanCodex, parse.LaneTerminal, parse.Tokens{Input: int64(b * 0.85), Output: int64(b * 0.15), CacheRead: int64(b * 2)}))
			}
		}
		k := MachineKey{Source: SourcePush, Name: strings.TrimSpace(name)}
		n, _, err := s.Store.Fold(ctx, k, &SourceFlags{Claude: true, Codex: true}, rows, s.now().UTC())
		if err != nil {
			return total, err
		}
		if err := s.Store.Cover(ctx, k, AddDays(today, -(days-1))); err != nil {
			return total, err
		}
		// The official gauges the reporters read off each plan: the weekly
		// window (it resets on Monday) and the current five-hour session.
		// Each run of Generate (the daily advance too) reads them again, so a
		// reset gauge is replaced the next day.
		now := s.now().UTC()
		week := now.Truncate(24*time.Hour).AddDate(0, 0, 7-(int(now.Weekday())+6)%7)
		session := now.Add(time.Duration(60+int(rnd()*180)) * time.Minute)
		pct := func(lo, hi float64) float64 { return math.Round((lo+rnd()*(hi-lo))*10) / 10 }
		claude := []parse.Window{{Window: "weekly", WindowMinutes: 7 * 24 * 60, UsedPct: pct(28, 64), ResetsAt: &week}}
		if mi == 0 {
			claude = append(claude, parse.Window{Window: "session", WindowMinutes: 5 * 60, UsedPct: pct(18, 72), ResetsAt: &session})
		}
		if err := s.Store.SetLimits(ctx, k, PlanClaude, claude, now); err != nil {
			return total, err
		}
		if mi == 0 {
			if err := s.Store.SetLimits(ctx, k, PlanCodex, []parse.Window{{Window: "weekly", WindowMinutes: 7 * 24 * 60, UsedPct: pct(12, 40), ResetsAt: &week}}, now); err != nil {
				return total, err
			}
		}
		total += n
	}
	return total, nil
}
