package settings_test

// W13-40 (SEC-10): the Desktop and Canopy launchers are off, and stay off, in
// the demo workspace; everywhere else they are ordinary switchable modules.

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

func TestDemoHasNoDesktopOrCanopy(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("w13demo")
	s := settings.From(e.d)
	for _, demo := range []bool{false, true} {
		ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: a.ws, Actor: platform.ActorUser, UserID: a.owner.ID, Role: platform.RoleOwner, Demo: demo})
		items, err := s.ListModules(ctx)
		if err != nil {
			t.Fatal(err)
		}
		seen := 0
		for _, m := range items {
			if m.Module != "desktop" && m.Module != "canopy" {
				continue
			}
			seen++
			if m.Enabled == demo || m.Locked != demo {
				t.Errorf("demo %v: %s enabled %v locked %v", demo, m.Module, m.Enabled, m.Locked)
			}
		}
		if seen != 2 {
			t.Fatalf("demo %v: %d of the two launchers listed", demo, seen)
		}
		_, err = s.SetModule(ctx, "canopy", true)
		if demo && platform.AsError(err).Code != "module_locked" {
			t.Errorf("switching Canopy on in the demo workspace: %v", err)
		}
		if !demo && err != nil {
			t.Errorf("switching Canopy on in a real workspace: %v", err)
		}
	}
}
