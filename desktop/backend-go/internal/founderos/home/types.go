package home

import (
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
)

// Module is Home's fos_modules id (locked on: it can't be switched off).
const Module = "home"

// Section names (§5.2), in payload order.
const (
	SecNeedsYou     = "needs_you"
	SecDoneToday    = "done_today"
	SecSpend        = "spend"
	SecComputers    = "computers"
	SecTeam         = "team"
	SecOutputs      = "outputs"
	SecQuickActions = "quick_actions"
	SecChecklist    = "checklist"
	// W04 (W04 §6).
	SecRevenue    = "revenue"
	SecInbound    = "inbound"
	SecByCategory = "by_category"
	SecKPIs       = "kpis"
	SecAgents     = "agents"
	SecAgentsLive = "agents_live"
	SecBrain      = "brain"
	SecAudience   = "audience"
	SecUsage      = "usage"
)

// Sections lists every section.
var Sections = []string{SecNeedsYou, SecDoneToday, SecSpend, SecComputers, SecTeam, SecOutputs, SecQuickActions, SecChecklist,
	SecRevenue, SecInbound, SecByCategory, SecKPIs, SecAgents, SecAgentsLive, SecBrain, SecAudience, SecUsage}

// Hideable are the cards a member can hide (§3.4); the others can't be.
var Hideable = map[string]bool{SecTeam: true, SecOutputs: true, SecQuickActions: true}

// Card states (§5.2).
const (
	StateReady         = "ready"
	StateEmpty         = "empty"
	StateNotConfigured = "not_configured"
	StateError         = "error"
	StateTimeout       = "timeout"
)

// Setup is a Set up link: {slug, href}.
type Setup struct {
	Slug string `json:"slug"`
	Href string `json:"href"`
}

// SectionError is a section's real error.
type SectionError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Ref     string `json:"ref"`
}

// Section is one card's data with its own state and source.
type Section struct {
	State  string        `json:"state"`
	Data   any           `json:"data,omitempty"`
	Setup  *Setup        `json:"setup,omitempty"`
	Error  *SectionError `json:"error,omitempty"`
	Source string        `json:"source"`
	AsOf   time.Time     `json:"as_of"`
}

// Payload is GET /home.
type Payload struct {
	AsOf       time.Time     `json:"as_of"`
	Sample     bool          `json:"sample"`
	Workspace  WorkspaceInfo `json:"workspace"`
	Greeting   Greeting      `json:"greeting"`
	StatusLine []string      `json:"status_line"`
	// StatusPills are W04's header pills, from ready sections only.
	StatusPills []StatusPill       `json:"status_pills"`
	Sections    map[string]Section `json:"sections"`
}

// WorkspaceInfo is the header's workspace part.
type WorkspaceInfo struct {
	Name      string `json:"name"`
	Timezone  string `json:"timezone"`
	TZSource  string `json:"timezone_source"` // profile | client | utc (Q7: the caption names the zone used)
	LocalDate string `json:"local_date"`
}

// Greeting is "Good morning, Brody".
type Greeting struct {
	Name      string `json:"name"`
	PartOfDay string `json:"part_of_day"` // morning | afternoon | evening
}

// ---- section data ----

// NeedsRow is one Needs you row.
type NeedsRow struct {
	Kind          string         `json:"kind"` // approval | task | machine
	ID            string         `json:"id"`
	Title         string         `json:"title"`
	Detail        string         `json:"detail"`
	Priority      string         `json:"priority"` // high | normal | low
	WaitingSince  time.Time      `json:"waiting_since"`
	Age           string         `json:"age"`
	Owner         contract.Actor `json:"owner"`
	EstimateCents *float64       `json:"estimate_cents"`
	Actions       []string       `json:"actions"` // approve, reject
	Href          *string        `json:"href"`
}

// ViewAll is one "View all" link per kind.
type ViewAll struct {
	Kind  string `json:"kind"` // approval | task | machine | studio
	Href  string `json:"href"`
	Total int    `json:"total"`
}

// NeedsYou is needs_you's data.
type NeedsYou struct {
	Total   int        `json:"total"`
	Rows    []NeedsRow `json:"rows"`
	ViewAll []ViewAll  `json:"view_all"`
}

// DoneRow is one Done today row.
type DoneRow struct {
	Kind  string    `json:"kind"` // task | run | render
	ID    string    `json:"id"`
	Title string    `json:"title"`
	OK    bool      `json:"ok"`
	At    time.Time `json:"at"`
	Age   string    `json:"age"`
	Href  *string   `json:"href"`
}

// DoneToday is done_today's data.
type DoneToday struct {
	Count   int       `json:"count"`
	Tasks   int       `json:"tasks"`
	Runs    int       `json:"runs"`
	Renders int       `json:"renders"`
	Failed  int       `json:"failed"`
	Since   time.Time `json:"since"`
	Caption string    `json:"caption"`
	Rows    []DoneRow `json:"rows"`
}

// KindCents is one kind's spend.
type KindCents struct {
	Kind  string   `json:"kind"`
	Label string   `json:"label"`
	Cents *float64 `json:"cents"`
}

// BudgetView is the budget ring.
type BudgetView struct {
	CapCents int64    `json:"cap_cents"`
	AlertPct int      `json:"alert_pct"`
	HardStop bool     `json:"hard_stop"`
	UsedPct  *float64 `json:"used_pct"`
	State    string   `json:"state"` // under | alert | over | hard_stop
}

// CreditsView is the Cloud credits stat.
type CreditsView struct {
	Balance   *float64 `json:"balance"`
	Unit      string   `json:"unit"`
	HoursLeft *float64 `json:"hours_left"`
}

// BillingView is the Next invoice stat.
type BillingView struct {
	NextInvoiceCents *int64     `json:"next_invoice_cents"`
	NextInvoiceAt    *time.Time `json:"next_invoice_at"`
}

// SpendPeriod is spend's data (§4.2, §5.2).
type SpendPeriod struct {
	PeriodStart    time.Time    `json:"period_start"`
	PeriodEnd      time.Time    `json:"period_end"`
	TZ             string       `json:"tz"`
	KnownCents     *float64     `json:"known_cents"` // null when every event is unpriced ("Not reported")
	UnpricedEvents int          `json:"unpriced_events"`
	ByKind         []KindCents  `json:"by_kind"`
	Budget         *BudgetView  `json:"budget"`
	Credits        *CreditsView `json:"credits"`
	CreditsState   string       `json:"credits_state"` // ready | not_configured | error
	CreditsSetup   *Setup       `json:"credits_setup,omitempty"`
	CreditsError   *string      `json:"credits_error,omitempty"`
	Billing        *BillingView `json:"billing"`
	BillingState   *string      `json:"billing_state"` // null when the viewer can't see billing (below admin)
	BillingSetup   *Setup       `json:"billing_setup,omitempty"`
	BillingError   *string      `json:"billing_error,omitempty"`
}

// ComputerRow is one running machine.
type ComputerRow struct {
	ID               string          `json:"id"`
	Name             string          `json:"name"`
	Kind             string          `json:"kind"`
	Size             *string         `json:"size"`
	State            string          `json:"state"`
	CostPerHourCents *float64        `json:"cost_per_hour_cents"`
	RunningSince     time.Time       `json:"running_since"`
	AssignedTo       *contract.Actor `json:"assigned_to"`
	Href             *string         `json:"href"`
}

// Computers is computers' data.
type Computers struct {
	Rows             []ComputerRow `json:"rows"`
	PerHourCents     *float64      `json:"per_hour_cents"` // known rates only; null when none is known
	WithoutRate      int           `json:"without_rate"`
	CloudUsable      bool          `json:"cloud_usable"`
	OwnMacRegistered bool          `json:"own_mac_registered"`
}

// Team is team's data.
type Team struct {
	Departments int    `json:"departments"`
	Agents      int    `json:"agents"`
	People      int    `json:"people"`
	Running     int    `json:"running"`
	GraphHref   string `json:"graph_href"`
}

// OutputRow is one render or deliverable.
type OutputRow struct {
	Kind     string    `json:"kind"` // render | deliverable
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Module   string    `json:"module"`
	Status   string    `json:"status"`
	At       time.Time `json:"at"`
	Age      string    `json:"age"`
	ThumbURL *string   `json:"thumb_url"`
	Aspect   string    `json:"aspect"`
	Href     *string   `json:"href"`
}

// Outputs is outputs' data.
type Outputs struct {
	Rows []OutputRow `json:"rows"`
	// ThumbsExpireAt is when the first signed thumbnail expires; the client
	// refetches outputs then.
	ThumbsExpireAt *time.Time `json:"thumbs_expire_at"`
}

// QuickAction is one quick action.
type QuickAction struct {
	ID             string  `json:"id"`
	Label          string  `json:"label"`
	Href           string  `json:"href"`
	Enabled        bool    `json:"enabled"`
	DisabledReason *string `json:"disabled_reason,omitempty"`
	Setup          *Setup  `json:"setup,omitempty"`
}

// QuickActions is quick_actions' data.
type QuickActions struct {
	Actions []QuickAction `json:"actions"`
}

// Step is one checklist step.
type Step struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Detail   string  `json:"detail"`
	Kind     string  `json:"kind"`
	Status   string  `json:"status"` // open | verified | marked
	Required bool    `json:"required"`
	Setup    *Setup  `json:"setup,omitempty"`
	Href     *string `json:"href"`
}

// Checklist is checklist's data.
type Checklist struct {
	Verified     int    `json:"verified"`
	Marked       int    `json:"marked"`
	Open         int    `json:"open"`
	Total        int    `json:"total"`
	RequiredOpen int    `json:"required_open"`
	Steps        []Step `json:"steps"` // every step: the card shows the count and the next open ones
	SetupHref    string `json:"setup_href"`
}

// Prefs is GET /home/prefs.
type Prefs struct {
	HiddenCards []string   `json:"hidden_cards"`
	TourDoneAt  *time.Time `json:"tour_done_at"`
}

// PrefsInput is PUT /home/prefs.
type PrefsInput struct {
	HiddenCards *[]string `json:"hidden_cards"`
	TourDone    *bool     `json:"tour_done"`
}
