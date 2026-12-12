// Package brain is M07 Brain (spec/modules/M07-brain.md): OptimalEngine
// seen through Go. It resolves the OE state per workspace (live, snapshot,
// down, none, plus keyword_only) and keeps Go's own last good read; builds
// the knowledge view of the shared graph service (org rings from Postgres,
// the core from OE); and serves search, read, the brain's nodes and files,
// ingest (text, files, websites) and Ask (OE retrieval, then a cited model
// answer, streamed). Go is OE's only caller (D5).
//
// Other modules use:
//   - From(d).State(ctx): the workspace's OE state;
//   - the agent tools brain_search, brain_read, brain_ask, brain_files,
//     brain_ingest_text and brain_ingest_url (§7).
package brain

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Module is the fos_modules id.
const Module = "brain"

// Set up hrefs (M10 catalogue slugs).
const (
	SetupOE  = "/connections#optimalengine"
	SetupLLM = "/connections#llm"
)

// OE states (§3.5).
const (
	StateLive     = "live"
	StateSnapshot = "snapshot"
	StateDown     = "down"
	StateNone     = "none"
)

// Timing rules (§6.2, §6.1).
const (
	ViewTTL        = 60 * time.Second // a good read is reused this long
	ReprobeAfter   = 10 * time.Second // after a failed probe
	SnapshotMaxAge = 24 * time.Hour   // older snapshots aren't usable
	CallTimeout    = 5 * time.Second
	IngestTimeout  = 30 * time.Second
	RagTimeout     = 120 * time.Second
)

// Caps (§6.3).
const (
	CapContexts   = 5000
	CapEdges      = 20000
	CapEntities   = 200
	DistilPages   = 120
	MaxAskSources = 10
	TextMaxBytes  = 1 << 20
	MaxFiles      = 10
	ToolReadCap   = 20000
)

// State is GET /brain/state (and meta.oe on the graph).
type State struct {
	State       string          `json:"state"`
	AgeS        *int64          `json:"age_s"`
	CapturedAt  *time.Time      `json:"captured_at"`
	KeywordOnly bool            `json:"keyword_only"`
	Degraded    []string        `json:"degraded"`
	Warnings    []string        `json:"warnings"`
	Release     json.RawMessage `json:"release"`
	Error       *string         `json:"error"`
}

// Stats is GET /brain/stats. A read that failed stays null, never 0.
type Stats struct {
	Signals       *int64 `json:"signals"`
	Contexts      *int64 `json:"contexts"`
	Entities      *int64 `json:"entities"`
	Edges         *int64 `json:"edges"`
	Memories      *int64 `json:"memories"`
	ClaimsPending *int64 `json:"claims_pending"`
}

// Citation is one search hit (research/05 §1.10).
type Citation struct {
	URI         string   `json:"uri"`
	Title       string   `json:"title"`
	L0Abstract  string   `json:"l0_abstract"`
	Score       *float64 `json:"score"`
	WorkspaceID string   `json:"workspace_id"`
	Inherited   bool     `json:"inherited"`
}

// SearchResult is GET /brain/search.
type SearchResult struct {
	Query           string     `json:"query"`
	Results         []Citation `json:"results"`
	Total           int        `json:"total"`
	KeywordOnly     bool       `json:"keyword_only"`
	InheritedHidden int        `json:"inherited_hidden"`
}

// ReadResult is GET /brain/read.
type ReadResult struct {
	URI           string  `json:"uri"`
	Title         string  `json:"title"`
	Content       string  `json:"content"`
	ServedTier    string  `json:"served_tier"`
	RequestedTier string  `json:"requested_tier"`
	Genre         *string `json:"genre"`
	Node          *string `json:"node"`
	ModifiedAt    *string `json:"modified_at"`
}

// NodeItem is one GET /brain/nodes row.
type NodeItem struct {
	ID          string  `json:"id"`
	Slug        string  `json:"slug"`
	Name        string  `json:"name"`
	Kind        string  `json:"kind"`
	ParentID    *string `json:"parent_id"`
	SignalCount int     `json:"signal_count"`
}

// FileItem is one entry of a node's files.
type FileItem struct {
	Name     string     `json:"name"`
	Path     string     `json:"path"`
	IsDir    bool       `json:"is_dir"`
	Size     int64      `json:"size"`
	Children []FileItem `json:"children,omitempty"`
}

// Ingest kinds and statuses (§4).
const (
	IngestText = "text"
	IngestFile = "file"
	IngestURL  = "url"

	IngestSending = "sending"
	IngestIndexed = "indexed"
	IngestFailed  = "failed"
)

// Ingest is one fos_brain_ingests row.
type Ingest struct {
	ID           uuid.UUID  `json:"id"`
	Kind         string     `json:"kind"`
	Title        string     `json:"title"`
	SourceURL    *string    `json:"source_url"`
	Filename     *string    `json:"filename"`
	Mime         *string    `json:"mime"`
	Bytes        *int64     `json:"bytes"`
	OENode       *string    `json:"oe_node"`
	OESignalID   *string    `json:"oe_signal_id"`
	Status       string     `json:"status"`
	ErrorCode    *string    `json:"error_code"`
	ErrorMessage *string    `json:"error_message"`
	CreatedBy    *string    `json:"created_by"`
	CreatedAt    time.Time  `json:"created_at"`
	FinishedAt   *time.Time `json:"finished_at"`

	storageKey *string
}

// Ask statuses (§4).
const (
	AskStreaming = "streaming"
	AskDone      = "done"
	AskEmpty     = "empty"
	AskFailed    = "failed"
	AskCancelled = "cancelled"
)

// Source is one numbered source of an answer.
type Source struct {
	N          int    `json:"n"`
	URI        string `json:"uri"`
	Title      string `json:"title"`
	L0Abstract string `json:"l0_abstract"`
}

// Used is the marker numbers an answer kept and dropped.
type Used struct {
	Used    []int `json:"used"`
	Dropped []int `json:"dropped"`
}

// Ask is one fos_brain_asks row.
type Ask struct {
	ID           uuid.UUID  `json:"id"`
	Question     string     `json:"question"`
	Answer       string     `json:"answer"`
	RagSource    *string    `json:"rag_source"`
	Sources      []Source   `json:"sources"`
	Used         Used       `json:"used"`
	Model        *string    `json:"model"`
	Status       string     `json:"status"`
	ErrorCode    *string    `json:"error_code"`
	ErrorMessage *string    `json:"error_message"`
	UsageEventID *uuid.UUID `json:"usage_event_id"`
	ElapsedMS    *int       `json:"elapsed_ms"`
	CreatedAt    time.Time  `json:"created_at"`
	Stream       string     `json:"stream"`
}

// AskCreated is POST /brain/asks.
type AskCreated struct {
	AskID  uuid.UUID `json:"ask_id"`
	Stream string    `json:"stream"`
}

// EmptyMessage is the empty answer (§3.4).
const EmptyMessage = "Nothing in the brain matches that yet."
