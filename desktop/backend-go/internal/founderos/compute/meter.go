package compute

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The P6 jobs (§6.2, M06-B15, B19): rates, the meter with its hard stop,
// the TTL warning and status log retention. Each runs per workspace inside
// WithWorkspaceTx (no bypass).

// SetNotifier plugs in the delivery of notices (M11 wires upstream
// notifications).
func (s *Service) SetNotifier(f Notify) {
	s.mu.Lock()
	s.notify = f
	s.mu.Unlock()
}

func (s *Service) send(ctx context.Context, typ, title, body, link string, users []string, admins bool) {
	s.mu.Lock()
	f := s.notify
	s.mu.Unlock()
	if f == nil {
		return
	}
	if err := f(ctx, typ, title, body, link, users, admins); err != nil {
		s.log.Warn("compute: notice", "type", typ, "err", err)
	}
}

// Rate sources, in order (§6.7).
const (
	RateSandboxUsage = "sandbox_usage"
	RateSessions     = "sessions"
	RatePricing      = "pricing"
)

// rateOne refreshes one machine's rate from the best source that gives one:
// a sandbox's own /usage, a rate derived from closed sessions of the same
// kind and size (the M11 pull's events), then pricing that parses. With no
// source the rate stays as it was ("Rate not given" when never known).
func (s *Service) rateOne(ctx context.Context, c *Computer) {
	if !c.Kind.Cloud() || c.Status == StatusGone || c.ProviderID == nil || c.Size == nil {
		return
	}
	var rate, paused *float64
	src := ""
	if c.Kind == KindSandbox {
		if u, err := s.client().SandboxUsage(ctx, *c.ProviderID); err == nil && u.BillingRateCentsHour != nil {
			rate, paused, src = u.BillingRateCentsHour, u.PausedRateCentsHour, RateSandboxUsage
		}
	}
	if rate == nil {
		_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var cents, hours *float64
			err := tx.QueryRow(ctx, `SELECT sum(e.cost_cents)::float8, sum(e.quantity)::float8
				FROM fos_usage_events e JOIN fos_computers c ON c.id = e.computer_id
				WHERE e.kind = 'compute' AND e.provider = 'miosa' AND e.provider_ref LIKE 'session:%'
				  AND e.cost_cents IS NOT NULL AND e.quantity > 0 AND e.unit = 'hour'
				  AND c.kind = $1 AND c.size = $2`, c.Kind, *c.Size).Scan(&cents, &hours)
			if err == nil && cents != nil && hours != nil && *hours > 0 {
				v := round2(*cents / *hours)
				rate, src = &v, RateSessions
			}
			return nil
		})
	}
	if rate == nil {
		if raw, err := s.client().Pricing(ctx); err == nil {
			if r := parsePricing(raw)[c.Kind][*c.Size]; r != nil {
				rate, src = r, RatePricing
			}
		}
	}
	if rate == nil {
		return
	}
	now := s.now()
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_computers SET cost_cents_per_hour = $2, paused_cents_per_hour = coalesce($3, paused_cents_per_hour),
			rate_source = $4, rate_at = $5 WHERE id = $1`, c.ID, rate, paused, src, now)
		return err
	})
}

func round2(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

// RatesOnce is fos-compute-rates (every 10 min).
func (s *Service) RatesOnce(ctx context.Context) {
	if !s.configured(ctx) {
		return
	}
	s.eachWorkspace(ctx, "fos-compute-rates", func(ctx context.Context) error {
		var rows []Computer
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			rows, err = allComputers(ctx, tx)
			return err
		}); err != nil {
			return err
		}
		for i := range rows {
			s.rateOne(ctx, &rows[i])
		}
		return nil
	})
}

// Meter timing (§6.2, §6.5).
const (
	meterHold      = time.Hour        // the hold each running machine keeps
	meterRenewWith = 20 * time.Minute // renew when less than this is left
	hardStopNotice = 10 * time.Minute // notice before the hard stop
)

// MeterOnce is fos-compute-meter (every 15 min): each running cloud machine
// with a known rate keeps a 1 h hold, renewed through the spend gate. A hold
// refused at a hard-stop budget sends a notice; 10 minutes after the notice
// the machine is stopped. A machine with no rate gets no hold.
func (s *Service) MeterOnce(ctx context.Context) {
	if !s.configured(ctx) {
		return
	}
	s.eachWorkspace(ctx, "fos-compute-meter", func(ctx context.Context) error {
		var rows []Computer
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			rows, err = allComputers(ctx, tx)
			return err
		}); err != nil {
			return err
		}
		for i := range rows {
			c := &rows[i]
			if !c.Kind.Cloud() || c.Status != StatusRunning || c.CostCents == nil || c.SupersededBy != nil {
				continue
			}
			if err := s.meterOne(ctx, c); err != nil {
				s.log.Warn("compute meter", "computer", c.ID, "err", err)
			}
		}
		return nil
	})
}

func (s *Service) meterOne(ctx context.Context, c *Computer) error {
	now := s.now()
	var fresh int
	var old []uuid.UUID
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_spend_reservations WHERE state = 'held'
			AND scope->>'computer_id' = $1 AND expires_at > $2`, c.ID.String(), now.Add(meterRenewWith)).Scan(&fresh); err != nil {
			return err
		}
		var err error
		old, err = heldFor(ctx, tx, c.ID)
		return err
	}); err != nil {
		return err
	}
	if fresh > 0 {
		return nil
	}
	for _, id := range old {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), &platform.Reservation{ID: id})
	}
	est := *c.CostCents
	a := SystemActor("fos-compute-meter")
	_, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: s.spendScope(c, a), EstimateCents: &est,
		Statement: fmt.Sprintf("%s keeps running at %s.", c.Name, RateText(c.CostCents)), Confirmed: true, Live: s.live(ctx), TTL: meterHold})
	var pe *platform.Error
	if !errors.As(err, &pe) || pe.Code != "budget_exceeded" {
		return err
	}
	return s.hardStop(ctx, c, pe.Message)
}

// hardStop sends the notice once, and stops the machine when the notice is
// at least 10 minutes old (and under an hour: an older notice starts over).
func (s *Service) hardStop(ctx context.Context, c *Computer, sentence string) error {
	now := s.now()
	var last *time.Time
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		// The notice's own time (the FounderOS clock), not the row's insert time.
		return tx.QueryRow(ctx, `SELECT max((data->>'notice_at')::timestamptz) FROM fos_activity WHERE topic = 'compute'
			AND type = 'computer.hard_stop_notice' AND subject_id = $1 AND (data->>'notice_at')::timestamptz > $2`, c.ID.String(), now.Add(-time.Hour)).Scan(&last)
	}); err != nil {
		return err
	}
	link := "/compute/" + c.ID.String()
	users := s.noticeUsers(c)
	if last == nil {
		body := fmt.Sprintf("%s FounderOS stops %s in 10 minutes unless the budget is raised.", sentence, c.Name)
		if _, err := s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.hard_stop_notice",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: body,
			Data: map[string]any{"id": c.ID, "reason": sentence, "notice_at": now.UTC().Format(time.RFC3339Nano)}}); err != nil {
			return err
		}
		s.send(ctx, "fos.compute.hard_stop", c.Name+" stops in 10 minutes", body, link, users, true)
		return nil
	}
	if now.Sub(*last) < hardStopNotice {
		return nil
	}
	key := fmt.Sprintf("fos-hard-stop-%s-%d", c.ID, last.Unix())
	if _, err := s.Do(ctx, SystemActor("fos-compute-meter"), c.ID, ActStop, ActionParams{}, Confirm{Approved: true}, key); err != nil {
		return err
	}
	body := fmt.Sprintf("FounderOS stopped %s at the budget's hard stop. %s", c.Name, sentence)
	_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.hard_stopped",
		SubjectKind: "computer", SubjectID: c.ID.String(), Summary: body, Data: map[string]any{"id": c.ID, "reason": sentence}})
	s.send(ctx, "fos.compute.hard_stopped", c.Name+" was stopped", body, link, users, true)
	return nil
}

// noticeUsers is who hears about a machine: its person, else its maker.
func (s *Service) noticeUsers(c *Computer) []string {
	if c.AssignedKind == AssignPerson && c.AssignedID != nil {
		return []string{*c.AssignedID}
	}
	if c.CreatedBy.Kind == "user" && c.CreatedBy.ID != nil {
		return []string{*c.CreatedBy.ID}
	}
	return nil
}

// TTLWarnOnce is fos-compute-ttl-warn (every 5 min): a sandbox within 30
// minutes of its time to live gets one notice to its person or maker, once
// per time to live.
func (s *Service) TTLWarnOnce(ctx context.Context) {
	now := s.now()
	s.eachWorkspace(ctx, "fos-compute-ttl-warn", func(ctx context.Context) error {
		var due []Computer
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := allComputers(ctx, tx)
			if err != nil {
				return err
			}
			for _, c := range rows {
				if c.Kind != KindSandbox || c.TTLExpiresAt == nil || c.AlwaysOn || c.SupersededBy != nil ||
					(c.Status != StatusRunning && c.Status != StatusAsleep) {
					continue
				}
				left := c.TTLExpiresAt.Sub(now)
				if left <= 0 || left > 30*time.Minute {
					continue
				}
				var n int
				if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_activity WHERE topic = 'compute' AND type = 'computer.ttl_warning'
					AND subject_id = $1 AND data->>'ttl_expires_at' = $2`, c.ID.String(), c.TTLExpiresAt.UTC().Format(time.RFC3339)).Scan(&n); err != nil {
					return err
				}
				if n == 0 {
					due = append(due, c)
				}
			}
			return nil
		}); err != nil {
			return err
		}
		for _, c := range due {
			mins := int(c.TTLExpiresAt.Sub(now).Minutes())
			body := fmt.Sprintf("%s reaches its time to live in %d minutes. Extend it to keep it.", c.Name, mins)
			if _, err := s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.ttl_warning",
				SubjectKind: "computer", SubjectID: c.ID.String(), Summary: body,
				Data: map[string]any{"id": c.ID, "ttl_expires_at": c.TTLExpiresAt.UTC().Format(time.RFC3339)}}); err != nil {
				return err
			}
			s.send(ctx, "fos.compute.ttl", c.Name+" ends soon", body, "/compute/"+c.ID.String(), s.noticeUsers(&c), false)
		}
		return nil
	})
}

// StatusLogRetention is how long status changes are kept (§4.3).
const StatusLogRetention = 90 * 24 * time.Hour

// RetentionOnce is fos-compute-retention (daily): status log rows older
// than 90 days are deleted.
func (s *Service) RetentionOnce(ctx context.Context) {
	cutoff := s.now().Add(-StatusLogRetention)
	s.eachWorkspace(ctx, "fos-compute-retention", func(ctx context.Context) error {
		return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM fos_computer_status_log WHERE at < $1`, cutoff)
			return err
		})
	})
}
