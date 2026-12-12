package burn

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// cleanName is a pushed machine name: trimmed, 1 to 120 characters, no
// path separators (a name is never a path).
func cleanName(n string) (string, error) {
	n = strings.TrimSpace(n)
	if n == "" || len([]rune(n)) > 120 {
		return "", platform.BadRequest("invalid_machine", "machine is a name of 1 to 120 characters.")
	}
	if strings.ContainsAny(n, "/\\\x00\n\r") {
		return "", platform.BadRequest("invalid_machine", "machine is a name, not a path.")
	}
	return n, nil
}

// PushConfigFor is GET /fos-worker/usage/config.
func (s *Service) PushConfigFor(ctx context.Context) (PushConfig, error) {
	out := PushConfig{Timezone: "UTC", KeepDays: KeepDays, MinIntervalS: int(PushInterval / time.Second)}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		out.Timezone = workspaceLoc(ctx, tx).String()
		return nil
	})
	return out, err
}

// pushGate checks what every push needs before it writes: not the demo
// workspace, not this server's own local machine, and at most one push per
// machine per minute.
func (s *Service) pushGate(ctx context.Context, name string) error {
	sc, _ := platform.ScopeFrom(ctx)
	var demo bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		demo, err = IsDemo(ctx, tx, sc.WorkspaceID)
		return err
	}); err != nil {
		return err
	}
	if demo {
		return platform.Forbidden("demo_workspace", "Readings can't be pushed to this workspace.")
	}
	if ws, ok, err := s.LocalWorkspace(ctx); err == nil && ok && ws == sc.WorkspaceID && strings.EqualFold(name, s.Env().Machine) {
		return platform.Conflict("machine_is_local", "This server already reads "+name+"'s transcripts itself, so a push from it would count them twice. Give the pusher another machine name, or turn local reading off.")
	}
	key := sc.WorkspaceID.String() + "|" + sc.MachineID.String() + "|" + strings.ToLower(name)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if last, ok := s.pushes[key]; ok && now.Sub(last) < PushInterval {
		wait := PushInterval - now.Sub(last)
		return platform.RateLimited(fmt.Sprintf("This machine pushed under a minute ago. Try again in %d s.", int(wait.Seconds())+1)).WithDetail(map[string]any{"retry_after_s": int(wait.Seconds()) + 1})
	}
	s.pushes[key] = now
	return nil
}

// dayWindow is the days a push may name: the last 400, and not after
// tomorrow, in the workspace's timezone.
func (s *Service) dayWindow(ctx context.Context) (from, to Day, err error) {
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		today := DayIn(s.now(), workspaceLoc(ctx, tx))
		from, to = AddDays(today, -MaxPushAgeDays), AddDays(today, 1)
		return nil
	})
	return
}

// Push stores one machine's folded readings (POST /fos-worker/usage/readings).
func (s *Service) Push(ctx context.Context, b PushBody) (PushResult, error) {
	name, err := cleanName(b.Machine)
	if err != nil {
		return PushResult{}, err
	}
	if len(b.Readings) > MaxPushReadings {
		return PushResult{}, platform.BadRequest("too_many_readings", fmt.Sprintf("A push holds at most %d readings.", MaxPushReadings))
	}
	if err := s.pushGate(ctx, name); err != nil {
		return PushResult{}, err
	}
	from, to, err := s.dayWindow(ctx)
	if err != nil {
		return PushResult{}, err
	}
	var res PushResult
	rows := make([]DayRow, 0, len(b.Readings))
	for _, r := range b.Readings {
		if r.Day < from || r.Day > to || r.Input < 0 || r.Output < 0 || r.CacheWrite < 0 || r.Input > MaxCount || r.Output > MaxCount || r.CacheWrite > MaxCount ||
			(r.CacheRead != nil && (*r.CacheRead < 0 || *r.CacheRead > MaxCount)) {
			res.Skipped++
			continue
		}
		in, out, cw := r.Input, r.Output, r.CacheWrite
		rows = append(rows, DayRow{Plan: r.Plan, Day: r.Day, Model: r.Model, Lane: r.Lane, Input: &in, Output: &out, CacheWrite: &cw, CacheRead: r.CacheRead})
	}
	sc, _ := platform.ScopeFrom(ctx)
	mid := sc.MachineID
	readAt := b.ReadAt.UTC()
	if readAt.IsZero() || readAt.After(s.now().Add(5*time.Minute)) {
		readAt = s.now().UTC()
	}
	key := MachineKey{Source: SourcePush, Name: name, MachineID: &mid}
	src := b.Sources
	stored, skipped, err := s.Store.Fold(ctx, key, &src, rows, readAt)
	if err != nil {
		return PushResult{}, err
	}
	res.Stored, res.Skipped = stored, res.Skipped+skipped
	byPlan := map[string][]parse.Window{}
	for _, l := range b.Limits {
		if !validPlan(l.Plan) {
			continue
		}
		byPlan[l.Plan] = append(byPlan[l.Plan], parse.Window{Window: l.Window, UsedPct: l.UsedPct, WindowMinutes: l.WindowMinutes, ResetsAt: l.ResetsAt})
	}
	for plan, ws := range byPlan {
		if err := s.Store.SetLimits(ctx, key, plan, ws, s.now()); err != nil {
			return res, err
		}
	}
	return res, nil
}

// PushGladOS stores a push in GladOS's shape (POST /fos-worker/usage/push),
// so a machine that pushed to GladOS needs only a new URL and token. The
// shape has no lane (stored as unknown) and no cache reads; Ollama rows are
// dropped and counted (W04 §9 Q2).
func (s *Service) PushGladOS(ctx context.Context, b GladOSPush) (PushResult, error) {
	name, err := cleanName(b.Machine)
	if err != nil {
		return PushResult{}, err
	}
	if len(b.Readings) > MaxPushReadings {
		return PushResult{}, platform.BadRequest("too_many_readings", fmt.Sprintf("A push holds at most %d readings.", MaxPushReadings))
	}
	if err := s.pushGate(ctx, name); err != nil {
		return PushResult{}, err
	}
	from, to, err := s.dayWindow(ctx)
	if err != nil {
		return PushResult{}, err
	}
	var res PushResult
	src := SourceFlags{}
	rows := make([]DayRow, 0, len(b.Readings))
	for _, r := range b.Readings {
		if strings.EqualFold(r.Plan, "ollama") {
			res.Dropped++
			continue
		}
		if r.Day < from || r.Day > to || r.Input < 0 || r.Output < 0 || r.CacheWrite < 0 || r.Input > MaxCount || r.Output > MaxCount || r.CacheWrite > MaxCount {
			res.Skipped++
			continue
		}
		switch r.Plan {
		case PlanClaude:
			src.Claude = true
		case PlanCodex:
			src.Codex = true
		}
		in, out, cw := r.Input, r.Output, r.CacheWrite
		rows = append(rows, DayRow{Plan: r.Plan, Day: r.Day, Model: r.Model, Lane: parse.LaneUnknown, Input: &in, Output: &out, CacheWrite: &cw})
	}
	sc, _ := platform.ScopeFrom(ctx)
	mid := sc.MachineID
	stored, skipped, err := s.Store.Fold(ctx, MachineKey{Source: SourcePush, Name: name, MachineID: &mid}, &src, rows, s.now().UTC())
	if err != nil {
		return PushResult{}, err
	}
	res.Stored, res.Skipped = stored, res.Skipped+skipped
	return res, nil
}
