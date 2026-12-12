// Package contentlab is M03 Content Lab's Go side (spec/modules/M03-content-lab.md):
// the /api/v1/fos/lab routes, the allow-listed proxy to the CINTEL fork's
// internal API, spend lines and the gate, the usage pull into the one
// ledger, the money scheduler, the generation bridge to the llm layer, Send
// to Studio, events, agent tools and capability states. The fork owns
// ingestion, measures and every view model; Go owns users, roles, money,
// approvals, generation and activity. The React app talks only to Go.
package contentlab

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Module is the fos_modules id.
const Module = "contentlab"

// LabRunMaxUSD is the per-run Apify cap sent as maxTotalChargeUsd (LAB_RUN_MAX_USD).
const LabRunMaxUSD = 3.0

// LineDefault is one §6.6 spend line default (USD per month).
type LineDefault struct {
	Line string
	Kind string // apify | stt | llm
	USD  float64
}

// LineDefaults are §6.6's lines: GladOS's Apify and STT numbers (decision
// C21) plus the two llm lines (§11 Q2). Off lines default to 0.
var LineDefaults = []LineDefault{
	{"apify.sync", "apify", 46}, {"apify.snapshots", "apify", 22}, {"apify.x", "apify", 10}, {"apify.verify", "apify", 1},
	{"apify.radar_x", "apify", 15}, {"apify.radar_tiktok", "apify", 3}, {"apify.radar_producthunt", "apify", 1},
	{"stt", "stt", 13}, {"llm.analysis", "llm", 10}, {"llm.generation", "llm", 10},
	{"apify.comments", "apify", 0}, {"apify.downloads", "apify", 0}, {"embed", "llm", 0},
}

// LineForKind is the line a run kind spends on.
var LineForKind = map[string]string{
	"sync": "apify.sync", "snapshots": "apify.snapshots", "x": "apify.x", "verify": "apify.verify",
	"radar_x": "apify.radar_x", "radar_tiktok": "apify.radar_tiktok", "radar_producthunt": "apify.radar_producthunt",
	"transcribe": "stt", "ideas": "llm.generation", "script": "llm.generation", "judge": "llm.generation",
}

// Line is a fos_lab_lines row with its month use.
type Line struct {
	Line         string    `json:"line"`
	ProviderKind string    `json:"provider_kind"`
	CapCents     int       `json:"cap_cents"`
	Enabled      bool      `json:"enabled"`
	ThinAtPct    int       `json:"thin_at_pct"`
	UsedCents    int       `json:"used_cents"`
	ReservedCts  int       `json:"reserved_cents"`
	Thinned      bool      `json:"thinned"`
	Capped       bool      `json:"capped"`
	Text         string    `json:"text"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// Run is a fos_lab_runs row.
type Run struct {
	ID            uuid.UUID       `json:"id"`
	CintelRunID   *uuid.UUID      `json:"cintel_run_id"`
	Line          string          `json:"line"`
	Kind          string          `json:"kind"`
	Scheduled     bool            `json:"scheduled"`
	ReservationID *uuid.UUID      `json:"reservation_id"`
	ApprovalID    *uuid.UUID      `json:"approval_id"`
	EstimateCents int             `json:"estimate_cents"`
	SettledCents  *int            `json:"settled_cents"`
	CostUnknown   bool            `json:"cost_unknown"`
	State         string          `json:"state"`
	RefusedReason *string         `json:"refused_reason"`
	RequestedBy   string          `json:"requested_by_kind"`
	Progress      json.RawMessage `json:"progress"`
	StartedAt     time.Time       `json:"started_at"`
	FinishedAt    *time.Time      `json:"finished_at"`
	Error         *string         `json:"error"`
}

// Plan is the fork's PlanEstimate plus the line's month use.
type Plan struct {
	Line         string          `json:"line"`
	Kind         string          `json:"kind"`
	Items        int             `json:"items"`
	EstUSD       EstUSD          `json:"est_usd"`
	Thinned      bool            `json:"thinned"`
	Skipped      json.RawMessage `json:"skipped"`
	PriceSource  string          `json:"price_source"`
	Calibration  float64         `json:"calibration"`
	LineUsed     int             `json:"line_used_cents"`
	LineCap      int             `json:"line_cap_cents"`
	Statement    string          `json:"statement"`
	RunMaxUSD    float64         `json:"run_max_usd"`
	MonthUseText string          `json:"month_use_text"`
}

// EstUSD is low, point, high in USD.
type EstUSD struct {
	Low   float64 `json:"low"`
	Point float64 `json:"point"`
	High  float64 `json:"high"`
}

// RunBody is POST /lab/runs.
type RunBody struct {
	Line    string         `json:"line"`
	Kind    string         `json:"kind"`
	Scope   map[string]any `json:"scope,omitempty"`
	Confirm bool           `json:"confirm,omitempty"`
}

// RunStarted is 202 {run_id}.
type RunStarted struct {
	RunID uuid.UUID `json:"run_id"`
	State string    `json:"state"`
}

// RunProgress is GET /lab/runs/:id: the fork's progress plus Go's money.
type RunProgress struct {
	RunID          uuid.UUID       `json:"run_id"`
	Line           string          `json:"line"`
	Kind           string          `json:"kind"`
	State          string          `json:"state"`
	Rows           json.RawMessage `json:"rows"`
	EstimateCents  int             `json:"estimate_cents"`
	CostSoFarCents *int            `json:"cost_so_far_cents"`
	SettledCents   *int            `json:"settled_cents"`
	CostUnknown    bool            `json:"cost_unknown"`
	Error          *string         `json:"error"`
	StartedAt      time.Time       `json:"started_at"`
	FinishedAt     *time.Time      `json:"finished_at"`
}

// Status is GET /lab/status.
type Status struct {
	Service      ServiceState      `json:"service"`
	Capabilities map[string]string `json:"capabilities"`
	Mode         string            `json:"mode"`
	Fakes        bool              `json:"fakes"`
	LinksOK      bool              `json:"links_ok"`
	Setup        string            `json:"setup,omitempty"`
	Detail       string            `json:"detail,omitempty"`
}

// ServiceState is the fork's health line.
type ServiceState struct {
	State     string `json:"state"`
	Version   string `json:"version"`
	SourceSHA string `json:"source_sha"`
}

// IdeaBody is POST /lab/ideas.
type IdeaBody struct {
	Action  string  `json:"action"` // generate | from_event | create
	EventID *string `json:"event_id,omitempty"`
	Angle   *string `json:"angle,omitempty"`
	Title   *string `json:"title,omitempty"`
	Notes   *string `json:"notes,omitempty"`
	Confirm bool    `json:"confirm,omitempty"`
}

// IdeaCreated is 201 {idea_id, existing}.
type IdeaCreated struct {
	IdeaID   string `json:"idea_id"`
	Existing bool   `json:"existing"`
}

// GenerateResult is a finished Generate or from_event batch.
type GenerateResult struct {
	RunID      uuid.UUID       `json:"run_id"`
	Kept       []string        `json:"kept"`
	Dropped    json.RawMessage `json:"dropped"`
	SpreadPct  *float64        `json:"spread_pct"`
	Candidates int             `json:"candidates"`
}

// Handoff is the fork's StudioHandoff (§6.10).
type Handoff struct {
	CintelIdeaID string   `json:"cintel_idea_id"`
	Title        string   `json:"title"`
	Angle        string   `json:"angle"`
	Tension      *Tension `json:"tension"`
	HookRecs     []string `json:"hook_recs"`
	Format       *string  `json:"format"`
	Platform     *string  `json:"platform"`
	DurationS    *int     `json:"duration_s"`
	Grounding    []struct {
		PostURL   *string `json:"post_url"`
		Creator   string  `json:"creator"`
		RatioText string  `json:"ratio_text"`
	} `json:"grounding"`
	Script *struct {
		ScriptID string `json:"script_id"`
		Version  int    `json:"version"`
		Sections []struct {
			Type   string `json:"type"`
			Spoken string `json:"spoken"`
		} `json:"sections"`
	} `json:"script"`
	LabURL string `json:"lab_url"`
}

// Tension is belief then reframe.
type Tension struct {
	Belief  string `json:"belief"`
	Reframe string `json:"reframe"`
}

// Sent is POST /lab/ideas/:id/send-to-studio.
type Sent struct {
	StudioIdeaID uuid.UUID `json:"studio_idea_id"`
	Existing     bool      `json:"existing"`
}

// LinePatch is PUT /lab/spend/lines/:line.
type LinePatch struct {
	CapCents *int  `json:"cap_cents"`
	Enabled  *bool `json:"enabled"`
}

// SpendView is GET /lab/spend.
type SpendView struct {
	Lines     []Line `json:"lines"`
	RunMaxUSD string `json:"run_max_text"`
	Live      bool   `json:"live"`
	LiveText  string `json:"live_text"`
}

// AudienceRow is one owned account's audience read (W10-29). A value the
// fork hasn't read is null, never 0.
type AudienceRow struct {
	SourceID  string   `json:"source_id"`
	Platform  string   `json:"platform"`
	Handle    string   `json:"handle"`
	Followers *int64   `json:"followers"`
	Series    []*int64 `json:"series"` // 30 days, oldest first
	DeltaPct  *float64 `json:"delta_pct"`
}

// Audience is GET /internal/v1/audience: the owned accounts for Home (W04).
type Audience struct {
	AsOf string        `json:"as_of"`
	Rows []AudienceRow `json:"rows"`
}
