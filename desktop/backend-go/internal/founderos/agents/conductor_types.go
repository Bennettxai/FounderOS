package agents

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// The Conductor's shared vocabulary (2.2 A §3.2 to §3.7). Everything that
// plans, dispatches, runs or reports reads these names; runners (A-20 to
// A-23) and the web build against them, so they change only with the spec.

// Modes (A §3.2): chosen per message, stored on fos_messages.mode.
const (
	ModeAsk   = "ask"
	ModeBuild = "build"
	ModeDo    = "do"
)

// Efforts (A §3.3) and the turn's max_steps each sets.
const (
	EffortLow    = "low"
	EffortMedium = "medium"
	EffortHigh   = "high"
)

// EffortSteps is the turn's max_steps for an effort: 4, 8 or 16 (16 is
// M05's cap).
var EffortSteps = map[string]int{EffortLow: 4, EffortMedium: 8, EffortHigh: 16}

// Runner kinds, RunnerOnWire and the outcomes are runner.go's (A-20).

// Plan statuses (fos_conductor_plans.status, A §5 335).
const (
	PlanProposed  = "proposed"
	PlanRunning   = "running"
	PlanDone      = "done"
	PlanCancelled = "cancelled"
	PlanExpired   = "expired"
)

// Dispatch statuses (fos_dispatches.status, widened by 336). M05's
// DispatchAccepted, DispatchRunning, DispatchDone and DispatchFailed keep
// their meaning; a conductor dispatch adds proposed, cancelled and refused.
const (
	DispatchProposed  = "proposed"
	DispatchCancelled = "cancelled"
	DispatchRefused   = "refused"
)

// Refusal reasons (A §3.6): the full list, in the order the checks run
// where a check gives one. A refused dispatch keeps its row, writes no
// receipt and emits dispatch.refused with the reason.
const (
	RefuseRemoved           = "removed"
	RefuseExpired           = "expired"
	RefuseAgentPaused       = "agent_paused"
	RefuseAgentArchived     = "agent_archived"
	RefuseNotConfigured     = "not_configured"
	RefuseOperatorOnly      = "operator_only"
	RefuseRunnerUnavailable = "runner_unavailable"
	RefuseGuest             = "guest"
	RefuseNotFound          = "not_found"
	RefuseKindMismatch      = "kind_mismatch"
	RefuseWindowCap         = "window_cap"
	RefuseRejected          = "rejected"
	RefuseBudgetExceeded    = "budget_exceeded"
)

// RefusalReasons is every reason fos_dispatches.refuse_reason accepts.
var RefusalReasons = []string{
	RefuseRemoved, RefuseExpired, RefuseAgentPaused, RefuseAgentArchived, RefuseNotConfigured, RefuseOperatorOnly,
	RefuseRunnerUnavailable, RefuseNotFound, RefuseKindMismatch, RefuseWindowCap, RefuseRejected, RefuseBudgetExceeded,
	RefuseGuest,
}

// RefusalText is the plain sentence the thread prints for a refusal.
var RefusalText = map[string]string{
	RefuseRemoved:           "You removed this step.",
	RefuseExpired:           "The plan waited 24 hours without Run plan, so it expired.",
	RefuseAgentPaused:       "The agent is paused.",
	RefuseAgentArchived:     "The agent is archived.",
	RefuseNotConfigured:     "Its runner isn't set up.",
	RefuseOperatorOnly:      "That runner works only in the app on the owner's Mac.",
	RefuseRunnerUnavailable: "Its runner isn't available right now.",
	RefuseGuest:             "A run carrying a guest's text can't go to a local harness.",
	RefuseNotFound:          "Its window isn't there any more, or the Conductor can't use it.",
	RefuseKindMismatch:      "That runner can't work in that kind of window.",
	RefuseWindowCap:         "The space is full (250 windows).",
	RefuseRejected:          "The approval was rejected.",
	RefuseBudgetExceeded:    "It would go over the budget.",
}

// Access levels (fos_conductor_access.level, A §3.5).
const (
	AccessNone  = "none"
	AccessRead  = "read"
	AccessDrive = "drive"
)

// Limits (A §3.3, §3.4, §3.5, §3.6, Q-A9).
const (
	MaxPlanSteps       = 8
	MaxRunningPerPlan  = 4
	MaxQueued          = 5
	MaxWindowRefs      = 4
	MaxStepTask        = 4000
	MaxWindowReadChars = 8000
	MaxTargetParams    = 8 << 10
	BuildPlanTTL       = 24 * time.Hour
)

// DispatchTarget is a step's target: an existing window, or a new window of
// a kind with params (K7 target).
type DispatchTarget struct {
	WindowID *uuid.UUID     `json:"window_id,omitempty"`
	Kind     string         `json:"kind,omitempty"`
	Params   map[string]any `json:"params,omitempty"`
}

// ConductorDispatch is one fos_dispatches row a plan wrote (A §5 336), as
// GET /conductor/dispatches and the runners read it.
type ConductorDispatch struct {
	ID             uuid.UUID       `json:"dispatch_id"`
	PlanID         uuid.UUID       `json:"plan_id"`
	Step           int             `json:"step"`
	ThreadID       uuid.UUID       `json:"thread_id"`
	FromAgentID    uuid.UUID       `json:"from_agent_id"`
	ToAgentID      uuid.UUID       `json:"to_agent_id"`
	Task           string          `json:"task"`
	TargetWindowID *uuid.UUID      `json:"window_id"`
	TargetKind     *string         `json:"target_kind"`
	TargetParams   json.RawMessage `json:"target_params"`
	Runner         string          `json:"runner"`
	Status         string          `json:"status"`
	RefuseReason   *string         `json:"refuse_reason"`
	Outcome        *string         `json:"outcome"`
	ReceiptID      *uuid.UUID      `json:"receipt_id"`
	RunID          *uuid.UUID      `json:"run_id"`
	TaskID         *uuid.UUID      `json:"task_id"`
	Attempt        int             `json:"attempt"`
	CreatedAt      time.Time       `json:"created_at"`
	StartedAt      *time.Time      `json:"started_at"`
	CreatedBy      string          `json:"created_by"`

	spaceID uuid.UUID
}

// Terminal reports whether the dispatch will change no more.
func (d ConductorDispatch) Terminal() bool {
	switch d.Status {
	case DispatchDone, DispatchFailed, DispatchCancelled, DispatchRefused:
		return true
	}
	return false
}
