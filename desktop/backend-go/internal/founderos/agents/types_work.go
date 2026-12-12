package agents

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// P5 types: tasks, schedules, deliverables, broadcast, dispatch, activity,
// stats, works-with, connected-to and people (§4 184, §5.2, §5.5).

// Run triggers added in P5.
const (
	TriggerTask      = "task"
	TriggerSchedule  = "schedule"
	TriggerBroadcast = "broadcast"
	TriggerDispatch  = "dispatch"

	ReasonBroadcast = "broadcast"
	ReasonDispatch  = "dispatch"
)

// Task statuses, owners, priorities and horizons.
const (
	TaskOpen    = "open"
	TaskDoing   = "doing"
	TaskBlocked = "blocked"
	TaskDone    = "done"

	OwnerAgent = "agent"
	OwnerMe    = "me"
)

var (
	taskStatuses = map[string]bool{TaskOpen: true, TaskDoing: true, TaskBlocked: true, TaskDone: true}
	priorities   = map[string]bool{"low": true, "normal": true, "high": true}
	horizons     = map[string]bool{"week": true, "month": true, "quarter": true}
)

// Task is one fos_agent_tasks row.
type Task struct {
	ID             uuid.UUID   `json:"id"`
	AgentID        *uuid.UUID  `json:"agent_id"`
	Agent          *AgentRef   `json:"agent"`
	OwnerKind      string      `json:"owner_kind"`
	AssigneeUserID *string     `json:"assignee_user_id"`
	Title          string      `json:"title"`
	Detail         string      `json:"detail"`
	Status         string      `json:"status"`
	Priority       string      `json:"priority"`
	Horizon        *string     `json:"horizon"`
	DueAt          *time.Time  `json:"due_at"`
	StatusAt       time.Time   `json:"status_at"`
	LastRunID      *uuid.UUID  `json:"last_run_id"`
	LastRun        *RunSummary `json:"last_run"`
	Source         string      `json:"source"`
	CreatedBy      string      `json:"created_by"`
	CreatedAt      time.Time   `json:"created_at"`
	UpdatedAt      time.Time   `json:"updated_at"`
}

// TaskInput is POST /agents/tasks and PATCH /agents/tasks/:id.
type TaskInput struct {
	AgentID   *uuid.UUID `json:"agent_id"`
	OwnerKind *string    `json:"owner_kind"`
	Title     *string    `json:"title"`
	Detail    *string    `json:"detail"`
	Status    *string    `json:"status"`
	Priority  *string    `json:"priority"`
	Horizon   *string    `json:"horizon"`
	DueAt     *time.Time `json:"due_at"`

	clear map[string]bool
}

// TaskFilter is GET /agents/tasks.
type TaskFilter struct {
	AgentID   *uuid.UUID
	Status    string
	OwnerKind string
}

// Schedule is one fos_agent_schedules row with its next three run times.
type Schedule struct {
	ID        uuid.UUID   `json:"id"`
	AgentID   uuid.UUID   `json:"agent_id"`
	Agent     *AgentRef   `json:"agent"`
	TaskID    *uuid.UUID  `json:"task_id"`
	Prompt    string      `json:"prompt"`
	Cron      string      `json:"cron"`
	CronText  string      `json:"cron_text"`
	Timezone  string      `json:"timezone"`
	Enabled   bool        `json:"enabled"`
	Mirrored  bool        `json:"mirrored"`
	LastRunAt *time.Time  `json:"last_run_at"`
	LastRunID *uuid.UUID  `json:"last_run_id"`
	NextRunAt *time.Time  `json:"next_run_at"`
	NextRuns  []time.Time `json:"next_runs"`
	CreatedBy string      `json:"created_by"`
	CreatedAt time.Time   `json:"created_at"`
	UpdatedAt time.Time   `json:"updated_at"`

	scheduledJobID *uuid.UUID
	revision       int
}

// ScheduleInput is POST /agents/schedules and PATCH /agents/schedules/:id.
type ScheduleInput struct {
	AgentID  *uuid.UUID `json:"agent_id"`
	TaskID   *uuid.UUID `json:"task_id"`
	Prompt   *string    `json:"prompt"`
	Cron     *string    `json:"cron"`
	Timezone *string    `json:"timezone"`
	Enabled  *bool      `json:"enabled"`
}

// ScheduleList is GET /agents/schedules: the rows plus whether upstream's
// job scheduler is turning (worker: running, paused or unknown).
type ScheduleList struct {
	Items      []Schedule `json:"items"`
	NextCursor *string    `json:"next_cursor"`
	Worker     string     `json:"worker"`
}

// CronPreview is GET /agents/schedules/preview.
type CronPreview struct {
	Valid    bool        `json:"valid"`
	Text     string      `json:"text"`
	NextRuns []time.Time `json:"next_runs"`
	Error    *string     `json:"error"`
}

// Deliverable statuses.
const (
	DeliverablePending  = "pending"
	DeliverableApproved = "approved"
	DeliverableRejected = "rejected"
)

// DeliverableKind is the approval kind a deliverable review uses (X13, §6.7).
const DeliverableKind = "agents.deliverable"

// Deliverable is one fos_deliverables row.
type Deliverable struct {
	ID         uuid.UUID  `json:"id"`
	RunID      uuid.UUID  `json:"run_id"`
	Agent      AgentRef   `json:"agent"`
	TaskID     *uuid.UUID `json:"task_id"`
	Title      string     `json:"title"`
	Summary    string     `json:"summary"`
	Links      []Link     `json:"links"`
	ApprovalID *uuid.UUID `json:"approval_id"`
	Status     string     `json:"status"`
	Reason     *string    `json:"reason"`
	DecidedAt  *time.Time `json:"decided_at"`
	CreatedAt  time.Time  `json:"created_at"`
}

// Broadcast is one fos_broadcasts row with its replies.
type Broadcast struct {
	ID         uuid.UUID        `json:"id"`
	ThreadID   uuid.UUID        `json:"thread_id"`
	MessageID  *uuid.UUID       `json:"message_id"`
	Content    string           `json:"content"`
	CreatedBy  string           `json:"created_by"`
	AgentCount int              `json:"agent_count"`
	ReplyCount int              `json:"reply_count"`
	CreatedAt  time.Time        `json:"created_at"`
	Replies    []BroadcastReply `json:"replies"`
}

// BroadcastReply is one agent's answer to a broadcast.
type BroadcastReply struct {
	RunID     uuid.UUID  `json:"run_id"`
	AgentID   uuid.UUID  `json:"agent_id"`
	AgentName string     `json:"agent_name"`
	Status    string     `json:"status"`
	MessageID *uuid.UUID `json:"message_id"`
	Preview   string     `json:"preview"`
}

// BroadcastResult is POST /agents/broadcast.
type BroadcastResult struct {
	BroadcastID uuid.UUID `json:"broadcast_id"`
	MessageID   uuid.UUID `json:"message_id"`
	AgentCount  int       `json:"agent_count"`
}

// Dispatch target kinds and statuses.
const (
	TargetAgent    = "agent"
	TargetComputer = "computer"

	DispatchAccepted = "accepted"
	DispatchRunning  = "running"
	DispatchDone     = "done"
	DispatchFailed   = "failed"
)

// DispatchInput is POST /agents/dispatch.
type DispatchInput struct {
	Target struct {
		Kind string    `json:"kind"`
		ID   uuid.UUID `json:"id"`
	} `json:"target"`
	Request  string     `json:"request"`
	ThreadID *uuid.UUID `json:"thread_id"`
	Confirm  bool       `json:"confirm"`
}

// Receipt is a dispatch's one receipt ("a receipt always means a change").
type Receipt struct {
	ID         uuid.UUID  `json:"id"`
	Text       string     `json:"text"`
	Href       string     `json:"href"`
	Status     string     `json:"status"`
	TargetKind string     `json:"target_kind"`
	TargetID   uuid.UUID  `json:"target_id"`
	RunID      *uuid.UUID `json:"run_id"`
	TaskID     *uuid.UUID `json:"task_id"`
	MessageID  *uuid.UUID `json:"message_id"`
	Result     string     `json:"result"`
}

// RunReceipt is POST /agents/:id/run and /agents/tasks/:id/run.
type RunReceipt struct {
	RunID   uuid.UUID `json:"run_id"`
	Receipt Receipt   `json:"receipt"`
}

// ActivityItem is one GET /agents/activity row (user turns excluded).
type ActivityItem struct {
	ID       string     `json:"id"`
	Kind     string     `json:"kind"` // run | message | broadcast | decision
	AgentID  *uuid.UUID `json:"agent_id"`
	At       time.Time  `json:"at"`
	Summary  string     `json:"summary"`
	OK       *bool      `json:"ok"`
	RunID    *uuid.UUID `json:"run_id"`
	ThreadID *uuid.UUID `json:"thread_id"`
}

// Stats is GET /agents/stats: each tile is null when its source can't say.
type Stats struct {
	Total     *int `json:"total"`
	Active    *int `json:"active"`
	OpenTasks *int `json:"open_tasks"`
	Schedules *int `json:"schedules"`
	Runs7d    *int `json:"runs_7d"`
	Pending   *int `json:"pending_deliverables"`
}

// WorksWithItem is one GET /agents/:id/works-with row.
type WorksWithItem struct {
	Agent    AgentSummary `json:"agent"`
	Relation string       `json:"relation"` // reports_to | report | department | computer | skill
	Depth    int          `json:"depth"`
	Via      *uuid.UUID   `json:"via"`
}

// MaxWorksWithDepth caps the Works with walk (and the sheet's Back stack).
const MaxWorksWithDepth = 10

// Connection states a granted tool can show (SPEC §6.7), plus none for a
// tool that needs no connection.
const ConnNone = "none"

// ConnectedTool is one granted tool's connection state.
type ConnectedTool struct {
	Name      string  `json:"name"`
	Module    string  `json:"module"`
	Class     string  `json:"class"`
	State     string  `json:"state"` // live | key_saved | error | not_set_up | none
	Slug      *string `json:"slug"`
	Fake      bool    `json:"fake"`
	SetupHref *string `json:"setup_href"`
}

// ConnectedComputer is the agent's computer and its state (M06).
type ConnectedComputer struct {
	ID     uuid.UUID `json:"id"`
	Name   string    `json:"name"`
	Kind   string    `json:"kind"`
	Status string    `json:"status"`
	Href   string    `json:"href"`
}

// Connected is GET /agents/:id/connected.
type Connected struct {
	Tools    []ConnectedTool    `json:"tools"`
	Computer *ConnectedComputer `json:"computer"`
	Model    ModelState         `json:"model"`
}

// Person is one human seated in a department (fos_department_people, R10).
type Person struct {
	ID           uuid.UUID `json:"id"`
	DepartmentID uuid.UUID `json:"department_id"`
	UserID       string    `json:"user_id"`
	Name         *string   `json:"name"`
	Email        *string   `json:"email"`
	Title        string    `json:"title"`
	CreatedAt    time.Time `json:"created_at"`
}

// PersonInput is POST /agents/people.
type PersonInput struct {
	DepartmentID uuid.UUID `json:"department_id"`
	UserID       string    `json:"user_id"`
	Title        string    `json:"title"`
}

// RunDetail is GET /agents/runs/:run_id: the run with its steps.
type RunDetail struct {
	Run
	TaskID     *uuid.UUID `json:"task_id"`
	ScheduleID *uuid.UUID `json:"schedule_id"`
	Steps      []Step     `json:"steps"`
	DurationMS *int64     `json:"duration_ms"`
}

// RunInput is POST /agents/:id/run.
type RunInput struct {
	Prompt  *string    `json:"prompt"`
	TaskID  *uuid.UUID `json:"task_id"`
	Confirm bool       `json:"confirm"`
}

// ModelOption is one GET /agents/models row (llm/prices.go).
type ModelOption struct {
	ID          string   `json:"id"`
	Provider    string   `json:"provider"`
	InputPerM   *float64 `json:"input_per_m"`
	OutputPerM  *float64 `json:"output_per_m"`
	ContextHint *int     `json:"context"`
}

// Models is GET /agents/models: the price table and what each role resolves to.
type Models struct {
	Items []ModelOption     `json:"items"`
	Roles map[string]string `json:"roles"`
	Fake  bool              `json:"fake"`
}

// DockWidth is GET/PUT /threads/dock (M12 user settings, fos_dock_width).
type DockWidth struct {
	Width  int  `json:"width"`
	Stored bool `json:"stored"`
}

// Attachment is one uploaded chat file (POST /threads/attachments).
type Attachment struct {
	StorageKey string `json:"storage_key"`
	Name       string `json:"name"`
	Mime       string `json:"mime"`
	Bytes      int64  `json:"bytes"`
}

// rawJSON is a helper for parts.
type rawJSON = json.RawMessage
