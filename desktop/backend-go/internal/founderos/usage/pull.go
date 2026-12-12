package usage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The MIOSA pull (§6.5): one set of reads per install with M06's client
// (credits balance, credits usage, usage sessions), then per workspace with
// cloud rows a credit snapshot, session deltas recorded once each, holds
// settled when a session ends, and the derived hourly fallback for machine
// kinds whose sessions MIOSA doesn't report. The mode (sessions or derived)
// is fixed per machine kind at the first live pull, so the two sources never
// count the same hour.

const (
	modeSessions = "sessions"
	modeDerived  = "derived"
	maxPages     = 20
)

type machine struct {
	id        uuid.UUID
	kind      compute.Kind
	status    string
	providers []string
	assigned  string
	assignID  *string
	rate      *float64
	createdAt time.Time
}

type pullRead struct {
	balance    *miosa.CreditsBalance
	usage      *miosa.CreditsUsage
	sessions   []miosa.UsageSession
	err        error
	requestID  string
	configured bool
}

// configured: the install's MIOSA account is readable. The pull is
// install-level (no workspace scope), so the switch is FOS_FAKES only; it
// never runs for a demo workspace (fos-usage-miosa-pull is a skip job).
func (s *Service) configured() bool {
	return miosa.From(s.d) != nil && (s.d.Clients.InstallFake("miosa") || s.d.Config.MIOSA.APIKey != "")
}

func (s *Service) read(ctx context.Context) pullRead {
	r := pullRead{configured: s.configured() || s.d.InDemo(ctx)}
	if !r.configured {
		return r
	}
	cl := miosa.From(s.d)
	b, err := cl.CreditsBalance(ctx)
	if err != nil {
		r.err = err
		var me *miosa.Error
		if errors.As(err, &me) {
			r.requestID = me.RequestID
		}
		return r
	}
	r.balance = &b
	if u, err := cl.CreditsUsage(ctx); err == nil {
		r.usage = &u
	}
	cursor := ""
	for page := 0; page < maxPages; page++ {
		p, err := cl.UsageSessions(ctx, "", cursor, 100)
		if err != nil {
			r.err = err
			break
		}
		r.sessions = append(r.sessions, p.Sessions...)
		if p.NextCursor == nil || *p.NextCursor == "" || *p.NextCursor == cursor {
			break
		}
		cursor = *p.NextCursor
	}
	return r
}

func loadMachines(ctx context.Context, tx pgx.Tx) ([]machine, error) {
	rows, err := tx.Query(ctx, `SELECT id, kind, status, provider_id, provider_prev_ids, assigned_kind, assigned_id,
		cost_cents_per_hour::float8, created_at FROM fos_computers WHERE kind <> 'own_machine' AND provider_id IS NOT NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []machine
	for rows.Next() {
		var m machine
		var pid string
		var prev []string
		if err := rows.Scan(&m.id, &m.kind, &m.status, &pid, &prev, &m.assigned, &m.assignID, &m.rate, &m.createdAt); err != nil {
			return nil, err
		}
		m.providers = append([]string{pid}, prev...)
		out = append(out, m)
	}
	return out, rows.Err()
}

// PullOnce is fos-usage-miosa-pull (and Refresh).
func (s *Service) PullOnce(ctx context.Context) error {
	r := s.read(ctx)
	ws, err := s.workspaces(ctx)
	if err == nil {
		ws, err = s.d.ForJob(ctx, "fos-usage-miosa-pull", ws)
	}
	if err != nil {
		return err
	}
	// Phase 1: which sessions belong to some workspace (the rest are unmapped).
	matched := map[string]bool{}
	machinesByWS := map[uuid.UUID][]machine{}
	for _, w := range ws {
		var ms []machine
		if err := s.d.Tx(platform.JobScope(ctx, w, "fos-usage-miosa-pull"), func(ctx context.Context, tx pgx.Tx) error {
			var err error
			ms, err = loadMachines(ctx, tx)
			return err
		}); err != nil {
			return err
		}
		machinesByWS[w] = ms
		for _, m := range ms {
			for _, p := range m.providers {
				matched[p] = true
			}
		}
	}
	var unmapped *float64
	if r.err == nil && r.configured {
		total := 0.0
		for _, ses := range r.sessions {
			if !matched[ses.ComputerID] && ses.CreditsUsed != nil {
				total += *ses.CreditsUsed
			}
		}
		unmapped = &total
	}
	for _, w := range ws {
		jctx := platform.JobScope(ctx, w, "fos-usage-miosa-pull")
		if err := s.pullWorkspace(jctx, r, machinesByWS[w], unmapped); err != nil {
			s.d.Log.Warn("usage pull", "workspace", w, "err", err)
		}
	}
	return nil
}

func (s *Service) pullWorkspace(ctx context.Context, r pullRead, ms []machine, unmapped *float64) error {
	now := s.now()
	if !r.configured {
		// Not configured: one not_set_up snapshot a day, nothing else.
		return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var recent int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_credit_snapshots WHERE state = 'not_set_up' AND polled_at > $1`, now.Add(-24*time.Hour)).Scan(&recent); err != nil {
				return err
			}
			if recent > 0 {
				return nil
			}
			_, err := tx.Exec(ctx, `INSERT INTO fos_credit_snapshots (workspace_id, polled_at, state) VALUES (current_setting('app.workspace_id')::uuid, $1, 'not_set_up')`, now)
			return err
		})
	}
	if len(ms) == 0 {
		return nil // only workspaces with cloud rows pull
	}
	if err := s.snapshot(ctx, r, unmapped, now); err != nil {
		return err
	}
	if r.err != nil {
		return nil
	}
	// Ids from before a resize first, so a machine's current id wins: the
	// copy a resize left behind keeps its own (old) id (M06 §6.7).
	byProvider := map[string]*machine{}
	for i := range ms {
		for _, p := range ms[i].providers[1:] {
			byProvider[p] = &ms[i]
		}
	}
	for i := range ms {
		byProvider[ms[i].providers[0]] = &ms[i]
	}
	modes, err := s.modes(ctx, r, ms, byProvider, now)
	if err != nil {
		return err
	}
	cpc := compute.CentsPerCredit()
	for _, ses := range r.sessions {
		m := byProvider[ses.ComputerID]
		if m == nil || modes[m.kind] != modeSessions {
			continue
		}
		if err := s.session(ctx, ses, m, cpc, now); err != nil {
			return err
		}
	}
	for i := range ms {
		if modes[ms[i].kind] == modeDerived {
			if err := s.derived(ctx, &ms[i], now); err != nil {
				return err
			}
		}
	}
	return nil
}

func parseTime(s *string) *time.Time {
	if s == nil || *s == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, *s)
	if err != nil {
		return nil
	}
	return &t
}

func (s *Service) snapshot(ctx context.Context, r pullRead, unmapped *float64, now time.Time) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		if r.err != nil {
			msg := compute.Scrub(platform.AsError(r.err).Message)
			_, err := tx.Exec(ctx, `INSERT INTO fos_credit_snapshots (workspace_id, polled_at, state, error, request_id) VALUES ($1, $2, 'error', $3, $4)`,
				sc.WorkspaceID, now, msg, nullable(r.requestID))
			return err
		}
		var bal *float64
		var exp *time.Time
		if r.balance != nil {
			bal, exp = r.balance.Balance, parseTime(r.balance.ExpiresAt)
		}
		var ps, pe *time.Time
		var cc, ac, tc *float64
		if r.usage != nil {
			ps, pe = parseTime(&r.usage.PeriodStart), parseTime(&r.usage.PeriodEnd)
			cc, ac, tc = r.usage.ComputeCredits, r.usage.AICredits, r.usage.TotalCredits
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_credit_snapshots (workspace_id, polled_at, state, balance_credits, expires_at,
			period_start, period_end, compute_credits, ai_credits, total_credits, unmapped_credits)
			VALUES ($1, $2, 'live', $3, $4, $5, $6, $7, $8, $9, $10)`, sc.WorkspaceID, now, bal, exp, ps, pe, cc, ac, tc, unmapped); err != nil {
			return err
		}
		data := map[string]any{"state": "live", "balance_credits": bal, "polled_at": now}
		if s.d.Clients.InstallFake("miosa") {
			data["state"] = "fake"
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "credits.updated",
			SubjectKind: "credits", Summary: "Read the FounderOS Compute credit balance.", Data: data})
		if err != nil {
			return err
		}
		return s.creditWarnings(ctx, tx, bal, exp, now)
	})
}

// creditWarnings (§6.3): low when the balance covers under 24 h of current
// known burn, once a day; expiry within 7 days, once.
func (s *Service) creditWarnings(ctx context.Context, tx pgx.Tx, bal *float64, exp *time.Time, now time.Time) error {
	sc, _ := platform.ScopeFrom(ctx)
	var burn *float64
	var b float64
	known := false
	rows, err := tx.Query(ctx, `SELECT cost_cents_per_hour::float8 FROM fos_computers WHERE kind <> 'own_machine' AND status = 'running' AND deleted_at IS NULL`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var r *float64
		if err := rows.Scan(&r); err != nil {
			rows.Close()
			return err
		}
		if r != nil {
			b += *r
			known = true
		}
	}
	rows.Close()
	if known {
		burn = &b
	}
	type warn struct{ typ, title, body string }
	var ws []warn
	if bal != nil && burn != nil && *burn > 0 {
		hours := *bal * compute.CentsPerCredit() / *burn
		if hours < 24 && !firedSince(ctx, tx, "credits.low", now.Add(-24*time.Hour)) {
			ws = append(ws, warn{NotifyLow, "Compute credits are running low",
				fmt.Sprintf("%.0f credits left: about %.0f hours at the current burn.", *bal, hours)})
		}
	}
	if exp != nil && exp.Sub(now) < 7*24*time.Hour && exp.After(now) && !firedSince(ctx, tx, "credits.expiring", time.Time{}) {
		ws = append(ws, warn{NotifyExp, "Compute credits expire soon", "The credit balance expires on " + exp.Format("2006-01-02") + "."})
	}
	for _, w := range ws {
		typ := strings.TrimPrefix(w.typ, "fos.")
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: typ, SubjectKind: "credits", Summary: w.body,
			Data: map[string]any{"balance_credits": bal}}); err != nil {
			return err
		}
		w := w
		platform.AfterCommit(ctx, func() {
			fresh := platform.WithScope(context.Background(), sc)
			to, err := s.recipients(fresh, "", "")
			if err != nil {
				return
			}
			s.mu.Lock()
			n := s.notifier
			s.mu.Unlock()
			_, _ = n.Notify(fresh, sc.WorkspaceID, to, w.typ, w.title, w.body, "/usage/credits")
		})
	}
	return nil
}

func firedSince(ctx context.Context, tx pgx.Tx, typ string, since time.Time) bool {
	var n int
	_ = tx.QueryRow(ctx, `SELECT count(*) FROM fos_activity WHERE type = $1 AND at > $2`, typ, since).Scan(&n)
	return n > 0
}

// modes fixes sessions or derived per machine kind at the first live pull.
func (s *Service) modes(ctx context.Context, r pullRead, ms []machine, byProvider map[string]*machine, now time.Time) (map[compute.Kind]string, error) {
	out := map[compute.Kind]string{}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		kinds := map[compute.Kind]bool{}
		for _, m := range ms {
			kinds[m.kind] = true
		}
		for k := range kinds {
			var mode string
			err := tx.QueryRow(ctx, `SELECT module FROM fos_usage_provider_marks WHERE provider = 'miosa' AND ref = $1`, "mode:"+string(k)).Scan(&mode)
			if errors.Is(err, pgx.ErrNoRows) {
				mode = modeDerived
				for _, ses := range r.sessions {
					if m := byProvider[ses.ComputerID]; m != nil && m.kind == k {
						mode = modeSessions
						break
					}
				}
				if _, err := tx.Exec(ctx, `INSERT INTO fos_usage_provider_marks (workspace_id, provider, ref, module, first_seen_at, last_seen_at)
					VALUES ($1, 'miosa', $2, $3, $4, $4) ON CONFLICT DO NOTHING`, sc.WorkspaceID, "mode:"+string(k), mode, now); err != nil {
					return err
				}
			} else if err != nil {
				return err
			}
			out[k] = mode
		}
		return nil
	})
	return out, err
}

func attribution(m *machine) (agent *uuid.UUID, module string, user *string) {
	module = "compute"
	switch m.assigned {
	case "studio":
		module = "studio"
	case "agent":
		if m.assignID != nil {
			if id, err := uuid.Parse(*m.assignID); err == nil {
				agent = &id
			}
		}
	case "person":
		user = m.assignID
	}
	return
}

// session records one session's new credits once and settles the machine's
// hold when the session ends.
func (s *Service) session(ctx context.Context, ses miosa.UsageSession, m *machine, cpc float64, now time.Time) error {
	if ses.CreditsUsed == nil {
		return nil
	}
	ref := "session:" + ses.ID
	var settle *float64
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		agent, module, user := attribution(m)
		if _, err := tx.Exec(ctx, `INSERT INTO fos_usage_provider_marks (workspace_id, provider, ref, computer_id, agent_id, module, user_id, first_seen_at, last_seen_at)
			VALUES ($1, 'miosa', $2, $3, $4, $5, $6, $7, $7) ON CONFLICT DO NOTHING`, sc.WorkspaceID, ref, m.id, agent, module, user, now); err != nil {
			return err
		}
		var mk struct {
			computer *uuid.UUID
			agent    *uuid.UUID
			module   *string
			user     *string
			recorded float64
			seq      int
			closed   bool
			last     time.Time
		}
		if err := tx.QueryRow(ctx, `SELECT computer_id, agent_id, module, user_id, recorded_credits::float8, seq, closed, last_seen_at
			FROM fos_usage_provider_marks WHERE provider = 'miosa' AND ref = $1 FOR UPDATE`, ref).
			Scan(&mk.computer, &mk.agent, &mk.module, &mk.user, &mk.recorded, &mk.seq, &mk.closed, &mk.last); err != nil {
			return err
		}
		if mk.closed {
			return nil
		}
		delta := round4(*ses.CreditsUsed - mk.recorded)
		start, end := parseTime(ses.StartedAt), parseTime(ses.EndedAt)
		if delta > 0 {
			seq := mk.seq + 1
			cost := round4(delta * cpc)
			credits := delta
			hours := 0.0
			if start != nil {
				from := *start
				if mk.seq > 0 && mk.last.After(from) {
					from = mk.last
				}
				to := now
				if end != nil {
					to = *end
				}
				if to.After(from) {
					hours = round4(to.Sub(from).Hours())
				}
			}
			ev := platform.UsageEvent{At: now, Kind: platform.UsageCompute, Quantity: hours, Unit: "hour", CostCents: &cost, Credits: &credits,
				ComputerID: mk.computer, AgentID: mk.agent, Provider: "miosa", ProviderRef: fmt.Sprintf("%s:%d", ref, seq)}
			if mk.module != nil {
				ev.Module = *mk.module
			}
			if mk.user != nil {
				ev.UserID = *mk.user
			}
			if _, err := s.Record(ctx, ev); err != nil && !errors.Is(err, ErrDuplicate) {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_usage_provider_marks SET recorded_credits = $2, seq = $3, last_seen_at = $4 WHERE provider = 'miosa' AND ref = $1`,
				ref, *ses.CreditsUsed, seq, now); err != nil {
				return err
			}
		}
		if end != nil {
			if _, err := tx.Exec(ctx, `UPDATE fos_usage_provider_marks SET closed = true, last_seen_at = $2 WHERE provider = 'miosa' AND ref = $1`, ref, now); err != nil {
				return err
			}
			total := round4(*ses.CreditsUsed * cpc)
			settle = &total
		}
		return nil
	})
	if err != nil || settle == nil {
		return err
	}
	return s.settleHold(ctx, m.id, *settle)
}

// settleHold settles the machine's open hold with the session total (it
// feeds calibration) and releases any other open hold on it.
func (s *Service) settleHold(ctx context.Context, computer uuid.UUID, cents float64) error {
	var ids []uuid.UUID
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM fos_spend_reservations WHERE state = 'held' AND scope->>'computer_id' = $1 ORDER BY created_at`, computer.String())
		if err != nil {
			return err
		}
		ids, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		return err
	}); err != nil {
		return err
	}
	for i, id := range ids {
		r := &platform.Reservation{ID: id}
		if i == 0 {
			v := cents
			if err := s.d.Spend.Settle(ctx, r, &v, nil); err != nil && !errors.Is(err, platform.ErrReservationClosed) {
				return err
			}
			continue
		}
		if err := s.d.Spend.Release(ctx, r); err != nil && !errors.Is(err, platform.ErrReservationClosed) {
			return err
		}
	}
	return nil
}

// derived is the fallback for kinds MIOSA reports no sessions for: one
// event per elapsed UTC hour the machine ran (from M06's status log) x its
// MIOSA-reported rate, or a null cost when it has none ("Not reported").
// provider_ref derived:<computer>:<hour> keeps each hour once.
func (s *Service) derived(ctx context.Context, m *machine, now time.Time) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var since time.Time
		if err := tx.QueryRow(ctx, `SELECT first_seen_at FROM fos_usage_provider_marks WHERE provider = 'miosa' AND ref = $1`, "mode:"+string(m.kind)).Scan(&since); err != nil {
			return err
		}
		since = since.UTC().Truncate(time.Hour)
		type span struct{ from, to time.Time }
		var spans []span
		rows, err := tx.Query(ctx, `SELECT at, to_status FROM fos_computer_status_log WHERE computer_id = $1 ORDER BY at, id`, m.id)
		if err != nil {
			return err
		}
		var open *time.Time
		for rows.Next() {
			var at time.Time
			var to string
			if err := rows.Scan(&at, &to); err != nil {
				rows.Close()
				return err
			}
			if to == "running" && open == nil {
				t := at
				open = &t
			} else if to != "running" && open != nil {
				spans = append(spans, span{*open, at})
				open = nil
			}
		}
		rows.Close()
		if open != nil {
			spans = append(spans, span{*open, now})
		}
		if len(spans) == 0 && m.status == "running" {
			spans = append(spans, span{m.createdAt, now})
		}
		agent, module, user := attribution(m)
		end := now.UTC().Truncate(time.Hour)
		for h := since; h.Before(end); h = h.Add(time.Hour) {
			var secs float64
			for _, sp := range spans {
				a, b := maxT(sp.from, h), minT(sp.to, h.Add(time.Hour))
				if b.After(a) {
					secs += b.Sub(a).Seconds()
				}
			}
			if secs <= 0 {
				continue
			}
			hours := round4(secs / 3600)
			var cost *float64
			if m.rate != nil {
				v := round4(*m.rate * hours)
				cost = &v
			}
			ev := platform.UsageEvent{At: h.Add(time.Hour), Kind: platform.UsageCompute, Quantity: hours, Unit: "hour", CostCents: cost,
				ComputerID: &m.id, AgentID: agent, Module: module, Provider: "miosa", ProviderRef: fmt.Sprintf("derived:%s:%s", m.id, h.Format(time.RFC3339))}
			if user != nil {
				ev.UserID = *user
			}
			if cost != nil {
				credits := round4(*cost / compute.CentsPerCredit())
				ev.Credits = &credits
			}
			if err := insertIfNew(ctx, tx, ev); err != nil {
				return err
			}
		}
		return nil
	})
}

// insertIfNew records ev unless its provider_ref is already in the ledger
// (a savepoint keeps the transaction usable after the unique conflict).
func insertIfNew(ctx context.Context, tx pgx.Tx, ev platform.UsageEvent) error {
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_usage_events WHERE provider = $1 AND provider_ref = $2)`, ev.Provider, ev.ProviderRef).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	_, err := tx.Exec(ctx, `INSERT INTO fos_usage_events (workspace_id, at, kind, quantity, unit, cost_cents, credits, agent_id, computer_id,
		module, user_id, provider, provider_ref) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
		sc.WorkspaceID, ev.At, string(ev.Kind), ev.Quantity, ev.Unit, ev.CostCents, ev.Credits, ev.AgentID, ev.ComputerID,
		nullable(ev.Module), nullable(ev.UserID), ev.Provider, ev.ProviderRef)
	return err
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
