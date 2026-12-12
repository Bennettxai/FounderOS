package demo

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// registerSeeders lists each module's demo seed in the W12 §3.8 order:
// settings and profile, departments, agents and avatars, the CRM, Funnel and
// Trakyo fakes, Content Lab, Studio, Compute, Brain and skills, usage and
// burn, approvals and notifications. Each lives in its module's
// demo_seed.go and writes through that module's own store.
func registerSeeders(s *Service) {
	d := s.d
	seed := func(name, step string, weight int, fn func(context.Context, *platform.Deps, *world.World) error) {
		s.AddSeeder(Seeder{Name: name, Step: step, Weight: weight, Run: func(ctx context.Context, w *world.World) error { return fn(ctx, d, w) }})
	}
	advance := func(name string, fn func(context.Context, *platform.Deps, *world.World, time.Time) error) {
		s.AddAdvancer(Advancer{Name: name, Run: func(ctx context.Context, w *world.World, day time.Time) error { return fn(ctx, d, w, day) }})
	}
	seed("settings", "Setting up the business profile", 1, settings.DemoSeed)
	seed("agents", "Adding the team and its agents", 6, agents.DemoSeed)
	seed("funnel", "Adding clients, leads and deals", 3, funnel.DemoSeed)
	seed("contentlab", "Adding the accounts and creators the Lab tracks", 1, contentlab.DemoSeed)
	seed("studio", "Adding videos, edits and the library", 8, studio.DemoSeed)
	seed("compute", "Adding the computers", 1, compute.DemoSeed)
	seed("studio.workers", "Connecting the render machines", 1, studio.DemoSeedWorkers)
	seed("brain", "Filling the Brain", 3, brain.DemoSeed)
	seed("skills", "Adding the skills", 1, skills.DemoSeed)
	seed("usage", "Adding a year of usage", 3, usage.DemoSeed)
	advance("agents", agents.DemoAdvance)
	advance("contentlab", contentlab.DemoAdvance)
	advance("studio", studio.DemoAdvance)
	advance("usage", usage.DemoAdvance)
	advance("compute", compute.DemoAdvance)
	fake := func(name string, fn func(context.Context, *platform.Deps, *world.World) error) {
		s.AddFakeSeeder(Seeder{Name: name, Run: func(ctx context.Context, w *world.World) error { return fn(ctx, d, w) }})
	}
	fake("funnel", funnel.DemoSeedFakes)
	fake("compute", compute.DemoSeedFakes)
	fake("brain", brain.DemoSeedFakes)
	fake("contentlab", contentlab.DemoSeedFakes)
	fake("studio", studio.DemoSeedFakes)
	funnel.DemoWorldFor = func(ctx context.Context, ws uuid.UUID) (*world.World, error) { return s.World(ctx, ws) }
	s.AddTeardown(TeardownStep{Name: "fakes", Run: func(ctx context.Context, demo uuid.UUID) error {
		funnel.DemoDrop(demo)
		if m := miosa.ScopedFrom(d); m != nil {
			m.TheFake().DemoDrop(demo)
		}
		if l := links.From(d); l != nil {
			if ln, ok, err := l.Get(ctx); err == nil && ok && ln.OEWorkspaceID != nil {
				if o := oe.From(d); o != nil && o.DemoOE != nil {
					o.DemoOE.DemoDrop(*ln.OEWorkspaceID)
				}
			}
		}
		return nil
	}})
	s.AddTeardown(TeardownStep{Name: "contentlab", Run: func(ctx context.Context, demo uuid.UUID) error { return contentlab.DemoTeardown(ctx, d, demo) }})
	s.AddSeeder(Seeder{Name: "burn", Step: "Adding a year of coding activity", Weight: 3, Run: func(ctx context.Context, w *world.World) error {
		b := burn.From(d)
		if b == nil {
			return nil
		}
		_, err := b.Generate(ctx, burn.GenerateOptions{Seed: w.Seed, Days: 365})
		return err
	}})
	s.AddAdvancer(Advancer{Name: "burn", Run: func(ctx context.Context, w *world.World, day time.Time) error {
		b := burn.From(d)
		if b == nil {
			return nil
		}
		_, err := b.Generate(ctx, burn.GenerateOptions{Seed: w.Seed + int64(day.YearDay()), Days: 1})
		return err
	}})
}
