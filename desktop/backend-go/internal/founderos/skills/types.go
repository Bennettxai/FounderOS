// Package skills is M08 Skills tree (spec/modules/M08-skills.md): the
// workspace's skills registry. Every skill is a SKILL.md (plus optional
// files and a GROUP file) stored per workspace, versioned by content hash,
// indexed in OE, and linked many-to-many to agents. It draws agents and
// their skills on the shared graph (view=skills), adds the skill ring to
// view=knowledge, builds new skills with propose-then-create, and imports a
// folder of SKILL.md files with a dry run first.
package skills

import (
	"time"

	"github.com/google/uuid"
)

// Module is the fos_modules id.
const Module = "skills"

// Statuses (§4).
const (
	StatusDraft    = "draft"
	StatusLive     = "live"
	StatusArchived = "archived"
)

// OE index states (§6.4).
const (
	OEPending       = "pending"
	OEIndexed       = "indexed"
	OEFailed        = "failed"
	OENotConfigured = "not_configured"
)

// Sources (§4).
const (
	SourceBuilder = "builder"
	SourceImport  = "import"
	SourceAPI     = "api"
)

// SetupOE is the brain's Set up link (M10 catalogue slug).
const SetupOE = "/connections#optimalengine"

// File is one file of a version: {path, size, sha256} (storage_key stays
// server side).
type File struct {
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	SHA256     string `json:"sha256"`
	StorageKey string `json:"storage_key,omitempty"`
}

// SkillSummary is a list row (§5.2).
type SkillSummary struct {
	Slug        string     `json:"slug"`
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Domain      string     `json:"domain"`
	Group       string     `json:"group"`
	Status      string     `json:"status"`
	Version     string     `json:"version"`
	AgentsCount int        `json:"agents_count"`
	Runs30d     int        `json:"runs_30d"`
	LastRunAt   *time.Time `json:"last_run_at"`
	OEState     string     `json:"oe_state"`
}

// UsedBy is one agent linked to a skill.
type UsedBy struct {
	AgentID   uuid.UUID `json:"agent_id"`
	Name      string    `json:"name"`
	Slug      string    `json:"slug"`
	PinnedSHA *string   `json:"pinned_sha"`
}

// OEInfo is a skill's index state (§3.3 Brain).
type OEInfo struct {
	State      string     `json:"state"`
	IndexedSHA *string    `json:"indexed_sha"`
	SignalID   *string    `json:"signal_id"`
	Error      *string    `json:"error"`
	Attempts   int        `json:"attempts"`
	RetryAt    *time.Time `json:"retry_at"`
}

// ReadRef is one frontmatter reads slug; Known is null when the brain
// couldn't be asked.
type ReadRef struct {
	Slug  string `json:"slug"`
	Known *bool  `json:"known"`
}

// Skill is GET /skills/:slug.
type Skill struct {
	SkillSummary
	ID          uuid.UUID      `json:"id"`
	CurrentSHA  string         `json:"current_sha"`
	Body        string         `json:"body"`
	Frontmatter map[string]any `json:"frontmatter"`
	Files       []File         `json:"files"`
	UsedBy      []UsedBy       `json:"used_by"`
	BuildsOn    []string       `json:"builds_on"`
	UsedIn      []string       `json:"used_in"`
	Reads       []ReadRef      `json:"reads"`
	Warnings    []string       `json:"warnings"`
	OE          OEInfo         `json:"oe"`
	Source      string         `json:"source"`
	CreatedBy   *string        `json:"created_by"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
}

// Group is one Domain/Group with its skill count.
type Group struct {
	Domain string `json:"domain"`
	Group  string `json:"group"`
	Count  int    `json:"count"`
}

// Version is one row of GET /skills/:slug/versions.
type Version struct {
	SHA       string    `json:"sha"`
	CreatedAt time.Time `json:"created_at"`
	CreatedBy *string   `json:"created_by"`
	Files     []File    `json:"files"`
}

// VersionBody is GET /skills/:slug/versions/:sha.
type VersionBody struct {
	SHA         string         `json:"sha"`
	Body        string         `json:"body"`
	Frontmatter map[string]any `json:"frontmatter"`
	Files       []File         `json:"files"`
	CreatedAt   time.Time      `json:"created_at"`
	CreatedBy   *string        `json:"created_by"`
}

// RunAgent names the agent of a run row.
type RunAgent struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// RunItem is one run that loaded a skill.
type RunItem struct {
	RunID   uuid.UUID `json:"run_id"`
	Agent   RunAgent  `json:"agent"`
	At      time.Time `json:"at"`
	OK      *bool     `json:"ok"`
	Version string    `json:"version"`
	Href    string    `json:"href"`
}

// RunStats are a skill's run counts.
type RunStats struct {
	D7     int        `json:"d7"`
	D30    int        `json:"d30"`
	Total  int        `json:"total"`
	LastAt *time.Time `json:"last_at"`
	// Daily is the last 30 days, oldest first (the sparkline).
	Daily []int `json:"daily"`
}

// Runs is GET /skills/:slug/runs.
type Runs struct {
	Items      []RunItem `json:"items"`
	NextCursor *string   `json:"next_cursor"`
	Stats      RunStats  `json:"stats"`
}

// ProposeResult is POST /skills/propose.
type ProposeResult struct {
	Proposed   Placement   `json:"proposed"`
	Alternates []Placement `json:"alternates"`
	Name       string      `json:"name"`
	Collision  bool        `json:"collision"`
	Suggestion *string     `json:"suggestion,omitempty"`
}

// CreateInput is POST /skills.
type CreateInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Domain      string `json:"domain"`
	Group       string `json:"group"`
}

// PatchInput is PATCH /skills/:slug.
type PatchInput struct {
	Description *string `json:"description"`
	Domain      *string `json:"domain"`
	Group       *string `json:"group"`
	Status      *string `json:"status"`
}

// FileInput is one file of PUT /skills/:slug/body.
type FileInput struct {
	Path          string `json:"path"`
	ContentBase64 string `json:"content_base64"`
}

// BodyInput is PUT /skills/:slug/body.
type BodyInput struct {
	Body  string       `json:"body"`
	Files *[]FileInput `json:"files"`
}

// LinkInput is POST /skills/:slug/agents.
type LinkInput struct {
	AgentID   string  `json:"agent_id"`
	PinnedSHA *string `json:"pinned_sha"`
}

// Link is a created agent link.
type Link struct {
	AgentID   uuid.UUID `json:"agent_id"`
	Skill     string    `json:"skill"`
	PinnedSHA *string   `json:"pinned_sha"`
}

// DepInput is POST /skills/:slug/deps.
type DepInput struct {
	BuildsOn string `json:"builds_on"`
}

// Dep is a created dependency.
type Dep struct {
	Skill    string `json:"skill"`
	BuildsOn string `json:"builds_on"`
	Source   string `json:"source"`
}

// AgentSkill is one linked skill on an M05 agent (Agent.skills).
type AgentSkill struct {
	Slug        string  `json:"slug"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Status      string  `json:"status"`
	Domain      string  `json:"domain"`
	Group       string  `json:"group"`
	Version     string  `json:"version"`
	PinnedSHA   *string `json:"pinned_sha"`
}

// TimelineMax caps GET /skills/timeline (W07-12).
const TimelineMax = 5000

// TimelineItem is one skill on the "Watch it grow" timeline: it appears at
// coalesce(origin_created_at, created_at) and leaves at archived_at.
type TimelineItem struct {
	Slug       string     `json:"slug"`
	Name       string     `json:"name"`
	Domain     string     `json:"domain"`
	Group      string     `json:"group"`
	AppearedAt time.Time  `json:"appeared_at"`
	Approx     bool       `json:"approx"`
	ArchivedAt *time.Time `json:"archived_at"`
}

// Timeline is GET /skills/timeline.
type Timeline struct {
	Items     []TimelineItem `json:"items"`
	FirstAt   *time.Time     `json:"first_at"`
	Now       time.Time      `json:"now"`
	Truncated bool           `json:"truncated"`
}

// View prefs values (W07-14, migration 244).
const (
	LayoutAuto     = "auto"
	LayoutRadial   = "radial"
	LayoutColumns  = "columns"
	GroupByDomain  = "domain"
	GroupByDept    = "department"
	GroupByAgent   = "agent"
	defaultLayout  = LayoutAuto
	defaultGroupBy = GroupByDomain
)

// ViewPrefs is GET and PUT /skills/view-prefs: the caller's own tree layout
// and grouping.
type ViewPrefs struct {
	Layout  string `json:"layout"`
	GroupBy string `json:"group_by"`
}

// ViewPrefsInput is PUT /skills/view-prefs; an absent field keeps its value.
type ViewPrefsInput struct {
	Layout  *string `json:"layout"`
	GroupBy *string `json:"group_by"`
}

// PlacementRef is a skill's Domain and bare Group in the skills.moved event.
type PlacementRef struct {
	Domain string `json:"domain"`
	Group  string `json:"group"`
}
