package platform

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Modules lists every fos_modules id in sidebar order (SPEC §7.3).
var Modules = []string{
	"home", "chat", "studio", "contentlab", "funnel", "agents", "skills", "compute",
	"desktop", "canopy", // W13: the Desktop and Canopy launchers (migration 270)
	"brain", "connections", "usage", "blueprint", "settings",
}

// LockedModules can't be switched off: every Set up link points at
// Connections, and Home and Settings are how you get back (§7.3, M12 Q5).
var LockedModules = map[string]bool{"home": true, "settings": true, "connections": true}

// KnownModule reports whether m is a fos_modules id.
func KnownModule(m string) bool {
	for _, k := range Modules {
		if k == m {
			return true
		}
	}
	return false
}

// SwitchableModule reports whether Settings can switch m off.
func SwitchableModule(m string) bool { return KnownModule(m) && !LockedModules[m] }

// moduleCacheTTL keeps RequireModule from reading fos_modules on every call.
// A toggle clears the workspace's entry at once (ForgetModules).
const moduleCacheTTL = 5 * time.Second

type moduleCache struct {
	mu sync.Mutex
	m  map[uuid.UUID]moduleCacheEntry
}

type moduleCacheEntry struct {
	at  time.Time
	off map[string]bool
}

var modCache = &moduleCache{m: map[uuid.UUID]moduleCacheEntry{}}

// ForgetModules drops the cached module switches for ws (call after a toggle).
func ForgetModules(ws uuid.UUID) {
	modCache.mu.Lock()
	delete(modCache.m, ws)
	modCache.mu.Unlock()
}

// DisabledModules returns the modules switched off in the scope's workspace.
func (d *Deps) DisabledModules(ctx context.Context) (map[string]bool, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return nil, ErrNoScope
	}
	modCache.mu.Lock()
	e, hit := modCache.m[s.WorkspaceID]
	modCache.mu.Unlock()
	if hit && time.Since(e.at) < moduleCacheTTL {
		return e.off, nil
	}
	off := map[string]bool{}
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT module FROM fos_modules WHERE workspace_id = $1 AND NOT enabled`, s.WorkspaceID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m string
			if err := rows.Scan(&m); err != nil {
				return err
			}
			if !LockedModules[m] {
				off[m] = true
			}
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	if d.InDemo(ctx) {
		for m := range DemoOffModules {
			off[m] = true
		}
	}
	modCache.mu.Lock()
	modCache.m[s.WorkspaceID] = moduleCacheEntry{at: time.Now(), off: off}
	modCache.mu.Unlock()
	return off, nil
}

// DemoOffModules are off, and can't be switched on, in a demo workspace
// (W13-40, W12 Q5, W12-29): the Desktop and Canopy launchers reach this
// Mac's own shell and upstream work that can't honour the demo flag, and
// Canopy's runtimes spend real tokens. Settings lists them off and locked,
// and RequireModule answers 404 on their session routes there.
var DemoOffModules = map[string]bool{"desktop": true, "canopy": true}

// ModuleEnabled reports whether module is on in the scope's workspace. Locked
// and non-module ids are always on.
func (d *Deps) ModuleEnabled(ctx context.Context, module string) (bool, error) {
	if !SwitchableModule(module) {
		return true, nil
	}
	off, err := d.DisabledModules(ctx)
	if err != nil {
		return false, err
	}
	return !off[module], nil
}

// RequireModule answers 404 on a module's routes while Settings has it
// switched off (§7.3, M12-B08). Routes.Handle adds it to every session route
// of a switchable module, so modules don't call it themselves.
func RequireModule(d *Deps, module string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if d == nil || d.DB == nil {
			c.Next()
			return
		}
		on, err := d.ModuleEnabled(c.Request.Context(), module)
		if err != nil {
			if errors.Is(err, ErrNoScope) {
				Fail(c, Unauthorized("unauthenticated", "Sign in to continue."))
				return
			}
			Fail(c, Internal(fmt.Errorf("module switch: %w", err)))
			return
		}
		if !on {
			Fail(c, NotFound())
			return
		}
		c.Next()
	}
}
