package studio

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// ---- uploads ----

// UploadCreate is POST /uploads.
type UploadCreate struct {
	Purpose     string `json:"purpose"`
	Name        string `json:"name"`
	SizeBytes   int64  `json:"size_bytes"`
	ContentType string `json:"content_type"`
}

// Upload is fos_studio_uploads.
type Upload struct {
	ID            uuid.UUID `json:"id"`
	Purpose       string    `json:"purpose"`
	Name          string    `json:"name"`
	SizeBytes     int64     `json:"size_bytes"`
	ContentType   string    `json:"content_type"`
	ChunkBytes    int       `json:"chunk_bytes"`
	PartsTotal    int       `json:"parts_total"`
	PartsDone     int       `json:"parts_done"`
	State         string    `json:"state"`
	StorageKey    string    `json:"-"`
	SHA256        *string   `json:"sha256"`
	CreatedByKind string    `json:"created_by_kind"`
	CreatedByID   *string   `json:"created_by_id"`
	ExpiresAt     time.Time `json:"expires_at"`
	CreatedAt     time.Time `json:"created_at"`
}

// uploadRow is Upload with its key, for the store.
type uploadRow struct {
	Upload
	Key string `json:"storage_key"`
	// SizeOpen: the size isn't known until complete (the graded.tgz the
	// grade handoff opens at claim); PartsTotal is the cap meanwhile.
	SizeOpen bool `json:"size_open"`
}

// UploadOpened is the 201.
type UploadOpened struct {
	ID         uuid.UUID `json:"id"`
	ChunkBytes int       `json:"chunk_bytes"`
	PartsTotal int       `json:"parts_total"`
}

// PartResult is PUT /uploads/:id/parts/:n.
type PartResult struct {
	N    int    `json:"n"`
	ETag string `json:"etag"`
}

// CompleteBody is POST /uploads/:id/complete.
type CompleteBody struct {
	SHA256 string `json:"sha256,omitempty"`
}

// UploadDone is the complete answer.
type UploadDone struct {
	Upload Upload `json:"upload"`
	Clip   *Clip  `json:"clip,omitempty"`
	Asset  *Asset `json:"asset,omitempty"`
}

// ---- footage ----

// Source is fos_studio_sources.
type Source struct {
	ID            uuid.UUID  `json:"id"`
	Kind          string     `json:"kind"`
	Name          string     `json:"name"`
	DriveFolderID *string    `json:"drive_folder_id"`
	State         string     `json:"state"`
	LastScanAt    *time.Time `json:"last_scan_at"`
	Error         *string    `json:"error"`
	CreatedAt     time.Time  `json:"created_at"`
	Files         int        `json:"files"`
	Photos        int        `json:"photos"`
	Level         string     `json:"level"`
}

// SourceCreate is POST /sources.
type SourceCreate struct {
	Kind          string `json:"kind"`
	DriveFolderID string `json:"drive_folder_id"`
	Name          string `json:"name"`
}

// Shoot is fos_studio_shoots.
type Shoot struct {
	ID             uuid.UUID  `json:"id"`
	Title          string     `json:"title"`
	ShotOn         *string    `json:"shot_on"`
	SourceID       *uuid.UUID `json:"source_id"`
	PosterKey      *string    `json:"poster_key,omitempty"`
	PosterURL      *string    `json:"poster_url"`
	Camera         *string    `json:"camera"`
	Graded         *bool      `json:"graded"`
	Ignored        bool       `json:"ignored"`
	AssigneeUserID *string    `json:"assignee_user_id"`
	Pillar         *string    `json:"pillar"`
	Brief          *string    `json:"brief"`
	DumpPlanID     *uuid.UUID `json:"dump_plan_id"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
	ClipCount      int        `json:"clip_count"`
	EditCount      int        `json:"edit_count"`
	Clips          []Clip     `json:"clips,omitempty"`
}

// ShootPatch is PATCH /shoots/:id.
type ShootPatch struct {
	Title   *string `json:"title,omitempty"`
	Graded  *bool   `json:"graded,omitempty"`
	Pillar  *string `json:"pillar,omitempty"`
	Brief   *string `json:"brief,omitempty"`
	Ignored *bool   `json:"ignored,omitempty"`
}

// PassBody is POST /shoots/:id/pass.
type PassBody struct {
	UserID *string `json:"user_id"`
}

// AssignClips is POST /shoots/:id/clips.
type AssignClips struct {
	ClipIDs []uuid.UUID `json:"clip_ids"`
}

// AssignResult is the assign answer.
type AssignResult struct {
	Shoot Shoot `json:"shoot"`
	Moved int   `json:"moved"`
}

// Clip is fos_studio_clips.
type Clip struct {
	ID           uuid.UUID  `json:"id"`
	SourceID     uuid.UUID  `json:"source_id"`
	ShootID      *uuid.UUID `json:"shoot_id"`
	Media        string     `json:"media"`
	Origin       string     `json:"origin"`
	DriveFileID  *string    `json:"drive_file_id,omitempty"`
	StorageKey   *string    `json:"storage_key,omitempty"`
	Filename     string     `json:"filename"`
	Path         string     `json:"path"`
	SizeBytes    int64      `json:"size_bytes"`
	MD5          *string    `json:"md5"`
	SHA256       *string    `json:"sha256"`
	Mime         *string    `json:"mime"`
	DurationMS   *int       `json:"duration_ms"`
	Width        *int       `json:"width"`
	Height       *int       `json:"height"`
	FPS          *float64   `json:"fps"`
	VCodec       *string    `json:"vcodec"`
	HasAudio     *bool      `json:"has_audio"`
	Camera       *string    `json:"camera"`
	CapturedAt   *time.Time `json:"captured_at"`
	CapturedTime *string    `json:"captured_time"`
	StableAt     *time.Time `json:"stable_at"`
	DumpState    *string    `json:"dump_state"`
	IndexState   string     `json:"index_state"`
	IndexError   *string    `json:"index_error"`
	Ignored      bool       `json:"ignored"`
	Position     int        `json:"position"`
	FirstSeenAt  time.Time  `json:"first_seen_at"`
	CreatedAt    time.Time  `json:"created_at"`
	URL          *string    `json:"url"`
}

// ClipPatch is PATCH /clips/:id.
type ClipPatch struct {
	Ignored *bool `json:"ignored,omitempty"`
}

// EDLClip is the pipeline's clip shape {src, in, out} (seconds).
type EDLClip struct {
	Src string  `json:"src"`
	In  float64 `json:"in"`
	Out float64 `json:"out"`
}

// ShotHit is one /footage/search result.
type ShotHit struct {
	ShotID            uuid.UUID           `json:"shot_id"`
	ClipID            uuid.UUID           `json:"clip_id"`
	ShootID           *uuid.UUID          `json:"shoot_id"`
	TInMS             int                 `json:"t_in_ms"`
	TOutMS            int                 `json:"t_out_ms"`
	ThumbKey          *string             `json:"thumb_key,omitempty"`
	ThumbURL          *string             `json:"thumb_url"`
	Caption           *string             `json:"caption"`
	Tags              map[string][]string `json:"tags"`
	TranscriptSnippet *string             `json:"transcript_snippet"`
	Score             float64             `json:"score"`
	Why               []string            `json:"why"`
	EDLClip           EDLClip             `json:"edl_clip"`
	TimeOfDay         *string             `json:"time_of_day"`
	Setting           *string             `json:"setting"`
	ShootTitle        *string             `json:"shoot_title"`
	Filename          string              `json:"filename"`
}

// ShotSearch is GET /footage/search.
type ShotSearch struct {
	Items      []ShotHit `json:"items"`
	NextCursor *string   `json:"next_cursor"`
	Mode       string    `json:"mode"`
	Suggested  []string  `json:"suggested"`
}

// Shot is fos_studio_shots.
type Shot struct {
	ID           uuid.UUID           `json:"id"`
	ClipID       uuid.UUID           `json:"clip_id"`
	TInMS        int                 `json:"t_in_ms"`
	TOutMS       int                 `json:"t_out_ms"`
	KeyframeKeys []string            `json:"keyframe_keys,omitempty"`
	ThumbKey     *string             `json:"thumb_key,omitempty"`
	ThumbURL     *string             `json:"thumb_url"`
	Caption      *string             `json:"caption"`
	TimeOfDay    *string             `json:"time_of_day"`
	Setting      *string             `json:"setting"`
	Energy       *string             `json:"energy"`
	PeopleCount  *int                `json:"people_count"`
	Activity     []string            `json:"activity"`
	ShotType     []string            `json:"shot_type"`
	Quality      []string            `json:"quality"`
	Orientation  *string             `json:"orientation"`
	Tags         map[string][]string `json:"tags"`
	TagSources   json.RawMessage     `json:"tag_sources"`
	Suggested    []string            `json:"suggested"`
	Transcript   *string             `json:"transcript"`
	TaggedAt     *time.Time          `json:"tagged_at"`
}

// ShotDetail is GET /footage/shots/:id.
type ShotDetail struct {
	Shot         Shot            `json:"shot"`
	KeyframeURLs []string        `json:"keyframe_urls"`
	ClipURL      *string         `json:"clip_url"`
	TagSources   json.RawMessage `json:"tag_sources"`
	Transcript   *string         `json:"transcript"`
	Neighbours   []Shot          `json:"neighbours"`
	Clip         Clip            `json:"clip"`
}

// PhotoHit is one /photos/search result.
type PhotoHit struct {
	PhotoID  uuid.UUID           `json:"photo_id"`
	ClipID   uuid.UUID           `json:"clip_id"`
	ThumbKey *string             `json:"thumb_key,omitempty"`
	ThumbURL *string             `json:"thumb_url"`
	Caption  *string             `json:"caption"`
	Tags     map[string][]string `json:"tags"`
	Score    float64             `json:"score"`
}

// PhotoSearch is GET /photos/search.
type PhotoSearch struct {
	Items      []PhotoHit `json:"items"`
	NextCursor *string    `json:"next_cursor"`
	Mode       string     `json:"mode"`
}

// PhotoDetail is GET /photos/:id.
type PhotoDetail struct {
	Photo      PhotoHit        `json:"photo"`
	URL        *string         `json:"url"`
	TagSources json.RawMessage `json:"tag_sources"`
}

// FootageStatus is GET /footage/status.
type FootageStatus struct {
	Clips       int             `json:"clips"`
	Photos      int             `json:"photos"`
	IndexedPct  *float64        `json:"indexed_pct"`
	Shots       int             `json:"shots"`
	Tagged      int             `json:"tagged"`
	Transcribed int             `json:"transcribed"`
	Bytes       int64           `json:"bytes"`
	BySource    []SourceLevel   `json:"by_source"`
	JobsWaiting int             `json:"jobs_waiting"`
	Errors      []FootageError  `json:"errors"`
	IndexOn     bool            `json:"index_footage"`
	Extra       json.RawMessage `json:"-"`
}

// SourceLevel is a source's footage level (§6.7).
type SourceLevel struct {
	SourceID uuid.UUID `json:"source_id"`
	Name     string    `json:"name"`
	Level    string    `json:"level"`
	Clips    int       `json:"clips"`
	Indexed  int       `json:"indexed"`
	Tagged   int       `json:"tagged"`
}

// FootageError is one recent indexing error.
type FootageError struct {
	ClipID   uuid.UUID `json:"clip_id"`
	Filename string    `json:"filename"`
	Error    string    `json:"error"`
	At       time.Time `json:"at"`
}

// DumpView is GET /dump.
type DumpView struct {
	Files   []Clip     `json:"files"`
	Waiting int        `json:"waiting"`
	Stable  int        `json:"stable"`
	Plans   []DumpPlan `json:"plans"`
}

// DumpGroup is one group in a plan.
type DumpGroup struct {
	Key         string      `json:"key"`
	Family      string      `json:"family"`
	Camera      string      `json:"camera"`
	Days        []string    `json:"days"`
	Time        string      `json:"time"`
	Label       string      `json:"label"`
	Summary     string      `json:"summary"`
	Graded      *bool       `json:"graded"`
	SizeBytes   int64       `json:"size_bytes"`
	DurationS   float64     `json:"duration_s"`
	ClipIDs     []uuid.UUID `json:"clip_ids"`
	TargetTitle string      `json:"target_title"`
	Ignored     bool        `json:"ignored"`
}

// DumpBody is the plan body.
type DumpBody struct {
	Groups     []DumpGroup            `json:"groups"`
	Duplicates map[string][]uuid.UUID `json:"duplicates"`
	LeftInDump []uuid.UUID            `json:"left_in_dump"`
	ShootIDs   []uuid.UUID            `json:"shoot_ids,omitempty"`
}

// DumpPlan is fos_studio_dump_plans.
type DumpPlan struct {
	ID        uuid.UUID  `json:"id"`
	SourceID  uuid.UUID  `json:"source_id"`
	Status    string     `json:"status"`
	Body      DumpBody   `json:"body"`
	AppliedAt *time.Time `json:"applied_at"`
	UndoUntil *time.Time `json:"undo_until"`
	Error     *string    `json:"error"`
	Reason    *string    `json:"reason"`
	CreatedBy *string    `json:"created_by"`
	CreatedAt time.Time  `json:"created_at"`
}

// PlanCreate is POST /dump/plans.
type PlanCreate struct {
	SourceID uuid.UUID `json:"source_id"`
}

// PlanEdit is PATCH /dump/plans/:id.
type PlanEdit struct {
	Op      string `json:"op"`
	Key     string `json:"key"`
	Title   string `json:"title,omitempty"`
	Ignored *bool  `json:"ignored,omitempty"`
	Into    string `json:"into,omitempty"`
}

// ScanStarted is POST /sources/:id/scan.
type ScanStarted struct {
	ScanID uuid.UUID `json:"scan_id"`
	Added  int       `json:"added"`
	Stable int       `json:"stable"`
}

// IndexInput is POST /fos-worker/studio/footage/:clip_id/index.
type IndexInput struct {
	Probe struct {
		DurationMS *int       `json:"duration_ms"`
		Width      *int       `json:"width"`
		Height     *int       `json:"height"`
		FPS        *float64   `json:"fps"`
		VCodec     *string    `json:"vcodec"`
		HasAudio   *bool      `json:"has_audio"`
		Camera     *string    `json:"camera"`
		CapturedAt *time.Time `json:"captured_at"`
		SHA256     *string    `json:"sha256"`
	} `json:"probe"`
	Shots []struct {
		TInMS             int         `json:"t_in_ms"`
		TOutMS            int         `json:"t_out_ms"`
		KeyframeUploadIDs []uuid.UUID `json:"keyframe_upload_ids"`
	} `json:"shots,omitempty"`
	Transcript []struct {
		TInMS  int    `json:"t_in_ms"`
		TOutMS int    `json:"t_out_ms"`
		Text   string `json:"text"`
	} `json:"transcript,omitempty"`
	SheetUploadIDs []uuid.UUID `json:"sheet_upload_ids,omitempty"`
	Photo          *struct {
		ThumbUploadID uuid.UUID `json:"thumb_upload_id"`
	} `json:"photo,omitempty"`
}

// IndexResult is the index answer.
type IndexResult struct {
	Clip  Clip      `json:"clip"`
	Shots []Shot    `json:"shots,omitempty"`
	Photo *PhotoHit `json:"photo,omitempty"`
}

// ---- library ----

// Style is fos_studio_styles.
type Style struct {
	ID            uuid.UUID       `json:"id"`
	Slug          string          `json:"slug"`
	Name          string          `json:"name"`
	NameSetBy     string          `json:"name_set_by"`
	Purpose       *string         `json:"purpose"`
	Description   string          `json:"description"`
	Format        string          `json:"format"`
	Aspect        string          `json:"aspect"`
	Skills        []SkillPin      `json:"skills"`
	Notes         string          `json:"notes"`
	Graded        *bool           `json:"graded"`
	Inspiration   []string        `json:"inspiration"`
	Status        string          `json:"status"`
	Version       int             `json:"version"`
	GateReport    json.RawMessage `json:"gate_report"`
	DemoEditID    *uuid.UUID      `json:"demo_edit_id"`
	PosterKey     *string         `json:"poster_key,omitempty"`
	LoopKey       *string         `json:"loop_key,omitempty"`
	PickerKey     *string         `json:"picker_key,omitempty"`
	ThumbKey      *string         `json:"thumb_key,omitempty"`
	PosterURL     *string         `json:"poster_url"`
	LoopURL       *string         `json:"loop_url"`
	PickerURL     *string         `json:"picker_url"`
	ThumbURL      *string         `json:"thumb_url"`
	Position      int             `json:"position"`
	TestFootage   *string         `json:"test_footage"`
	TrainWorkerID *uuid.UUID      `json:"train_worker_id"`
	ApprovedAt    *time.Time      `json:"approved_at"`
	ApprovedBy    *string         `json:"approved_by"`
	CreatedAt     time.Time       `json:"created_at"`
	UpdatedAt     time.Time       `json:"updated_at"`
	Versions      []StyleVersion  `json:"versions,omitempty"`
	Sources       []StyleSource   `json:"sources,omitempty"`

	// Lineage (W09-34, migration 246): lettered variants share a family.
	Family      *string    `json:"family"`
	Variant     *string    `json:"variant"`
	ForkedFrom  *StyleFork `json:"forked_from"`
	SkillBranch *string    `json:"skill_branch"`
	PromotedAt  *time.Time `json:"promoted_at"`
	PromoteNote *string    `json:"promote_note"`
	ArchivedAt  *time.Time `json:"archived_at"`
	// Imported: the style came from the GladOS import (its "From GladOS" chip).
	Imported bool `json:"imported"`
}

// StyleFork names the style version a fork was made from.
type StyleFork struct {
	StyleID uuid.UUID `json:"style_id"`
	Version int       `json:"version"`
	// Name is the parent style's name, for "Forked from {parent} v{N}".
	Name *string `json:"name,omitempty"`
}

// StyleVersion is fos_studio_style_versions.
type StyleVersion struct {
	Number      int             `json:"number"`
	DemoEditID  *uuid.UUID      `json:"demo_edit_id"`
	GateReport  json.RawMessage `json:"gate_report"`
	Rejected    bool            `json:"rejected"`
	RejectLines []string        `json:"reject_lines"`
	CreatedAt   time.Time       `json:"created_at"`

	// Per-version card media and pins (W09-35, migration 247).
	PosterKey    *string    `json:"poster_key,omitempty"`
	LoopKey      *string    `json:"loop_key,omitempty"`
	PickerKey    *string    `json:"picker_key,omitempty"`
	PosterURL    *string    `json:"poster_url"`
	LoopURL      *string    `json:"loop_url"`
	PickerURL    *string    `json:"picker_url"`
	SkillVersion *string    `json:"skill_version"`
	RejectedAt   *time.Time `json:"rejected_at"`
	ApprovedAt   *time.Time `json:"approved_at"`
	// DemoURL is the version's demo video (the demo edit's version), when it has one.
	DemoKey *string `json:"demo_key,omitempty"`
	DemoURL *string `json:"demo_url"`
	// DemoLinked: the demo lives on Drive and plays through the Drive connection.
	DemoLinked bool `json:"demo_linked"`
}

// StyleSource is fos_studio_style_sources.
type StyleSource struct {
	ID        uuid.UUID  `json:"id"`
	StyleID   uuid.UUID  `json:"style_id"`
	Kind      string     `json:"kind"`
	URL       *string    `json:"url"`
	EditID    *uuid.UUID `json:"edit_id"`
	UploadID  *uuid.UUID `json:"upload_id"`
	State     string     `json:"state"`
	DurationS *float64   `json:"duration_s"`
	Error     *string    `json:"error"`
	CreatedAt time.Time  `json:"created_at"`

	// Import shape (W09-36, migration 248).
	InS          *float64        `json:"in_s"`
	OutS         *float64        `json:"out_s"`
	SHA256       *string         `json:"sha256"`
	VersionAdded *int            `json:"version_added"`
	Analysis     json.RawMessage `json:"analysis"`
	StorageKey   *string         `json:"storage_key,omitempty"`
	MediaURL     *string         `json:"media_url"`
	// Linked: the source is a Final on Drive (not copied); it plays through the Drive connection.
	Linked bool `json:"linked"`
}

// StyleInput is POST/PATCH /styles.
type StyleInput struct {
	Name        *string    `json:"name,omitempty"`
	Format      *string    `json:"format,omitempty"`
	Skills      []SkillPin `json:"skills,omitempty"`
	Notes       *string    `json:"notes,omitempty"`
	Graded      *bool      `json:"graded,omitempty"`
	Inspiration []string   `json:"inspiration,omitempty"`
	Position    *int       `json:"position,omitempty"`
	Description *string    `json:"description,omitempty"`
}

// SourceInput is one training source.
type SourceInput struct {
	Kind     string     `json:"kind"`
	URL      string     `json:"url,omitempty"`
	EditID   *uuid.UUID `json:"edit_id,omitempty"`
	UploadID *uuid.UUID `json:"upload_id,omitempty"`
}

// TrainStyle is POST /styles/train.
type TrainStyle struct {
	Name        string        `json:"name,omitempty"`
	Purpose     string        `json:"purpose"`
	Sources     []SourceInput `json:"sources"`
	TestFootage string        `json:"test_footage"`
	WorkerID    *uuid.UUID    `json:"worker_id"`
	Format      string        `json:"format,omitempty"`
	Confirm     bool          `json:"confirm,omitempty"`
}

// TrainResult is the train 201.
type TrainResult struct {
	StyleID uuid.UUID `json:"style_id"`
	JobID   uuid.UUID `json:"job_id"`
}

// StyleSources is POST /styles/:id/sources.
type StyleSources struct {
	Sources []SourceInput `json:"sources"`
}

// StyleRevise is POST /styles/:id/revise.
type StyleRevise struct {
	Version int        `json:"version"`
	Ask     string     `json:"ask"`
	Notes   []NoteLine `json:"notes,omitempty"`
	Confirm bool       `json:"confirm,omitempty"`
}

// NoteLine is a timecoded line.
type NoteLine struct {
	AtMS *int   `json:"at_ms"`
	Body string `json:"body"`
}

// RejectBody is POST /styles/:id/versions/:n/reject.
type RejectBody struct {
	Lines []string `json:"lines"`
}

// ForkBody is POST /styles/:id/fork.
type ForkBody struct {
	Name        string `json:"name"`
	FromVersion int    `json:"from_version"`
}

// StyleMedia is POST /styles/:id/media.
type StyleMedia struct {
	FromEditID uuid.UUID `json:"from_edit_id"`
	Version    int       `json:"version"`
	AtMS       int       `json:"at_ms"`
}

// StyleDemo is POST /fos-worker/studio/styles/:id/demo.
type StyleDemo struct {
	Version    int             `json:"version"`
	EditID     uuid.UUID       `json:"edit_id"`
	GateReport json.RawMessage `json:"gate_report"`
}

// StyleSourcePatch is PATCH /fos-worker/studio/style-sources/:id.
type StyleSourcePatch struct {
	State     string     `json:"state"`
	DurationS *float64   `json:"duration_s,omitempty"`
	UploadID  *uuid.UUID `json:"upload_id,omitempty"`
	Error     *string    `json:"error,omitempty"`
}

// Skill is the read-only skills mirror.
type Skill struct {
	Slug        string         `json:"slug"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Version     string         `json:"version"`
	UsedBy      int            `json:"used_by"`
	Body        *string        `json:"body,omitempty"`
	Versions    []SkillVersion `json:"versions,omitempty"`
	RemovedAt   *time.Time     `json:"removed_at"`
	SyncedAt    time.Time      `json:"synced_at"`
	// Origin: worker (the pipeline's sync) or import (written once by the GladOS import, D22).
	Origin string `json:"origin" enum:"worker,import"`
}

// SkillVersion is one stored body.
type SkillVersion struct {
	Version     string    `json:"version"`
	FirstSeenAt time.Time `json:"first_seen_at"`
}

// SkillSync is POST /fos-worker/studio/skills.
type SkillSync struct {
	Skills []struct {
		Slug        string `json:"slug"`
		Name        string `json:"name"`
		Description string `json:"description"`
		Version     string `json:"version"`
		Body        string `json:"body"`
	} `json:"skills"`
}

// SkillSyncResult is the sync answer.
type SkillSyncResult struct {
	Added   int `json:"added"`
	Changed int `json:"changed"`
	Removed int `json:"removed"`
}

// Rule is fos_studio_rules.
type Rule struct {
	ID        uuid.UUID       `json:"id"`
	Scope     string          `json:"scope"`
	StyleID   *uuid.UUID      `json:"style_id"`
	EditID    *uuid.UUID      `json:"edit_id"`
	SkillSlug *string         `json:"skill_slug"`
	Category  string          `json:"category"`
	Kind      string          `json:"kind"`
	Hard      bool            `json:"hard"`
	Why       *string         `json:"why"`
	Body      string          `json:"body"`
	Source    string          `json:"source"`
	Status    string          `json:"status"`
	SeenCount int             `json:"seen_count"`
	Evidence  json.RawMessage `json:"evidence"`
	CreatedBy *string         `json:"created_by"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`

	// Checks and origin (W09-38, migration 250).
	Check      json.RawMessage `json:"check"`
	FiredCount int             `json:"fired_count"`
	Suggested  json.RawMessage `json:"suggested"`
	Origin     *RuleOrigin     `json:"origin"`
	// History is the rule's event log with before and after, newest first (GET /rules only).
	History []RuleEvent `json:"history,omitempty"`
}

// RuleOrigin names the style version a reject-born rule came from.
type RuleOrigin struct {
	StyleID uuid.UUID `json:"style_id"`
	Version *int      `json:"version"`
	// Name is the style's name, for "From {style} v{N}".
	Name *string `json:"name,omitempty"`
}

// RuleEvent is one fos_studio_rule_events row.
type RuleEvent struct {
	Action string          `json:"action"`
	Actor  *string         `json:"actor"`
	At     time.Time       `json:"at"`
	Before json.RawMessage `json:"before"`
	After  json.RawMessage `json:"after"`
}

// RuleInput is POST/PATCH /rules.
type RuleInput struct {
	Scope     *string    `json:"scope,omitempty"`
	StyleID   *uuid.UUID `json:"style_id,omitempty"`
	EditID    *uuid.UUID `json:"edit_id,omitempty"`
	SkillSlug *string    `json:"skill_slug,omitempty"`
	Category  *string    `json:"category,omitempty"`
	Kind      *string    `json:"kind,omitempty"`
	Hard      *bool      `json:"hard,omitempty"`
	Why       *string    `json:"why,omitempty"`
	Body      *string    `json:"body,omitempty"`
	// Check is a check rule's machine-readable check (required when kind is check).
	Check json.RawMessage `json:"check,omitempty"`
}

// Asset is fos_studio_assets.
type Asset struct {
	ID         uuid.UUID  `json:"id"`
	Kind       string     `json:"kind"`
	Name       string     `json:"name"`
	Tags       []string   `json:"tags"`
	StorageKey string     `json:"storage_key,omitempty"`
	URL        *string    `json:"url"`
	SizeBytes  int64      `json:"size_bytes"`
	Mime       *string    `json:"mime"`
	Banned     bool       `json:"banned"`
	BannedAt   *time.Time `json:"banned_at"`
	BanReason  *string    `json:"ban_reason"`
	UsedCount  int        `json:"used_count"`
	LastUsedAt *time.Time `json:"last_used_at"`
	CreatedAt  time.Time  `json:"created_at"`

	// License and details (W09-37, migration 249).
	License    *string     `json:"license"`
	Source     *string     `json:"source"`
	SourceURL  *string     `json:"source_url"`
	MD5        *string     `json:"md5"`
	DurationS  *float64    `json:"duration_s"`
	Width      *int        `json:"width"`
	Height     *int        `json:"height"`
	Alpha      *bool       `json:"alpha"`
	Blend      *string     `json:"blend"`
	PreviewKey *string     `json:"preview_key,omitempty"`
	PreviewURL *string     `json:"preview_url"`
	BanRuleID  *uuid.UUID  `json:"ban_rule_id"`
	State      string      `json:"state" enum:"processing,active,failed"`
	UsedIn     []uuid.UUID `json:"used_in"`
	// Linked: the file lives on Drive (a Final or a linked import) and plays through the Drive connection.
	Linked bool `json:"linked"`
}

// AssetInput is POST /assets.
type AssetInput struct {
	UploadID uuid.UUID `json:"upload_id"`
	Kind     string    `json:"kind"`
	Name     string    `json:"name"`
	Tags     []string  `json:"tags"`
}

// AssetPatch is PATCH /assets/:id.
type AssetPatch struct {
	Kind *string  `json:"kind,omitempty"`
	Name *string  `json:"name,omitempty"`
	Tags []string `json:"tags,omitempty"`
}

// BanBody is POST /assets/:id/ban.
type BanBody struct {
	Scope   string `json:"scope"`
	Tag     string `json:"tag,omitempty"`
	AddRule bool   `json:"add_rule,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

// AssetUsed is POST /fos-worker/studio/assets/:id/used.
type AssetUsed struct {
	JobID uuid.UUID `json:"job_id"`
}

// ---- calendar and posting ----

// Pillar is one weekday pillar.
type Pillar struct {
	Weekday     int     `json:"weekday"`
	Name        *string `json:"name"`
	ColourToken *string `json:"colour_token"`
	Feed        bool    `json:"feed"`
}

// PillarsBody is PUT /pillars.
type PillarsBody struct {
	Days []Pillar `json:"days"`
}

// Idea is fos_studio_ideas.
type Idea struct {
	ID         uuid.UUID   `json:"id"`
	Title      string      `json:"title"`
	Day        *string     `json:"day"`
	Pillar     *string     `json:"pillar"`
	Hook       string      `json:"hook"`
	Body       string      `json:"body"`
	Format     string      `json:"format"`
	CTA        string      `json:"cta"`
	TAM        string      `json:"tam"`
	Type       string      `json:"type"`
	LengthS    *int        `json:"length_s"`
	Platforms  []string    `json:"platforms"`
	Notes      string      `json:"notes"`
	FootageURL string      `json:"footage_url"`
	EditID     *uuid.UUID  `json:"edit_id"`
	Archived   bool        `json:"archived"`
	CreatedAt  time.Time   `json:"created_at"`
	UpdatedAt  time.Time   `json:"updated_at"`
	ShootIDs   []uuid.UUID `json:"shoot_ids"`

	// Ideas storage (W09 §6.2, migration 251).
	Tags         []string        `json:"tags"`
	Source       string          `json:"source"`
	CapturedFrom json.RawMessage `json:"captured_from"`
	MergedInto   *uuid.UUID      `json:"merged_into"`
	UsedCount    int             `json:"used_count"`
	LastUsedAt   *time.Time      `json:"last_used_at"`
	ArchivedAt   *time.Time      `json:"archived_at"`
	// Made is true once a video was started from the idea (an edit, or a made link).
	Made bool `json:"made"`
	// Score is the search rank (keyword rank, or the fused rank in semantic mode).
	Score *float64 `json:"score,omitempty"`
}

// IdeaInput is POST/PATCH /ideas.
type IdeaInput struct {
	Title      *string  `json:"title,omitempty"`
	Day        *string  `json:"day,omitempty"`
	Pillar     *string  `json:"pillar,omitempty"`
	Hook       *string  `json:"hook,omitempty"`
	Body       *string  `json:"body,omitempty"`
	Format     *string  `json:"format,omitempty"`
	CTA        *string  `json:"cta,omitempty"`
	TAM        *string  `json:"tam,omitempty"`
	Type       *string  `json:"type,omitempty"`
	LengthS    *int     `json:"length_s,omitempty"`
	Platforms  []string `json:"platforms,omitempty"`
	Notes      *string  `json:"notes,omitempty"`
	FootageURL *string  `json:"footage_url,omitempty"`
	EditID     *string  `json:"edit_id,omitempty"`
	// Tags: free, lowercased and deduped by the service (at most 20, each at most 40).
	Tags []string `json:"tags,omitempty"`
	// Source on create: manual (default), chat, voice or call. Content Lab and the import set their own.
	Source *string `json:"source,omitempty"`
	// CapturedAt on create (the phone's offline capture): when the idea was written, at most 5 minutes ahead of the server clock. It becomes created_at.
	CapturedAt *time.Time `json:"captured_at,omitempty"`
	// KeepBoth on create saves the idea even when one with the same title and hook exists (the duplicate answer's Keep both).
	KeepBoth bool `json:"keep_both,omitempty"`
}

// LooksLike is a near match named on a capture receipt (never merged automatically).
type LooksLike struct {
	ID         uuid.UUID `json:"id"`
	Title      string    `json:"title"`
	Similarity float64   `json:"similarity"`
	Via        string    `json:"via" enum:"trigram,optimal_engine"`
}

// IdeaCreated is POST /ideas's 201.
type IdeaCreated struct {
	Idea      Idea        `json:"idea"`
	LooksLike []LooksLike `json:"looks_like"`
}

// IdeaOEState says whether OptimalEngine answered a search.
type IdeaOEState struct {
	State string  `json:"state" enum:"live,not_configured,error"`
	Setup *string `json:"setup,omitempty"`
	Error *string `json:"error,omitempty"`
}

// IdeaSearch is GET /ideas: the items, the index that answered and OE's state.
type IdeaSearch struct {
	Items      []Idea       `json:"items"`
	NextCursor *string      `json:"next_cursor"`
	Index      string       `json:"index" enum:"postgres,postgres+optimal_engine"`
	OE         *IdeaOEState `json:"oe"`
}

// MergeBody is POST /ideas/:id/merge.
type MergeBody struct {
	Into uuid.UUID `json:"into"`
}

// IdeaMerged is the merge answer: the idea that was kept, and its Undo.
type IdeaMerged struct {
	Idea      Idea      `json:"idea"`
	Merged    uuid.UUID `json:"merged"`
	ActionID  uuid.UUID `json:"action_id"`
	UndoUntil time.Time `json:"undo_until"`
}

// IdeaAgain is POST /ideas/:id/again's 201.
type IdeaAgain struct {
	Idea Idea `json:"idea"`
}

// IdeaLink is fos_studio_idea_links: provenance and reuse.
type IdeaLink struct {
	IdeaID    uuid.UUID `json:"idea_id"`
	Kind      string    `json:"kind" enum:"lab_idea,angle_run,edit,thread,message,post,idea"`
	Ref       string    `json:"ref"`
	Role      string    `json:"role" enum:"origin,made,reused,related,duplicate_of"`
	CreatedBy *string   `json:"created_by"`
	CreatedAt time.Time `json:"created_at"`
	// ResolvedRef is set when an idea link points at a merged idea: the idea that kept it.
	ResolvedRef *string `json:"resolved_ref"`
	// Title names the linked idea or edit when it still exists.
	Title *string `json:"title"`
}

// IdeaLinkInput is POST /ideas/:id/links.
type IdeaLinkInput struct {
	Kind string `json:"kind"`
	Ref  string `json:"ref"`
	Role string `json:"role"`
}

// IdeaShoot is POST /ideas/:id/shoots.
type IdeaShoot struct {
	ShootID uuid.UUID `json:"shoot_id"`
}

// Entry is a calendar entry.
type Entry struct {
	ID        uuid.UUID  `json:"id"`
	EditID    *uuid.UUID `json:"edit_id"`
	IdeaID    *uuid.UUID `json:"idea_id"`
	Day       string     `json:"day"`
	Position  int        `json:"position"`
	Platforms []string   `json:"platforms"`
	Time      *string    `json:"time"`
	Draft     bool       `json:"draft"`
	Title     string     `json:"title"`
	PosterKey *string    `json:"poster_key,omitempty"`
	PosterURL *string    `json:"poster_url"`
	CreatedAt time.Time  `json:"created_at"`
}

// EntryInput is POST/PATCH /entries.
type EntryInput struct {
	EditID    *uuid.UUID `json:"edit_id,omitempty"`
	IdeaID    *uuid.UUID `json:"idea_id,omitempty"`
	Day       *string    `json:"day,omitempty"`
	Position  *int       `json:"position,omitempty"`
	Platforms []string   `json:"platforms,omitempty"`
	Time      *string    `json:"time,omitempty"`
}

// MonthBody is {month} for autofill.
type MonthBody struct {
	Month string      `json:"month"`
	IDs   []uuid.UUID `json:"ids,omitempty"`
}

// EntriesResult is {entries}.
type EntriesResult struct {
	Entries []Entry `json:"entries"`
}

// CalendarDay is one day of the month.
type CalendarDay struct {
	Day     string  `json:"day"`
	Pillar  *Pillar `json:"pillar"`
	Entries []Entry `json:"entries"`
}

// Unplaced is an item not on the calendar.
type Unplaced struct {
	Kind  string    `json:"kind"`
	ID    uuid.UUID `json:"id"`
	Title string    `json:"title"`
	Stage *string   `json:"stage"`
}

// ZernioState is the calendar's Zernio line.
type ZernioState struct {
	State    string            `json:"state"`
	Accounts map[string]string `json:"accounts"`
}

// CalendarView is GET /calendar.
type CalendarView struct {
	Days     []CalendarDay  `json:"days"`
	Unplaced []Unplaced     `json:"unplaced"`
	Pillars  []Pillar       `json:"pillars"`
	Targets  map[string]int `json:"targets"`
	Zernio   ZernioState    `json:"zernio"`
}

// Angle is one Find angles result.
type Angle struct {
	Title   string   `json:"title"`
	Hook    string   `json:"hook"`
	Why     string   `json:"why"`
	Sources []string `json:"sources"`
}

// AngleRun is fos_studio_angle_runs.
type AngleRun struct {
	ID         uuid.UUID  `json:"id"`
	IdeaID     uuid.UUID  `json:"idea_id"`
	Status     string     `json:"status"`
	Angles     []Angle    `json:"angles"`
	Picked     *int       `json:"picked"`
	Body       *string    `json:"body"`
	Error      *string    `json:"error"`
	CreatedAt  time.Time  `json:"created_at"`
	FinishedAt *time.Time `json:"finished_at"`
}

// RunStarted is a {run_id} 202.
type RunStarted struct {
	RunID uuid.UUID `json:"run_id"`
}

// PickBody is POST /ideas/:id/angles/:run/pick.
type PickBody struct {
	Angle   int  `json:"angle"`
	Confirm bool `json:"confirm,omitempty"`
}

// PostStep is one post-run step.
type PostStep struct {
	Step       string     `json:"step"`
	State      string     `json:"state"`
	Note       *string    `json:"note"`
	Link       *string    `json:"link"`
	StartedAt  *time.Time `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at"`
}

// PostRun is fos_studio_post_runs.
type PostRun struct {
	ID             uuid.UUID  `json:"id"`
	EditID         uuid.UUID  `json:"edit_id"`
	Version        int        `json:"version"`
	Status         string     `json:"status"`
	Step           int        `json:"step"`
	Steps          []PostStep `json:"steps"`
	Caption        string     `json:"caption"`
	Keyword        *string    `json:"keyword"`
	Platforms      []string   `json:"platforms"`
	WhenMode       string     `json:"when_mode"`
	DueAt          *time.Time `json:"due_at"`
	Dry            bool       `json:"dry"`
	ApprovalID     *uuid.UUID `json:"approval_id"`
	IdempotencyKey string     `json:"idempotency_key"`
	ZernioPostID   *string    `json:"zernio_post_id"`
	ZernioMediaURL *string    `json:"zernio_media_url"`
	IGURL          *string    `json:"ig_url"`
	FBURL          *string    `json:"fb_url"`
	Error          *string    `json:"error"`
	FixNote        *string    `json:"fix_note"`
	CreatedBy      *string    `json:"created_by"`
	CreatedAt      time.Time  `json:"created_at"`
	FinishedAt     *time.Time `json:"finished_at"`
}

// PostRunCreate is POST /edits/:id/post-runs.
type PostRunCreate struct {
	Caption   string   `json:"caption"`
	Keyword   string   `json:"keyword,omitempty"`
	Platforms []string `json:"platforms"`
	WhenMode  string   `json:"when_mode"`
	Dry       bool     `json:"dry,omitempty"`
	Confirm   bool     `json:"confirm,omitempty"`
	PostAgain bool     `json:"post_again,omitempty"` // the confirm of the 412: an earlier post may already be live
}

// PostRunRetry is POST /post-runs/:id/retry.
type PostRunRetry struct {
	Confirm bool `json:"confirm,omitempty"`
}

// PostRunCreated is the 202.
type PostRunCreated struct {
	PostRun    PostRun   `json:"post_run"`
	ApprovalID uuid.UUID `json:"approval_id"`
}

// PublishPreviewBody is POST /edits/:id/publish/preview.
type PublishPreviewBody struct {
	Platforms []string `json:"platforms"`
}

// ZernioAccount is a connected account.
type ZernioAccount struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// PublishPreview is the preview answer.
type PublishPreview struct {
	Accounts map[string]ZernioAccount `json:"accounts"`
	Used     struct {
		Hour int `json:"hour"`
		Day  int `json:"day"`
	} `json:"used"`
	Limits struct {
		Hour int `json:"hour"`
		Day  int `json:"day"`
	} `json:"limits"`
}

// PublishBody is POST /edits/:id/publish.
type PublishBody struct {
	Platforms         []string          `json:"platforms"`
	Caption           string            `json:"caption"`
	ConfirmedAccounts map[string]string `json:"confirmed_accounts"`
	Confirm           bool              `json:"confirm,omitempty"`
}

// MemberPublish is fos_studio_member_publishes.
type MemberPublish struct {
	ID           uuid.UUID  `json:"id"`
	EditID       uuid.UUID  `json:"edit_id"`
	Platform     string     `json:"platform"`
	ActorUserID  string     `json:"actor_user_id"`
	Status       string     `json:"status"`
	ZernioPostID *string    `json:"zernio_post_id"`
	URL          *string    `json:"url"`
	Error        *string    `json:"error"`
	CreatedAt    time.Time  `json:"created_at"`
	FinishedAt   *time.Time `json:"finished_at"`
}

// PublishResult is {publishes}.
type PublishResult struct {
	Publishes []MemberPublish `json:"publishes"`
}

// TrackerView is GET /tracker.
type TrackerView struct {
	Columns    []TrackerColumn  `json:"columns"`
	Rows       []map[string]any `json:"rows"`
	NextCursor *string          `json:"next_cursor"`
}

// TrackerColumn is one column.
type TrackerColumn struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Editable bool   `json:"editable"`
}

// TrackerCells is PATCH /tracker/cells.
type TrackerCells struct {
	Sheet string `json:"sheet,omitempty"`
	Cells []struct {
		RowID  string `json:"row_id"`
		Column string `json:"column"`
		Value  any    `json:"value"`
	} `json:"cells"`
}

// CellReject is a refused cell.
type CellReject struct {
	RowID  string `json:"row_id"`
	Column string `json:"column"`
	Reason string `json:"reason"`
}

// CellsResult is the cells answer.
type CellsResult struct {
	Applied  int          `json:"applied"`
	Rejected []CellReject `json:"rejected"`
}

// TeamRow is one handoff row on the Team sheet.
type TeamRow struct {
	EditID  *uuid.UUID `json:"edit_id"`
	ShootID *uuid.UUID `json:"shoot_id"`
	Name    string     `json:"name"`
	State   string     `json:"state"`
	Member  *string    `json:"member"`
	Since   time.Time  `json:"since"`
	Version *int       `json:"version"`
}

// TeamMember is a member row.
type TeamMember struct {
	UserID     string `json:"user_id"`
	Name       string `json:"name"`
	Role       string `json:"role"`
	ActiveJobs int    `json:"active_jobs"`
}

// TeamView is GET /team.
type TeamView struct {
	Rows    []TeamRow    `json:"rows"`
	Members []TeamMember `json:"members"`
	Log     []Handoff    `json:"log"`
}

// ---- chat ----

// BriefItem is one card on a brief line.
type BriefItem struct {
	Ref      Ref             `json:"ref"`
	Snapshot json.RawMessage `json:"snapshot"`
}

// BriefLine is one Needs-you line.
type BriefLine struct {
	Key   string      `json:"key"`
	Count int         `json:"count"`
	Items []BriefItem `json:"items"`
}

// Brief is GET /brief.
type Brief struct {
	Lines      []BriefLine `json:"lines"`
	ComputedAt time.Time   `json:"computed_at"`
}

// StatusView is GET /status.
type StatusView struct {
	Config    map[string]string `json:"config"`
	Checklist struct {
		Footage  bool `json:"footage"`
		Machine  bool `json:"machine"`
		Pipeline bool `json:"pipeline"`
	} `json:"checklist"`
	Footage struct {
		IndexFootage bool          `json:"index_footage"`
		BySource     []SourceLevel `json:"by_source"`
		Photos       int           `json:"photos"`
	} `json:"footage"`
	Fakes bool `json:"fakes"`
}

// ThreadCreate is POST /threads.
type ThreadCreate struct {
	About  *Ref  `json:"about,omitempty"`
	Attach []Ref `json:"attach,omitempty"`
}

// ThreadCreated is the 201.
type ThreadCreated struct {
	ThreadID uuid.UUID `json:"thread_id"`
	Subject  *Ref      `json:"subject"`
}

// ThreadRow is one GET /threads row.
type ThreadRow struct {
	ThreadID      uuid.UUID  `json:"thread_id"`
	Title         string     `json:"title"`
	Subject       *Ref       `json:"subject"`
	Preview       string     `json:"preview"`
	LastMessageAt *time.Time `json:"last_message_at"`
	Unread        int        `json:"unread"`
	ArchivedAt    *time.Time `json:"archived_at"`
}

// SubjectBody is PUT /threads/:id/subject.
type SubjectBody struct {
	Subject *Ref   `json:"subject"`
	Via     string `json:"via"`
}

// SubjectResult is the subject answer.
type SubjectResult struct {
	Subject *Ref `json:"subject"`
}

// PlayerBody is PUT /threads/:id/player.
type PlayerBody struct {
	EditID  uuid.UUID `json:"edit_id"`
	Version int       `json:"version"`
	AtMS    int       `json:"at_ms"`
	// Anchor is the thread message the inline player sits under (W09-07), so a reload restores it under its card.
	Anchor *string `json:"anchor,omitempty"`
}

// ThreadPlayer is GET /threads/:id/player: the dock to restore (§3.4,
// fos_studio_threads.player), null when nothing is docked or the edit is
// gone or out of the caller's reach.
type ThreadPlayer struct {
	Player *PlayerBody `json:"player"`
}

// ReadBody is PUT /threads/:id/read.
type ReadBody struct {
	Seq int64 `json:"seq"`
}

// RefState is one GET /refs row.
type RefState struct {
	Ref      Ref             `json:"ref"`
	Exists   bool            `json:"exists"`
	Snapshot json.RawMessage `json:"snapshot"`
}

// Mention is one @ picker row.
type Mention struct {
	Ref       Ref     `json:"ref"`
	Name      string  `json:"name"`
	PosterURL *string `json:"poster_url"`
	Stage     *string `json:"stage"`
	posterKey *string
}

// ActionBody is POST /actions.
type ActionBody struct {
	Tool     string          `json:"tool"`
	Args     json.RawMessage `json:"args"`
	ThreadID *uuid.UUID      `json:"thread_id,omitempty"`
	Via      string          `json:"via"`
	Confirm  bool            `json:"confirm,omitempty"`
}

// Action is fos_studio_actions.
type Action struct {
	ID           uuid.UUID       `json:"id"`
	Tool         string          `json:"tool"`
	Args         json.RawMessage `json:"args"`
	Targets      []Ref           `json:"targets"`
	Via          string          `json:"via"`
	ThreadID     *uuid.UUID      `json:"thread_id"`
	MessageID    *uuid.UUID      `json:"message_id"`
	ApprovalID   *uuid.UUID      `json:"approval_id"`
	RunID        *uuid.UUID      `json:"run_id"`
	ActorUserID  *string         `json:"actor_user_id"`
	OK           bool            `json:"ok"`
	Result       json.RawMessage `json:"result"`
	Error        *string         `json:"error"`
	Undo         json.RawMessage `json:"undo,omitempty"`
	UndoUntil    *time.Time      `json:"undo_until"`
	UndoneAt     *time.Time      `json:"undone_at"`
	UndoneBy     *string         `json:"undone_by"`
	UndoActionID *uuid.UUID      `json:"undo_action_id"`
	CreatedAt    time.Time       `json:"created_at"`
}

// ActionResult is the POST /actions 201. A read command (a T0 tool with
// via=command) writes no action: action is null and its card is posted into
// the thread as a system message (receipt_message_id) and returned in card.
type ActionResult struct {
	Action           *Action        `json:"action"`
	ReceiptMessageID *uuid.UUID     `json:"receipt_message_id"`
	Card             map[string]any `json:"card,omitempty"`
}

// TurnRow is one turn-log row.
type TurnRow struct {
	RunID              uuid.UUID       `json:"run_id"`
	ThreadID           *uuid.UUID      `json:"thread_id"`
	Status             string          `json:"status"`
	CreatedAt          time.Time       `json:"created_at"`
	FinishedAt         *time.Time      `json:"finished_at"`
	TokensIn           *int64          `json:"tokens_in"`
	TokensOut          *int64          `json:"tokens_out"`
	CostCents          *float64        `json:"cost_cents"`
	Tools              []string        `json:"tools"`
	Latencies          json.RawMessage `json:"latencies"`
	ProposalsCreated   int             `json:"proposals_created"`
	ProposalsConfirmed int             `json:"proposals_confirmed"`
	ProposalsRejected  int             `json:"proposals_rejected"`
	ProposalsExpired   int             `json:"proposals_expired"`
}

// List is the §6.3 list shape.
type List[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// Approval202 is a {approval_id} 202.
type Approval202 struct {
	ApprovalID uuid.UUID `json:"approval_id"`
}
