package usage

import (
	"context"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Credits (§3.4, §5.4): the FounderOS Compute balance this install shares
// across its workspaces, this period's use, and hours left at the current
// known burn. A fake never reads as live.

// CreditPeriod is MIOSA's billing period.
type CreditPeriod struct {
	Start          *time.Time `json:"start"`
	End            *time.Time `json:"end"`
	ComputeCredits *float64   `json:"compute_credits"`
	AICredits      *float64   `json:"ai_credits"`
	TotalCredits   *float64   `json:"total_credits"`
}

// ComputerCredits is one machine's credits this period.
type ComputerCredits struct {
	ComputerID *string `json:"computer_id"`
	Label      string  `json:"label"`
	Deleted    bool    `json:"deleted"`
	Credits    float64 `json:"credits"`
}

// CreditError is a failed read in the provider's words.
type CreditError struct {
	Message   string  `json:"message"`
	RequestID *string `json:"request_id"`
}

// Credits is GET /credits.
type Credits struct {
	State                string            `json:"state"` // live | fake | error | not_set_up
	BalanceCredits       *float64          `json:"balance_credits"`
	ApproxCents          *float64          `json:"approx_cents"`
	ExpiresAt            *time.Time        `json:"expires_at"`
	Period               CreditPeriod      `json:"period"`
	HoursLeft            *float64          `json:"hours_left"`
	BurnCentsPerHour     *float64          `json:"burn_cents_per_hour"`
	ByComputer           []ComputerCredits `json:"by_computer"`
	UnmappedCredits      *float64          `json:"unmapped_credits"`
	CentsPerCredit       float64           `json:"cents_per_credit"`
	CentsPerCreditSource string            `json:"cents_per_credit_source"`
	PolledAt             *time.Time        `json:"polled_at"`
	Stale                bool              `json:"stale"`
	Shared               bool              `json:"shared"`
	Error                *CreditError      `json:"error"`
	Setup                *string           `json:"setup"`
}

// CreditRateSource says where 1 credit = N cents comes from.
func CreditRateSource() string {
	if strings.TrimSpace(os.Getenv("MIOSA_CENTS_PER_CREDIT")) != "" {
		return "MIOSA_CENTS_PER_CREDIT"
	}
	return "1 credit = 1 cent (read 2026-10-25)"
}

// CreditsSetup is the Set up link for credits (FounderOS Compute).
const CreditsSetup = compute.SetupHref

// Credits reads the latest snapshot (reading once now when there is none).
func (s *Service) Credits(ctx context.Context) (Credits, error) {
	sc, _ := platform.ScopeFrom(ctx)
	out := Credits{State: "not_set_up", ByComputer: []ComputerCredits{}, CentsPerCredit: compute.CentsPerCredit(),
		CentsPerCreditSource: CreditRateSource(), Shared: true}
	// A demo workspace's credits are the world's (master §12 CR28): its own
	// snapshots, whatever MIOSA key the install has or lacks, and never a
	// pull from the install's account.
	demo := s.d.InDemo(ctx)
	if !s.configured() && !demo {
		setup := CreditsSetup
		out.Setup = &setup
		return out, nil
	}
	snap, ok, err := s.latestSnapshot(ctx)
	if err != nil {
		return out, err
	}
	if !ok && demo {
		setup := CreditsSetup
		out.Setup = &setup
		return out, nil
	}
	if !ok {
		if err := s.refreshNow(ctx); err != nil {
			return out, err
		}
		if snap, ok, err = s.latestSnapshot(ctx); err != nil || !ok {
			return out, err
		}
	}
	out.State, out.PolledAt = snap.state, &snap.polledAt
	if snap.state == "live" && s.d.Clients.UseFake(ctx, "miosa") && !s.d.InDemo(ctx) {
		out.State = "fake"
	}
	out.Stale = s.now().Sub(snap.polledAt) > time.Hour
	if snap.state == "error" {
		msg := "FounderOS Compute didn't answer."
		if snap.err != nil {
			msg = *snap.err
		}
		out.Error = &CreditError{Message: msg, RequestID: snap.requestID}
		return out, nil
	}
	out.BalanceCredits, out.ExpiresAt = snap.balance, snap.expires
	if snap.balance != nil {
		v := round4(*snap.balance * out.CentsPerCredit)
		out.ApproxCents = &v
	}
	out.Period = CreditPeriod{Start: snap.periodStart, End: snap.periodEnd, ComputeCredits: snap.compute, AICredits: snap.ai, TotalCredits: snap.total}
	if sc.Role.AtLeast(platform.RoleOwner) || sc.Actor != platform.ActorUser {
		out.UnmappedCredits = snap.unmapped
	}
	if cs := compute.From(s.d); cs != nil {
		if sum, err := cs.Summary(ctx); err == nil && sum.BurnCentsPerHour != nil {
			out.BurnCentsPerHour = sum.BurnCentsPerHour
			if *sum.BurnCentsPerHour > 0 && snap.balance != nil {
				h := round4(*snap.balance * out.CentsPerCredit / *sum.BurnCentsPerHour)
				out.HoursLeft = &h
			}
		}
	}
	from, to := snap.periodStart, snap.periodEnd
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if from == nil || to == nil {
			f, t := MonthBounds(s.now(), workspaceTZ(ctx, tx))
			from, to = &f, &t
		}
		rows, err := tx.Query(ctx, `SELECT computer_id::text, sum(credits)::float8 FROM fos_usage_events
			WHERE kind = 'compute' AND credits IS NOT NULL AND at >= $1 AND at < $2 GROUP BY 1 ORDER BY 2 DESC`, *from, *to)
		if err != nil {
			return err
		}
		type row struct {
			id *string
			c  float64
		}
		var rs []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.c); err != nil {
				rows.Close()
				return err
			}
			rs = append(rs, r)
		}
		rows.Close()
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		for _, r := range rs {
			label, del := l.label("computer", r.id)
			out.ByComputer = append(out.ByComputer, ComputerCredits{ComputerID: r.id, Label: label, Deleted: del, Credits: round4(r.c)})
		}
		return nil
	})
	return out, err
}

type snapshotRow struct {
	state                  string
	polledAt               time.Time
	balance                *float64
	expires                *time.Time
	periodStart, periodEnd *time.Time
	compute, ai, total     *float64
	unmapped               *float64
	err, requestID         *string
}

func (s *Service) latestSnapshot(ctx context.Context) (snapshotRow, bool, error) {
	var r snapshotRow
	found := false
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT state, polled_at, balance_credits::float8, expires_at, period_start, period_end,
			compute_credits::float8, ai_credits::float8, total_credits::float8, unmapped_credits::float8, error, request_id
			FROM fos_credit_snapshots WHERE state <> 'not_set_up' ORDER BY polled_at DESC, id DESC LIMIT 1`).Scan(&r.state, &r.polledAt,
			&r.balance, &r.expires, &r.periodStart, &r.periodEnd, &r.compute, &r.ai, &r.total, &r.unmapped, &r.err, &r.requestID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		found = err == nil
		return err
	})
	return r, found, err
}

// refreshNow is one pull for the install, then a snapshot for this
// workspace even when it has no cloud machines (the balance is shared).
func (s *Service) refreshNow(ctx context.Context) error {
	if err := s.PullOnce(ctx); err != nil {
		return err
	}
	if _, ok, err := s.latestSnapshot(ctx); err != nil || ok {
		return err
	}
	r := s.read(ctx)
	if !r.configured {
		return nil
	}
	return s.snapshot(ctx, r, s.unmapped(ctx, r), s.now())
}

// RefreshCredits is POST /credits/refresh: at most once a minute per
// workspace; not configured is 503.
func (s *Service) RefreshCredits(ctx context.Context) error {
	if s.d.InDemo(ctx) {
		// The world's snapshots are the reading; there is no account to ask.
		return nil
	}
	if !s.configured() {
		return platform.NotConfigured("FounderOS Compute", CreditsSetup)
	}
	sc, _ := platform.ScopeFrom(ctx)
	s.mu.Lock()
	if s.lastRefresh == nil {
		s.lastRefresh = map[uuid.UUID]time.Time{}
	}
	if t, ok := s.lastRefresh[sc.WorkspaceID]; ok && s.now().Sub(t) < time.Minute {
		s.mu.Unlock()
		return platform.RateLimited("Credits were read under a minute ago. Try again shortly.")
	}
	s.lastRefresh[sc.WorkspaceID] = s.now()
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	if err := s.PullOnce(ctx); err != nil {
		return err
	}
	r := s.read(ctx)
	if !r.configured {
		return nil
	}
	// This workspace's own snapshot, now, whether or not it has cloud rows.
	return s.snapshot(ctx, r, s.unmapped(ctx, r), s.now())
}

// unmapped sums session credits no workspace's registry matches.
func (s *Service) unmapped(ctx context.Context, r pullRead) *float64 {
	if r.err != nil {
		return nil
	}
	ids, err := s.workspaces(ctx)
	if err == nil {
		ids, err = s.d.ForJob(ctx, "fos-usage-credits", ids)
	}
	if err != nil {
		return nil
	}
	matched := map[string]bool{}
	for _, w := range ids {
		_ = s.d.Tx(platform.JobScope(ctx, w, "fos-usage-credits"), func(ctx context.Context, tx pgx.Tx) error {
			ms, err := loadMachines(ctx, tx)
			for _, m := range ms {
				for _, p := range m.providers {
					matched[p] = true
				}
			}
			return err
		})
	}
	total := 0.0
	for _, ses := range r.sessions {
		if !matched[ses.ComputerID] && ses.CreditsUsed != nil {
			total += *ses.CreditsUsed
		}
	}
	return &total
}
