package funnel

import (
	"time"

	"github.com/google/uuid"
)

// Module is M04's fos_modules id, route prefix and tool prefix.
const Module = "funnel"

// Stage is one of the five funnel stages (§6.2), in order.
type Stage string

const (
	StageFirstTouch Stage = "first_touch"
	StageEngaged    Stage = "engaged"
	StageNurtured   Stage = "nurtured"
	StageOptedIn    Stage = "opted_in"
	StageConverted  Stage = "converted"
	// StageExcluded is a stage-map target only: the journey leaves the
	// funnel and is counted (Closed Lost is the Attio default).
	StageExcluded Stage = "excluded"
)

// Stages is the stage order.
var Stages = []Stage{StageFirstTouch, StageEngaged, StageNurtured, StageOptedIn, StageConverted}

// StageLabels are the display names.
var StageLabels = map[Stage]string{
	StageFirstTouch: "First touch", StageEngaged: "Engaged", StageNurtured: "Nurtured",
	StageOptedIn: "Opted in", StageConverted: "Converted",
}

// Index is the stage's position (0 to 4), or -1.
func (s Stage) Index() int {
	for i, x := range Stages {
		if x == s {
			return i
		}
	}
	return -1
}

// ValidMapTarget reports whether s may be saved in a stage map.
func (s Stage) ValidMapTarget() bool { return s.Index() >= 0 || s == StageExcluded }

// State is a journey's liveness (§6.2).
type State string

const (
	StateActive    State = "active"
	StateStalled   State = "stalled"
	StateDecayed   State = "decayed"
	StateConverted State = "converted"
)

// Source slugs. They are M10's catalogue slugs (gohighlevel, alias ghl).
const (
	SourceAttio       = "attio"
	SourceGHL         = "gohighlevel"
	SourceTrakyo      = "trakyo"
	SourceBusinessCRM = "businessos_crm"
)

// CRMSources are the journey sources, in the default source order. The
// BusinessOS CRM source (M04-B07) is not built: upstream deals carry no
// workspace_id (schema.sql), so it is skipped and logged.
var CRMSources = []string{SourceAttio, SourceGHL}

var sourceNames = map[string]string{SourceAttio: "Attio", SourceGHL: "GoHighLevel", SourceTrakyo: "Trakyo", SourceBusinessCRM: "BusinessOS CRM"}

// SourceName is a source's display name.
func SourceName(slug string) string {
	if n, ok := sourceNames[slug]; ok {
		return n
	}
	return slug
}

// Lanes (§3.4): organic, ads and CRM, from the journey's first touch.
const (
	LaneOrganic = "organic"
	LaneAds     = "ads"
	LaneCRM     = "crm"
)

// Lanes in order.
var Lanes = []string{LaneOrganic, LaneAds, LaneCRM}

// Touch channels (§5).
const (
	ChannelOrganic  = "organic"
	ChannelAds      = "ads"
	ChannelDM       = "dm"
	ChannelEmail    = "email"
	ChannelWebinar  = "webinar"
	ChannelCall     = "call"
	ChannelCheckout = "checkout"
	ChannelCRM      = "crm"
)

// Money is an amount in its own currency. Non-USD amounts are never
// converted (§1).
type Money struct {
	Amount   float64 `json:"amount"`
	Currency string  `json:"currency"`
}

// Touch is one step of a journey: one touch per stage reached, labelled with
// the source's stage name; a merged Trakyo touch replaces the first.
type Touch struct {
	Seq     int    `json:"seq"`
	Stage   Stage  `json:"stage"`
	Channel string `json:"channel"`
	Label   string `json:"label"`
	Source  string `json:"source"`
	At      string `json:"at"` // YYYY-MM-DD
}

// Journey is one lead between first touch and customer (§5). It is read
// live and never stored.
type Journey struct {
	ID            string  `json:"id"` // <source>:<record id>
	Source        string  `json:"source"`
	Name          string  `json:"name"`
	Stage         Stage   `json:"stage"`
	ExternalStage string  `json:"external_stage"`
	State         State   `json:"state"`
	DaysQuiet     int     `json:"days_quiet"`
	Decay         float64 `json:"decay"`
	Likelihood    *int    `json:"likelihood"`
	Relationship  *string `json:"relationship"`
	Value         *Money  `json:"value"`
	Person        *string `json:"person"`
	Company       *string `json:"company"`
	Role          *string `json:"role"`
	Email         *string `json:"email"`
	Phone         *string `json:"phone"`
	LinkedIn      *string `json:"linkedin"`
	CRMURL        *string `json:"crm_url"`
	CreatedAt     string  `json:"created_at"` // YYYY-MM-DD
	Lane          string  `json:"lane"`
	FirstChannel  string  `json:"first_touch_channel"`
	LastTouchAt   string  `json:"last_touch_at"`
	TrakyoLeadID  *string `json:"trakyo_lead_id"`
	Touches       []Touch `json:"touches"`
	Events        []Event `json:"events,omitempty"`
	// Filled marks the qualification fields that were filled (likelihood
	// reasons); not sent.
	filled []string
}

// Event is one Trakyo lead event (newest first on the journey sheet).
type Event struct {
	ID       string      `json:"id"`
	Type     string      `json:"type"`
	At       string      `json:"at"`
	Title    *string     `json:"title"`
	Source   *string     `json:"source"`
	URL      *string     `json:"url"`
	Amount   *Money      `json:"amount"`
	FormName *string     `json:"form_name"`
	Answers  [][2]string `json:"answers"`
}

// SourceStatus is one source chip (§3.3): M10's honest state, made Error
// when this read failed.
type SourceStatus struct {
	Slug      string     `json:"slug"`
	Name      string     `json:"name"`
	State     string     `json:"state"` // live, key_saved, error, not_set_up
	Fake      bool       `json:"fake"`
	Error     *string    `json:"error,omitempty"`
	CheckedAt *time.Time `json:"checked_at"`
	Setup     string     `json:"setup"`
	Usable    bool       `json:"usable"`
	Truncated bool       `json:"truncated"`
}

// StatusCounts are the header tabs' counts, null until a CRM is live (W11-01).
type StatusCounts struct {
	PushNow  *int `json:"push_now"`
	SaveNow  *int `json:"save_now"`
	Journeys *int `json:"journeys"`
	Archive  *int `json:"archive"`
}

// Status is GET /funnel/status.
type Status struct {
	Sources         []SourceStatus `json:"sources"`
	Counts          StatusCounts   `json:"counts"`
	SampleAvailable bool           `json:"sample_available"`
	Sample          bool           `json:"sample"`
}

// SourceFailure is one failed source on a partial answer.
type SourceFailure struct {
	Slug       string `json:"slug"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	RetryAfter *int   `json:"retry_after,omitempty"`
}

// ---- lead magnets ----

// LeadMagnet statuses and destinations.
var (
	MagnetStatuses     = []string{"draft", "live", "paused", "archived"}
	MagnetDestinations = []string{"email", "booking"}
)

// LeadMagnetInput is the register's input and the funnel_lead_magnet_register
// tool's args (§5): one schema for both.
type LeadMagnetInput struct {
	Name        string  `json:"name" desc:"The page or magnet's name, 1 to 120 characters"`
	Offer       string  `json:"offer" desc:"What a lead gets"`
	LiveURL     *string `json:"live_url,omitempty" desc:"Where it lives: an https link with no username or password in it"`
	Destination string  `json:"destination" enum:"email,booking" desc:"Where leads land: an email list or a booking"`
	Campaign    *string `json:"campaign,omitempty" desc:"The campaign it belongs to"`
	Status      string  `json:"status,omitempty" enum:"draft,live,paused,archived" desc:"draft (default), live, paused or archived"`
	Notes       *string `json:"notes,omitempty" desc:"Notes"`
}

// LeadMagnetPatch is a partial LeadMagnetInput. A null for an optional field
// clears it.
type LeadMagnetPatch struct {
	Name        *string `json:"name,omitempty"`
	Offer       *string `json:"offer,omitempty"`
	LiveURL     optText `json:"live_url,omitempty"`
	Destination *string `json:"destination,omitempty"`
	Campaign    optText `json:"campaign,omitempty"`
	Status      *string `json:"status,omitempty"`
	Notes       optText `json:"notes,omitempty"`
}

// Captures is a magnet's capture count from Trakyo, or not tracked.
type Captures struct {
	State  string  `json:"state"` // tracked, not_tracked
	Count  *int    `json:"count,omitempty"`
	Period string  `json:"period,omitempty"`
	Setup  *string `json:"setup,omitempty"`
	Reason string  `json:"reason,omitempty"`
}

// LeadMagnet is one register row.
type LeadMagnet struct {
	ID          uuid.UUID  `json:"id"`
	Name        string     `json:"name"`
	Offer       string     `json:"offer"`
	LiveURL     *string    `json:"live_url"`
	Destination string     `json:"destination"`
	Campaign    *string    `json:"campaign"`
	Status      string     `json:"status"`
	WentLiveAt  *time.Time `json:"went_live_at"`
	Notes       *string    `json:"notes"`
	CreatedBy   *string    `json:"created_by"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	Captures    *Captures  `json:"captures,omitempty"`
}

// LeadMagnetList is GET /funnel/lead-magnets.
type LeadMagnetList struct {
	Items      []LeadMagnet `json:"items"`
	NextCursor *string      `json:"next_cursor"`
	Sample     bool         `json:"sample"`
}

// WeekCount is one week of went-live pages.
type WeekCount struct {
	WeekStart string `json:"week_start"` // Monday, YYYY-MM-DD
	Count     int    `json:"count"`
}

// LeadMagnetCharts is GET /funnel/lead-magnets/charts.
type LeadMagnetCharts struct {
	WentLiveByWeek []WeekCount    `json:"went_live_by_week"`
	Lands          map[string]int `json:"lands"` // live magnets by destination
	Volume         map[string]int `json:"volume"`
	Sample         bool           `json:"sample"`
}

// ---- settings ----

// LikelihoodField is one qualification field and its weight.
type LikelihoodField struct {
	Field  string `json:"field"`
	Weight int    `json:"weight"`
}

// StageMap is one saved (or default) external stage mapping.
type StageMap struct {
	Source        string `json:"source"`
	ExternalStage string `json:"external_stage"`
	Stage         Stage  `json:"stage"`
	Rule          string `json:"rule"` // saved, attio_default, position, won
}

// Settings is GET and PUT /funnel/settings.
type Settings struct {
	SourceOrder       []string                     `json:"source_order"`
	LikelihoodFields  map[string][]LikelihoodField `json:"likelihood_fields"`
	LikelihoodDefault map[string]bool              `json:"likelihood_default"`
	StageMaps         []StageMap                   `json:"stage_maps"`
	UpdatedAt         *time.Time                   `json:"updated_at"`
	UpdatedBy         *string                      `json:"updated_by"`
}

// SettingsInput is PUT /funnel/settings.
type SettingsInput struct {
	SourceOrder      []string                     `json:"source_order,omitempty"`
	LikelihoodFields map[string][]LikelihoodField `json:"likelihood_fields,omitempty"`
	StageMaps        []StageMapInput              `json:"stage_maps,omitempty"`
}

// StageMapInput saves one mapping; an empty stage removes it (the default
// rule applies again).
type StageMapInput struct {
	Source        string `json:"source"`
	ExternalStage string `json:"external_stage"`
	Stage         string `json:"stage"`
}
