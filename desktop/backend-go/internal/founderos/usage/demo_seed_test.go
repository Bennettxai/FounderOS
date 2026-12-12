package usage_test

import (
	"context"
	"math"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// TestDemoSeed (W12-12, W12-13): the world's ledger, budgets, credits and
// billing, read back through Usage's own services; the spend summary for a
// month equals the sum of that month's seeded events; refused for a real
// workspace, which gets nothing.
func TestDemoSeed(t *testing.T) {
	e := newEnv(t)
	real := e.ws
	demo := fostest.NewDemoWorkspace(t, e.pool, e.owner, real)
	asOf := time.Date(2026, 11, 15, 0, 0, 0, 0, time.UTC) // the env's clock day
	w, err := world.Generate(42, asOf)
	if err != nil {
		t.Fatal(err)
	}
	bg := context.Background()
	if err := usage.DemoSeed(platform.JobScope(bg, real, "demo.generate"), e.d, w); err == nil {
		t.Fatal("DemoSeed wrote into a real workspace")
	}
	jctx := platform.JobScope(bg, demo, "demo.generate")
	start := time.Now()
	if err := usage.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("usage DemoSeed: %d events in %s", len(w.Ledger), time.Since(start).Round(time.Millisecond))
	if err := usage.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatalf("second run: %v", err)
	}
	count := func(q string, args ...any) int {
		var n int
		if err := e.pool.QueryRow(bg, q, args...).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}
	if n := count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, demo); n != len(w.Ledger) {
		t.Fatalf("events %d, want %d (once, after two runs)", n, len(w.Ledger))
	}
	as := platform.WithScope(bg, platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})
	// Last full month: the summary equals the seeded events in it.
	for _, at := range []string{"2026-10-15", "2026-06-15"} {
		p, err := e.u.ParsePeriod(as, "month", at)
		if err != nil {
			t.Fatal(err)
		}
		sum, err := e.u.Summary(as, p)
		if err != nil {
			t.Fatal(err)
		}
		var want float64
		for _, ev := range w.Ledger {
			if !ev.At.Before(p.Start) && ev.At.Before(p.End) {
				want += ev.CostCents
			}
		}
		if want == 0 || math.Abs(sum.Total.KnownCents-want) > 0.5 {
			t.Errorf("%s: summary %.2f cents, events %.2f", p.Label, sum.Total.KnownCents, want)
		}
	}
	bs, err := e.u.ListBudgets(as)
	if err != nil {
		t.Fatal(err)
	}
	if len(bs) != len(w.Budgets) {
		t.Errorf("budgets %d, want %d", len(bs), len(w.Budgets))
	}
	if n := count(`SELECT count(*) FROM fos_credit_snapshots WHERE workspace_id = $1 AND state = 'live'`, demo); n != 30 {
		t.Errorf("credit snapshots %d", n)
	}
	inv, err := e.u.Invoices(as, 50, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(inv.Items) != len(w.Plan.Invoices) {
		t.Errorf("invoices %d, want %d", len(inv.Items), len(w.Plan.Invoices))
	}
	// The real workspace has no ledger.
	if n := count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, real); n != 0 {
		t.Errorf("real workspace events %d", n)
	}
	// The daily advance adds a day once.
	day := time.Date(2026, 11, 16, 0, 0, 0, 0, time.UTC) // a Monday
	actx := platform.JobScope(bg, demo, "demo.advance")
	before := count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, demo)
	for i := 0; i < 2; i++ {
		if err := usage.DemoAdvance(actx, e.d, w, day); err != nil {
			t.Fatal(err)
		}
	}
	if added := count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1`, demo) - before; added == 0 || added > 10 {
		t.Errorf("advance added %d events", added)
	}
	if err := usage.DemoAdvance(platform.JobScope(bg, real, "demo.advance"), e.d, w, day); err == nil {
		t.Fatal("DemoAdvance ran on a real workspace")
	}
}
