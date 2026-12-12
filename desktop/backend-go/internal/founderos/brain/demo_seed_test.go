package brain_test

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type demoEnv struct {
	d          *platform.Deps
	real, demo uuid.UUID
	owner      fostest.User
	w          *world.World
}

// demoSetup builds an install whose OptimalEngine is configured but
// unreachable (a real engine would refuse every call), so a passing test
// proves the demo workspace's Brain answered from the fake.
func demoSetup(t *testing.T) demoEnv {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(k string) string {
		return map[string]string{"OPTIMAL_ENGINE_URL": "http://127.0.0.1:9", "OPTIMAL_BOOTSTRAP_KEY": "oe_unreachable_key"}[k]
	})
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "brain-demo-secret"
	cfg.TokenEncryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	cfg.Fakes = map[string]bool{"llm": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	owner := fostest.NewUser(t, pool, "brain-demo")
	real := fostest.NewWorkspace(t, pool, owner, "Brain real "+t.Name())
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	w, err := world.Generate(42, d.Now())
	if err != nil {
		t.Fatal(err)
	}
	return demoEnv{d: d, real: real, demo: demo, owner: owner, w: w}
}

func (e demoEnv) userCtx() context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.demo, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})
}

func (e demoEnv) seed(t *testing.T) {
	t.Helper()
	if err := brain.DemoSeed(platform.JobScope(context.Background(), e.demo, "demo.generate"), e.d, e.w); err != nil {
		t.Fatal(err)
	}
}

// TestDemoSeed (W12-12): the corpus lands under the demo workspace's own OE
// workspace; a real scope is refused; a second run gives the same corpus.
func TestDemoSeed(t *testing.T) {
	e := demoSetup(t)
	if err := brain.DemoSeed(platform.JobScope(context.Background(), e.real, "demo.generate"), e.d, e.w); err == nil {
		t.Fatal("DemoSeed ran in a real workspace")
	}
	e.seed(t)
	e.seed(t)
	jctx := platform.JobScope(context.Background(), e.demo, "test")
	l, ok, err := links.From(e.d).Get(jctx)
	if err != nil || !ok || l.OEWorkspaceID == nil {
		t.Fatalf("link %+v %v %v", l, ok, err)
	}
	if n := oe.From(e.d).DemoOE.DemoCount(*l.OEWorkspaceID); n != len(e.w.Docs) {
		t.Fatalf("corpus %d, want %d", n, len(e.w.Docs))
	}
	if _, ok, _ := links.From(e.d).Get(platform.JobScope(context.Background(), e.real, "test")); ok {
		t.Fatal("the real workspace got a brain link from the demo seed")
	}
}

// TestDemoOECorpusSeeded (W12-15): the Brain's own node list shows a node
// per department with its documents.
func TestDemoOECorpusSeeded(t *testing.T) {
	e := demoSetup(t)
	e.seed(t)
	nodes, err := brain.From(e.d).Nodes(e.userCtx())
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, n := range nodes {
		seen[n.Slug] = true
	}
	for _, dep := range e.w.Departments {
		if !seen[dep.Slug] {
			t.Errorf("no node for %s (have %v)", dep.Name, seen)
		}
	}
}

// TestDemoBrainSearchFindsClientBrief (W12-15).
func TestDemoBrainSearchFindsClientBrief(t *testing.T) {
	e := demoSetup(t)
	e.seed(t)
	res, err := brain.From(e.d).Search(e.userCtx(), "Fern Hollow", 10)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, c := range res.Results {
		if c.Title == "Client brief: Fern Hollow Dental" {
			found = true
		}
	}
	if !found {
		t.Fatalf("no client brief in %+v", res.Results)
	}
}

// TestDemoAskCitesDocuments (W12-15): an ask answers from the corpus with
// citations, through the scripted or stub model (never a provider).
func TestDemoAskCitesDocuments(t *testing.T) {
	e := demoSetup(t)
	e.seed(t)
	a, err := brain.From(e.d).AskNow(e.userCtx(), "What is our lead qualification process?")
	if err != nil {
		t.Fatal(err)
	}
	if len(a.Sources) == 0 {
		t.Fatalf("no sources: %+v", a)
	}
	for _, s := range a.Sources {
		if !strings.HasPrefix(s.URI, "optimal://") || s.Title == "" {
			t.Errorf("source %+v", s)
		}
	}
	found := false
	for _, s := range a.Sources {
		if s.Title == "Lead qualification" {
			found = true
		}
	}
	if !found {
		t.Fatalf("the lead qualification SOP isn't cited: %+v", a.Sources)
	}
	// The answer's wording is the model's: in the demo workspace the scripted
	// model (W12-17) writes it; this test's install has none, so the stub does.
}
