package demo

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/demo/script"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Wire connects the demo workspace to the rest of FounderOS (founderos.Build,
// after every module is attached): the world's account labels for
// Connections and the service health, the upstream gate, the storage
// teardown, and each module's seed in the order W12 §3.8 sets.
func Wire(d *platform.Deps) *Service {
	s := Attach(d)
	label := func(ctx context.Context, slug string) string {
		sc, ok := platform.ScopeFrom(ctx)
		if !ok {
			return ""
		}
		w, err := s.World(ctx, sc.WorkspaceID)
		if err != nil {
			return ""
		}
		if v, ok := w.Connections[slug]; ok {
			return v
		}
		return w.Connections["_default"]
	}
	d.Services.SetDemoDetail(label)
	connections.From(d).SetDemoAccounts(func(ctx context.Context) map[string]string {
		sc, ok := platform.ScopeFrom(ctx)
		if !ok {
			return nil
		}
		w, err := s.World(ctx, sc.WorkspaceID)
		if err != nil {
			return nil
		}
		return w.Connections
	})
	s.InstallGate()
	// D25: a demo workspace's model calls go to the scripted model, never a
	// provider, whatever keys exist.
	if l := llm.From(d); l != nil {
		l.SetScripted(&script.Provider{Pace: 25 * time.Millisecond, World: func(ctx context.Context) *world.World {
			sc, ok := platform.ScopeFrom(ctx)
			if !ok {
				return nil
			}
			w, err := s.World(ctx, sc.WorkspaceID)
			if err != nil {
				return nil
			}
			return w
		}})
	}
	s.AddTeardown(TeardownStep{Name: "storage", Run: func(ctx context.Context, demo uuid.UUID) error {
		st := storage.From(d)
		if st == nil {
			return nil
		}
		l, ok := st.Backend().(*storage.Local)
		if !ok {
			return errors.New("this storage backend can't delete a workspace prefix yet")
		}
		dir := filepath.Join(l.Root(), demo.String())
		if filepath.Dir(dir) != filepath.Clean(l.Root()) {
			return errors.New("refusing to delete outside the storage root")
		}
		if err := os.RemoveAll(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}})
	registerSeeders(s)
	return s
}
