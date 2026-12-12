package platform_test

// W12-04 (TestEveryClientResolvesToFakeForDemo, W01's
// TestDemoScopeResolvesEveryClientToFake) and W12-10 (TestDemoHealthLive,
// TestRealWorkspaceStaysHonest), on the full FounderOS build.

import (
	"context"
	"reflect"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// canaryEnv is a real-shaped key for every service, so a real workspace
// would call out, with FOS_FAKES unset.
var canaryEnv = map[string]string{
	"ANTHROPIC_API_KEY":     "sk-ant-canary-0000000000000000000000",
	"LLM_GATEWAY_URL":       "https://gateway.canary.invalid/v1",
	"LLM_GATEWAY_KEY":       "gw-canary-000000000000",
	"FOS_MIOSA_API_KEY":     "msk_canary_000000000000000000",
	"MIOSA_BASE_URL":        "https://api.miosa.canary.invalid/api/v1",
	"OPTIMAL_ENGINE_URL":    "https://oe.canary.invalid",
	"OPTIMAL_BOOTSTRAP_KEY": "oe-canary-000000000000",
	"CINTEL_URL":            "https://cintel.canary.invalid",
	"CINTEL_INTERNAL_KEY":   "ck-canary-000000000000",
	"STRIPE_SECRET_KEY":     "sk_live_canary000000000000000000",
	"ZERNIO_API_KEY":        "zk_canary_000000000000",
	"APIFY_TOKEN":           "apify_api_canary000000000000",
	"ATTIO_API_KEY":         "attio-canary-000000000000",
	"GHL_API_KEY":           "ghl-canary-000000000000",
	"TRAKYO_API_KEY":        "trk-canary-000000000000",
}

func canaryBuild(t *testing.T) (*platform.Deps, demoWS) {
	t.Helper()
	for k, v := range canaryEnv {
		t.Setenv(k, v)
	}
	t.Setenv("FOS_FAKES", "")
	pool := fostest.DB(t)
	cfg := platform.LoadConfig()
	cfg.StorageDir = t.TempDir()
	if len(cfg.Fakes) != 0 {
		t.Fatalf("FOS_FAKES is on: %v", cfg.Fakes)
	}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "w12-resolver")
	real := fostest.NewWorkspace(t, pool, owner, "w12-resolver-real")
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	return d, demoWS{real: real, demo: demo, owner: owner}
}

type demoWS struct {
	real, demo uuid.UUID
	owner      fostest.User
}

func same(a, b any) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	va, vb := reflect.ValueOf(a), reflect.ValueOf(b)
	if va.Type() != vb.Type() {
		return false
	}
	switch va.Kind() {
	case reflect.Func, reflect.Pointer, reflect.Map, reflect.Chan, reflect.UnsafePointer:
		return va.Pointer() == vb.Pointer()
	}
	if va.Type().Comparable() {
		return a == b
	}
	return reflect.DeepEqual(a, b)
}

// TestEveryClientResolvesToFakeForDemo iterates the registry with every real
// key set and FOS_FAKES unset: a demo scope (user, agent or job) always gets
// each service's fake, and the real workspace never does.
func TestEveryClientResolvesToFakeForDemo(t *testing.T) {
	d, ws := canaryBuild(t)
	reg := d.Clients.Registered()
	if len(reg) != len(platform.ServiceSlugs) {
		t.Fatalf("registered %v, want every one of %v", reg, platform.ServiceSlugs)
	}
	base := context.Background()
	demoScopes := map[string]context.Context{
		"user":  platform.WithScope(base, platform.Scope{WorkspaceID: ws.demo, Actor: platform.ActorUser, UserID: ws.owner.ID, Role: platform.RoleOwner, Demo: true}),
		"agent": platform.AgentScope(platform.WithScope(base, platform.Scope{WorkspaceID: ws.demo, Actor: platform.ActorUser, UserID: ws.owner.ID, Demo: true}), uuid.NewString()),
		"job":   platform.JobScope(base, ws.demo, "demo.advance"),
		// A scope that hasn't learned the flag still resolves to the fake.
		"uncached": platform.WithScope(base, platform.Scope{WorkspaceID: ws.demo, Actor: platform.ActorSystem, ActorID: "test"}),
	}
	realCtx := platform.JobScope(base, ws.real, "platform.sweep")
	for _, slug := range reg {
		fake := d.Clients.FakeOf(slug)
		if fake == nil {
			t.Errorf("%s: no fake", slug)
			continue
		}
		for name, ctx := range demoScopes {
			if !d.Clients.UseFake(ctx, slug) {
				t.Errorf("%s: %s demo scope doesn't use the fake", slug, name)
			}
			if got := d.Clients.Resolve(ctx, slug); !same(got, fake) {
				t.Errorf("%s: %s demo scope resolved to %T, not the fake", slug, name, got)
			}
		}
		if d.Clients.UseFake(realCtx, slug) {
			t.Errorf("%s: the real workspace uses the fake with real keys and FOS_FAKES unset", slug)
		}
		if got := d.Clients.Resolve(realCtx, slug); got != nil && same(got, fake) {
			t.Errorf("%s: the real workspace resolved to the fake", slug)
		}
	}
}

// TestDemoScopeResolvesEveryClientToFake is W01-SEC-10b's name.
func TestDemoScopeResolvesEveryClientToFake(t *testing.T) { TestEveryClientResolvesToFakeForDemo(t) }

// TestDemoHealthLive (W12-10): in the demo workspace every service shows live
// and never fake, and "Fakes on" is off, even with FOS_FAKES on.
func TestDemoHealthLive(t *testing.T) {
	t.Setenv("FOS_FAKES", "llm,miosa,oe,cintel,stripe,zernio,apify,worker,drive")
	pool := fostest.DB(t)
	cfg := platform.LoadConfig()
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "w12-health")
	real := fostest.NewWorkspace(t, pool, owner, "w12-health-real")
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner, Demo: true})
	sys := d.System(ctx, true)
	if sys.FakesOn || len(sys.Fakes) != 0 {
		t.Fatalf("demo workspace: fakes_on %v %v", sys.FakesOn, sys.Fakes)
	}
	if len(sys.Services) < 8 {
		t.Fatalf("only %d services", len(sys.Services))
	}
	for _, h := range sys.Services {
		if h.State != platform.StateLive || h.Fake || h.Scenario != "" || h.Setup != "" {
			t.Errorf("demo %s: %+v", h.Service, h)
		}
	}
}

// TestRealWorkspaceStaysHonest (W12-10): the same install, a real workspace:
// fakes still say so and never show live.
func TestRealWorkspaceStaysHonest(t *testing.T) {
	t.Setenv("FOS_FAKES", "llm,miosa,oe")
	pool := fostest.DB(t)
	cfg := platform.LoadConfig()
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "w12-honest")
	real := fostest.NewWorkspace(t, pool, owner, "w12-honest-real")
	_ = fostest.NewDemoWorkspace(t, pool, owner, real) // a demo workspace exists beside it
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: real, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner})
	sys := d.System(ctx, true)
	if !sys.FakesOn || len(sys.Fakes) != 3 {
		t.Fatalf("real workspace: fakes_on %v %v", sys.FakesOn, sys.Fakes)
	}
	for _, h := range sys.Services {
		switch h.Service {
		case "llm", "miosa", "oe":
			if !h.Fake || h.State == platform.StateLive {
				t.Errorf("real %s: a fake shows %s fake=%v", h.Service, h.State, h.Fake)
			}
		}
		if h.State == platform.StateLive && h.Fake {
			t.Errorf("real %s: live and fake", h.Service)
		}
	}
}
