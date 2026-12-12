package settings_test

import (
	"context"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// TestDemoSeed (W12-12): the world's profile, departments and finished
// onboarding, read back through Settings' own service; refused for a real
// workspace, which gets nothing.
func TestDemoSeed(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("demo-seed")
	demo := fostest.NewDemoWorkspace(t, e.pool, tn.owner, tn.ws)
	w, err := world.Generate(42, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	bg := context.Background()
	if err := settings.DemoSeed(platform.JobScope(bg, tn.ws, "demo.generate"), e.d, w); err == nil {
		t.Fatal("DemoSeed wrote into a real workspace")
	}
	start := time.Now()
	if err := settings.DemoSeed(platform.JobScope(bg, demo, "demo.generate"), e.d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("settings DemoSeed: %s", time.Since(start).Round(time.Millisecond))
	// Twice is fine (Regenerate's rerun of a step).
	if err := settings.DemoSeed(platform.JobScope(bg, demo, "demo.generate"), e.d, w); err != nil {
		t.Fatalf("second run: %v", err)
	}
	as := scope(demo, tn.owner, platform.RoleOwner)
	p, err := e.s.GetProfile(as)
	if err != nil {
		t.Fatal(err)
	}
	if p.Tagline == nil || *p.Tagline != w.Business.Tagline || p.BusinessProfile == nil || len(p.BusinessProfile.Offers) != len(w.Business.Offers) {
		t.Fatalf("profile %+v", p)
	}
	deps, err := e.s.ListDepartments(as)
	if err != nil {
		t.Fatal(err)
	}
	if len(deps) != len(w.Departments) {
		t.Fatalf("departments %d, want %d", len(deps), len(w.Departments))
	}
	for i, d := range deps {
		if d.Name != w.Departments[i].Name {
			t.Errorf("department %d: %s, want %s", i, d.Name, w.Departments[i].Name)
		}
	}
	ob, err := e.s.GetOnboarding(as)
	if err != nil {
		t.Fatal(err)
	}
	if ob.Step != "done" || ob.CompletedAt == nil {
		t.Fatalf("onboarding %+v", ob)
	}
	// The real workspace has none of it.
	rs := scope(tn.ws, tn.owner, platform.RoleOwner)
	if deps, _ := e.s.ListDepartments(rs); len(deps) != 0 {
		t.Fatalf("real workspace departments: %d", len(deps))
	}
	if p, _ := e.s.GetProfile(rs); p.Tagline != nil {
		t.Fatal("real workspace got the profile")
	}
}
