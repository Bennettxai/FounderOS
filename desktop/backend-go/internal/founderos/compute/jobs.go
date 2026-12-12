package compute

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The thin jobs (§6.2). Each runs per workspace inside WithWorkspaceTx with
// a job scope; a cross-workspace job loops over workspaces (no bypass).

// workspaces lists every workspace id (the upstream table, read like the
// platform sweeper does; no FounderOS row is read outside a workspace scope).
func (s *Service) workspaces(ctx context.Context) ([]uuid.UUID, error) {
	s.mu.Lock()
	only := s.jobWS
	s.mu.Unlock()
	if only != nil {
		return only, nil
	}
	if s.d.DB == nil {
		return nil, nil
	}
	rows, err := s.d.DB.Query(ctx, `SELECT id FROM workspaces ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

func (s *Service) eachWorkspace(ctx context.Context, job string, fn func(ctx context.Context) error) {
	ids, err := s.workspaces(ctx)
	if err != nil {
		s.log.Warn("compute "+job+": list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if err := fn(platform.JobScope(ctx, ws, job)); err != nil {
			s.log.Warn("compute "+job, "workspace", ws, "err", err)
		}
	}
}

type remote struct {
	kind Kind
	raw  string
	tag  string
}

func srcErr(err error) *SourceError {
	msg := Scrub(platform.AsError(providerError(err)).Message)
	out := &SourceError{Message: msg}
	var me *miosa.Error
	if errors.As(err, &me) && me.RequestID != "" {
		out.RequestID = &me.RequestID
	}
	return out
}

// PollOnce is fos-compute-poll: one list of computers plus sandboxes per
// install, then per workspace with cloud rows, the matching rows updated,
// the status log written and computer.status sent. Resources tagged for
// another workspace are skipped; a row missing from two polls whose GET
// answers 404 is gone.
func (s *Service) PollOnce(ctx context.Context) error {
	if !s.configured(ctx) {
		return nil
	}
	cl := s.client()
	comps, errC := cl.ListComputers(ctx)
	sbxs, errS := cl.ListSandboxes(ctx)
	now := s.now()
	s.mu.Lock()
	s.lastPoll = now
	switch {
	case errC != nil:
		s.src.err = srcErr(errC)
	default:
		s.src.err = nil
		s.src.at = &now
	}
	s.src.sandboxErr = nil
	if errS != nil && errC == nil {
		s.src.sandboxErr = srcErr(errS)
	}
	s.mu.Unlock()
	if errC != nil && errS != nil {
		return errC
	}
	seen := map[string]remote{}
	for _, c := range comps {
		seen[string(KindComputer)+"|"+c.ID] = remote{KindComputer, c.Status, tagOf(c.Metadata, c.Name)}
	}
	for _, sb := range sbxs {
		seen[string(KindSandbox)+"|"+sb.ID] = remote{KindSandbox, sb.Status, tagOf(sb.Metadata, sb.Name)}
	}
	listed := map[Kind]bool{KindComputer: errC == nil, KindSandbox: errS == nil}
	s.eachWorkspace(ctx, "fos-compute-poll", func(ctx context.Context) error {
		sc, _ := platform.ScopeFrom(ctx)
		var gone []uuid.UUID
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := allComputers(ctx, tx)
			if err != nil {
				return err
			}
			for i := range rows {
				c := &rows[i]
				if !c.Kind.Cloud() || c.ProviderID == nil || c.Status == StatusGone {
					continue
				}
				r, ok := seen[string(c.Kind)+"|"+*c.ProviderID]
				if !ok {
					if listed[c.Kind] {
						gone = append(gone, c.ID)
					}
					continue
				}
				if !tagMatches(r.tag, sc.WorkspaceID.String()) {
					continue // tagged for another workspace (metadata or name prefix)
				}
				s.mu.Lock()
				delete(s.misses, *c.ProviderID)
				s.mu.Unlock()
				raw := r.raw
				if err := s.apply(ctx, tx, c, MapProvider(c.Kind, raw), &raw, nil, "poll"); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, id := range gone {
			s.miss(ctx, id)
		}
		return nil
	})
	return nil
}

// apply moves a row to a new status with its log row and event.
func (s *Service) apply(ctx context.Context, tx pgx.Tx, c *Computer, to Status, raw, why *string, source string) error {
	from := c.Status
	changed, err := setStatus(ctx, tx, c, to, raw, why, source, s.now())
	if err != nil || !changed {
		return err
	}
	return s.writeStatus(ctx, tx, c, from, source)
}

// miss counts a row absent from a poll; at the second miss a GET that
// answers 404 makes it gone.
func (s *Service) miss(ctx context.Context, id uuid.UUID) {
	c, err := s.load(ctx, id)
	if err != nil || c.ProviderID == nil {
		return
	}
	s.mu.Lock()
	s.misses[*c.ProviderID]++
	n := s.misses[*c.ProviderID]
	s.mu.Unlock()
	if n < 2 {
		return
	}
	if _, err := s.providerStatus(ctx, c); err == nil || platform.AsError(providerError(err)).Status != 404 {
		return
	}
	s.mu.Lock()
	delete(s.misses, *c.ProviderID)
	s.mu.Unlock()
	why := "It no longer exists on FounderOS Compute."
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		return s.apply(ctx, tx, cur, StatusGone, nil, &why, "poll")
	})
	s.releaseHolds(ctx, id)
}

// trackOne reads one machine from FounderOS Compute and applies its status.
// A transitional state older than 10 minutes becomes an error.
func (s *Service) trackOne(ctx context.Context, id uuid.UUID, source string) (*Computer, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if !c.Kind.Cloud() || c.ProviderID == nil || c.Status == StatusGone {
		return c, nil
	}
	if c.Status.Transitional() && s.now().Sub(c.StatusAt) > TrackTimeout {
		why := fmt.Sprintf("Still %s after 10 minutes.", lower(StatusText(c.Status, nil)))
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			cur, err := getComputer(ctx, tx, id, true)
			if err != nil {
				return err
			}
			return s.apply(ctx, tx, cur, StatusError, cur.ProviderStatus, &why, source)
		})
		if err != nil {
			return nil, err
		}
		return s.load(ctx, id)
	}
	raw, err := s.providerStatus(ctx, c)
	if err != nil {
		if platform.AsError(providerError(err)).Status == 404 {
			s.miss(ctx, id)
		}
		return c, nil
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		return s.apply(ctx, tx, cur, MapProvider(cur.Kind, raw), &raw, nil, source)
	}); err != nil {
		return nil, err
	}
	return s.load(ctx, id)
}

func lower(s string) string {
	if s == "" {
		return s
	}
	b := []byte(s)
	if b[0] >= 'A' && b[0] <= 'Z' {
		b[0] += 'a' - 'A'
	}
	return string(b)
}

// TrackOnce is fos-compute-track: every machine in a transitional state.
func (s *Service) TrackOnce(ctx context.Context) {
	if !s.configured(ctx) {
		return
	}
	s.eachWorkspace(ctx, "fos-compute-track", func(ctx context.Context) error {
		var ids []uuid.UUID
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT id FROM fos_computers WHERE status IN ('making', 'starting', 'stopping')
				AND kind <> 'own_machine' AND deleted_at IS NULL`)
			if err != nil {
				return err
			}
			ids, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			return err
		}); err != nil {
			return err
		}
		for _, id := range ids {
			if _, err := s.trackOne(ctx, id, "track"); err != nil {
				return err
			}
		}
		return nil
	})
}

// SweepOnce is fos-compute-sweep: Macs with no beat for 45 s go offline;
// cloud workers that stopped beating send worker.offline (on change only).
func (s *Service) SweepOnce(ctx context.Context) {
	now := s.now()
	s.eachWorkspace(ctx, "fos-compute-sweep", func(ctx context.Context) error {
		return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := allComputers(ctx, tx)
			if err != nil {
				return err
			}
			for i := range rows {
				c := &rows[i]
				if c.Status == StatusGone || c.LastSeenAt == nil || workerOnline(c, now) {
					continue
				}
				wentOffline := false
				if c.Kind == KindMac && c.Status == StatusRunning && !s.d.InDemo(ctx) { // a demo Mac never beats (W12-08)
					if err := s.apply(ctx, tx, c, StatusOffline, nil, nil, "sweep"); err != nil {
						return err
					}
					wentOffline = true
				}
				s.mu.Lock()
				was := s.online[c.ID]
				delete(s.online, c.ID)
				s.mu.Unlock()
				if wentOffline || was {
					if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "worker.offline",
						SubjectKind: "computer", SubjectID: c.ID.String(), Summary: c.Name + " stopped answering.",
						Data: map[string]any{"id": c.ID, "last_seen_at": c.LastSeenAt}}); err != nil {
						return err
					}
				}
			}
			return nil
		})
	})
}

// IdleOnce is fos-compute-idle (§6.5): a running cloud studio worker with no
// job for idle_stop_min since it was woken, started or last finished a job
// goes to sleep. Never when always_on.
func (s *Service) IdleOnce(ctx context.Context) {
	if !s.configured(ctx) {
		return
	}
	now := s.now()
	s.eachWorkspace(ctx, "fos-compute-idle", func(ctx context.Context) error {
		var due []uuid.UUID
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := allComputers(ctx, tx)
			if err != nil {
				return err
			}
			for i := range rows {
				c := &rows[i]
				if !c.Kind.Cloud() || c.Role != RoleStudioWorker || c.Status != StatusRunning || c.AlwaysOn || c.RunningJobID != nil {
					continue
				}
				since := c.StatusAt
				for _, t := range []*time.Time{c.AutoOffSince, c.IdleSince} {
					if t != nil && t.After(since) {
						since = *t
					}
				}
				if now.Sub(since) >= time.Duration(c.IdleStopMin)*time.Minute {
					due = append(due, c.ID)
				}
			}
			return nil
		}); err != nil {
			return err
		}
		for _, id := range due {
			if _, err := s.Sleep(ctx, id, "no work for its idle limit"); err != nil {
				s.log.Warn("compute idle: sleep", "computer", id, "err", err)
			}
		}
		return nil
	})
}

// KeepaliveOnce is fos-compute-keepalive: sandboxes that are always on, or
// studio workers with work queued, are extended to 1 day through the spend
// gate as the system.
func (s *Service) KeepaliveOnce(ctx context.Context) {
	if !s.configured(ctx) {
		return
	}
	s.mu.Lock()
	probe := s.queued
	s.mu.Unlock()
	s.eachWorkspace(ctx, "fos-compute-keepalive", func(ctx context.Context) error {
		var due []uuid.UUID
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := allComputers(ctx, tx)
			if err != nil {
				return err
			}
			for i := range rows {
				c := &rows[i]
				if c.Kind != KindSandbox || (c.Status != StatusRunning && c.Status != StatusAsleep) {
					continue
				}
				work := c.RunningJobID != nil || (probe != nil && probe(ctx, c.ID))
				if c.AlwaysOn || (c.Role == RoleStudioWorker && work) {
					due = append(due, c.ID)
				}
			}
			return nil
		}); err != nil {
			return err
		}
		for _, id := range due {
			if _, err := s.Keepalive(ctx, id); err != nil {
				s.log.Warn("compute keepalive", "computer", id, "err", err)
			}
		}
		return nil
	})
}

// Keepalive extends one sandbox to 1 day through the gate (system actor).
func (s *Service) Keepalive(ctx context.Context, id uuid.UUID) (ActionResult, error) {
	key := fmt.Sprintf("fos-keepalive-%s-%d", id, s.now().Truncate(time.Hour).Unix())
	return s.Do(ctx, SystemActor("fos-compute-keepalive"), id, ActKeepalive, ActionParams{TTLSec: TTLMaxSec}, Confirm{Approved: true}, key)
}

// Start runs the thin jobs until ctx ends: poll every 30 s while anyone
// watches (else every 5 min), track every 5 s, sweep every 15 s, idle every
// 60 s, keepalive every 6 h.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	tick := func(every time.Duration, fn func(context.Context)) {
		go func() {
			t := time.NewTicker(every)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					fn(ctx)
				}
			}
		}()
	}
	tick(30*time.Second, func(ctx context.Context) {
		s.mu.Lock()
		last := s.lastPoll
		s.mu.Unlock()
		// While webhooks arrive, polling slows to every 5 min; it never stops.
		if (s.anyWatcher(ctx) && !s.webhooksHealthy()) || s.now().Sub(last) >= 5*time.Minute {
			_ = s.PollOnce(ctx)
		}
	})
	tick(5*time.Second, s.TrackOnce)
	tick(15*time.Second, s.SweepOnce)
	tick(time.Minute, s.IdleOnce)
	tick(6*time.Hour, s.KeepaliveOnce)
	// P6 (§6.2).
	tick(10*time.Minute, s.RatesOnce)
	tick(15*time.Minute, s.MeterOnce)
	tick(5*time.Minute, s.TTLWarnOnce)
	tick(24*time.Hour, s.RetentionOnce)
	go func() {
		_ = s.PollOnce(ctx)
		s.RatesOnce(ctx)
		if err := s.EnsureWebhook(ctx); err != nil {
			s.log.Warn("compute webhook: registration", "err", err)
		}
	}()
}

func (s *Service) anyWatcher(ctx context.Context) bool {
	ids, err := s.workspaces(ctx)
	if err != nil {
		return false
	}
	for _, ws := range ids {
		if s.d.Events.Subscribers(ws) > 0 {
			return true
		}
	}
	return false
}
