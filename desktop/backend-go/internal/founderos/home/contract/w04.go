package contract

import (
	"context"
	"time"
)

// W04 (spec/v2/workstreams/W04-home-usage.md §6): what Home reads to show
// the business. Each provider adapts its module's own service methods in a
// home_source_w04.go file in that module. A value a source can't give is
// nil, never 0; a provider with no source answers Configured false.

// ---- business (M04 Funnel) ----

// SourceCents is one source's cents; nil when the source isn't live.
type SourceCents struct {
	Source string // organic | ads | crm_inbound
	Label  string
	Cents  *int64
}

// Revenue is converted value in a range, split by how each deal entered.
type Revenue struct {
	Configured bool   // a CRM or Trakyo is live
	SetupSlug  string // the connection to set up when not configured
	Currency   string
	BySource   []SourceCents
	// TrakyoCents is Trakyo-attributed booking revenue over its own window
	// (nil without Trakyo); it is shown beside the CRM split, never added in.
	TrakyoCents  *int64
	TrakyoWindow string
}

// ChannelDay is one day's new first touches by channel.
type ChannelDay struct {
	Day       string
	ByChannel map[string]int
}

// Inbound is new first touches in a range. The CRMs date touches by day, so
// Resolution is "day" and hourly counts are unknown.
type Inbound struct {
	Configured bool
	SetupSlug  string
	Resolution string // day | hour
	Days       []ChannelDay
}

// Business is M04's numbers for Home.
type Business interface {
	Revenue(ctx context.Context, from, to time.Time) (Revenue, error)
	Inbound(ctx context.Context, from, to time.Time) (Inbound, error)
}

// ---- audience (M03 Content Lab) ----

// AudienceAccount is one owned account.
type AudienceAccount struct {
	Platform  string
	Handle    string
	Followers *int64
	Series    []*int64 // 30 days, oldest first
	DeltaPct  *float64
}

// AudienceRead is the owned accounts, or not configured.
type AudienceRead struct {
	Configured bool
	SetupSlug  string
	Accounts   []AudienceAccount
}

// Audience is M03's owned accounts for Home.
type Audience interface {
	Accounts(ctx context.Context) (AudienceRead, error)
}

// ---- brain (M07, W06) ----

// Freshness is how recently the brain's pages changed: fresh in the last
// 30 days, aging 31 to 89, stale 90 or more (GladOS's bands).
type Freshness struct {
	Configured bool
	SetupSlug  string
	Fresh      *int
	Aging      *int
	Stale      *int
	Pages      *int
}

// Brain is the brain's freshness and page count for Home.
type Brain interface {
	Freshness(ctx context.Context) (Freshness, error)
}

// ---- agents (M05) ----

// AgentAvatar is W05's avatar choice as the agents API sends it.
type AgentAvatar struct {
	Character      string  `json:"character"`
	Palette        string  `json:"palette"`
	Accessory      *string `json:"accessory"`
	Chosen         bool    `json:"chosen"`
	CatalogVersion int     `json:"catalog_version"`
}

// LiveAgent is one agent in Agents live.
type LiveAgent struct {
	ID     string
	Name   string
	Avatar AgentAvatar
	State  string // running | idle | needs_setup | error | paused
	Href   string
}

// Live is the roster's live count.
type Live struct {
	Live   *int
	Total  *int
	Runs7d *int
	Rows   []LiveAgent // live agents, running first
}

// AgentRun is one recent run.
type AgentRun struct {
	AgentID string
	Name    string
	Avatar  AgentAvatar
	Summary string
	OK      bool
	At      time.Time
	Href    string
}

// AgentsLive is M05's roster and runs for Home.
type AgentsLive interface {
	Live(ctx context.Context) (Live, error)
	RecentRuns(ctx context.Context, n int) ([]AgentRun, error)
}

// ---- usage (M11) and burn (W04) ----

// ModelsMonth is the ledger's metered model tokens and cost this month.
type ModelsMonth struct {
	Tokens *int64
	Cents  *float64
}

// ComputeMonth is MIOSA credits used this month.
type ComputeMonth struct {
	Configured bool
	SetupSlug  string
	Credits    *float64
}

// UsageMonth is M11's month numbers for Home's usage strip.
type UsageMonth interface {
	LLMMonth(ctx context.Context) (ModelsMonth, error)
	ComputeMonth(ctx context.Context) (ComputeMonth, error)
}

// Burn is W04's year grid (its JSON shape is BurnYear).
type Burn interface {
	Year(ctx context.Context) (any, error)
}

// ConnCounts is M10's board summary: live of connectable, and errors.
type ConnCounts struct {
	Live   int
	Total  int
	Errors int
}

// ConnectionsSummary is M10's live count.
type ConnectionsSummary interface {
	Counts(ctx context.Context) (ConnCounts, error)
}
