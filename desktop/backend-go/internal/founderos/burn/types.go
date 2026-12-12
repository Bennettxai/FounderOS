// Package burn is W04's token burn (spec/v2/workstreams/W04-home-usage.md):
// Claude Code and Codex token counts, read from this host's transcripts and
// from pushes by other machines, folded into a per-day table, and the year
// grid, summaries and raw rows Home and Usage draw from it.
//
// Burn is input + output + cache writes; cache reads are stored, never
// counted. Burn is not spend: it never writes a ledger row. Transcript
// content never leaves burn/parse, and no path or working directory is ever
// stored, logged, returned or pushed.
package burn

import (
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
)

// Module is the fos_modules id burn's routes sit under (M11 Usage).
const Module = "usage"

// Plans.
const (
	PlanClaude = parse.PlanClaude
	PlanCodex  = parse.PlanCodex
)

// Plans lists the plans in display order.
var Plans = []string{PlanClaude, PlanCodex}

// PlanLabel names each plan.
var PlanLabel = map[string]string{PlanClaude: "Claude Code", PlanCodex: "Codex"}

// Machine sources.
const (
	SourceLocal  = "local"
	SourcePush   = "push"
	SourceImport = "import"
)

// Grid states.
const (
	StateReady         = "ready"
	StateEmpty         = "empty"
	StateNotConfigured = "not_configured"
)

// Weeks is the year grid's width.
const Weeks = 53

// KeepDays is how far back a pusher sends (and the raw table shows).
const KeepDays = 35

// StaleAfter marks a reporter machine stale in Sources checked.
const StaleAfter = time.Hour

// Day is a calendar day, "2006-01-02".
type Day = string

// YearDay is one cell: burn null and level null when the day isn't
// recorded; future days are left out.
type YearDay struct {
	Day   Day    `json:"day"`
	Burn  *int64 `json:"burn"`
	Level *int   `json:"level"`
}

// Busiest is the busiest day.
type Busiest struct {
	Day  Day   `json:"day"`
	Burn int64 `json:"burn"`
}

// YearStats are the dot-digit totals beside the grid.
type YearStats struct {
	LastYearTokens *int64   `json:"last_year_tokens"`
	ActiveDays     int      `json:"active_days"`
	CurrentStreak  int      `json:"current_streak"`
	LongestStreak  int      `json:"longest_streak"`
	Busiest        *Busiest `json:"busiest"`
}

// Year is GET /usage/burn/year: 53 weeks by 7 days ending this week.
type Year struct {
	End        Day        `json:"end"`
	Start      Day        `json:"start"`
	WeekStart  string     `json:"week_start"`
	Days       []YearDay  `json:"days"`
	Thresholds *[3]int64  `json:"thresholds"`
	Stats      YearStats  `json:"stats"`
	Machines   int        `json:"machines"`
	Plans      []string   `json:"plans"`
	ReadAt     *time.Time `json:"read_at"`
	State      string     `json:"state"`
	Footnote   string     `json:"footnote"`
}

// SeriesPoint is one day of a window.
type SeriesPoint struct {
	Day  Day    `json:"day"`
	Burn *int64 `json:"burn"`
}

// PlanDay is one day's burn per plan.
type PlanDay struct {
	Day    Day    `json:"day"`
	Claude *int64 `json:"claude"`
	Codex  *int64 `json:"codex"`
}

// LaneBurn is one lane's burn in the window.
type LaneBurn struct {
	Lane  string `json:"lane"`
	Label string `json:"label"`
	Burn  int64  `json:"burn"`
}

// ModelBurn is one model's burn in the window.
type ModelBurn struct {
	Plan     string   `json:"plan"`
	Model    string   `json:"model"`
	Burn     int64    `json:"burn"`
	SharePct *float64 `json:"share_pct"`
}

// Limit is one official gauge.
type Limit struct {
	Machine       string     `json:"machine"`
	Plan          string     `json:"plan"`
	Window        string     `json:"window"`
	UsedPct       float64    `json:"used_pct"`
	WindowMinutes int        `json:"window_minutes"`
	ResetsAt      *time.Time `json:"resets_at"`
}

// PlanCard is one plan's card: burn null when no source reported the plan
// ("Not reported", never 0).
type PlanCard struct {
	Plan      string   `json:"plan"`
	Label     string   `json:"label"`
	Reported  bool     `json:"reported"`
	Burn      *int64   `json:"burn"`
	Today     *int64   `json:"today"`
	Machines  int      `json:"machines"`
	Sparkline []*int64 `json:"sparkline"`
}

// Summary is GET /usage/burn?window=7d|30d.
type Summary struct {
	Window      string        `json:"window"`
	From        Day           `json:"from"`
	To          Day           `json:"to"`
	Total       *int64        `json:"total"`
	Today       *int64        `json:"today"`
	Series      []SeriesPoint `json:"series"`
	ByPlanDaily []PlanDay     `json:"by_plan_daily"`
	ByLane      []LaneBurn    `json:"by_lane"`
	ByModel     []ModelBurn   `json:"by_model"`
	Limits      []Limit       `json:"limits"`
	Plans       []PlanCard    `json:"plans"`
	Machines    int           `json:"machines"`
	TopMachine  *string       `json:"top_machine"`
	ReadAt      *time.Time    `json:"read_at"`
	State       string        `json:"state"`
}

// Row is one raw per-day row (GET /usage/burn/raw). It never holds a path.
type Row struct {
	Machine    string `json:"machine"`
	Source     string `json:"source"`
	Plan       string `json:"plan"`
	Day        Day    `json:"day"`
	Model      string `json:"model"`
	Lane       string `json:"lane"`
	Input      *int64 `json:"input"`
	Output     *int64 `json:"output"`
	CacheWrite *int64 `json:"cache_write"`
	CacheRead  *int64 `json:"cache_read"`
	Burn       int64  `json:"burn"`
}

// SourceFlags says whether each source folder exists on a machine.
type SourceFlags struct {
	Claude bool `json:"claude"`
	Codex  bool `json:"codex"`
}

// MachineInfo is one machine in Sources checked.
type MachineInfo struct {
	ID          uuid.UUID   `json:"id"`
	Name        string      `json:"name"`
	Source      string      `json:"source"`
	Sources     SourceFlags `json:"sources"`
	CoveredFrom *Day        `json:"covered_from"`
	LastReadAt  *time.Time  `json:"last_read_at"`
	Stale       bool        `json:"stale"`
	LastError   *string     `json:"last_error"`
}

// LocalInfo is this host's reader, as Sources checked shows it.
type LocalInfo struct {
	// Enabled: the reader runs for this workspace.
	Enabled bool `json:"enabled"`
	// Reason says why it doesn't, in plain words ("" when enabled).
	Reason string `json:"reason"`
	// Claude and Codex: found | not_found | off.
	Claude         string     `json:"claude"`
	Codex          string     `json:"codex"`
	ClaudeFiles    int        `json:"claude_files"`
	CodexFiles     int        `json:"codex_files"`
	ReadAt         *time.Time `json:"read_at"`
	LastUnderstood *Day       `json:"last_line_understood"`
	UnknownLines   int64      `json:"unknown_lines"`
}

// Sources is GET /usage/burn/sources.
type Sources struct {
	Local     LocalInfo     `json:"local"`
	Machines  []MachineInfo `json:"machines"`
	Reporters []Reporter    `json:"reporters"`
	// ReportersState is ready, or not_configured on a server without
	// Compute's machine registry, with ReportersNote saying so.
	ReportersState string `json:"reporters_state"`
	ReportersNote  string `json:"reporters_note"`
}

// Reporter is a machine token that may push readings.
type Reporter struct {
	ID         uuid.UUID  `json:"id"`
	Name       string     `json:"name"`
	Role       string     `json:"role"`
	CreatedAt  time.Time  `json:"created_at"`
	LastPushAt *time.Time `json:"last_push_at"`
	Stale      bool       `json:"stale"`
}

// ---- pushes ----

// PushReading is one folded reading a machine sends.
type PushReading struct {
	Plan       string `json:"plan"`
	Day        Day    `json:"day"`
	Model      string `json:"model"`
	Lane       string `json:"lane"`
	Input      int64  `json:"input"`
	Output     int64  `json:"output"`
	CacheWrite int64  `json:"cache_write"`
	CacheRead  *int64 `json:"cache_read"`
}

// PushLimit is one official window a machine read.
type PushLimit struct {
	Plan          string     `json:"plan"`
	Window        string     `json:"window"`
	UsedPct       float64    `json:"used_pct"`
	WindowMinutes int        `json:"window_minutes"`
	ResetsAt      *time.Time `json:"resets_at"`
}

// PushBody is POST /fos-worker/usage/readings.
type PushBody struct {
	Machine  string        `json:"machine"`
	Sources  SourceFlags   `json:"sources"`
	ReadAt   time.Time     `json:"read_at"`
	Readings []PushReading `json:"readings"`
	Limits   []PushLimit   `json:"limits"`
}

// GladOSReading is one reading in GladOS's push shape.
type GladOSReading struct {
	Plan       string `json:"plan"`
	Day        Day    `json:"day"`
	Model      string `json:"model"`
	Input      int64  `json:"input"`
	Output     int64  `json:"output"`
	CacheWrite int64  `json:"cacheWrite"`
}

// GladOSPush is POST /fos-worker/usage/push (GladOS's /api/usage/push body).
type GladOSPush struct {
	Machine  string          `json:"machine"`
	Readings []GladOSReading `json:"readings"`
}

// PushResult is a push's reply.
type PushResult struct {
	Stored  int `json:"stored"`
	Skipped int `json:"skipped"`
	// Dropped counts Ollama rows from a GladOS-shape push (W04 §9 Q2).
	Dropped int `json:"dropped"`
}

// PushConfig is GET /fos-worker/usage/config.
type PushConfig struct {
	Timezone     string `json:"timezone"`
	KeepDays     int    `json:"keep_days"`
	MinIntervalS int    `json:"min_interval_s"`
}

// Push limits (W04 §6).
const (
	MaxPushReadings = 5000
	MaxPushBytes    = 1 << 20
	MaxCount        = int64(1_000_000_000_000)
	MaxPushAgeDays  = 400
	PushInterval    = 60 * time.Second
)
