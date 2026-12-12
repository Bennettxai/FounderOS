package canvassync

import (
	"context"
	"encoding/json"
	"sync"
)

// Modules is P's hook into the op validator (P-apps.md §4.2, §6.5; K2
// CP-P5). P registers its module registry at boot with RegisterModules.
//   - Reserved reports a kind that may not be created (whatsapp,
//     user_module in 2.2); a win.create of it is invalid.
//   - ValidateWindow checks a module window's ref ("<module>:<page>") and
//     props.path against the module's routes; an error makes the op invalid.
type Modules interface {
	Reserved(kind string) bool
	ValidateWindow(ref *Ref, props json.RawMessage) error
}

// Ref is K1's window ref: the resource a window shows.
type Ref struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

var (
	hookMu      sync.RWMutex
	modules     Modules = defaultModules{}
	subscribers         = map[int]func(context.Context, Committed){}
	nextSub     int
)

// RegisterModules installs P's module hooks. Passing nil restores the
// default, which refuses the kinds kinds.json marks reserved and checks
// only the shape of a module window's ref and path.
func RegisterModules(m Modules) {
	hookMu.Lock()
	defer hookMu.Unlock()
	if m == nil {
		m = defaultModules{}
	}
	modules = m
}

func currentModules() Modules {
	hookMu.RLock()
	defer hookMu.RUnlock()
	return modules
}

// OnCommitted registers f to run after every successful commit (never for a
// duplicate or a reject), once the transaction has committed
// (platform.AfterCommit). M's room fans out from here (P4) and C can emit
// its canvas SSE event. f must not block. The returned func unregisters it.
func OnCommitted(f func(ctx context.Context, c Committed)) (cancel func()) {
	hookMu.Lock()
	defer hookMu.Unlock()
	id := nextSub
	nextSub++
	subscribers[id] = f
	return func() {
		hookMu.Lock()
		defer hookMu.Unlock()
		delete(subscribers, id)
	}
}

func notify(ctx context.Context, c Committed) {
	hookMu.RLock()
	fs := make([]func(context.Context, Committed), 0, len(subscribers))
	for _, f := range subscribers {
		fs = append(fs, f)
	}
	hookMu.RUnlock()
	for _, f := range fs {
		f(ctx, c)
	}
}
