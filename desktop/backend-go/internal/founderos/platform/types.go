package platform

import (
	"context"
	"strings"

	"github.com/google/uuid"
)

// Role is a workspace member role. Order: owner > admin > manager > member.
// RoleNone is any other upstream role (viewer, guest, custom); it passes
// RequireWorkspace but fails every RequireRole.
type Role int

const (
	RoleNone Role = iota
	RoleMember
	RoleManager
	RoleAdmin
	RoleOwner
)

// ParseRole maps an upstream role string to a Role.
func ParseRole(s string) Role {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "owner":
		return RoleOwner
	case "admin":
		return RoleAdmin
	case "manager":
		return RoleManager
	case "member":
		return RoleMember
	default:
		return RoleNone
	}
}

func (r Role) String() string {
	switch r {
	case RoleOwner:
		return "owner"
	case RoleAdmin:
		return "admin"
	case RoleManager:
		return "manager"
	case RoleMember:
		return "member"
	default:
		return "none"
	}
}

// AtLeast reports whether r meets min.
func (r Role) AtLeast(min Role) bool { return r >= min }

// ActionClass is the gate class every API action and agent tool declares (§6.10).
type ActionClass string

const (
	ClassRead    ActionClass = "read"
	ClassWrite   ActionClass = "write"
	ClassSpend   ActionClass = "spend"
	ClassSend    ActionClass = "send"
	ClassDestroy ActionClass = "destroy"
)

// Valid reports whether c is one of the five classes.
func (c ActionClass) Valid() bool {
	switch c {
	case ClassRead, ClassWrite, ClassSpend, ClassSend, ClassDestroy:
		return true
	}
	return false
}

// ActorKind is who did something.
type ActorKind string

const (
	ActorUser    ActorKind = "user"
	ActorAgent   ActorKind = "agent"
	ActorSystem  ActorKind = "system"
	ActorMachine ActorKind = "machine"
)

// Topic is a §6.5 event topic.
type Topic string

const (
	TopicAgents      Topic = "agents"
	TopicThreads     Topic = "threads"
	TopicApprovals   Topic = "approvals"
	TopicStudio      Topic = "studio"
	TopicCompute     Topic = "compute"
	TopicBrain       Topic = "brain"
	TopicSkills      Topic = "skills"
	TopicUsage       Topic = "usage"
	TopicConnections Topic = "connections"
	TopicContentLab  Topic = "contentlab"
	TopicFunnel      Topic = "funnel"
	TopicSettings    Topic = "settings"
	TopicActivity    Topic = "activity"
)

// Topics lists every topic in §6.5 order.
var Topics = []Topic{
	TopicAgents, TopicThreads, TopicApprovals, TopicStudio, TopicCompute, TopicBrain,
	TopicSkills, TopicUsage, TopicConnections, TopicContentLab, TopicFunnel, TopicSettings,
	TopicActivity,
}

// Valid reports whether t is a known topic.
func (t Topic) Valid() bool {
	for _, k := range Topics {
		if k == t {
			return true
		}
	}
	return false
}

// Scope is who is acting in which workspace. RequireWorkspace, RequireWorker
// and JobScope put it in the request context; WithWorkspaceTx reads it.
type Scope struct {
	WorkspaceID uuid.UUID
	Actor       ActorKind
	UserID      string    // session user (ActorUser)
	Role        Role      // member role (ActorUser)
	MachineID   uuid.UUID // ActorMachine
	MachineRole string    // ActorMachine, e.g. "studio_worker"
	ActorID     string    // agent id for ActorAgent, job name for ActorSystem
	// Demo is the workspace's immutable demo flag (W12, SEC-10): set by
	// RequireWorkspace from IsDemo, and by JobScope from the process cache.
	// Every service client resolves to its fake when it's true.
	Demo bool
}

// ActorRef is the (kind, id) pair written to activity and approval rows.
func (s Scope) ActorRef() (ActorKind, string) {
	switch s.Actor {
	case ActorUser:
		return ActorUser, s.UserID
	case ActorMachine:
		return ActorMachine, s.MachineID.String()
	case ActorAgent:
		return ActorAgent, s.ActorID
	default:
		return ActorSystem, s.ActorID
	}
}

type scopeKey struct{}

// WithScope returns ctx carrying s.
func WithScope(ctx context.Context, s Scope) context.Context {
	return context.WithValue(ctx, scopeKey{}, s)
}

// ScopeFrom returns the scope in ctx.
func ScopeFrom(ctx context.Context) (Scope, bool) {
	s, ok := ctx.Value(scopeKey{}).(Scope)
	return s, ok && s.WorkspaceID != uuid.Nil
}

// JobScope is the context for workers and system jobs: an explicit workspace
// and a system actor. There is no bypass path; a cross-workspace job loops
// over workspaces and calls JobScope for each.
//
// Demo comes from the process cache of the immutable flag (IsDemo fills it,
// and Deps.Start primes it with every demo workspace). A workspace the cache
// hasn't seen yet has Demo false here; the client resolver and the egress
// guard re-check through the database, failing closed.
func JobScope(ctx context.Context, workspaceID uuid.UUID, job string) context.Context {
	demo, _ := cachedDemo(workspaceID)
	return WithScope(ctx, Scope{WorkspaceID: workspaceID, Actor: ActorSystem, ActorID: job, Demo: demo})
}

// AgentScope narrows a user scope to an agent acting for that user.
func AgentScope(ctx context.Context, agentID string) context.Context {
	s, _ := ScopeFrom(ctx)
	s.Actor = ActorAgent
	s.ActorID = agentID
	return WithScope(ctx, s)
}
