// Package compute is M06 Compute (spec/modules/M06-compute.md): the one
// registry of every machine a workspace can put work on (SPEC §8.1 R1):
// cloud computers, cloud sandboxes and the owner's own Macs. Go is the only
// caller of MIOSA; Macs call Go (heartbeat), never the other way round.
//
// This package builds the `thin` items: the registry and its status words,
// the lifecycle actions behind confirm-with-cost and the spend gate, the
// desktop viewer link, machine tokens and the heartbeat, the install script,
// the poll, track, sweep, idle and keepalive jobs, and the Go Service other
// modules call (M02 Studio workers, M05 dispatch).
package compute

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Module is the fos_modules id.
const Module = "compute"

// Kind is a registry row's kind.
type Kind string

const (
	KindComputer Kind = "miosa_computer" // full Linux desktop
	KindSandbox  Kind = "miosa_sandbox"  // headless VM with a time to live
	KindMac      Kind = "own_machine"    // the owner's Mac, running the watcher
)

// Cloud reports whether k lives on FounderOS Compute.
func (k Kind) Cloud() bool { return k == KindComputer || k == KindSandbox }

// Valid reports whether k is a known kind.
func (k Kind) Valid() bool { return k == KindComputer || k == KindSandbox || k == KindMac }

// Role is what a machine is for.
type Role string

const (
	RoleGeneral      Role = "general"
	RoleStudioWorker Role = "studio_worker"
	// RoleUsageReporter is a Mac that only pushes its token burn to Usage
	// (CR11). Its token reaches /fos-worker/usage/* and nothing else
	// (platform.NarrowMachineRoles), it takes no work, and Usage's Sources
	// sheet mints, lists and revokes it, so Compute's lists leave it out.
	RoleUsageReporter Role = "usage_reporter"
)

// Status is a FounderOS status word (§4.1).
type Status string

const (
	StatusMaking   Status = "making"
	StatusStarting Status = "starting"
	StatusRunning  Status = "running"
	StatusStopping Status = "stopping"
	StatusAsleep   Status = "asleep"
	StatusStopped  Status = "stopped"
	StatusWaiting  Status = "waiting" // a Mac that never beat
	StatusOffline  Status = "offline" // a Mac whose last beat is over 45 s old
	StatusError    Status = "error"
	StatusGone     Status = "gone"
	StatusUnknown  Status = "unknown" // "Reported as <raw>"
)

// Transitional reports the states the track job follows (§6.2).
func (s Status) Transitional() bool {
	return s == StatusMaking || s == StatusStarting || s == StatusStopping
}

// Action is a lifecycle action (fos_compute_actions.action).
type Action string

const (
	ActCreate    Action = "create"
	ActStart     Action = "start"
	ActStop      Action = "stop"
	ActRestart   Action = "restart"
	ActPause     Action = "pause"
	ActResume    Action = "resume"
	ActExtend    Action = "extend"
	ActResize    Action = "resize"
	ActDelete    Action = "delete"
	ActWake      Action = "wake"
	ActSleep     Action = "sleep"
	ActKeepalive Action = "keepalive"
	// ActOpen is the viewer (not an action row; listed in actions_allowed).
	ActOpen Action = "open"
)

// APIActions are the actions POST /computers/:id/actions/:action takes.
var APIActions = []Action{ActStart, ActStop, ActRestart, ActPause, ActResume, ActExtend, ActResize}

// AddsMoney reports actions that reserve the rate (§6.7).
func (a Action) AddsMoney() bool {
	switch a {
	case ActCreate, ActStart, ActRestart, ActResume, ActExtend, ActResize, ActWake, ActKeepalive:
		return true
	}
	return false
}

// Resources is a size's hardware (§4.2).
type Resources struct {
	CPUCount int `json:"cpu_count"`
	MemoryMB int `json:"memory_mb"`
	DiskGB   int `json:"disk_gb"`
}

// Sizes are the sandbox sizes from the SDK sandbox contract (§4.2). For
// cloud computers the mapping is unverified, so their resources show only
// when MIOSA reports them.
var Sizes = map[string]Resources{
	"xs":     {1, 2048, 10},
	"small":  {2, 4096, 10},
	"medium": {4, 8192, 20},
	"large":  {8, 16384, 40},
	"xl":     {16, 32768, 80},
}

// Presets are the Studio worker presets (code constants, §4.2).
var Presets = map[string]string{"light": "small", "standard": "medium", "heavy": "large"}

// TTL bounds and choices for sandboxes (§4.2).
const (
	TTLMinSec     = 60
	TTLMaxSec     = 86400
	TTLDefaultSec = 4 * 3600
)

// TTLChoices are the offered times to live.
var TTLChoices = []int{3600, 4 * 3600, 86400}

// Timing (§4.1, §6.2, §6.4).
const (
	OnlineWindow    = 45 * time.Second  // a beat within this is Running
	BeatInterval    = 15 * time.Second  // what the watcher is told
	TrackTimeout    = 10 * time.Minute  // a transitional state longer than this is an error
	WakeTimeout     = 240 * time.Second // Wake waits this long for running
	MaxMachines     = 20                // Macs per workspace
	ExecMaxOutput   = 1 << 20           // 1 MB
	ExecMaxCommand  = 4000
	ExecMaxTimeout  = 600
	FilePieceBytes  = 6 << 20 // sandbox writes go in 6 MB pieces
	confirmValidFor = 10 * time.Minute
)

// AssignKind is who a machine works for.
type AssignKind string

const (
	AssignNone   AssignKind = "none"
	AssignAgent  AssignKind = "agent"
	AssignStudio AssignKind = "studio"
	AssignPerson AssignKind = "person"
)

// Assigned is the assignment as the API shows it.
type Assigned struct {
	Kind  AssignKind `json:"kind"`
	ID    *string    `json:"id"`
	Label string     `json:"label"`
}

// Rate is a machine's billing rate with its source (§6.7). Unknown values
// stay null; text says "Rate not given".
type Rate struct {
	CentsPerHour       *float64   `json:"cents_per_hour"`
	PausedCentsPerHour *float64   `json:"paused_cents_per_hour"`
	Text               string     `json:"text"`
	Source             *string    `json:"source"`
	At                 *time.Time `json:"at"`
}

// SelfCheck is the watcher's last self-check.
type SelfCheck struct {
	OK      bool     `json:"ok"`
	Failing []string `json:"failing"`
}

// ActorRef is who made something.
type ActorRef struct {
	Kind string  `json:"kind"`
	ID   *string `json:"id"`
}

// ActionAllowed says whether an action can run now, and why not.
type ActionAllowed struct {
	Action  Action  `json:"action"`
	Allowed bool    `json:"allowed"`
	Reason  *string `json:"reason"`
}

// Computer is the §5.2 Computer shape.
type Computer struct {
	ID             uuid.UUID       `json:"id"`
	Kind           Kind            `json:"kind"`
	Role           Role            `json:"role"`
	Name           string          `json:"name"`
	Status         Status          `json:"status"`
	StatusText     string          `json:"status_text"`
	ProviderStatus *string         `json:"provider_status"`
	StatusReason   *string         `json:"status_reason"`
	StatusAt       time.Time       `json:"status_at"`
	Size           *string         `json:"size"`
	Resources      *Resources      `json:"resources"`
	Template       *string         `json:"template"`
	Region         *string         `json:"region"`
	ProviderID     *string         `json:"provider_id"`
	Assigned       *Assigned       `json:"assigned"`
	Rate           Rate            `json:"rate"`
	TTLExpiresAt   *time.Time      `json:"ttl_expires_at"`
	AlwaysOn       bool            `json:"always_on"`
	IdleStopMin    int             `json:"idle_stop_min"`
	AutoOff        bool            `json:"auto_off"`
	LastSeenAt     *time.Time      `json:"last_seen_at"`
	WorkerOnline   *bool           `json:"worker_online"`
	Caps           []string        `json:"caps"`
	BundleVersion  *string         `json:"bundle_version"`
	SelfCheck      *SelfCheck      `json:"self_check"`
	Platform       *string         `json:"platform"`
	Hostname       *string         `json:"hostname"`
	RunningJobID   *uuid.UUID      `json:"running_job_id"`
	Tags           []string        `json:"tags"`
	SupersededBy   *uuid.UUID      `json:"superseded_by"`
	CreatedBy      ActorRef        `json:"created_by"`
	CreatedAt      time.Time       `json:"created_at"`
	DeletedAt      *time.Time      `json:"deleted_at"`
	ActionsAllowed []ActionAllowed `json:"actions_allowed"`

	// Internal fields the API never shows.
	WorkspaceID     uuid.UUID  `json:"-"`
	ProviderName    *string    `json:"-"`
	ProviderPrevIDs []string   `json:"-"`
	AssignedKind    AssignKind `json:"-"`
	AssignedID      *string    `json:"-"`
	AutoOffSince    *time.Time `json:"-"`
	IdleSince       *time.Time `json:"-"`
	CostCents       *float64   `json:"-"`
	PausedCents     *float64   `json:"-"`
	RateSource      *string    `json:"-"`
	RateAt          *time.Time `json:"-"`
}

// Beat is one heartbeat as the Worker panel lists it.
type Beat struct {
	At      time.Time `json:"at"`
	OK      bool      `json:"ok"`
	Failing []string  `json:"failing"`
}

// TokenInfo is the live token's public facts (never the token).
type TokenInfo struct {
	Hint       string     `json:"hint"`
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
}

// WorkerInfo is the Worker panel of a Mac or a studio worker.
type WorkerInfo struct {
	Token   *TokenInfo `json:"token"`
	Online  bool       `json:"online"`
	Beats   []Beat     `json:"beats"`
	Caps    []string   `json:"caps"`
	Failing []string   `json:"failing"`
	Bundle  *string    `json:"bundle_version"`
}

// ComputerDetail is GET /computers/:id.
type ComputerDetail struct {
	Computer
	Worker      *WorkerInfo `json:"worker"`
	PreviewURLs []string    `json:"preview_urls"`
	// SupersededByName names the copy that replaced this one in a resize.
	SupersededByName *string `json:"superseded_by_name"`
}

// SourceState is the FounderOS Compute connection as the list shows it.
type SourceState string

const (
	SourceLive     SourceState = "live"
	SourceFake     SourceState = "fake"
	SourceNotSetUp SourceState = "not_set_up"
	SourceFailed   SourceState = "error"
)

// SourceError is a failed read in MIOSA's words (vendor name scrubbed).
type SourceError struct {
	Message   string  `json:"message"`
	RequestID *string `json:"request_id"`
}

// Source is §5.2 Source, plus the sandbox list's own error (partial).
type Source struct {
	State        SourceState  `json:"state"`
	Error        *SourceError `json:"error,omitempty"`
	SandboxError *SourceError `json:"sandbox_error,omitempty"`
	ReadAt       *time.Time   `json:"read_at"`
	Setup        *string      `json:"setup"`
}

// Filter narrows List.
type Filter struct {
	Kind         Kind
	Status       Status
	Role         Role
	AssignedKind AssignKind
	AssignedID   string
	Tag          string
	Limit        int
	Cursor       string
	IncludeGone  bool
}

// ListResult is GET /computers.
type ListResult struct {
	Items      []Computer `json:"items"`
	NextCursor *string    `json:"next_cursor"`
	Source     Source     `json:"source"`
}

// Summary is GET /summary (M01 reads it).
type Summary struct {
	Running          int      `json:"running"`
	Asleep           int      `json:"asleep"`
	Stopped          int      `json:"stopped"`
	MacsOnline       int      `json:"macs_online"`
	MacsTotal        int      `json:"macs_total"`
	BurnCentsPerHour *float64 `json:"burn_cents_per_hour"`
	UnknownRateCount int      `json:"unknown_rate_count"`
	Source           Source   `json:"source"`
}

// PickerOption is one computer-picker row (§3.6).
type PickerOption struct {
	ID         string   `json:"id"` // a computer id, or "any"
	Name       string   `json:"name"`
	Kind       *Kind    `json:"kind"`
	Status     *Status  `json:"status"`
	StatusText string   `json:"status_text"`
	RateText   string   `json:"rate_text"`
	TakesWork  bool     `json:"takes_work"`
	Reason     *string  `json:"reason"`
	Caps       []string `json:"caps"`
}

// PickerResult is GET /picker.
type PickerResult struct {
	Options []PickerOption `json:"options"`
	Source  Source         `json:"source"`
}

// Viewer is GET /computers/:id/viewer. Never cached, never logged.
type Viewer struct {
	URL       string    `json:"url"`
	Host      string    `json:"host"`
	ExpiresAt time.Time `json:"expires_at"`
	RenewAt   time.Time `json:"renew_at"`
}

// Install is how a new Mac reaches the API (§3.4).
type Install struct {
	APIURL    string `json:"api_url"`
	Reachable bool   `json:"reachable"`
	Command   string `json:"command"`
}

// MachineResult is POST /machines: the token is shown once.
type MachineResult struct {
	Computer Computer `json:"computer"`
	Token    string   `json:"token"`
	Install  Install  `json:"install"`
}

// TokenResult is POST /computers/:id/token (rotate).
type TokenResult struct {
	Token string `json:"token"`
	Hint  string `json:"hint"`
}

// ConfirmDetail is the 412 detail (§5.1).
type ConfirmDetail struct {
	Title             string    `json:"title"`
	Lines             []string  `json:"lines"`
	ConfirmLabel      string    `json:"confirm_label"`
	Danger            bool      `json:"danger"`
	EstimateCents     *float64  `json:"estimate_cents"`
	RateCentsPerHour  *float64  `json:"rate_cents_per_hour"`
	RateText          string    `json:"rate_text"`
	BudgetLine        *string   `json:"budget_line"`
	ConfirmToken      string    `json:"confirm_token"`
	ExpiresAt         time.Time `json:"expires_at"`
	statementForStore string
}

// ActionParams are an action's inputs.
type ActionParams struct {
	TTLSec        int    `json:"ttl_sec,omitempty"`
	Size          string `json:"size,omitempty"`
	AllowRecreate bool   `json:"allow_recreate,omitempty"`
}

// ActionResult is the 202 body.
type ActionResult struct {
	ActionID uuid.UUID `json:"action_id"`
	Computer Computer  `json:"computer"`
}

// Heartbeat is POST /api/v1/fos-worker/heartbeat.
type Heartbeat struct {
	Hostname       string     `json:"hostname"`
	Platform       string     `json:"platform"`
	Arch           string     `json:"arch"`
	WatcherVersion string     `json:"watcher_version"`
	BundleVersion  string     `json:"bundle_version"`
	SelfCheck      SelfCheck  `json:"self_check"`
	Caps           []string   `json:"caps"`
	RunningJobID   *uuid.UUID `json:"running_job_id"`
	Resources      struct {
		CPUCount   int     `json:"cpu_count"`
		MemoryMB   int     `json:"memory_mb"`
		DiskFreeGB float64 `json:"disk_free_gb"`
	} `json:"resources"`
}

// HeartbeatReply tells the watcher its machine and when to beat next.
type HeartbeatReply struct {
	ComputerID uuid.UUID `json:"computer_id"`
	Status     Status    `json:"status"`
	NextBeatMS int       `json:"next_beat_ms"`
	ServerTime time.Time `json:"server_time"`
}

// Actor is who calls the Service. A person's call carries their role; an
// agent's carries its id (and Module "studio" for Studio's built-in agent);
// a system job carries its name.
type Actor struct {
	Kind   platform.ActorKind
	ID     string
	Role   platform.Role
	Module string
}

// SystemActor is a FounderOS job.
func SystemActor(job string) Actor { return Actor{Kind: platform.ActorSystem, ID: job} }

// SandboxSpec is CreateSandbox's input (M02 Studio worker setup).
type SandboxSpec struct {
	Name           string
	Size           string // or Preset
	Preset         string // light, standard, heavy
	Template       string // default miosa-sandbox
	TTLSec         int    // default 4 h
	Role           Role   // default studio_worker
	Assign         AssignKind
	AssignID       string
	IdleStopMin    int
	IdempotencyKey string // required: the caller's key
	Confirm        Confirm
}

// Confirm is how a caller says the cost was accepted: a person's confirm
// token from the 412, or Approved when an approval (or the agent's
// auto-approve budget) already covered it.
type Confirm struct {
	Token    string
	Approved bool
}

// FileEntry is one file under /workspace.
type FileEntry struct {
	Name       string     `json:"name"`
	Path       string     `json:"path"`
	Size       int64      `json:"size"`
	IsDir      bool       `json:"is_dir"`
	ModifiedAt *time.Time `json:"modified_at"`
}

// ExecResult is a command's result, output capped at 1 MB.
type ExecResult struct {
	ExitCode   int    `json:"exit_code"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	DurationMS int64  `json:"duration_ms"`
}

// Notify delivers a notice to people through upstream notifications (M11
// wires it): users plus, when admins is set, the workspace's owners and
// admins. typ is the notification type, link the in-app href.
type Notify func(ctx context.Context, typ, title, body, link string, users []string, admins bool) error
