// Package oe is the allow-listed OptimalEngine client (SPEC D5, research/05
// §1.10). Go is OE's only caller: the React app never sees the OE URL or a
// key. Only these routes are reachable through it:
//
//	GET  /api/search                      Search
//	GET  /api/read                        Read
//	POST /api/rag                         Rag
//	GET  /api/rag/stream                  RagStream (SSE)
//	POST /api/ingest                      Ingest
//	POST /api/assets                      UploadAsset (base64 JSON)
//	GET  /api/workspace                   Workspace (the node forest)
//	GET  /api/graph                       Graph
//	GET  /api/optimal/nodes/:slug/files   NodeFiles
//	POST /api/sessions/commit             CommitSession
//	GET  /api/health                      Health
//	GET  /api/stats                       Stats (M07)
//	GET  /api/memory-core/claim-review    ClaimReview (limit=1; counts only, M07)
//	GET  /api/version                     Version (M07 version drift)
//	POST /api/workspaces                  CreateWorkspace (slug fos-<id>, external_id)
//	GET  /api/workspaces?external_id=     FindWorkspace
//	POST /api/auth/keys                   MintKey (workspace_scope)
//
// One OE per install, one OE workspace per FounderOS workspace (Q2). The
// install client holds OPTIMAL_BOOTSTRAP_KEY and is used only to create
// workspaces and mint keys; every request-path call uses the workspace's
// scoped key (service links, X16), so a bug in Go can't read across
// workspaces. OE always runs with OPTIMAL_AUTH_REQUIRED=true (§6.8).
package oe

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// API is everything FounderOS may call on OptimalEngine. ws is the OE
// workspace id (from the service link).
type API interface {
	Fake() bool
	WithKey(key string) API

	Search(ctx context.Context, ws string, q SearchQuery) (SearchResult, error)
	Read(ctx context.Context, ws, uri, tier string) (ReadResult, error)
	Rag(ctx context.Context, ws string, r RagRequest) (RagResult, error)
	RagStream(ctx context.Context, ws string, r RagRequest, on func(RagEvent) error) (RagResult, error)
	Ingest(ctx context.Context, ws string, in IngestInput) (IngestResult, error)
	UploadAsset(ctx context.Context, ws, filename string, data []byte) (json.RawMessage, error)
	Workspace(ctx context.Context, ws string) ([]Node, error)
	Graph(ctx context.Context, ws string, limit, offset int) (Graph, error)
	NodeFiles(ctx context.Context, ws, slug string) ([]FileNode, error)
	CommitSession(ctx context.Context, ws string, s SessionCommit) (json.RawMessage, error)
	Health(ctx context.Context) (HealthReport, error)
	Stats(ctx context.Context, ws string) (Stats, error)
	ClaimReview(ctx context.Context, ws string) (ClaimReview, error)
	Version(ctx context.Context) (VersionInfo, error)

	CreateWorkspace(ctx context.Context, in CreateWorkspaceInput) (Workspace, error)
	FindWorkspace(ctx context.Context, externalID, slug string) (*Workspace, error)
	MintKey(ctx context.Context, in MintKeyInput) (MintedKey, error)
}

// SearchQuery is GET /api/search.
type SearchQuery struct {
	Q       string
	Limit   int    // default 10, cap 200
	Offset  int    //
	Mode    string // lexical | hybrid | auto (default)
	Content string // full | snippet
	Type    string // memory to search memories only
	AsOf    string // ISO 8601
}

// Hit is one search result. Citation fields are uri, title, l0_abstract,
// score, workspace_id and inherited.
type Hit struct {
	ID                string          `json:"id"`
	Title             string          `json:"title"`
	Node              string          `json:"node"`
	Genre             string          `json:"genre"`
	URI               string          `json:"uri"`
	Content           string          `json:"content"`
	ContentTruncated  bool            `json:"content_truncated"`
	L0Abstract        string          `json:"l0_abstract"`
	SNRatio           *float64        `json:"sn_ratio"`
	Score             *float64        `json:"score"`
	WorkspaceID       string          `json:"workspace_id"`
	Metadata          json.RawMessage `json:"metadata,omitempty"`
	Inherited         bool            `json:"inherited"`
	SourceWorkspaceID string          `json:"source_workspace_id,omitempty"`
}

// SearchResult is the search response.
type SearchResult struct {
	Query      string          `json:"query"`
	Results    []Hit           `json:"results"`
	Pagination json.RawMessage `json:"pagination,omitempty"`
}

// ReadResult is one context at a tier. Text is the tier's text; ServedTier
// names a fuller tier when the requested one is empty.
type ReadResult struct {
	ID         string          `json:"id"`
	URI        string          `json:"uri"`
	Title      string          `json:"title"`
	Text       string          `json:"text"`
	Tier       string          `json:"tier"`
	ServedTier string          `json:"served_tier"`
	Raw        json.RawMessage `json:"-"`
}

// RagRequest is POST /api/rag (and the stream's query parameters).
type RagRequest struct {
	Query     string `json:"query"`
	Format    string `json:"format,omitempty"`    // markdown | plain | claude | openai
	Bandwidth string `json:"bandwidth,omitempty"` // small | medium | large
	Audience  string `json:"audience,omitempty"`
	AsOf      string `json:"as_of,omitempty"`
	Strategy  string `json:"strategy,omitempty"` // tiered | reconstructive | hybrid
}

// Envelope is the rendered, cited context (OE writes no answer: the llm
// layer does, citing Sources).
type Envelope struct {
	Body     string   `json:"body"`
	Format   string   `json:"format"`
	Sources  []string `json:"sources"`
	Warnings []any    `json:"warnings"`
}

// RagResult is the rag response.
type RagResult struct {
	Source   string          `json:"source"` // wiki | chunks | memory | empty | context_package
	Envelope Envelope        `json:"envelope"`
	Trace    json.RawMessage `json:"trace,omitempty"`
}

// RagEvent is one rag stream event: intent, wiki_hit, chunks, composing,
// envelope, done or error.
type RagEvent struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

// IngestInput is POST /api/ingest.
type IngestInput struct {
	Text       string `json:"text"`
	Title      string `json:"title,omitempty"`
	Genre      string `json:"genre,omitempty"`
	Node       string `json:"node,omitempty"`
	SourceID   string `json:"source_id,omitempty"`
	OccurredAt string `json:"occurred_at,omitempty"`
}

// IngestResult is the ingest response.
type IngestResult struct {
	OK              bool            `json:"ok"`
	SignalID        string          `json:"signal_id"`
	Genre           string          `json:"genre"`
	Type            string          `json:"type"`
	Entities        json.RawMessage `json:"entities,omitempty"`
	SourcePackageID string          `json:"source_package_id,omitempty"`
}

// Node is one knowledge node (kind plus parent_id builds the tree).
type Node struct {
	ID          string  `json:"id"`
	Slug        string  `json:"slug"`
	Name        string  `json:"name"`
	Kind        string  `json:"kind"`
	ParentID    *string `json:"parent_id"`
	Style       string  `json:"style,omitempty"`
	Status      string  `json:"status,omitempty"`
	SignalCount int     `json:"signal_count"`
}

// Graph is GET /api/graph.
type Graph struct {
	WorkspaceID string          `json:"workspace_id"`
	Contexts    json.RawMessage `json:"contexts"`
	Edges       json.RawMessage `json:"edges"`
	Entities    json.RawMessage `json:"entities"`
	Nodes       json.RawMessage `json:"nodes"`
	Stats       json.RawMessage `json:"stats"`
}

// FileNode is one entry of a node's file tree.
type FileNode struct {
	Name     string     `json:"name"`
	Path     string     `json:"path"`
	IsDir    bool       `json:"is_dir"`
	Size     int64      `json:"size"`
	Children []FileNode `json:"children,omitempty"`
}

// SessionCommit is a finished chat transcript (CorrelationID makes retries safe).
type SessionCommit struct {
	SessionID     string           `json:"session_id"`
	Title         string           `json:"title,omitempty"`
	CorrelationID string           `json:"correlation_id"`
	Messages      []SessionMessage `json:"messages"`
}

// SessionMessage is one transcript line.
type SessionMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
	At      string `json:"at,omitempty"`
}

// HealthReport is GET /api/health.
type HealthReport struct {
	Status   string          `json:"status"` // ok | degraded | down
	Live     bool            `json:"live"`
	OK       *bool           `json:"ok?"`
	Release  json.RawMessage `json:"release,omitempty"` // {version, git_sha, capabilities, ...}
	Degraded json.RawMessage `json:"degraded,omitempty"`
	Warnings json.RawMessage `json:"warnings,omitempty"`
	Checks   json.RawMessage `json:"checks,omitempty"`
}

// Stats is GET /api/stats for one workspace. A count OE leaves out stays nil.
type Stats struct {
	Signals   *int64 `json:"total_signals"`
	Contexts  *int64 `json:"total_contexts"`
	Entities  *int64 `json:"total_entities"`
	Edges     *int64 `json:"total_edges"`
	Memories  *int64 `json:"total_memories"`
	Decisions *int64 `json:"total_decisions"`
	Skills    *int64 `json:"total_skills"`
	Resources *int64 `json:"total_resources"`
}

// ClaimReview is the count part of GET /api/memory-core/claim-review
// (FounderOS reads counts only, M07 §10).
type ClaimReview struct {
	Count           int64            `json:"count"`
	ReviewCounts    map[string]int64 `json:"review_counts"`
	LifecycleCounts map[string]int64 `json:"lifecycle_counts"`
}

// Pending is the number of claims awaiting review.
func (c ClaimReview) Pending() int64 { return c.ReviewCounts["unreviewed"] }

// VersionInfo is GET /api/version.
type VersionInfo struct {
	Version         string   `json:"version"`
	APIVersion      string   `json:"api_version"`
	ContractVersion int      `json:"contract_version"`
	GitSHA          string   `json:"git_sha"`
	Capabilities    []string `json:"capabilities"`
}

// ClientVersion is the OptimalEngine release this client was built and
// tested against (optimal-engine/UPSTREAM, fa0668e = 0.3.14). OE refuses a
// client with another major (426 client_incompatible); FounderOS checks the
// same rule itself on GET /api/version (M07 §6.2).
const ClientVersion = "0.3.14"

// Compatible reports whether an engine version can serve this client: the
// same major, as OE's ClientCompatibilityPlug requires. A minor difference
// is allowed (OE only marks it).
func Compatible(engine string) bool {
	maj := func(v string) string {
		v = strings.TrimPrefix(strings.TrimSpace(v), "v")
		if i := strings.IndexByte(v, '.'); i > 0 {
			return v[:i]
		}
		return v
	}
	return engine != "" && maj(engine) == maj(ClientVersion)
}

// Workspace is an OE workspace.
type Workspace struct {
	ID         string         `json:"id"`
	TenantID   string         `json:"tenant_id"`
	Slug       string         `json:"slug"`
	Name       string         `json:"name"`
	Status     string         `json:"status"`
	ExternalID string         `json:"external_id,omitempty"`
	Metadata   map[string]any `json:"metadata,omitempty"`
}

// CreateWorkspaceInput is POST /api/workspaces.
type CreateWorkspaceInput struct {
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	ExternalID  string `json:"external_id,omitempty"`
}

// MintKeyInput is POST /api/auth/keys.
type MintKeyInput struct {
	Name           string   `json:"name"`
	Scopes         []string `json:"scopes,omitempty"`
	WorkspaceScope []string `json:"workspace_scope,omitempty"`
}

// MintedKey is shown once.
type MintedKey struct {
	ID     string `json:"id"`
	Key    string `json:"key"`
	Prefix string `json:"prefix"`
}

// Error is an OE HTTP error. RetryAfter is OE's Retry-After on a 503 busy
// or a 429 (0 when it sent none).
type Error struct {
	Status     int
	Code       string
	Path       string
	Message    string
	RetryAfter time.Duration
}

func (e *Error) Error() string {
	return fmt.Sprintf("OptimalEngine HTTP %d on %s: %s", e.Status, e.Path, e.Code)
}

// StatusOf returns the OE HTTP status behind err (0 when not an OE error).
func StatusOf(err error) int {
	var e *Error
	if errors.As(err, &e) {
		return e.Status
	}
	return 0
}

// ErrorOf returns the OE HTTP error behind err (nil when not an OE error).
func ErrorOf(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return nil
}

// Client is the HTTP implementation.
type Client struct {
	base string
	key  string
	hc   *http.Client
	fake bool
}

// New builds a client on base (OPTIMAL_ENGINE_URL) with key.
func New(base, key string, hc *http.Client) *Client {
	if hc == nil {
		hc = platform.OutboundClient("oe", 60*time.Second)
	}
	// Guarded, and an OE error never carries the key it was sent (§6.8).
	return &Client{base: strings.TrimRight(base, "/"), key: key, hc: platform.OutboundWrap("oe", hc)}
}

// Fake reports whether the client talks to the in-process fake.
func (c *Client) Fake() bool { return c.fake }

// WithKey returns a copy that authenticates with key (a workspace's scoped key).
func (c *Client) WithKey(key string) API {
	cp := *c
	cp.key = key
	return &cp
}

func (c *Client) do(ctx context.Context, method, path string, q url.Values, body any, out any) error {
	if c.base == "" {
		return platform.NotConfigured("OptimalEngine (OPTIMAL_ENGINE_URL)", "/connections#oe")
	}
	if c.key == "" {
		return platform.NotConfigured("OptimalEngine's key (OPTIMAL_BOOTSTRAP_KEY)", "/connections#oe")
	}
	u := c.base + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) {
			return pe
		}
		return platform.UpstreamFailed("OptimalEngine", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return platform.UpstreamFailed("OptimalEngine", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		err := oeError(resp.StatusCode, path, raw)
		if e := ErrorOf(err); e != nil {
			if secs, perr := strconv.Atoi(strings.TrimSpace(resp.Header.Get("Retry-After"))); perr == nil && secs >= 0 {
				e.RetryAfter = time.Duration(secs) * time.Second
			}
		}
		return err
	}
	if out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	if r, ok := out.(*json.RawMessage); ok {
		*r = raw
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return platform.UpstreamFailed("OptimalEngine", fmt.Errorf("decode %s: %w", path, err))
	}
	return nil
}

func oeError(status int, path string, raw []byte) error {
	var env struct {
		Error   any    `json:"error"`
		Message string `json:"message"`
	}
	code := strings.TrimSpace(string(raw))
	if json.Unmarshal(raw, &env) == nil && env.Error != nil {
		code = fmt.Sprint(env.Error)
	}
	if len(code) > 300 {
		code = code[:300]
	}
	e := &Error{Status: status, Code: code, Path: path, Message: env.Message}
	switch status {
	case http.StatusUpgradeRequired:
		// Version drift (research/05 §1.11): OE names both versions.
		msg := env.Message
		if msg == "" {
			msg = "OptimalEngine refused this client version (" + ClientVersion + ")."
		}
		return &platform.Error{Status: 502, Code: "client_incompatible", Message: msg, Cause: e}
	case http.StatusServiceUnavailable:
		return &platform.Error{Status: 502, Code: "oe_busy", Message: "The brain is busy (OptimalEngine answered 503 " + code + ").", Cause: e}
	case http.StatusNotFound:
		return &platform.Error{Status: 404, Code: "not_found", Message: "Not found in the brain.", Cause: e}
	case http.StatusBadRequest:
		return &platform.Error{Status: 400, Code: "oe_bad_request", Message: "The brain refused the request: " + code, Cause: e}
	case http.StatusTooManyRequests:
		return &platform.Error{Status: 429, Code: "rate_limited", Message: "The brain is busy; try again shortly.", Cause: e}
	case http.StatusUnprocessableEntity:
		return &platform.Error{Status: 422, Code: "provider_refused", Message: "The brain refused: " + code, Cause: e}
	default:
		return &platform.Error{Status: 502, Code: "upstream_failed", Message: "OptimalEngine failed: " + e.Error(), Cause: e}
	}
}

func wsQuery(ws string) url.Values {
	q := url.Values{}
	if ws != "" {
		q.Set("workspace", ws)
	}
	return q
}

// Search is GET /api/search.
func (c *Client) Search(ctx context.Context, ws string, sq SearchQuery) (SearchResult, error) {
	q := wsQuery(ws)
	q.Set("q", sq.Q)
	if sq.Limit > 0 {
		q.Set("limit", strconv.Itoa(min(sq.Limit, 200)))
	}
	if sq.Offset > 0 {
		q.Set("offset", strconv.Itoa(sq.Offset))
	}
	for k, v := range map[string]string{"mode": sq.Mode, "content": sq.Content, "type": sq.Type, "as_of": sq.AsOf} {
		if v != "" {
			q.Set(k, v)
		}
	}
	var r SearchResult
	err := c.do(ctx, http.MethodGet, "/api/search", q, nil, &r)
	if r.Results == nil {
		r.Results = []Hit{}
	}
	return r, err
}

// Read is GET /api/read (uri, or an id) at tier l0, l1 or full.
func (c *Client) Read(ctx context.Context, ws, uri, tier string) (ReadResult, error) {
	q := wsQuery(ws)
	if strings.HasPrefix(uri, "optimal://") {
		q.Set("uri", uri)
	} else {
		q.Set("id", uri)
	}
	if tier != "" {
		q.Set("tier", tier)
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/api/read", q, nil, &raw); err != nil {
		return ReadResult{}, err
	}
	var r ReadResult
	_ = json.Unmarshal(raw, &r)
	r.Raw = raw
	return r, nil
}

type ragBody struct {
	RagRequest
	Workspace string `json:"workspace,omitempty"`
}

// Rag is POST /api/rag.
func (c *Client) Rag(ctx context.Context, ws string, r RagRequest) (RagResult, error) {
	var out RagResult
	err := c.do(ctx, http.MethodPost, "/api/rag", nil, ragBody{r, ws}, &out)
	return out, err
}

// RagStream is GET /api/rag/stream. on gets every event in order; the
// envelope event's data is returned. The stream carries pipeline progress,
// not model tokens.
func (c *Client) RagStream(ctx context.Context, ws string, r RagRequest, on func(RagEvent) error) (RagResult, error) {
	if c.base == "" || c.key == "" {
		return RagResult{}, c.do(ctx, http.MethodGet, "/api/rag/stream", nil, nil, nil)
	}
	q := wsQuery(ws)
	q.Set("query", r.Query)
	for k, v := range map[string]string{"format": r.Format, "bandwidth": r.Bandwidth, "audience": r.Audience, "as_of": r.AsOf} {
		if v != "" {
			q.Set(k, v)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/api/rag/stream?"+q.Encode(), nil)
	if err != nil {
		return RagResult{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Accept", "text/event-stream")
	hc := *c.hc
	hc.Timeout = 0 // streams end when OE says done; ctx bounds them
	resp, err := hc.Do(req)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) {
			return RagResult{}, pe
		}
		return RagResult{}, platform.UpstreamFailed("OptimalEngine", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return RagResult{}, oeError(resp.StatusCode, "/api/rag/stream", raw)
	}
	var res RagResult
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 16<<20)
	event, data := "", strings.Builder{}
	flush := func() error {
		if event == "" && data.Len() == 0 {
			return nil
		}
		ev := RagEvent{Event: event, Data: json.RawMessage(data.String())}
		if ev.Event == "" {
			ev.Event = "message"
		}
		event = ""
		data.Reset()
		switch ev.Event {
		case "envelope":
			var env Envelope
			if json.Unmarshal(ev.Data, &env) == nil {
				res.Envelope = env
			}
		case "done":
			var d struct {
				Source string `json:"source"`
			}
			if json.Unmarshal(ev.Data, &d) == nil {
				res.Source = d.Source
			}
		case "error":
			return platform.UpstreamFailed("OptimalEngine", fmt.Errorf("rag stream: %s", string(ev.Data)))
		}
		if on != nil {
			return on(ev)
		}
		return nil
	}
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			if err := flush(); err != nil {
				return res, err
			}
		case strings.HasPrefix(line, "event:"):
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	if err := flush(); err != nil {
		return res, err
	}
	if err := sc.Err(); err != nil && ctx.Err() == nil {
		return res, platform.UpstreamFailed("OptimalEngine", err)
	}
	return res, ctx.Err()
}

type ingestBody struct {
	IngestInput
	Workspace string `json:"workspace,omitempty"`
}

// Ingest is POST /api/ingest.
func (c *Client) Ingest(ctx context.Context, ws string, in IngestInput) (IngestResult, error) {
	var out IngestResult
	err := c.do(ctx, http.MethodPost, "/api/ingest", nil, ingestBody{in, ws}, &out)
	return out, err
}

// UploadAsset is POST /api/assets with the file as base64 (never a server path).
func (c *Client) UploadAsset(ctx context.Context, ws, filename string, data []byte) (json.RawMessage, error) {
	var out json.RawMessage
	err := c.do(ctx, http.MethodPost, "/api/assets", nil, map[string]string{
		"filename": filename, "content_base64": base64.StdEncoding.EncodeToString(data), "workspace": ws,
	}, &out)
	return out, err
}

// Workspace is GET /api/workspace: the node forest as a flat list.
func (c *Client) Workspace(ctx context.Context, ws string) ([]Node, error) {
	var out struct {
		Nodes []Node `json:"nodes"`
	}
	err := c.do(ctx, http.MethodGet, "/api/workspace", wsQuery(ws), nil, &out)
	if out.Nodes == nil {
		out.Nodes = []Node{}
	}
	return out.Nodes, err
}

// Graph is GET /api/graph.
func (c *Client) Graph(ctx context.Context, ws string, limit, offset int) (Graph, error) {
	q := wsQuery(ws)
	if limit > 0 {
		q.Set("limit", strconv.Itoa(min(limit, 200)))
	}
	if offset > 0 {
		q.Set("offset", strconv.Itoa(offset))
	}
	var g Graph
	err := c.do(ctx, http.MethodGet, "/api/graph", q, nil, &g)
	return g, err
}

// NodeFiles is GET /api/optimal/nodes/:slug/files.
func (c *Client) NodeFiles(ctx context.Context, ws, slug string) ([]FileNode, error) {
	var out struct {
		Files []FileNode `json:"files"`
	}
	err := c.do(ctx, http.MethodGet, "/api/optimal/nodes/"+url.PathEscape(slug)+"/files", wsQuery(ws), nil, &out)
	if out.Files == nil {
		out.Files = []FileNode{}
	}
	return out.Files, err
}

type commitBody struct {
	SessionCommit
	Workspace string `json:"workspace,omitempty"`
}

// CommitSession is POST /api/sessions/commit.
func (c *Client) CommitSession(ctx context.Context, ws string, s SessionCommit) (json.RawMessage, error) {
	var out json.RawMessage
	err := c.do(ctx, http.MethodPost, "/api/sessions/commit", nil, commitBody{s, ws}, &out)
	return out, err
}

// Health is GET /api/health (with a key: auth is on).
func (c *Client) Health(ctx context.Context) (HealthReport, error) {
	var h HealthReport
	err := c.do(ctx, http.MethodGet, "/api/health", nil, nil, &h)
	return h, err
}

// CreateWorkspace is POST /api/workspaces.
func (c *Client) CreateWorkspace(ctx context.Context, in CreateWorkspaceInput) (Workspace, error) {
	var w Workspace
	err := c.do(ctx, http.MethodPost, "/api/workspaces", nil, in, &w)
	return w, err
}

// FindWorkspace looks a workspace up by external_id (GET /api/workspaces?
// external_id=). An engine that ignores the filter returns every
// workspace, so the match is checked here too: external_id, or the
// fos-<id> slug for engines that don't store external ids.
func (c *Client) FindWorkspace(ctx context.Context, externalID, slug string) (*Workspace, error) {
	for offset := 0; offset < 10_000; offset += 200 {
		q := url.Values{"external_id": {externalID}, "status": {"all"}, "limit": {"200"}, "offset": {strconv.Itoa(offset)}}
		var out struct {
			Workspaces []Workspace `json:"workspaces"`
		}
		if err := c.do(ctx, http.MethodGet, "/api/workspaces", q, nil, &out); err != nil {
			return nil, err
		}
		var bySlug *Workspace
		for i := range out.Workspaces {
			w := out.Workspaces[i]
			ext := w.ExternalID
			if ext == "" && w.Metadata != nil {
				ext, _ = w.Metadata["external_id"].(string)
			}
			active := w.Status == "" || w.Status == "active"
			if ext == externalID && active {
				return &w, nil
			}
			if slug != "" && w.Slug == slug && active && bySlug == nil {
				bySlug = &w
			}
		}
		if bySlug != nil {
			return bySlug, nil
		}
		if len(out.Workspaces) < 200 {
			break
		}
	}
	return nil, nil
}

// MintKey is POST /api/auth/keys; the key is returned once.
func (c *Client) MintKey(ctx context.Context, in MintKeyInput) (MintedKey, error) {
	var k MintedKey
	err := c.do(ctx, http.MethodPost, "/api/auth/keys", nil, in, &k)
	if err == nil && k.Key == "" {
		err = platform.UpstreamFailed("OptimalEngine", fmt.Errorf("minted key missing from the response"))
	}
	return k, err
}

// Stats is GET /api/stats for workspace ws.
func (c *Client) Stats(ctx context.Context, ws string) (Stats, error) {
	var s Stats
	err := c.do(ctx, http.MethodGet, "/api/stats", wsQuery(ws), nil, &s)
	return s, err
}

// ClaimReview is GET /api/memory-core/claim-review?limit=1 (the counts).
func (c *Client) ClaimReview(ctx context.Context, ws string) (ClaimReview, error) {
	q := wsQuery(ws)
	q.Set("limit", "1")
	var r ClaimReview
	err := c.do(ctx, http.MethodGet, "/api/memory-core/claim-review", q, nil, &r)
	return r, err
}

// Version is GET /api/version.
func (c *Client) Version(ctx context.Context) (VersionInfo, error) {
	var v VersionInfo
	err := c.do(ctx, http.MethodGet, "/api/version", nil, nil, &v)
	return v, err
}

var _ API = (*Client)(nil)
