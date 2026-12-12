package home

import (
	"sync"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Provider is one module's part of what Home reads (§4.2). The module
// registers it with Provide; Home calls it only while that module is on.
// Fields left nil are not provided.
type Provider struct {
	// Module is the fos_modules id that owns these sources ("" or a locked
	// module: always on).
	Module       string
	Approvals    contract.Approvals
	Tasks        contract.Tasks
	Runs         contract.Runs
	Deliverables contract.Deliverables
	Compute      contract.Compute
	Renders      contract.Renders
	Brief        contract.StudioBrief
	Usage        contract.Usage
	Team         contract.Team
	Actions      contract.Actions
	Setup        contract.Setup
	Profile      contract.Profile
	Connections  contract.Connections
	// W04 (W04 §6): the business, audience, brain, live agents, burn and
	// the month's model and compute numbers.
	Business    contract.Business
	Audience    contract.Audience
	Brain       contract.Brain
	AgentsLive  contract.AgentsLive
	Burn        contract.Burn
	UsageMonth  contract.UsageMonth
	ConnSummary contract.ConnectionsSummary
}

// Source names, for TestEveryHomeSourceProvided and the module map.
const (
	SrcApprovals    = "approvals"
	SrcTasks        = "tasks"
	SrcRuns         = "runs"
	SrcDeliverables = "deliverables"
	SrcCompute      = "compute"
	SrcRenders      = "renders"
	SrcBrief        = "brief"
	SrcUsage        = "usage"
	SrcTeam         = "team"
	SrcActions      = "actions"
	SrcSetup        = "setup"
	SrcProfile      = "profile"
	SrcConnections  = "connections"
	// W04.
	SrcBusiness    = "business"
	SrcAudience    = "audience"
	SrcBrain       = "brain"
	SrcAgentsLive  = "agents_live"
	SrcBurn        = "burn"
	SrcUsageMonth  = "usage_month"
	SrcConnSummary = "connections_summary"
)

// SourceNames lists every contract Home reads.
var SourceNames = []string{SrcApprovals, SrcTasks, SrcRuns, SrcDeliverables, SrcCompute, SrcRenders, SrcBrief, SrcUsage, SrcTeam,
	SrcActions, SrcSetup, SrcProfile, SrcConnections,
	SrcBusiness, SrcAudience, SrcBrain, SrcAgentsLive, SrcBurn, SrcUsageMonth, SrcConnSummary}

type sourceSet struct {
	mu      sync.RWMutex
	byName  map[string]any
	modules map[string]string // source name -> owning module
	actions []moduleActions
}

type moduleActions struct {
	module string
	a      contract.Actions
}

type sourcesKey struct{}

func sourcesOf(d *platform.Deps) *sourceSet {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(sourcesKey{}); ok {
		return v.(*sourceSet)
	}
	s := &sourceSet{byName: map[string]any{}, modules: map[string]string{}}
	d.Provide(sourcesKey{}, s)
	return s
}

var regMu sync.Mutex

// Provide registers p's sources on d (the spec's d.Home.Provide). A source
// provided twice is replaced; actions add up, one set per module.
func Provide(d *platform.Deps, p Provider) {
	s := sourcesOf(d)
	s.mu.Lock()
	defer s.mu.Unlock()
	set := func(name string, v any, isNil bool) {
		if isNil {
			return
		}
		s.byName[name] = v
		s.modules[name] = p.Module
	}
	set(SrcApprovals, p.Approvals, p.Approvals == nil)
	set(SrcTasks, p.Tasks, p.Tasks == nil)
	set(SrcRuns, p.Runs, p.Runs == nil)
	set(SrcDeliverables, p.Deliverables, p.Deliverables == nil)
	set(SrcCompute, p.Compute, p.Compute == nil)
	set(SrcRenders, p.Renders, p.Renders == nil)
	set(SrcBrief, p.Brief, p.Brief == nil)
	set(SrcUsage, p.Usage, p.Usage == nil)
	set(SrcTeam, p.Team, p.Team == nil)
	set(SrcSetup, p.Setup, p.Setup == nil)
	set(SrcProfile, p.Profile, p.Profile == nil)
	set(SrcConnections, p.Connections, p.Connections == nil)
	set(SrcBusiness, p.Business, p.Business == nil)
	set(SrcAudience, p.Audience, p.Audience == nil)
	set(SrcBrain, p.Brain, p.Brain == nil)
	set(SrcAgentsLive, p.AgentsLive, p.AgentsLive == nil)
	set(SrcBurn, p.Burn, p.Burn == nil)
	set(SrcUsageMonth, p.UsageMonth, p.UsageMonth == nil)
	set(SrcConnSummary, p.ConnSummary, p.ConnSummary == nil)
	if p.Actions != nil {
		for i, a := range s.actions {
			if a.module == p.Module {
				s.actions[i].a = p.Actions
				return
			}
		}
		s.actions = append(s.actions, moduleActions{module: p.Module, a: p.Actions})
		s.byName[SrcActions] = true
		s.modules[SrcActions] = ""
	}
}

// Provided lists the source names registered on d (tests).
func Provided(d *platform.Deps) []string {
	s := sourcesOf(d)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []string
	for _, n := range SourceNames {
		if _, ok := s.byName[n]; ok {
			out = append(out, n)
		}
	}
	return out
}

// ProvidedBy reports the module that registered source name (tests).
func ProvidedBy(d *platform.Deps, name string) string {
	s := sourcesOf(d)
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.modules[name]
}

// snapshot is one request's view of the sources.
type snapshot struct {
	byName  map[string]any
	modules map[string]string
	actions []moduleActions
}

func (s *sourceSet) snapshot() snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := snapshot{byName: map[string]any{}, modules: map[string]string{}, actions: append([]moduleActions(nil), s.actions...)}
	for k, v := range s.byName {
		out.byName[k] = v
	}
	for k, v := range s.modules {
		out.modules[k] = v
	}
	return out
}

func get[T any](s snapshot, name string) (T, string, bool) {
	var zero T
	v, ok := s.byName[name]
	if !ok {
		return zero, "", false
	}
	t, ok := v.(T)
	return t, s.modules[name], ok
}
