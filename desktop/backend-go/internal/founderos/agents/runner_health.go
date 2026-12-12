package agents

import (
	"context"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The cloud circuit breaker and uptime telemetry (A §3.9, A-23).
//
//   - If 3 of the last 5 cloud attempts in a workspace failed within 10
//     minutes, the circuit opens for 5 minutes: new cloud steps go straight
//     to their fallback, and the bar says "Cloud runs paused: 3 of the last 5
//     failed". After the 5 minutes, one trial run is let through; it closes
//     the circuit when it starts, and opens it for another 5 minutes when it
//     fails. Steps already retrying finish their own schedule.
//   - GET /agents/runners/health gives the cloud ok rate over 24 hours, 7
//     days and 90 days from fos_runner_attempts. The rate is absent (null)
//     under 10 attempts.

// The breaker's numbers (§3.9).
var (
	CircuitWindow   = 10 * time.Minute
	CircuitOpenFor  = 5 * time.Minute
	CircuitLastN    = 5
	CircuitFailures = 3
	// HealthMinAttempts is the fewest attempts a rate is shown for.
	HealthMinAttempts = 10
)

type circuits struct {
	mu sync.Mutex
	m  map[uuid.UUID]*circuit
}

type circuit struct {
	openUntil time.Time // zero: closed
	trial     bool      // the one trial after openUntil is in flight
}

func newCircuits() *circuits { return &circuits{m: map[uuid.UUID]*circuit{}} }

// circuitAllow says whether a new cloud step may try the cloud, and whether
// it is the one trial after an open period.
func (s *Service) circuitAllow(ws uuid.UUID) (allow, trial bool) {
	cs := s.runnerHub().circuit
	cs.mu.Lock()
	defer cs.mu.Unlock()
	c := cs.m[ws]
	if c == nil || c.openUntil.IsZero() {
		return true, false
	}
	if s.now().Before(c.openUntil) || c.trial {
		return false, false
	}
	c.trial = true
	return true, true
}

// circuitRecord hears one finished attempt. A failure opens the circuit
// when 3 of the workspace's last 5 attempts failed within 10 minutes; the
// trial's own result closes it or opens it again.
func (s *Service) circuitRecord(ctx context.Context, ws uuid.UUID, ok, trial bool) {
	cs := s.runnerHub().circuit
	if trial {
		cs.mu.Lock()
		c := cs.m[ws]
		if c != nil {
			c.trial = false
			if ok {
				c.openUntil = time.Time{}
			} else {
				c.openUntil = s.now().Add(CircuitOpenFor)
			}
		}
		cs.mu.Unlock()
		return
	}
	if ok {
		return
	}
	failed := 0
	since := s.now().Add(-CircuitWindow)
	_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE outcome <> 'ok' AND started_at >= $2) FROM (
				SELECT outcome, started_at FROM fos_runner_attempts
				WHERE workspace_id = $1 AND runner = 'miosa' AND outcome IS NOT NULL
				ORDER BY started_at DESC, attempt DESC LIMIT $3) last`, ws, since, CircuitLastN).Scan(&failed)
	})
	if failed < CircuitFailures {
		return
	}
	cs.mu.Lock()
	c := cs.m[ws]
	if c == nil {
		c = &circuit{}
		cs.m[ws] = c
	}
	if c.openUntil.IsZero() || s.now().After(c.openUntil) {
		c.openUntil = s.now().Add(CircuitOpenFor)
	}
	cs.mu.Unlock()
}

// CircuitState is the cloud circuit for the scope's workspace: closed, or
// open until a time.
func (s *Service) CircuitState(ctx context.Context) (state string, openUntil *time.Time) {
	sc, _ := platform.ScopeFrom(ctx)
	cs := s.runnerHub().circuit
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if c := cs.m[sc.WorkspaceID]; c != nil && !c.openUntil.IsZero() && s.now().Before(c.openUntil) {
		t := c.openUntil
		return "open", &t
	}
	return "closed", nil
}

// CircuitLine is the bar's line while the circuit is open ("" when closed).
func (s *Service) CircuitLine(ctx context.Context) string {
	if st, _ := s.CircuitState(ctx); st == "open" {
		return "Cloud runs paused: 3 of the last 5 failed"
	}
	return ""
}

// ---- GET /agents/runners/health ----

// OkRate is one window's attempts: rate is null under 10 attempts.
type OkRate struct {
	OK    int      `json:"ok"`
	Total int      `json:"total"`
	Rate  *float64 `json:"rate"`
}

// RunnersHealth is GET /agents/runners/health (A §6.1).
type RunnersHealth struct {
	Native  NativeHealth  `json:"native"`
	Harness HarnessHealth `json:"harness"`
	Miosa   MiosaHealth   `json:"miosa"`
}

// NativeHealth is the model's state ("configured" or "not_configured").
type NativeHealth struct {
	ModelState string `json:"model_state"`
}

// HarnessHealth is T's bridge.
type HarnessHealth struct {
	Available bool    `json:"available"`
	Reason    *string `json:"reason,omitempty"`
}

// MiosaHealth is the cloud's uptime and circuit.
type MiosaHealth struct {
	Configured bool       `json:"configured"`
	OK24h      OkRate     `json:"ok_24h"`
	OK7d       OkRate     `json:"ok_7d"`
	OK90d      OkRate     `json:"ok_90d"`
	Circuit    string     `json:"circuit"` // closed | open
	OpenUntil  *time.Time `json:"open_until,omitempty"`
}

// RunnersHealth reads the three runners' health.
func (s *Service) RunnersHealth(ctx context.Context) (RunnersHealth, error) {
	var h RunnersHealth
	h.Native.ModelState = "configured"
	if ok, _ := s.RunnerAvailable(ctx, RunnerNative); !ok {
		h.Native.ModelState = ReasonNotConfigured
	}
	ok, reason := s.RunnerAvailable(ctx, RunnerHarness)
	h.Harness.Available = ok
	if !ok {
		h.Harness.Reason = &reason
	}
	h.Miosa.Configured, _ = s.RunnerAvailable(ctx, RunnerMiosa)
	now := s.now()
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, w := range []struct {
			since time.Duration
			out   *OkRate
		}{{24 * time.Hour, &h.Miosa.OK24h}, {7 * 24 * time.Hour, &h.Miosa.OK7d}, {90 * 24 * time.Hour, &h.Miosa.OK90d}} {
			if err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE outcome = 'ok'), count(*) FROM fos_runner_attempts
				WHERE runner = 'miosa' AND outcome IS NOT NULL AND started_at >= $1`, now.Add(-w.since)).Scan(&w.out.OK, &w.out.Total); err != nil {
				return err
			}
			if w.out.Total >= HealthMinAttempts {
				r := float64(w.out.OK) / float64(w.out.Total)
				w.out.Rate = &r
			}
		}
		return nil
	})
	h.Miosa.Circuit, h.Miosa.OpenUntil = s.CircuitState(ctx)
	return h, err
}
