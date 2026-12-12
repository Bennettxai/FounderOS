package compute_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoBuild(t *testing.T) (*platform.Deps, uuid.UUID, uuid.UUID, *world.World) {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "compute-demo-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "compute-demo")
	real := fostest.NewWorkspace(t, pool, owner, "Compute real "+t.Name())
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	w, err := world.Generate(42, d.Now())
	if err != nil {
		t.Fatal(err)
	}
	return d, real, demo, w
}

// TestDemoSeed (W12-12): the world's four machines, through the registry's
// own list, with today's statuses; a real scope is refused.
func TestDemoSeed(t *testing.T) {
	d, real, demo, w := demoBuild(t)
	if err := compute.DemoSeed(platform.JobScope(context.Background(), real, "demo.generate"), d, w); err == nil {
		t.Fatal("DemoSeed ran in a real workspace")
	}
	ctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := compute.DemoSeed(ctx, d, w); err != nil {
		t.Fatal(err)
	}
	s := compute.From(d)
	l, err := s.List(ctx, compute.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(l.Items) != len(w.Computers) {
		t.Fatalf("machines %d, want %d", len(l.Items), len(w.Computers))
	}
	if l.Source.State != compute.SourceLive {
		t.Fatalf("source %+v", l.Source)
	}
	byName := map[string]compute.Computer{}
	for _, c := range l.Items {
		byName[c.Name] = c
		if dw, bad := world.ContainsDenyWord(c.Name + " " + c.StatusText); bad {
			t.Errorf("%s shows %q", c.Name, dw)
		}
		if c.ProviderID != nil {
			if dw, bad := world.ContainsDenyWord(*c.ProviderID); bad {
				t.Errorf("provider id %s shows %q", *c.ProviderID, dw)
			}
		}
	}
	want := map[string]compute.Status{"Render box": compute.StatusRunning, "Ops desktop": compute.StatusStopped,
		"Research sandbox": compute.StatusAsleep, "Studio Mac": compute.StatusRunning}
	for n, st := range want {
		if byName[n].Status != st {
			t.Errorf("%s: %s, want %s", n, byName[n].Status, st)
		}
	}
	// A poll against the fake keeps every machine where it is.
	_ = s.PollOnce(context.Background())
	l2, _ := s.List(ctx, compute.Filter{})
	for _, c := range l2.Items {
		if c.Status == compute.StatusGone || c.Status == compute.StatusUnknown {
			t.Errorf("after a poll %s is %s", c.Name, c.Status)
		}
	}
	rl, err := s.List(platform.JobScope(context.Background(), real, "test"), compute.Filter{})
	if err != nil || len(rl.Items) != 0 {
		t.Fatalf("real workspace machines %d %v", len(rl.Items), err)
	}
	// Restart: a fresh fake gets the same machines back.
	f := miosa.ScopedFrom(d).TheFake()
	f.DemoDrop(demo)
	if err := compute.DemoSeedFakes(ctx, d, w); err != nil {
		t.Fatal(err)
	}
	for _, c := range l.Items {
		if c.ProviderID != nil && !f.DemoHas(*c.ProviderID) {
			t.Errorf("%s isn't back on the fake", c.Name)
		}
	}
}

// TestDemoComputersAllFake (W12-08): every demo machine is a fake one: the
// cloud ones live on the MIOSA fake, the Mac has no provider and no worker
// token.
func TestDemoComputersAllFake(t *testing.T) {
	d, _, demo, w := demoBuild(t)
	ctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := compute.DemoSeed(ctx, d, w); err != nil {
		t.Fatal(err)
	}
	f := miosa.ScopedFrom(d).TheFake()
	l, err := compute.From(d).List(ctx, compute.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range l.Items {
		switch c.Kind {
		case compute.KindMac:
			if c.ProviderID != nil {
				t.Errorf("the Mac has a provider id")
			}
		default:
			if c.ProviderID == nil || !f.DemoHas(*c.ProviderID) {
				t.Errorf("%s isn't on the fake", c.Name)
			}
		}
	}
	if !d.Clients.UseFake(ctx, "miosa") {
		t.Fatal("the demo scope's MIOSA client isn't the fake")
	}
	var tokens int
	if err := fostest.DB(t).QueryRow(context.Background(), `SELECT count(*) FROM fos_worker_tokens WHERE workspace_id = $1`, demo).Scan(&tokens); err != nil || tokens != 0 {
		t.Fatalf("worker tokens in the demo workspace: %d %v", tokens, err)
	}
}
