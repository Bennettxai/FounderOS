package agents

import (
	"context"
	"sync"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Bridges to M06 (compute) and M10 (connections). Those modules may import
// this package (M06's exec tool uses ExecClass), so M05 never imports them:
// package founderos wires an adapter in at boot (agent_tools.go).

// ComputerInfo is what dispatch and Connected to need about a computer.
type ComputerInfo struct {
	ID      uuid.UUID
	Name    string
	Kind    string // miosa_computer | miosa_sandbox | own_machine
	Status  string // M06's status word (running, asleep, stopped, ...)
	Cloud   bool
	Running bool
}

// ExecOutput is a command's result on a computer (output capped by M06).
type ExecOutput struct {
	ExitCode  int
	Stdout    string
	Stderr    string
	Truncated bool
}

// ComputeBridge is M06's service interface as M05 uses it.
type ComputeBridge interface {
	// Computer looks one up in the caller's workspace (404 when it isn't there).
	Computer(ctx context.Context, id uuid.UUID) (ComputerInfo, error)
	// FindByName finds a computer by its exact name, case folded (404 when none).
	FindByName(ctx context.Context, name string) (ComputerInfo, error)
	// Exec runs cmd on a running cloud computer as the scope's actor.
	Exec(ctx context.Context, sc platform.Scope, id uuid.UUID, cmd string, timeoutSec int) (ExecOutput, error)
}

// ConnectionState is M10's honest state of one catalogue entry.
type ConnectionState struct {
	State string // live | key_saved | error | not_set_up
	Fake  bool
	Href  string
}

// ConnectionsBridge is M10's Status as M05 uses it.
type ConnectionsBridge func(ctx context.Context, slug string) (ConnectionState, error)

// SkillsBridge is M08's skills registry as M05 uses it (M08 wires itself
// in at Attach with UseSkills; until then agents have no skills).
type SkillsBridge interface {
	// PromptIndex is the agent's skills index for its system prompt ("" when
	// it has none): linked, non-archived skills, most-run first, capped.
	PromptIndex(ctx context.Context, agentID uuid.UUID) (string, error)
	// AgentSkills fills Agent.skills.
	AgentSkills(ctx context.Context, agentID uuid.UUID) ([]any, error)
	// SkillCounts fills AgentSummary.skills_count.
	SkillCounts(ctx context.Context) (map[uuid.UUID]int, error)
}

type bridgeKey struct{}

var bridgeMu sync.Mutex

type bridges struct {
	mu          sync.RWMutex
	compute     ComputeBridge
	connections ConnectionsBridge
	skills      SkillsBridge
}

func bridgesOf(d *platform.Deps) *bridges {
	if v, ok := d.Lookup(bridgeKey{}); ok {
		return v.(*bridges)
	}
	bridgeMu.Lock()
	defer bridgeMu.Unlock()
	if v, ok := d.Lookup(bridgeKey{}); ok {
		return v.(*bridges)
	}
	b := &bridges{}
	d.Provide(bridgeKey{}, b)
	return b
}

// UseCompute wires M06 in (package founderos calls it at boot).
func UseCompute(d *platform.Deps, c ComputeBridge) {
	b := bridgesOf(d)
	b.mu.Lock()
	b.compute = c
	b.mu.Unlock()
}

// UseConnections wires M10 in (package founderos calls it at boot).
func UseConnections(d *platform.Deps, c ConnectionsBridge) {
	b := bridgesOf(d)
	b.mu.Lock()
	b.connections = c
	b.mu.Unlock()
}

func (s *Service) compute() ComputeBridge {
	b := bridgesOf(s.d)
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.compute
}

func (s *Service) connections() ConnectionsBridge {
	b := bridgesOf(s.d)
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.connections
}

// UseSkills wires M08 in (skills.Attach calls it).
func UseSkills(d *platform.Deps, b SkillsBridge) {
	bs := bridgesOf(d)
	bs.mu.Lock()
	bs.skills = b
	bs.mu.Unlock()
}

func (s *Service) skills() SkillsBridge {
	b := bridgesOf(s.d)
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.skills
}
