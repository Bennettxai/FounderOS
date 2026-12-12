// Package contract is what Home reads, and from whom (spec/modules/M01-home.md
// §4.2). It holds types and interfaces only and imports no module package,
// so a provider can implement it without Home and Home can be tested with
// fakes. Every call runs with the request's workspace scope in ctx (the
// viewer's role included), so a provider answers for that viewer.
package contract

import (
	"context"
	"time"
)

// Actor is who something belongs to: {kind, id, name}.
type Actor struct {
	Kind string `json:"kind"` // agent | user | system
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ---- needs you ----

// Approval is one pending platform approval (X13) the viewer can decide, or
// one of their own requests.
type Approval struct {
	ID            string
	Kind          string
	ActionClass   string // read | write | spend | send | destroy
	Summary       string
	EstimateCents *float64
	RequestedBy   Actor
	CreatedAt     time.Time
	ExpiresAt     time.Time
	MinRole       string
	CanDecide     bool
	Href          string
}

// Approvals is the platform queue.
type Approvals interface {
	// PendingFor returns up to limit pending approvals for the viewer and the
	// total (not the length of the slice).
	PendingFor(ctx context.Context, limit int) ([]Approval, int, error)
}

// BlockedTask is an M05 task blocked on a person.
type BlockedTask struct {
	ID           string
	Title        string
	Priority     string // high | normal | low
	Owner        Actor
	BlockedSince time.Time
	Href         string
}

// Finished is one finished task or run.
type Finished struct {
	ID    string
	Title string
	OK    bool
	At    time.Time
	Href  string
}

// Tasks is M05's task list.
type Tasks interface {
	BlockedOnPeople(ctx context.Context, limit int) ([]BlockedTask, int, error)
	// DoneSince returns up to limit tasks done since t, newest first, and the total.
	DoneSince(ctx context.Context, t time.Time, limit int) ([]Finished, int, error)
}

// Runs is M05's agent runs.
type Runs interface {
	// FinishedSince returns up to limit runs finished since t, newest first,
	// the total and how many of them failed.
	FinishedSince(ctx context.Context, t time.Time, limit int) (rows []Finished, total, failed int, err error)
}

// Deliverable is one M05 deliverable.
type Deliverable struct {
	ID        string
	Title     string
	AgentName string
	Status    string // pending | approved | rejected
	At        time.Time
	ThumbURL  *string
	Href      string
}

// Deliverables is M05's work to review.
type Deliverables interface {
	Latest(ctx context.Context, limit int) ([]Deliverable, error)
}

// ---- compute ----

// FailingMachine is one machine M06 reports as failing (Q6: M06 decides).
type FailingMachine struct {
	ID          string
	Name        string
	Kind        string
	Reason      string
	FailedSince time.Time
	Href        string
}

// Machine is one running machine.
type Machine struct {
	ID               string
	Name             string
	Kind             string // miosa_computer | miosa_sandbox | own_machine
	Size             *string
	State            string
	CostPerHourCents *float64 // nil: the provider gives no rate ("Rate not given")
	RunningSince     time.Time
	AssignedTo       *Actor
	Href             string
}

// Running is the computers part: the running machines plus what decides
// Not configured.
type Running struct {
	Rows             []Machine
	OwnMacRegistered bool
}

// Compute is M06's registry.
type Compute interface {
	Failing(ctx context.Context) ([]FailingMachine, error)
	Running(ctx context.Context) (Running, error)
}

// ---- studio ----

// Render is one M02 render (a version).
type Render struct {
	ID       string
	Title    string
	Status   string
	OK       bool
	At       time.Time
	ThumbURL *string // a signed media URL (15 min); nil when storage failed
	Aspect   string  // "9:16", "16:9", "1:1"
	Href     string
}

// Renders is M02's renders.
type Renders interface {
	// FinishedSince returns up to limit renders finished since t, newest
	// first, the total and how many failed.
	FinishedSince(ctx context.Context, t time.Time, limit int) (rows []Render, total, failed int, err error)
	Latest(ctx context.Context, limit int) ([]Render, error)
}

// BriefLine is one line of Studio's Needs-you brief.
type BriefLine struct {
	Key   string
	Count int
}

// Brief is Studio's Needs-you brief, as a count per line.
type Brief struct {
	Lines []BriefLine
	Href  string
}

// StudioBrief is M02's Needs-you brief (managers and up).
type StudioBrief interface {
	NeedsYou(ctx context.Context) (Brief, error)
}

// ---- usage ----

// KindSpend is the month's spend of one kind.
type KindSpend struct {
	Kind  string
	Label string
	Cents *float64
}

// Budget is the workspace budget this period.
type Budget struct {
	CapCents int64
	AlertPct int
	HardStop bool
	UsedPct  *float64
	Level    string // ok | alert | over
}

// Credits is the cloud credits balance.
type Credits struct {
	State     string // live | fake | error | not_set_up
	Balance   *float64
	HoursLeft *float64
	Error     string
}

// Billing is the next invoice (nil when the viewer can't see billing).
type Billing struct {
	State            string // live | fake | error | not_set_up
	NextInvoiceCents *int64
	NextInvoiceAt    *time.Time
	Error            string
}

// Period is M11's current budget period.
type Period struct {
	Start          time.Time
	End            time.Time
	TZ             string
	KnownCents     float64 // the sum of priced events; unpriced never add 0
	AllUnpriced    bool    // there are events and none has a price ("Not reported")
	UnpricedEvents int
	ByKind         []KindSpend
	Budget         *Budget
	Credits        Credits
	Billing        *Billing
}

// Usage is M11's ledger.
type Usage interface {
	CurrentPeriod(ctx context.Context) (Period, error)
}

// ---- team, actions, setup, profile, connections ----

// TeamCounts is what the team card counts (the canvas fetches the graph).
type TeamCounts struct {
	Departments int
	Agents      int
	People      int
	Running     int
}

// Team is the team view's counts.
type Team interface {
	TeamCounts(ctx context.Context) (TeamCounts, error)
}

// QuickAction is one Home quick action a module offers.
type QuickAction struct {
	ID             string // make_computer | add_agent | start_edit
	Label          string
	Href           string
	Enabled        bool
	DisabledReason string
	SetupSlug      string // the connection that is the cause, when one is
	MinRole        string
}

// Actions is one module's quick actions.
type Actions interface {
	Quick(ctx context.Context) ([]QuickAction, error)
}

// Step is one bring-up step.
type Step struct {
	ID        string
	Title     string
	Detail    string
	Kind      string // auto | manual
	Status    string // open | verified | marked
	Required  bool
	SetupSlug string
	Href      string
}

// SetupSummary is M12's bring-up checklist.
type SetupSummary struct {
	Verified     int
	Marked       int
	Open         int
	Total        int
	RequiredOpen int
	Steps        []Step // every step, in checklist order
	CompletedAt  *time.Time
}

// Setup is M12's bring-up checklist.
type Setup interface {
	Summary(ctx context.Context) (SetupSummary, error)
}

// Basics is the workspace and the viewer, for the header.
type Basics struct {
	WorkspaceName string
	Timezone      string // "" when the workspace has no profile timezone
	UserName      string
}

// Profile is M12's profile and the viewer.
type Profile interface {
	Basics(ctx context.Context) (Basics, error)
}

// ConnState is one M10 connection's honest state.
type ConnState struct {
	State  string // live | key_saved | error | not_set_up
	Usable bool
	Href   string
}

// Connections is M10's status API. Not configured is decided only by Usable.
type Connections interface {
	Status(ctx context.Context, slug string) (ConnState, error)
}
