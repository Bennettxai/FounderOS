package usage

// The demo workspace's ledger (W12-12, §3.8): twelve months of usage events
// (each agent run's model call and the computers' hours), the workspace
// budget and two agent budgets, a month of live credit snapshots, and the
// billing account with its paid invoices. It writes only Usage's own
// tables, with the world's timestamps, in the demo workspace's job scope;
// the ledger's own triggers keep the rollups in step, as for any event.

import (
	"context"
	"crypto/sha1"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// demoID is a stable id for one demo row. Agents' ids use the same
// derivation ("agent" + key), so the ledger's agent_id matches the roster.
func demoID(ws uuid.UUID, parts ...any) uuid.UUID {
	return uuid.NewHash(sha1.New(), ws, []byte(fmt.Sprint(parts...)), 5)
}

// DemoSeed writes the ledger, budgets, credits and billing.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Demo rows are written only into the demo workspace.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	ws := sc.WorkspaceID
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := insertDemoEvents(ctx, tx, ws, w.Ledger, "seed"); err != nil {
			return err
		}
		created := w.Business.Founded.Add(72 * time.Hour)
		for _, b := range w.Budgets {
			kind, id := "workspace", (*string)(nil)
			if b.Scope == "agent" {
				kind = "agent"
				s := demoID(ws, "agent", b.Agent).String()
				id = &s
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, period, cap_cents, alert_pct, hard_stop, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, 80, $6, 'owner', $7, $7)
				ON CONFLICT (workspace_id, scope_kind, coalesce(scope_id, ''), period) DO NOTHING`,
				ws, kind, id, b.Period, b.LimitCents, kind == "agent", created); err != nil {
				return fmt.Errorf("budget: %w", err)
			}
		}
		// A month of credit reads: the balance tops up on the 1st and burns
		// down with the computers' hours.
		var hours float64
		for _, s := range w.Sessions {
			if s.Started.After(w.AsOf.AddDate(0, 0, -30)) {
				hours += s.Credits
			}
		}
		for i := 29; i >= 0; i-- {
			at := w.AsOf.AddDate(0, 0, -i).Add(6 * time.Hour)
			bal := 500 - hours*float64(29-i)/30
			start := time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, time.UTC)
			used := hours * float64(29-i) / 30
			if _, err := tx.Exec(ctx, `INSERT INTO fos_credit_snapshots (id, workspace_id, polled_at, state, balance_credits, expires_at,
				period_start, period_end, compute_credits, ai_credits, total_credits, unmapped_credits)
				VALUES ($1, $2, $3, 'live', $4, $5, $6, $7, $8, 0, $8, 0) ON CONFLICT (id) DO NOTHING`,
				demoID(ws, "credits", i, w.AsOf.Unix()), ws, at, bal, start.AddDate(1, 0, 0), start, start.AddDate(0, 1, 0), used); err != nil {
				return fmt.Errorf("credit snapshot: %w", err)
			}
		}
		end := time.Date(w.AsOf.Year(), w.AsOf.Month(), 3, 0, 0, 0, 0, time.UTC)
		if !end.After(w.AsOf) {
			end = end.AddDate(0, 1, 0)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_billing_accounts (workspace_id, stripe_customer_id, subscription_id, price_id, plan, status,
			current_period_end, cancel_at_period_end, livemode, synced_at)
			VALUES ($1, $2, $3, 'price_growth_monthly', $4, $5, $6, false, true, $7)
			ON CONFLICT (workspace_id) DO UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end`,
			ws, "cus_"+demoID(ws, "customer").String()[:14], "sub_"+demoID(ws, "subscription").String()[:14], w.Plan.Name, w.Plan.Status, end, w.AsOf); err != nil {
			return fmt.Errorf("billing account: %w", err)
		}
		for _, inv := range w.Plan.Invoices {
			id := "in_" + demoID(ws, "invoice", inv.Number).String()[:16]
			url := "https://pinecrest.studio/billing/" + inv.Number
			if _, err := tx.Exec(ctx, `INSERT INTO fos_billing_invoices (workspace_id, stripe_invoice_id, number, status, amount_due, amount_paid,
				currency, created_at, hosted_invoice_url, invoice_pdf, synced_at)
				VALUES ($1, $2, $3, 'paid', $4, $4, 'usd', $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
				ws, id, inv.Number, inv.AmountCents, inv.At, url, url+".pdf", w.AsOf); err != nil {
				return fmt.Errorf("invoice: %w", err)
			}
		}
		return nil
	})
}

// insertDemoEvents writes ledger events in one statement. Ids are stable, so
// a rerun writes nothing twice (the table is append-only; the rollup trigger
// fires only for rows actually inserted).
func insertDemoEvents(ctx context.Context, tx pgx.Tx, ws uuid.UUID, evs []world.LedgerEvent, tag string) error {
	n := len(evs)
	ids, at := make([]uuid.UUID, n), make([]time.Time, n)
	kind, unit, module, provider, model := make([]string, n), make([]string, n), make([]string, n), make([]*string, n), make([]*string, n)
	qty, cost, credits := make([]float64, n), make([]float64, n), make([]*float64, n)
	agent := make([]*uuid.UUID, n)
	tin, tout := make([]*int64, n), make([]*int64, n)
	for i, e := range evs {
		ids[i], at[i] = demoID(ws, "usage", tag, e.Kind, e.Agent, e.Computer, e.At.UnixNano(), i), e.At
		kind[i], unit[i], module[i], qty[i], cost[i] = e.Kind, e.Unit, e.Module, e.Quantity, e.CostCents
		if e.Agent != "" {
			a := demoID(ws, "agent", e.Agent)
			agent[i] = &a
		}
		switch e.Kind {
		case "llm":
			p, m := "anthropic", e.Model
			provider[i], model[i] = &p, &m
			ti, to := e.TokensIn, e.TokensOut
			tin[i], tout[i] = &ti, &to
		case "compute":
			p := "miosa"
			c := e.CostCents / 100
			provider[i], credits[i] = &p, &c
		}
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_usage_events (id, workspace_id, at, kind, quantity, unit, cost_cents, credits, agent_id, module, provider, model, tokens_in, tokens_out)
		SELECT e.id, $1, e.at, e.kind, e.qty, e.unit, e.cost, e.credits, e.agent, e.module, e.provider, e.model, e.tin, e.tout
		FROM unnest($2::uuid[], $3::timestamptz[], $4::text[], $5::float8[], $6::text[], $7::float8[], $8::float8[], $9::uuid[], $10::text[],
			$11::text[], $12::text[], $13::bigint[], $14::bigint[])
			AS e(id, at, kind, qty, unit, cost, credits, agent, module, provider, model, tin, tout)
		ON CONFLICT (id) DO NOTHING`,
		ws, ids, at, kind, qty, unit, cost, credits, agent, module, provider, model, tin, tout)
	if err != nil {
		return fmt.Errorf("usage events: %w", err)
	}
	return nil
}

// DemoAdvance adds one day's ledger events: the model calls behind the
// day's runs and the running computers' hours, once per day.
func DemoAdvance(ctx context.Context, d *platform.Deps, w *world.World, day time.Time) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Demo rows are written only into the demo workspace.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var evs []world.LedgerEvent
	if day.Weekday() != time.Saturday && day.Weekday() != time.Sunday {
		seen := map[string]bool{}
		for i := len(w.Runs) - 1; i >= 0 && len(seen) < 6; i-- {
			r := w.Runs[i]
			if seen[r.Agent] || r.Status != "ok" {
				continue
			}
			off := time.Duration(9+len(seen)) * time.Hour
			seen[r.Agent] = true
			evs = append(evs, world.LedgerEvent{At: day.Add(off).Add(r.Duration), Kind: "llm", Agent: r.Agent, Model: r.Model,
				TokensIn: r.TokensIn, TokensOut: r.TokensOut, Quantity: float64(r.TokensIn + r.TokensOut), Unit: "token", CostCents: r.CostCents, Module: "agents"})
		}
	}
	for _, c := range w.Computers {
		if c.Kind == "own_machine" || c.Status != "running" {
			continue
		}
		evs = append(evs, world.LedgerEvent{At: day.Add(18 * time.Hour), Kind: "compute", Agent: c.Agent, Quantity: 6, Unit: "hour",
			CostCents: 6 * float64(c.CentsPerHour), Module: "compute"})
	}
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return insertDemoEvents(ctx, tx, sc.WorkspaceID, evs, "advance:"+day.Format("2006-01-02"))
	})
}
