package studio

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Module is the fos_modules id.
const Module = "studio"

// AdapterVersion is the version of the worker protocol adapter Go expects
// (the release is <sha7>-<AdapterVersion>, §6.17).
const AdapterVersion = "0.1.0"

// Timing and limits (§6.4, §6.5, §6.7, §7.3).
const (
	OnlineWindow     = 45 * time.Second
	StaleAfter       = 120 * time.Second
	OrphanGrace      = 120 * time.Second
	RestartGrace     = 180 * time.Second
	PollEverySec     = 10
	GradeTimeout     = 6 * time.Hour
	KeepaliveEvery   = 6 * time.Hour
	UploadTTL        = 24 * time.Hour
	ChunkBytes       = 52428800
	ProposalFresh    = 30 * time.Minute
	UndoWindow       = 10 * time.Minute
	MemberClaimStale = 20 * time.Minute
	DumpUndoWindow   = 24 * time.Hour
	StableGap        = 10 * time.Minute
	BriefCap         = 12000
	MaxTurnCalls     = 20
	MaxTurnProposals = 5
	BundlePiece      = 6 << 20
)

// Ref is the wire shape of a chat reference (§7.2).
type Ref struct {
	Kind    string `json:"kind"`
	ID      string `json:"id"`
	Version *int   `json:"version,omitempty"`
	AtMS    *int   `json:"at_ms,omitempty"`
	Slug    string `json:"slug,omitempty"`
}

// RefKinds are the §7.2 object kinds.
var RefKinds = []string{"shoot", "clip", "edit", "note", "request", "run", "rule", "style", "skill", "asset", "shot", "photo", "post", "person", "idea"}

// ---- settings and workers ----

// Settings is fos_studio_settings (defaults when no row exists).
type Settings struct {
	QueuePaused         bool       `json:"queue_paused"`
	AutoWake            bool       `json:"auto_wake"`
	MemberLinkHosts     []string   `json:"member_link_hosts"`
	MemberPostsPerHour  int        `json:"member_posts_per_hour"`
	MemberPostsPerDay   int        `json:"member_posts_per_day"`
	DefaultPlatforms    []string   `json:"default_platforms"`
	Timezone            string     `json:"timezone"`
	ExportDriveFolderID *string    `json:"export_drive_folder_id"`
	IndexFootage        bool       `json:"index_footage"`
	SessionStartedAt    *time.Time `json:"session_started_at"`
	UpdatedBy           *string    `json:"updated_by"`
	UpdatedAt           *time.Time `json:"updated_at"`
}

// SettingsPatch is PATCH /settings.
type SettingsPatch struct {
	AutoWake            *bool    `json:"auto_wake,omitempty"`
	MemberLinkHosts     []string `json:"member_link_hosts,omitempty"`
	MemberPostsPerHour  *int     `json:"member_posts_per_hour,omitempty"`
	MemberPostsPerDay   *int     `json:"member_posts_per_day,omitempty"`
	DefaultPlatforms    []string `json:"default_platforms,omitempty"`
	Timezone            *string  `json:"timezone,omitempty"`
	ExportDriveFolderID *string  `json:"export_drive_folder_id,omitempty"`
	IndexFootage        *bool    `json:"index_footage,omitempty"`
}

// WorkerSelfCheck is the copy of M06's latest self-check.
type WorkerSelfCheck struct {
	OK      bool       `json:"ok"`
	Version *string    `json:"version"`
	Failing []string   `json:"failing"`
	At      *time.Time `json:"at"`
}

// Worker is a Studio profile plus M06's name and liveness, and the derived
// state (§6.5).
type Worker struct {
	ID            uuid.UUID        `json:"id"`
	ComputerID    uuid.UUID        `json:"computer_id"`
	Kind          string           `json:"kind"`
	Enabled       bool             `json:"enabled"`
	Paused        bool             `json:"paused"`
	TakesWork     bool             `json:"takes_work"`
	CanGrade      bool             `json:"can_grade"`
	Caps          []string         `json:"caps"`
	SelfCheck     *WorkerSelfCheck `json:"self_check"`
	BundleVersion *string          `json:"bundle_version"`
	ReadyAt       *time.Time       `json:"ready_at"`
	CurrentJobID  *uuid.UUID       `json:"current_job_id"`
	IdleStopMin   int              `json:"idle_stop_min"`
	IdleSince     *time.Time       `json:"idle_since"`
	AutoOffSince  *time.Time       `json:"auto_off_since"`
	Wake          json.RawMessage  `json:"wake"`
	SetupStep     int              `json:"setup_step"`
	BootLog       *string          `json:"boot_log"`
	PresetID      *string          `json:"preset_id"`
	Size          *string          `json:"size"`
	Fake          bool             `json:"fake"`
	CreatedAt     time.Time        `json:"created_at"`

	Name       string     `json:"name"`
	Status     string     `json:"status"`
	LastSeenAt *time.Time `json:"last_seen_at"`

	State        string   `json:"state"`
	Behind       bool     `json:"behind"`
	MissingCaps  []string `json:"missing_caps"`
	CentsPerHour *float64 `json:"cents_per_hour"`
	RateText     string   `json:"rate_text"`
	Online       bool     `json:"online"`

	ComputerKind string `json:"computer_kind"`
	// Device is the machine's picture (W09-21): macbook, imac, mac_mini,
	// mac_studio, mac_pro or cloud; null is a generic Mac.
	Device *string `json:"device" enum:"macbook,imac,mac_mini,mac_studio,mac_pro,cloud"`
}

// WorkerSpend is the Queue spend card (§3.13).
type WorkerSpend struct {
	CentsPerHour         *float64 `json:"cents_per_hour"`
	CentsPerDayEstimate  *float64 `json:"cents_per_day_estimate"`
	On                   int      `json:"on"`
	CreditsLeft          *float64 `json:"credits_left"`
	UnknownRateCount     int      `json:"unknown_rate_count"`
	RateNotGivenWorkers  []string `json:"rate_not_given_workers"`
	SetupHrefWhenMissing *string  `json:"setup_href"`
}

// WorkerList is GET /workers.
type WorkerList struct {
	Items []Worker    `json:"items"`
	Spend WorkerSpend `json:"spend"`
}

// WorkerCreate is POST /workers (after M06 POST /compute/machines).
type WorkerCreate struct {
	ComputerID uuid.UUID `json:"computer_id"`
	CanGrade   bool      `json:"can_grade"`
}

// CloudWorkersCreate is POST /workers/cloud.
type CloudWorkersCreate struct {
	Count       int     `json:"count"`
	PresetID    string  `json:"preset_id,omitempty"`
	Size        string  `json:"size,omitempty"`
	IdleStopMin *int    `json:"idle_stop_min,omitempty"`
	Name        string  `json:"name,omitempty"`
	Confirm     bool    `json:"confirm,omitempty"`
	ConfirmTok  *string `json:"-"`
}

// CloudWorkersResult is POST /workers/cloud's 201.
type CloudWorkersResult struct {
	Made   []Worker     `json:"made"`
	Failed *ErrorDetail `json:"failed,omitempty"`
}

// ErrorDetail is an inline failure.
type ErrorDetail struct {
	Error string `json:"error"`
}

// WorkerPatch is PATCH /workers/:id.
type WorkerPatch struct {
	TakesWork   *bool `json:"takes_work,omitempty"`
	Enabled     *bool `json:"enabled,omitempty"`
	IdleStopMin *int  `json:"idle_stop_min,omitempty"`
	CanGrade    *bool `json:"can_grade,omitempty"`
	// Device picks the machine's picture; an empty string clears it (a generic Mac).
	Device *string `json:"device,omitempty" enum:"macbook,imac,mac_mini,mac_studio,mac_pro,cloud,"`
}

// ConfirmBody is any {confirm?} body.
type ConfirmBody struct {
	Confirm bool `json:"confirm,omitempty"`
}

// ResizeBody is POST /workers/:id/resize and /preset.
type ResizeBody struct {
	Size     string `json:"size,omitempty"`
	PresetID string `json:"preset_id,omitempty"`
	Confirm  bool   `json:"confirm,omitempty"`
}

// ResizeResult is the resize reply.
type ResizeResult struct {
	Worker       Worker   `json:"worker"`
	CentsPerHour *float64 `json:"cents_per_hour"`
	Restarted    bool     `json:"restarted"`
}

// Preset is a worker preset (builtins are code constants, D12).
type Preset struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Size        string     `json:"size"`
	IdleStopMin int        `json:"idle_stop_min"`
	Builtin     bool       `json:"builtin"`
	CreatedAt   *time.Time `json:"created_at"`
}

// PresetInput is POST/PATCH /worker-presets.
type PresetInput struct {
	Name        *string `json:"name,omitempty"`
	Size        *string `json:"size,omitempty"`
	IdleStopMin *int    `json:"idle_stop_min,omitempty"`
}

// BuiltinPresets are D12's code constants (no cloud Grade preset, Q6).
var BuiltinPresets = []Preset{
	{ID: "light", Name: "Light", Size: "small", IdleStopMin: 15, Builtin: true},
	{ID: "standard", Name: "Standard", Size: "medium", IdleStopMin: 15, Builtin: true},
	{ID: "heavy-render", Name: "Heavy render", Size: "large", IdleStopMin: 15, Builtin: true},
}

// Bundle is GET /bundle.
type Bundle struct {
	Version string    `json:"version"`
	BuiltAt time.Time `json:"built_at"`
	URL     string    `json:"url"`
}

// ---- jobs and runs ----

// ShotPin is a shot carried in a job payload (§5.4).
type ShotPin struct {
	ShotID uuid.UUID `json:"shot_id"`
	ClipID uuid.UUID `json:"clip_id"`
	TInMS  int       `json:"t_in_ms"`
	TOutMS int       `json:"t_out_ms"`
	AtMS   *int      `json:"at_ms"`
}

// SkillPin is a skill version pinned at enqueue.
type SkillPin struct {
	Slug    string `json:"slug"`
	Version string `json:"version"`
}

// JobPayload is fos_studio_jobs.payload.
type JobPayload struct {
	ShootIDs    []uuid.UUID  `json:"shoot_ids"`
	Format      string       `json:"format,omitempty"`
	Graded      *bool        `json:"graded"`
	SkipGrade   bool         `json:"skip_grade"`
	OwnerUserID string       `json:"owner_user_id,omitempty"`
	TestFootage *string      `json:"test_footage"`
	NoteIDs     []uuid.UUID  `json:"note_ids"`
	Shots       []ShotPin    `json:"shots"`
	Handoff     *HandoffRefs `json:"handoff,omitempty"`
}

// HandoffRefs are a grade job's tarball uploads (§6.6).
type HandoffRefs struct {
	JobUploadID    *uuid.UUID `json:"job_upload_id,omitempty"`
	GradedUploadID *uuid.UUID `json:"graded_upload_id,omitempty"`
}

// Job is a queue row.
type Job struct {
	ID              uuid.UUID  `json:"id"`
	Ref             int64      `json:"ref"`
	Kind            string     `json:"kind"`
	Status          string     `json:"status"`
	Hold            *string    `json:"hold"`
	EditID          *uuid.UUID `json:"edit_id"`
	EditName        *string    `json:"edit_name"`
	ClipID          *uuid.UUID `json:"clip_id"`
	StyleID         *uuid.UUID `json:"style_id"`
	StyleVersion    *int       `json:"style_version"`
	IdeaID          *uuid.UUID `json:"idea_id"`
	ParentJobID     *uuid.UUID `json:"parent_job_id"`
	WorkerID        *uuid.UUID `json:"worker_id"`
	TakenByWorkerID *uuid.UUID `json:"taken_by_worker_id"`
	Position        int64      `json:"position"`
	Ask             *string    `json:"ask"`
	Payload         JobPayload `json:"payload"`
	Skills          []SkillPin `json:"skills"`
	RequestedByKind string     `json:"requested_by_kind"`
	RequestedByID   *string    `json:"requested_by_id"`
	ThreadID        *uuid.UUID `json:"thread_id"`
	ApprovalID      *uuid.UUID `json:"approval_id"`
	ReservationID   *uuid.UUID `json:"reservation_id"`
	CancelRequested bool       `json:"cancel_requested"`
	StatusLine      *string    `json:"status_line"`
	Reason          *string    `json:"reason"`
	ClaimedAt       *time.Time `json:"claimed_at"`
	FinishedAt      *time.Time `json:"finished_at"`
	CreatedAt       time.Time  `json:"created_at"`
	WaitingReason   *string    `json:"waiting_reason,omitempty"`
}

// JobSummary is what a worker's poll lists.
type JobSummary struct {
	ID       uuid.UUID  `json:"id"`
	Ref      int64      `json:"ref"`
	Kind     string     `json:"kind"`
	Status   string     `json:"status"`
	Hold     *string    `json:"hold"`
	EditID   *uuid.UUID `json:"edit_id"`
	EditName *string    `json:"edit_name"`
	Position int64      `json:"position"`
}

// PollReply is GET /fos-worker/studio/jobs.
type PollReply struct {
	Jobs       []JobSummary `json:"jobs"`
	Paused     bool         `json:"paused"`
	Cancel     []uuid.UUID  `json:"cancel"`
	Update     *string      `json:"update,omitempty"`
	PollEveryS int          `json:"poll_every_s"`
}

// RunStep is one phase in a run's history.
type RunStep struct {
	Phase      string     `json:"phase"`
	Index      int        `json:"index"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at"`
}

// Sample is one progress sample (the last 60 are kept).
type Sample struct {
	At   time.Time `json:"at"`
	Done float64   `json:"done"`
}

// Segment is one filmstrip poster.
type Segment struct {
	PosterKey *string `json:"poster_key,omitempty"`
	PosterURL *string `json:"poster_url,omitempty"`
	Frames    int     `json:"frames"`
}

// Run is fos_studio_runs plus the derived pct and eta.
type Run struct {
	ID         uuid.UUID  `json:"id"`
	JobID      *uuid.UUID `json:"job_id"`
	EditID     *uuid.UUID `json:"edit_id"`
	WorkerID   *uuid.UUID `json:"worker_id"`
	Origin     string     `json:"origin"`
	Kind       string     `json:"kind"`
	Label      string     `json:"label"`
	Format     *string    `json:"format"`
	Phase      string     `json:"phase"`
	PhaseIndex int        `json:"phase_index"`
	PhaseCount int        `json:"phase_count"`
	Unit       *string    `json:"unit"`
	Done       *float64   `json:"done"`
	Total      *float64   `json:"total"`
	Message    string     `json:"message"`
	Steps      []RunStep  `json:"steps"`
	Samples    []Sample   `json:"samples"`
	Segments   []Segment  `json:"segments"`
	Question   *string    `json:"question"`
	Answer     *string    `json:"answer"`
	AnsweredBy *string    `json:"answered_by"`
	AnsweredAt *time.Time `json:"answered_at"`
	Outcome    *string    `json:"outcome"`
	Error      *string    `json:"error"`
	StartedAt  time.Time  `json:"started_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	FinishedAt *time.Time `json:"finished_at"`
	Pct        *float64   `json:"pct"`
	EtaS       *float64   `json:"eta_s"`
}

// ProgressInput is POST /fos-worker/studio/progress (GladOS ProgressInputSchema).
type ProgressInput struct {
	JobID      *uuid.UUID     `json:"job_id,omitempty"`
	RunID      *uuid.UUID     `json:"run_id,omitempty"`
	Phase      string         `json:"phase"`
	PhaseIndex int            `json:"phase_index"`
	PhaseCount int            `json:"phase_count"`
	Unit       *string        `json:"unit,omitempty"`
	Done       *float64       `json:"done,omitempty"`
	Total      *float64       `json:"total,omitempty"`
	Message    string         `json:"message,omitempty"`
	Segments   []SegmentInput `json:"segments,omitempty"`
	Ask        *string        `json:"ask,omitempty"`
}

// SegmentInput is one filmstrip poster from a worker upload.
type SegmentInput struct {
	PosterUploadID *uuid.UUID `json:"poster_upload_id,omitempty"`
	Frames         int        `json:"frames"`
}

// ProgressReply is the progress answer.
type ProgressReply struct {
	RunID    uuid.UUID `json:"run_id"`
	Accepted bool      `json:"accepted"`
}

// RunJoin is POST /fos-worker/studio/runs/join (a terminal run).
type RunJoin struct {
	RunID  *uuid.UUID `json:"run_id,omitempty"`
	EditID *uuid.UUID `json:"edit_id,omitempty"`
	Label  string     `json:"label"`
	Kind   string     `json:"kind"`
	Format *string    `json:"format,omitempty"`
}

// RunAnswerView is GET /fos-worker/studio/runs/:id.
type RunAnswerView struct {
	Question   *string    `json:"question"`
	Answer     *string    `json:"answer"`
	AnsweredAt *time.Time `json:"answered_at"`
	Outcome    *string    `json:"outcome"`
}

// AnswerBody is POST /runs/:id/answer.
type AnswerBody struct {
	Answer string `json:"answer"`
}

// ClaimJob is ClaimPayload.job (§5.4).
type ClaimJob struct {
	ID       uuid.UUID  `json:"id"`
	Ref      int64      `json:"ref"`
	Kind     string     `json:"kind"`
	EditID   *uuid.UUID `json:"edit_id"`
	EditName *string    `json:"edit_name"`
	// LatestVersion is the edit's current version number (null before v1);
	// the worker registers LatestVersion+1.
	LatestVersion *int          `json:"latest_version"`
	Format        *string       `json:"format"`
	Graded        *bool         `json:"graded"`
	SkipGrade     bool          `json:"skip_grade"`
	Owner         *string       `json:"owner"`
	Ask           *string       `json:"ask"`
	Notes         []ClaimNote   `json:"notes"`
	Shots         []ShotPin     `json:"shots"`
	Style         *ClaimStyle   `json:"style"`
	Skills        []SkillPin    `json:"skills"`
	Brief         string        `json:"brief"`
	Idea          *ClaimIdea    `json:"idea"`
	ParentID      *uuid.UUID    `json:"parent_id"`
	RunID         uuid.UUID     `json:"run_id"`
	Inputs        []ClaimInput  `json:"inputs"`
	Handoff       *ClaimHandoff `json:"handoff"`
	Assets        []ClaimAsset  `json:"assets"`
	// StyleVersion is the version a training job trains (skill_train 1,
	// skill_revise the next); the trainer posts its demo as this version.
	StyleVersion *int `json:"style_version"`
	// Sources are a training job's sources (empty for other kinds). For
	// training, edit_id is the demo edit the trainer renders into.
	Sources []ClaimSource `json:"sources"`
}

// ClaimSource is one training source: a link the trainer fetches itself
// (yt-dlp), or an upload or a past edit with a signed file_url.
type ClaimSource struct {
	ID        uuid.UUID `json:"id"`
	Kind      string    `json:"kind"`
	Name      string    `json:"name"`
	URL       *string   `json:"url"`
	FileURL   *string   `json:"file_url"`
	State     string    `json:"state"`
	DurationS *float64  `json:"duration_s"`
}

// ClaimPayload is the claim answer.
type ClaimPayload struct {
	Job ClaimJob `json:"job"`
}

// ClaimNote is a note the job carries.
type ClaimNote struct {
	ID   uuid.UUID `json:"id"`
	AtMS *int      `json:"at_ms"`
	Body string    `json:"body"`
}

// ClaimStyle is the job's style.
type ClaimStyle struct {
	ID     uuid.UUID `json:"id"`
	Name   string    `json:"name"`
	Notes  string    `json:"notes"`
	Graded *bool     `json:"graded"`
}

// ClaimIdea is the job's idea block.
type ClaimIdea struct {
	Title string `json:"title"`
	Hook  string `json:"hook"`
	Body  string `json:"body"`
	CTA   string `json:"cta"`
}

// ClaimInput is one footage input with a fresh signed URL.
type ClaimInput struct {
	ClipID     uuid.UUID  `json:"clip_id"`
	Filename   string     `json:"filename"`
	SHA256     *string    `json:"sha256"`
	SizeBytes  int64      `json:"size_bytes"`
	ShootID    *uuid.UUID `json:"shoot_id"`
	CapturedAt *time.Time `json:"captured_at"`
	URL        *string    `json:"url"`
}

// ClaimHandoff is the grade handoff (§6.6).
type ClaimHandoff struct {
	JobURL            *string    `json:"job_url"`
	GradedPutUploadID *uuid.UUID `json:"graded_put_upload_id"`
	GradedURL         *string    `json:"graded_url,omitempty"`
	ParentJobID       uuid.UUID  `json:"parent_job_id"`
	JobUploadID       *uuid.UUID `json:"job_upload_id,omitempty"`
}

// ClaimAsset is an unbanned library asset offered to the job.
type ClaimAsset struct {
	ID   uuid.UUID `json:"id"`
	Kind string    `json:"kind"`
	Name string    `json:"name"`
	Tags []string  `json:"tags"`
	URL  *string   `json:"url"`
}

// InputsReply is GET /fos-worker/studio/jobs/:id/inputs.
type InputsReply struct {
	Inputs  []ClaimInput  `json:"inputs"`
	Handoff *ClaimHandoff `json:"handoff,omitempty"`
}

// JobPatchWorker is PATCH /fos-worker/studio/jobs/:id.
type JobPatchWorker struct {
	StatusLine *string `json:"status_line"`
}

// FinishBody is POST /fos-worker/studio/jobs/:id/finish.
type FinishBody struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	Usage  *struct {
		ClaudeSessionS float64 `json:"claude_session_s"`
	} `json:"usage,omitempty"`
}

// JobStatusView is GET /fos-worker/studio/jobs/:id.
type JobStatusView struct {
	ID     uuid.UUID `json:"id"`
	Kind   string    `json:"kind"`
	Status string    `json:"status"`
	Hold   *string   `json:"hold"`
	Reason *string   `json:"reason"`
}

// GradeRequest is POST /fos-worker/studio/jobs {kind: grade}.
type GradeRequest struct {
	Kind        string     `json:"kind"`
	ParentID    uuid.UUID  `json:"parent_id"`
	Ask         *string    `json:"ask,omitempty"`
	JobUploadID *uuid.UUID `json:"job_upload_id,omitempty"`
}

// JobMove is PATCH /jobs/:id (session).
type JobMove struct {
	WorkerID *uuid.UUID `json:"worker_id"`
}

// QueueOrder is PATCH /queue.
type QueueOrder struct {
	Order []uuid.UUID `json:"order"`
}

// PauseBody is POST /queue/pause.
type PauseBody struct {
	Paused bool `json:"paused"`
}

// QueueRunning is one running row.
type QueueRunning struct {
	Job    Job     `json:"job"`
	Run    *Run    `json:"run"`
	Worker *Worker `json:"worker"`
}

// QueueWaiting is a job with its reason.
type QueueWaiting struct {
	Job    Job    `json:"job"`
	Reason string `json:"reason"`
}

// QueueView is GET /queue.
type QueueView struct {
	Paused      bool           `json:"paused"`
	Session     QueueSession   `json:"session"`
	Running     []QueueRunning `json:"running"`
	Next        []Job          `json:"next"`
	Waiting     []QueueWaiting `json:"waiting"`
	Held        []Job          `json:"held"`
	FailedToday []Job          `json:"failed_today"`
	// Summary is the Queue page's summary row (W09-19, W09 §6.3).
	Summary QueueSummary `json:"summary"`
	// Review is "Waiting for your review": edits at review, not set aside,
	// oldest first (W09-25); the phone's To review list (W09-62).
	Review []ReviewRow `json:"review"`
}

// QueueSummary is the summary row: the combined progress of what is in the
// queue now and four counts. EtaS stays null until every running job has
// 10 s of progress samples and nothing waits behind them.
type QueueSummary struct {
	Pct     float64  `json:"pct"`
	InQueue int      `json:"in_queue"`
	Running int      `json:"running"`
	Waiting int      `json:"waiting"`
	EtaS    *float64 `json:"eta_s"`
}

// ReviewRow is one video waiting for review.
type ReviewRow struct {
	EditID    uuid.UUID `json:"edit_id"`
	Name      string    `json:"name"`
	PosterURL *string   `json:"poster_url"`
	PosterKey *string   `json:"poster_key,omitempty"`
	Version   int       `json:"version"`
	CreatedAt time.Time `json:"created_at"`
	// Unseen: the latest version hasn't been opened yet.
	Unseen bool `json:"unseen"`
}

// QueueSession is the queue bar.
type QueueSession struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// ---- edits, versions, notes ----

// Edit is fos_studio_edits.
type Edit struct {
	ID              uuid.UUID  `json:"id"`
	Kind            string     `json:"kind"`
	Name            string     `json:"name"`
	NameState       string     `json:"name_state"`
	Format          string     `json:"format"`
	Stage           string     `json:"stage"`
	DisplayStage    string     `json:"display_stage"`
	Progress        *float64   `json:"progress"`
	StageChangedAt  time.Time  `json:"stage_changed_at"`
	IdeaID          *uuid.UUID `json:"idea_id"`
	StyleID         *uuid.UUID `json:"style_id"`
	DueOn           *string    `json:"due_on"`
	OwnerUserID     string     `json:"owner_user_id"`
	Handoff         string     `json:"handoff"`
	HandoffUserID   *string    `json:"handoff_user_id"`
	HandoffAt       *time.Time `json:"handoff_at"`
	SetAside        bool       `json:"set_aside"`
	Pillar          *string    `json:"pillar"`
	ApprovedVersion *int       `json:"approved_version"`
	ApprovedAt      *time.Time `json:"approved_at"`
	ApprovedBy      *string    `json:"approved_by"`
	CreatedBy       *string    `json:"created_by"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
	LatestVersion   *int       `json:"latest_version"`
	OpenNotes       int        `json:"open_notes"`
	OpenJobs        int        `json:"open_jobs"`
	PosterKey       *string    `json:"poster_key,omitempty"`
	PosterURL       *string    `json:"poster_url"`
	PreviewKey      *string    `json:"preview_key,omitempty"`
	PreviewURL      *string    `json:"preview_url"`
	DurationS       *float64   `json:"duration_s"`
	ShootIDs        []string   `json:"shoot_ids"`
}

// Version is fos_studio_versions with signed URLs.
type Version struct {
	EditID     uuid.UUID       `json:"edit_id"`
	Number     int             `json:"number"`
	VideoKey   string          `json:"video_key,omitempty"`
	PosterKey  *string         `json:"poster_key,omitempty"`
	PreviewKey *string         `json:"preview_key,omitempty"`
	VideoURL   *string         `json:"video_url"`
	PosterURL  *string         `json:"poster_url"`
	PreviewURL *string         `json:"preview_url"`
	DurationS  float64         `json:"duration_s"`
	Segments   json.RawMessage `json:"segments"`
	JobID      *uuid.UUID      `json:"job_id"`
	SeenAt     *time.Time      `json:"seen_at"`
	CreatedAt  time.Time       `json:"created_at"`
}

// Note is fos_studio_notes.
type Note struct {
	ID           uuid.UUID  `json:"id"`
	EditID       uuid.UUID  `json:"edit_id"`
	Version      int        `json:"version"`
	AtMS         *int       `json:"at_ms"`
	Body         string     `json:"body"`
	Status       string     `json:"status"`
	Reason       *string    `json:"reason"`
	JobID        *uuid.UUID `json:"job_id"`
	Lesson       *string    `json:"lesson"`
	Scope        *string    `json:"scope"`
	AuthorKind   string     `json:"author_kind"`
	AuthorUserID *string    `json:"author_user_id"`
	ResolvedBy   *string    `json:"resolved_by"`
	ResolvedAt   *time.Time `json:"resolved_at"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// Post is fos_studio_posts.
type Post struct {
	ID           uuid.UUID  `json:"id"`
	EditID       uuid.UUID  `json:"edit_id"`
	Platform     string     `json:"platform"`
	Account      string     `json:"account"`
	PostType     string     `json:"post_type"`
	URL          *string    `json:"url"`
	PostedOn     string     `json:"posted_on"`
	Views        *int64     `json:"views"`
	ViewsAt      *time.Time `json:"views_at"`
	CTA          *string    `json:"cta"`
	Notes        *string    `json:"notes"`
	Source       string     `json:"source"`
	ZernioPostID *string    `json:"zernio_post_id"`
	CreatedBy    *string    `json:"created_by"`
	CreatedAt    time.Time  `json:"created_at"`
}

// Handoff is one append-only log row.
type Handoff struct {
	ID          int64      `json:"id"`
	EditID      *uuid.UUID `json:"edit_id"`
	ShootID     *uuid.UUID `json:"shoot_id"`
	Action      string     `json:"action"`
	ActorUserID *string    `json:"actor_user_id"`
	Version     *int       `json:"version"`
	Note        *string    `json:"note"`
	CreatedAt   time.Time  `json:"created_at"`
}

// ChatRef is a "Chats about this" row.
type ChatRef struct {
	ThreadID  uuid.UUID `json:"thread_id"`
	Title     string    `json:"title"`
	LastAt    time.Time `json:"last_at"`
	AsSubject bool      `json:"as_subject"`
}

// EditDetail is GET /edits/:id.
type EditDetail struct {
	Edit     Edit      `json:"edit"`
	Versions []Version `json:"versions"`
	Notes    []Note    `json:"notes"`
	Handoff  *Handoff  `json:"handoff"`
	Posts    []Post    `json:"posts"`
	Jobs     []Job     `json:"jobs"`
	PostRun  *PostRun  `json:"post_run"`
	Chats    []ChatRef `json:"chats"`
}

// EditPatch is PATCH /edits/:id.
type EditPatch struct {
	Name     *string `json:"name,omitempty"`
	Pillar   *string `json:"pillar,omitempty"`
	SetAside *bool   `json:"set_aside,omitempty"`
	DueOn    *string `json:"due_on,omitempty"`
}

// BeginEdit is POST /edits/begin.
type BeginEdit struct {
	ShootIDs    []uuid.UUID `json:"shoot_ids"`
	IdeaID      *uuid.UUID  `json:"idea_id,omitempty"`
	StyleID     *uuid.UUID  `json:"style_id,omitempty"`
	Format      string      `json:"format"`
	Graded      *bool       `json:"graded,omitempty"`
	SkipGrade   bool        `json:"skip_grade,omitempty"`
	Shots       []ShotAsk   `json:"shots,omitempty"`
	Notes       string      `json:"notes,omitempty"`
	WorkerID    *uuid.UUID  `json:"worker_id,omitempty"`
	OwnerUserID string      `json:"owner_user_id,omitempty"`
	Name        string      `json:"name,omitempty"`
	Confirm     bool        `json:"confirm,omitempty"`
	preapproved bool        // an approval already covered the cost (the agent path)
}

// ShotAsk is a shot named in an ask: the shot, and where in the edit.
type ShotAsk struct {
	ShotID uuid.UUID `json:"shot_id"`
	AtMS   *int      `json:"at_ms,omitempty"`
}

// BeginResult is the begin edit 201.
type BeginResult struct {
	EditID   uuid.UUID `json:"edit_id"`
	JobID    uuid.UUID `json:"job_id"`
	Warnings []string  `json:"warnings"`
}

// JobCreated is a {job_id} reply.
type JobCreated struct {
	JobID uuid.UUID `json:"job_id"`
}

// RerenderBody is POST /edits/:id/rerender.
type RerenderBody struct {
	WorkerID *uuid.UUID `json:"worker_id,omitempty"`
	Confirm  bool       `json:"confirm,omitempty"`
}

// VersionBody is {version}.
type VersionBody struct {
	Version *int `json:"version,omitempty"`
}

// MarkPosted is POST /edits/:id/posts.
type MarkPosted struct {
	Platform string `json:"platform"`
	URL      string `json:"url"`
	Account  string `json:"account"`
	PostType string `json:"post_type"`
	PostedOn string `json:"posted_on"`
}

// PostPatch is PATCH /posts/:id.
type PostPatch struct {
	Views *int64  `json:"views,omitempty"`
	URL   *string `json:"url,omitempty"`
	CTA   *string `json:"cta,omitempty"`
}

// NoteInput is POST /edits/:id/notes.
type NoteInput struct {
	Version *int    `json:"version,omitempty"`
	AtMS    *int    `json:"at_ms"`
	Body    string  `json:"body"`
	Lesson  *string `json:"lesson,omitempty"`
	Scope   *string `json:"scope,omitempty"`
}

// NotePatch is PATCH /notes/:id.
type NotePatch struct {
	Body   *string `json:"body,omitempty"`
	AtMS   *int    `json:"at_ms,omitempty"`
	Lesson *string `json:"lesson,omitempty"`
	Scope  *string `json:"scope,omitempty"`
}

// RevisionRequest is POST /edits/:id/revisions.
type RevisionRequest struct {
	Version     *int        `json:"version,omitempty"`
	Ask         string      `json:"ask,omitempty"`
	NoteIDs     []uuid.UUID `json:"note_ids,omitempty"`
	Shots       []ShotAsk   `json:"shots,omitempty"`
	WorkerID    *uuid.UUID  `json:"worker_id,omitempty"`
	StyleID     *uuid.UUID  `json:"style_id,omitempty"`
	Confirm     bool        `json:"confirm,omitempty"`
	preapproved bool
}

// RevisionResult is the revision 201.
type RevisionResult struct {
	JobID     uuid.UUID `json:"job_id"`
	NotesSent int       `json:"notes_sent"`
}

// RevisionPatch is PATCH /fos-worker/studio/revisions/:id (a note).
type RevisionPatch struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
}

// WorkerEditPatch is PATCH /fos-worker/studio/edits/:id.
type WorkerEditPatch struct {
	Name     *string  `json:"name,omitempty"`
	Stage    *string  `json:"stage,omitempty"`
	Progress *float64 `json:"progress,omitempty"`
}

// VersionCreate is POST /fos-worker/studio/versions.
type VersionCreate struct {
	EditID          uuid.UUID       `json:"edit_id"`
	Number          int             `json:"number"`
	VideoUploadID   uuid.UUID       `json:"video_upload_id"`
	PosterUploadID  *uuid.UUID      `json:"poster_upload_id,omitempty"`
	PreviewUploadID *uuid.UUID      `json:"preview_upload_id,omitempty"`
	DurationS       float64         `json:"duration_s"`
	Segments        []SegmentInput  `json:"segments,omitempty"`
	JobID           *uuid.UUID      `json:"job_id,omitempty"`
	Extra           json.RawMessage `json:"-"`
}

// FileRow is a raw clip in the files card.
type FileRow struct {
	ClipID     uuid.UUID  `json:"clip_id"`
	ShootID    *uuid.UUID `json:"shoot_id"`
	Filename   string     `json:"filename"`
	Path       string     `json:"path"`
	DurationMS *int       `json:"duration_ms"`
	SizeBytes  int64      `json:"size_bytes"`
	Media      string     `json:"media"`
	URL        *string    `json:"url"`
	StorageKey *string    `json:"storage_key,omitempty"`
	DriveFile  *string    `json:"drive_file_id,omitempty"`
}

// FilesView is GET /edits/:id/files.
type FilesView struct {
	Versions []Version `json:"versions"`
	Clips    []FileRow `json:"clips"`
}

// CompareView is GET /edits/:id/compare.
type CompareView struct {
	A               *Version `json:"a"`
	B               *Version `json:"b"`
	ResolvedBetween []Note   `json:"resolved_between"`
}

// TimelineEvent is one row of the edit timeline.
type TimelineEvent struct {
	At      time.Time       `json:"at"`
	Kind    string          `json:"kind"`
	Actor   *string         `json:"actor"`
	Summary string          `json:"summary"`
	Data    json.RawMessage `json:"data"`
}

// Timeline is GET /edits/:id/timeline.
type Timeline struct {
	Events []TimelineEvent `json:"events"`
}

// EditSearchItem is one /edits/search row (an edit, or a shoot with no edit).
type EditSearchItem struct {
	Kind       string    `json:"kind"`
	ID         uuid.UUID `json:"id"`
	Name       string    `json:"name"`
	Stage      string    `json:"stage"`
	PosterURL  *string   `json:"poster_url"`
	PreviewURL *string   `json:"preview_url"`
	Version    *int      `json:"version"`
	OpenNotes  int       `json:"open_notes"`
	DueOn      *string   `json:"due_on"`
	Why        []string  `json:"why"`
	Score      float64   `json:"score"`
	PosterKey  *string   `json:"poster_key,omitempty"`
	PreviewKey *string   `json:"preview_key,omitempty"`
}

// HandoffBody is POST /edits/:id/handoff.
type HandoffBody struct {
	Action string `json:"action"`
	Note   string `json:"note,omitempty"`
}
