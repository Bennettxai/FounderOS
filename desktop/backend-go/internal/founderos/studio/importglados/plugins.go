package importglados

import (
	"context"
	"sort"
	"sync"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Plug-ins (W09-63): the importer's entity list is a registry. Another
// module registers an entity (W04's burn registers usage) and gets the
// guarded read-only source, the run's scope and its own report section, and
// no other handle on the file, so the statement guard covers it too.

// PluginInput is everything a plug-in gets.
type PluginInput struct {
	// Source is the guarded snapshot: SELECT only.
	Source *Source
	// Ctx carries the run's scope: platform.JobScope(ws, "import:glados").
	Ctx       context.Context
	Workspace uuid.UUID
	As        string
	Apply     bool
	// Tx runs fn in a workspace transaction under the run's scope (fos_app, FORCE RLS).
	Tx func(fn func(ctx context.Context, tx pgx.Tx) error) error
	// Report is the plug-in's own section of the run's report.
	Report *Entity
}

// Plugin imports one entity.
type Plugin func(in PluginInput) error

type registry struct {
	mu sync.Mutex
	m  map[string]Plugin
}

var plugins = &registry{m: map[string]Plugin{}}

// Register adds an entity to the import (W04-11 registers "usage"). A
// registered entity joins the default --only set.
func Register(name string, p Plugin) {
	plugins.mu.Lock()
	defer plugins.mu.Unlock()
	plugins.m[name] = p
}

// Unregister removes an entity (tests).
func Unregister(name string) {
	plugins.mu.Lock()
	defer plugins.mu.Unlock()
	delete(plugins.m, name)
}

func (r *registry) names() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]string, 0, len(r.m))
	for k := range r.m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (r *registry) get(name string) (Plugin, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.m[name]
	return p, ok
}

// knownPlugins are entities other workstreams have said they'll register;
// until they do, the report lists them as not in this build.
var knownPlugins = []string{"usage"}

// DefaultOnly is the default --only set with every registered plug-in.
func DefaultOnly() []string {
	out := append([]string{}, DefaultEntities...)
	return append(out, plugins.names()...)
}
