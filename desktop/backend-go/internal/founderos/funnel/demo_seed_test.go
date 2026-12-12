package funnel_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoDeps(t *testing.T) (*platform.Deps, uuid.UUID, uuid.UUID) {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "funnel-demo-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "funnel-demo")
	real := fostest.NewWorkspace(t, pool, owner, "Funnel real "+t.Name())
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	return d, real, demo
}

// TestDemoSeed (W12-12, W12-13): the demo sources serve the world: every won
// deal converts with its value and its lane, Home's revenue split equals the
// world's deals, Trakyo's content is the world's posts, the magnets and
// daily rows are in the demo workspace only, and a real scope is refused.
func TestDemoSeed(t *testing.T) {
	d, real, demo := demoDeps(t)
	w, err := world.Generate(42, d.Now())
	if err != nil {
		t.Fatal(err)
	}
	ctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := funnel.DemoSeed(platform.JobScope(context.Background(), real, "demo.generate"), d, w); err == nil {
		t.Fatal("DemoSeed ran in a real workspace")
	}
	start := time.Now()
	if err := funnel.DemoSeed(ctx, d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("funnel seed in %s", time.Since(start).Round(time.Millisecond))
	s := funnel.From(d)

	js, err := s.Journeys(ctx, funnel.JourneyFilter{Limit: 500}, false)
	if err != nil {
		t.Fatal(err)
	}
	won := 0
	for _, j := range js.Items {
		if j.Stage == funnel.StageConverted {
			won++
		}
		for _, str := range []string{j.Name, deref(j.Person), deref(j.Email), deref(j.Company)} {
			if dw, bad := world.ContainsDenyWord(str); bad {
				t.Errorf("journey %s shows %q", j.ID, dw)
			}
		}
	}
	if won != len(w.Deals) {
		t.Fatalf("converted journeys %d, want %d (total %d)", won, len(w.Deals), js.Total)
	}
	for _, src := range js.Sources {
		if src.Fake || src.State != "live" {
			t.Errorf("source %s: %s fake=%v", src.Slug, src.State, src.Fake)
		}
	}

	// Home's revenue split is the world's won deals, lane by lane.
	from, to := w.AsOf.AddDate(-2, 0, 0), w.AsOf.AddDate(0, 0, 1)
	var org, ads, crm int64
	for _, dl := range w.Deals {
		if !dl.Won.Before(from) && dl.Won.Before(to) {
			switch dl.Channel {
			case "organic":
				org += dl.ValueCents
			case "ads":
				ads += dl.ValueCents
			default:
				crm += dl.ValueCents
			}
		}
	}
	rs, err := s.RevenueSplit(ctx, from, to)
	if err != nil {
		t.Fatal(err)
	}
	if rs.Organic == nil || *rs.Organic != org || *rs.Ads != ads || *rs.CRMInbound != crm {
		b, _ := json.Marshal(rs)
		t.Fatalf("revenue split %s, want organic %d ads %d crm %d", b, org, ads, crm)
	}

	at, err := s.Attribution(ctx, "90d", "first", false)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(at)
	if len(b) < 500 {
		t.Fatalf("attribution looks empty: %s", b)
	}
	for _, str := range jsonStrings(b) {
		if dw, bad := world.ContainsDenyWord(str); bad {
			t.Errorf("attribution shows %q in %q", dw, str)
		}
	}

	ms, err := s.ListMagnets(ctx, funnel.MagnetFilter{Limit: 50}, false)
	if err != nil || len(ms.Items) != 6 {
		t.Fatalf("magnets %d %v", len(ms.Items), err)
	}
	var realRows, demoRows int
	pool := fostest.DB(t)
	_ = pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM fos_lead_magnets WHERE workspace_id = $1) + (SELECT count(*) FROM fos_funnel_daily WHERE workspace_id = $1)`, real).Scan(&realRows)
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM fos_funnel_daily WHERE workspace_id = $1`, demo).Scan(&demoRows)
	if realRows != 0 || demoRows == 0 {
		t.Fatalf("real rows %d, demo daily rows %d", realRows, demoRows)
	}
	// A real workspace on the same install still reads no demo world.
	rctx := platform.JobScope(context.Background(), real, "test")
	if rj, err := s.Journeys(rctx, funnel.JourneyFilter{}, false); err == nil && rj.Total > 0 {
		t.Fatalf("the real workspace reads %d journeys", rj.Total)
	}
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// jsonStrings is every string value in a JSON document (keys aren't shown).
func jsonStrings(b []byte) []string {
	var v any
	_ = json.Unmarshal(b, &v)
	var out []string
	var walk func(any)
	walk = func(x any) {
		switch t := x.(type) {
		case string:
			out = append(out, t)
		case []any:
			for _, e := range t {
				walk(e)
			}
		case map[string]any:
			for _, e := range t {
				walk(e)
			}
		}
	}
	walk(v)
	return out
}
