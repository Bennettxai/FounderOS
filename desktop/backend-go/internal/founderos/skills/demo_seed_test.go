package skills_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// TestDemoSeed (W12-12): the world's 36 skills, live, through the skills
// service's own list; a real scope is refused and gets none.
func TestDemoSeed(t *testing.T) {
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "skills-demo-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "skills-demo")
	real := fostest.NewWorkspace(t, pool, owner, "Skills real "+t.Name())
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	w, err := world.Generate(42, d.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := skills.DemoSeed(platform.JobScope(context.Background(), real, "demo.generate"), d, w); err == nil {
		t.Fatal("DemoSeed ran in a real workspace")
	}
	ctx := platform.JobScope(context.Background(), demo, "demo.generate")
	if err := skills.DemoSeed(ctx, d, w); err != nil {
		t.Fatal(err)
	}
	s := skills.From(d)
	list, _, err := s.List(ctx, skills.ListFilter{Status: "all"}, platform.Page{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != len(w.Skills) {
		t.Fatalf("skills %d, want %d", len(list), len(w.Skills))
	}
	domains := map[string]bool{}
	for _, sk := range list {
		domains[sk.Domain] = true
		if sk.Status != "live" {
			t.Errorf("%s is %s", sk.Slug, sk.Status)
		}
		if dw, bad := world.ContainsDenyWord(sk.Name + " " + sk.Description); bad {
			t.Errorf("%s shows %q", sk.Slug, dw)
		}
	}
	if len(domains) != 8 {
		t.Fatalf("domains %d, want 8", len(domains))
	}
	rl, _, err := s.List(platform.JobScope(context.Background(), real, "test"), skills.ListFilter{Status: "all"}, platform.Page{Limit: 100})
	if err != nil || len(rl) != 0 {
		t.Fatalf("real workspace skills %d %v", len(rl), err)
	}
}
