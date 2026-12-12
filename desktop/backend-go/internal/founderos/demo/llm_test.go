package demo_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/demo/script"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// TestDemoLLMIsStubEvenWithKey (W12-17, D25): with a real Anthropic key on
// the install, a demo workspace's run goes to the scripted model (no
// provider call, no spend), and the real workspace still gets the provider.
func TestDemoLLMIsStubEvenWithKey(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.LLM.AnthropicKey = "sk-ant-canary-0000000000000000000000" })
	l := llm.From(e.d)
	if l.Provider() != "anthropic" {
		t.Fatalf("the install's provider is %q", l.Provider())
	}
	d := e.turnOn()
	l.SetScripted(&script.Provider{World: func(ctx context.Context) *world.World {
		w, _ := e.s.World(ctx, d)
		return w
	}}) // no streaming pause in the test
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: d, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})
	res, err := l.Run(ctx, llm.Request{System: "You are Atlas.", Messages: []llm.Message{{Role: "user", Content: []llm.Block{{Type: llm.BlockText, Text: "What needs me?"}}}}, Source: llm.Source{Module: "agents"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Provider != "anthropic" || res.CostCents == nil || *res.CostCents != 0 || res.Text == "" {
		t.Fatalf("demo run: provider %s cost %v text %q", res.Provider, res.CostCents, res.Text)
	}
	if _, bad := world.ContainsDenyWord(res.Text); bad {
		t.Fatalf("reply %q", res.Text)
	}
	if !l.StubFor(ctx) || l.ShowsFake(ctx) || l.ProviderFor(ctx) != "anthropic" {
		t.Fatal("the demo scope's model state is wrong")
	}
	real := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
	if l.StubFor(real) {
		t.Fatal("the real workspace lost its provider")
	}
}
