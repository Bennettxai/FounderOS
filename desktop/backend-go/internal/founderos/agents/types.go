// Package agents is M05 Agents and Chat (spec/modules/M05-agents-chat.md):
// the agent registry, the tool registry every module uses, the agent
// runtime on llm.Run (tool loop, streaming, approvals inline), the team and
// direct threads with their SSE stream, and Conductor routing.
//
// Other modules use:
//   - RegisterTool(d, Tool): add an agent tool (the §7.1 contract; panics at
//     boot on a breach);
//   - RegisterBuiltin(d, BuiltinAgent): a module's own agent (M02's studio);
//   - From(d).AppendSystemMessage(ctx, threadID, msg) (also threads.From):
//     post progress or a receipt into a thread (SPEC §8.1 R4);
//   - ExecClass(running): the R3 class of a command on a computer.
package agents

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Module ids (fos_modules). /agents routes belong to agents, /threads to chat.
const (
	Module     = "agents"
	ChatModule = "chat"
)

// Agent states, tiers, model roles.
const (
	StateActive   = "active"
	StatePaused   = "paused"
	StateArchived = "archived"
)

// Derived statuses (§4: never stored).
const (
	StatusRunning    = "running"
	StatusPaused     = "paused"
	StatusArchived   = "archived"
	StatusNeedsSetup = "needs_setup"
	StatusError      = "error"
	StatusIdle       = "idle"
)

// ConductorKey is the Conductor's builtin_key.
const ConductorKey = "conductor"

// Agent is one fos_agents row as the API returns it.
type Agent struct {
	ID            uuid.UUID   `json:"id"`
	Slug          string      `json:"slug"`
	Name          string      `json:"name"`
	Role          string      `json:"role"`
	DepartmentID  *uuid.UUID  `json:"department_id"`
	Tier          string      `json:"tier"`
	ReportsTo     *uuid.UUID  `json:"reports_to"`
	Charter       string      `json:"charter"`
	Instructions  string      `json:"instructions"`
	ModelRole     string      `json:"model_role"`
	ModelOverride *string     `json:"model_override"`
	ComputerID    *uuid.UUID  `json:"computer_id"`
	OwnerUserID   *string     `json:"owner_user_id"`
	State         string      `json:"state"`
	BuiltinKey    *string     `json:"builtin_key"`
	Builtin       bool        `json:"builtin"`
	MaxSteps      int         `json:"max_steps"`
	LastRunAt     *time.Time  `json:"last_run_at"`
	LastRunOK     *bool       `json:"last_run_ok"`
	CreatedBy     *string     `json:"created_by"`
	CreatedAt     time.Time   `json:"created_at"`
	UpdatedAt     time.Time   `json:"updated_at"`
	Status        string      `json:"status"`
	Tools         []Grant     `json:"tools"`
	Skills        []any       `json:"skills"`   // M08 links skills (P5); empty until then
	Computer      *any        `json:"computer"` // M06 fills it; null until then
	LastRun       *RunSummary `json:"last_run"`
	Avatar        AgentAvatar `json:"avatar"` // W05: the stored choice, else the default
	// 2.2 A §3.7 (migration 336): where its runs work, and the cloud fallback.
	Runner         string  `json:"runner"`
	HarnessPreset  *string `json:"harness_preset"`
	FallbackRunner string  `json:"fallback_runner"`
}

// AgentSummary is one roster row (§5.2).
type AgentSummary struct {
	ID           uuid.UUID   `json:"id"`
	Slug         string      `json:"slug"`
	Name         string      `json:"name"`
	Role         string      `json:"role"`
	DepartmentID *uuid.UUID  `json:"department_id"`
	Tier         string      `json:"tier"`
	Status       string      `json:"status"`
	Builtin      bool        `json:"builtin"`
	SkillsCount  int         `json:"skills_count"`
	ComputerID   *uuid.UUID  `json:"computer_id"`
	LastRunAt    *time.Time  `json:"last_run_at"`
	LastRunOK    *bool       `json:"last_run_ok"`
	Avatar       AgentAvatar `json:"avatar"` // W05: always present
	Runner       string      `json:"runner"` // 2.2 A §3.7: native, harness or miosa
}

// Grant is one tool an agent may use.
type Grant struct {
	ToolName    string  `json:"tool_name"`
	AutoApprove bool    `json:"auto_approve"`
	Locked      bool    `json:"locked"`
	Class       string  `json:"class"`
	Module      string  `json:"module"`
	Known       bool    `json:"known"` // false when the tool's module no longer registers it
	Configured  bool    `json:"configured"`
	SetupHref   *string `json:"setup_href"`
}

// GrantInput is one PUT /agents/:id/tools grant.
type GrantInput struct {
	ToolName    string `json:"tool_name"`
	AutoApprove bool   `json:"auto_approve"`
}

// AgentInput is POST /agents and PATCH /agents/:id. Nil fields are unset;
// on PATCH a JSON null clears a nullable field (Clear lists them).
type AgentInput struct {
	Slug          *string    `json:"slug"`
	Name          *string    `json:"name"`
	Role          *string    `json:"role"`
	DepartmentID  *uuid.UUID `json:"department_id"`
	Tier          *string    `json:"tier"`
	ReportsTo     *uuid.UUID `json:"reports_to"`
	Charter       *string    `json:"charter"`
	Instructions  *string    `json:"instructions"`
	ModelRole     *string    `json:"model_role"`
	ModelOverride *string    `json:"model_override"`
	ComputerID    *uuid.UUID `json:"computer_id"`
	OwnerUserID   *string    `json:"owner_user_id"`
	State         *string    `json:"state"`
	MaxSteps      *int       `json:"max_steps"`
	// 2.2 A §3.11 (Hire agent): Runner, the This Mac preset and the cloud fallback.
	Runner         *string `json:"runner"`
	HarnessPreset  *string `json:"harness_preset"`
	FallbackRunner *string `json:"fallback_runner"`

	clear map[string]bool
}

// AgentFilter is GET /agents.
type AgentFilter struct {
	DepartmentID *uuid.UUID
	Status       string
	Q            string
}

// AgentRef is the agent on a thread or message.
type AgentRef struct {
	ID         uuid.UUID `json:"id"`
	Slug       string    `json:"slug"`
	Name       string    `json:"name"`
	State      string    `json:"state"`
	BuiltinKey *string   `json:"builtin_key"`
}

// Thread kinds.
const (
	KindTeam   = "team"
	KindDirect = "direct"
)

// Thread is one fos_threads row.
type Thread struct {
	ID               uuid.UUID  `json:"id"`
	Kind             string     `json:"kind"`
	Agent            *AgentRef  `json:"agent"`
	OwnerUserID      *string    `json:"owner_user_id"`
	ContextKey       *string    `json:"context_key"`
	Title            string     `json:"title"`
	MemoryEnabled    bool       `json:"memory_enabled"`
	MessageCount     int        `json:"message_count"`
	LastMessageAt    *time.Time `json:"last_message_at"`
	LastCommittedSeq int64      `json:"last_committed_seq"`
	ArchivedAt       *time.Time `json:"archived_at"`
	CreatedAt        time.Time  `json:"created_at"`
	Preview          string     `json:"preview"`
	LastRole         *string    `json:"last_role"`

	agentID *uuid.UUID
	nextSeq int64
}

// Message roles and statuses.
const (
	RoleUser      = "user"
	RoleAssistant = "assistant"
	RoleTool      = "tool"
	RoleReceipt   = "receipt"
	RoleSystem    = "system"

	MsgSent      = "sent"
	MsgStreaming = "streaming"
	MsgDone      = "done"
	MsgFailed    = "failed"
	MsgCancelled = "cancelled"
)

// Route reasons (§6.2).
const (
	ReasonMention   = "mention"
	ReasonConductor = "conductor"
	ReasonKeyword   = "keyword"
	ReasonFallback  = "fallback"
	ReasonDirect    = "direct"
)

// ScreenContext is what the dock sends with a message (§3.1). Summary is
// capped at 4,000 characters and wrapped in the prompt as data.
type ScreenContext struct {
	Route       string   `json:"route"`
	Title       string   `json:"title"`
	SelectedIDs []string `json:"selected_ids"`
	Summary     string   `json:"summary"`
}

// Message is one fos_messages row.
type Message struct {
	ID            uuid.UUID       `json:"id"`
	ThreadID      uuid.UUID       `json:"thread_id"`
	Seq           int64           `json:"seq"`
	Role          string          `json:"role"`
	AuthorUserID  *string         `json:"author_user_id"`
	AgentID       *uuid.UUID      `json:"agent_id"`
	RunID         *uuid.UUID      `json:"run_id"`
	Content       string          `json:"content"`
	Parts         json.RawMessage `json:"parts"`
	RoutedAgentID *uuid.UUID      `json:"routed_agent_id"`
	RouteReason   *string         `json:"route_reason"`
	RouteNote     *string         `json:"route_note"`
	ScreenContext *ScreenContext  `json:"screen_context"`
	Status        string          `json:"status"`
	ErrorCode     *string         `json:"error_code"`
	ErrorMessage  *string         `json:"error_message"`
	EditedAt      *time.Time      `json:"edited_at"`
	CreatedAt     time.Time       `json:"created_at"`
}

// Run triggers and statuses.
const (
	TriggerChat   = "chat"
	TriggerResume = "resume"
	TriggerManual = "manual"

	RunQueued          = "queued"
	RunRunning         = "running"
	RunWaitingApproval = "waiting_approval"
	RunDone            = "done"
	RunFailed          = "failed"
	RunCancelled       = "cancelled"
	// RunInterrupted: the process stopped while the run was queued or running.
	RunInterrupted = "interrupted"
)

// Usage is a run's token and cost totals (cost null when unknown).
type Usage struct {
	TokensIn  int64    `json:"tokens_in"`
	TokensOut int64    `json:"tokens_out"`
	CostCents *float64 `json:"cost_cents"`
}

// Run is one fos_agent_runs row.
type Run struct {
	ID               uuid.UUID  `json:"id"`
	AgentID          uuid.UUID  `json:"agent_id"`
	ThreadID         *uuid.UUID `json:"thread_id"`
	TriggerMessageID *uuid.UUID `json:"trigger_message_id"`
	ReplyMessageID   *uuid.UUID `json:"reply_message_id"`
	ParentRunID      *uuid.UUID `json:"parent_run_id"`
	Trigger          string     `json:"trigger"`
	Status           string     `json:"status"`
	Model            *string    `json:"model"`
	Steps            int        `json:"steps"`
	OK               *bool      `json:"ok"`
	Summary          string     `json:"summary"`
	ErrorCode        *string    `json:"error_code"`
	ErrorMessage     *string    `json:"error_message"`
	Usage            *Usage     `json:"usage"`
	CreatedAt        time.Time  `json:"created_at"`
	StartedAt        *time.Time `json:"started_at"`
	FinishedAt       *time.Time `json:"finished_at"`

	routedReason *string
	createdBy    *string
	visibility   *string
}

// RunSummary is the agent's last run.
type RunSummary struct {
	ID         uuid.UUID  `json:"id"`
	Status     string     `json:"status"`
	Trigger    string     `json:"trigger"`
	OK         *bool      `json:"ok"`
	Summary    string     `json:"summary"`
	StartedAt  *time.Time `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at"`
}

// Step statuses (§4, 182).
const (
	StepOK              = "ok"
	StepError           = "error"
	StepPendingApproval = "pending_approval"
	StepApproved        = "approved"
	StepRejected        = "rejected"
	StepExpired         = "expired"
	StepCancelled       = "cancelled"
)

// Step is one fos_run_steps row.
type Step struct {
	ID            uuid.UUID       `json:"id"`
	RunID         uuid.UUID       `json:"run_id"`
	Seq           int             `json:"seq"`
	Kind          string          `json:"kind"`
	ToolName      *string         `json:"tool_name"`
	ToolUseID     *string         `json:"-"`
	ActionClass   *string         `json:"action_class"`
	Args          json.RawMessage `json:"args"`
	ResultSummary string          `json:"result_summary"`
	Status        string          `json:"status"`
	ApprovalID    *uuid.UUID      `json:"approval_id"`
	MessageID     *uuid.UUID      `json:"message_id"`
	UsageEventID  *uuid.UUID      `json:"usage_event_id"`
	StartedAt     time.Time       `json:"started_at"`
	FinishedAt    *time.Time      `json:"finished_at"`

	reservationID *uuid.UUID
}

// SystemMessage is what a module posts into a thread (R4). Role is system
// (progress, a note) or receipt (a change that happened); default system.
type SystemMessage struct {
	Role    string           `json:"role"`
	Content string           `json:"content"`
	Parts   []map[string]any `json:"parts"`
	AgentID *uuid.UUID       `json:"agent_id"`
	RunID   *uuid.UUID       `json:"run_id"`
	// ForUserID is the thread owner, for callers outside a user request
	// (workers, jobs). A direct thread is visible only to its owner, so a job
	// scope must name whom it posts for; RLS still checks the thread.
	ForUserID string `json:"-"`
}

// PostResult is POST /threads/:id/messages.
type PostResult struct {
	Message Message    `json:"message"`
	RunID   *uuid.UUID `json:"run_id"`
	Stream  string     `json:"stream"`
}

// ThreadContext is GET /threads/context (§5.6): the dock header.
type ThreadContext struct {
	Model          ModelState `json:"model"`
	ConductorState string     `json:"conductor_state"`
	MemoryState    string     `json:"memory_state"`
}

// ModelState is the model chip: provider, model and its honest state.
type ModelState struct {
	Provider *string `json:"provider"`
	Model    *string `json:"model"`
	State    string  `json:"state"`
	Fake     bool    `json:"fake"`
	Setup    *string `json:"setup"`
}

// CommitResult is POST /threads/:id/commit.
type CommitResult struct {
	CorrelationID string   `json:"correlation_id"`
	Segments      []string `json:"segments"`
	Committed     int      `json:"committed"`
	Skipped       bool     `json:"skipped"`
}
