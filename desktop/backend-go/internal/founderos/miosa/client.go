// Package miosa is the FounderOS REST client for MIOSA compute (SPEC D7,
// research/05 §3). Go is MIOSA's only caller; the key (FOS_MIOSA_API_KEY)
// never leaves the server. Upstream's MIOSA_API_KEY is never read (R5).
//
// Response shapes are pinned by the fixtures in fixtures/, written from the
// research shapes and marked unverified until a live call confirms them
// (SPEC §13.1). Decoding is tolerant where the research found drift: lists
// accept {computers}, {sandboxes}, {data} or a bare array, and single
// objects accept a {data} wrapper.
//
// Every create and every money action (create, start, restart, resume,
// extend, resize) sends an Idempotency-Key. Calls are retried on 429 and
// 5xx (honouring Retry-After) only when they are safe to repeat: reads,
// deletes and calls with an Idempotency-Key.
//
// The client does not run the spend gate: the module that starts a machine
// (M06) calls platform.Spend.Reserve first, with Live set to !client.Fake().
package miosa

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// DefaultBaseURL is MIOSA's REST API.
const DefaultBaseURL = "https://api.miosa.ai/api/v1"

// DefaultVisibility is how FounderOS creates resources: never public unless
// a module says so (SPEC §6.8). The accepted values are a live check.
const DefaultVisibility = "tenant"

// WorkspaceTag is the metadata key every MIOSA resource carries (§4.4).
const WorkspaceTag = "fos_workspace_id"

// Computer is a MIOSA computer (desktop VM).
type Computer struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Slug         string            `json:"slug"`
	Status       string            `json:"status"` // provisioning, active, paused, stopped, error, destroyed
	Size         string            `json:"size"`
	TemplateType string            `json:"template_type"`
	Visibility   string            `json:"visibility"`
	Metadata     map[string]string `json:"metadata"`
	DesktopURL   string            `json:"desktop_url,omitempty"`
	PublicURL    string            `json:"public_url,omitempty"`
	CreatedAt    string            `json:"created_at"`
	UpdatedAt    string            `json:"updated_at"`
}

// CreateComputerInput creates a computer. WorkspaceID is required: it
// becomes the fos_workspace_id metadata tag.
type CreateComputerInput struct {
	WorkspaceID  uuid.UUID         `json:"-"`
	Name         string            `json:"name"`
	Size         string            `json:"size,omitempty"`          // xs, small, medium, large, xl
	TemplateType string            `json:"template_type,omitempty"` // miosa-desktop (default) or miosa-sandbox
	Visibility   string            `json:"visibility,omitempty"`
	Metadata     map[string]string `json:"metadata,omitempty"`
}

// Sandbox is a MIOSA sandbox (light code-execution VM).
type Sandbox struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Slug       string            `json:"slug"`
	Status     string            `json:"status"` // provisioning, running, paused, destroyed, error
	Size       string            `json:"size"`
	TemplateID string            `json:"template_id"`
	TimeoutSec int               `json:"timeout_sec"`
	Metadata   map[string]string `json:"metadata"`
	CreatedAt  string            `json:"created_at"`
	ExpiresAt  string            `json:"expires_at,omitempty"`
}

// CreateSandboxInput creates a sandbox (TimeoutSec 1 to 86,400).
type CreateSandboxInput struct {
	WorkspaceID uuid.UUID         `json:"-"`
	Name        string            `json:"name"`
	TemplateID  string            `json:"template_id,omitempty"`
	Size        string            `json:"size,omitempty"`
	TimeoutSec  int               `json:"timeout_sec,omitempty"`
	Visibility  string            `json:"visibility,omitempty"` // non-public by default (SPEC §6.8); the value is a live check
	Metadata    map[string]string `json:"metadata,omitempty"`
	// NoMetadata sends no metadata at all: the name prefix carries the
	// workspace tag (M06 §4.2 fallback when MIOSA refuses sandbox metadata).
	NoMetadata bool `json:"-"`
}

// SandboxUsage is a sandbox's billing rates (cents per hour = credits per hour).
type SandboxUsage struct {
	SandboxID             string   `json:"sandbox_id"`
	Status                string   `json:"status"`
	BillingRateCentsHour  *float64 `json:"billing_rate_cents_per_hour"`
	PausedRateCentsHour   *float64 `json:"paused_rate_cents_per_hour"`
	CreditsUsed           *float64 `json:"credits_used"`
	ResizedSandboxID      string   `json:"new_sandbox_id,omitempty"`
	ResizedWithNewMachine bool     `json:"restarted,omitempty"`
}

// ExecResult is a command's result. MIOSA's shape drifted between versions,
// so both forms are read.
type ExecResult struct {
	ExitCode int    `json:"exit_code"`
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	Output   string `json:"output"`
	Success  *bool  `json:"success,omitempty"`
}

// Text is stdout, or the combined output when only that was given.
func (r ExecResult) Text() string {
	if r.Stdout != "" || r.Stderr != "" {
		return r.Stdout
	}
	return r.Output
}

// FileEntry is a file or directory on a computer.
type FileEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	IsDir bool   `json:"is_dir"`
	Size  int64  `json:"size"`
}

// Embed is a short-lived viewer link for a computer.
type Embed struct {
	URL       string `json:"url"`
	ExpiresAt string `json:"expires_at,omitempty"`
}

// StreamToken is a desktop stream token.
type StreamToken struct {
	Token     string `json:"token"`
	URL       string `json:"url,omitempty"`
	ExpiresAt string `json:"expires_at,omitempty"`
}

// CreditsBalance is the tenant's balance.
type CreditsBalance struct {
	Balance   *float64 `json:"balance"`
	ExpiresAt *string  `json:"expires_at"`
}

// CreditsUsage is this period's credit use.
type CreditsUsage struct {
	PeriodStart    string   `json:"period_start"`
	PeriodEnd      string   `json:"period_end"`
	ComputeCredits *float64 `json:"compute_credits"`
	AICredits      *float64 `json:"ai_credits"`
	TotalCredits   *float64 `json:"total_credits"`
}

// Transaction is one credit movement (fields untyped in the SDK).
type Transaction map[string]any

// UsageSummary is GET /usage/summary.
type UsageSummary struct {
	PeriodStart  string   `json:"period_start"`
	PeriodEnd    string   `json:"period_end"`
	TotalCredits *float64 `json:"total_credits"`
}

// UsageSession is one billed session.
type UsageSession struct {
	ID          string   `json:"id"`
	ComputerID  string   `json:"computer_id"`
	StartedAt   *string  `json:"started_at"`
	EndedAt     *string  `json:"ended_at"`
	CreditsUsed *float64 `json:"credits_used"`
}

// SessionsPage is a page of sessions.
type SessionsPage struct {
	Sessions   []UsageSession `json:"data"`
	NextCursor *string        `json:"next_cursor"`
}

// Host is an openComputers (bring your own computer) host.
type Host struct {
	ID        string            `json:"id"`
	Name      string            `json:"name"`
	Region    *string           `json:"region"`
	Status    string            `json:"status"`
	TenantID  string            `json:"tenant_id"`
	Labels    map[string]string `json:"labels"`
	HostKey   *string           `json:"host_key,omitempty"` // only on create; shown once
	CreatedAt string            `json:"created_at"`
	UpdatedAt string            `json:"updated_at"`
}

// RegisterHostInput registers an own machine.
type RegisterHostInput struct {
	WorkspaceID uuid.UUID         `json:"-"`
	Name        string            `json:"name"`
	Region      string            `json:"region,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
}

// Client is everything FounderOS calls on MIOSA.
type Client interface {
	Fake() bool
	Health(ctx context.Context) platform.ServiceHealth

	ListComputers(ctx context.Context) ([]Computer, error)
	GetComputer(ctx context.Context, id string) (Computer, error)
	CreateComputer(ctx context.Context, in CreateComputerInput, idemKey string) (Computer, error)
	DeleteComputer(ctx context.Context, id string) error
	StartComputer(ctx context.Context, id, idemKey string) error
	StopComputer(ctx context.Context, id string) error
	RestartComputer(ctx context.Context, id, idemKey string) error
	ResizeComputer(ctx context.Context, id, size, idemKey string) (Computer, error)
	ComputerEmbed(ctx context.Context, id string) (Embed, error)
	ComputerStreamToken(ctx context.Context, id string) (StreamToken, error)

	ListSandboxes(ctx context.Context) ([]Sandbox, error)
	GetSandbox(ctx context.Context, id string) (Sandbox, error)
	CreateSandbox(ctx context.Context, in CreateSandboxInput, idemKey string) (Sandbox, error)
	PauseSandbox(ctx context.Context, id string) error
	ResumeSandbox(ctx context.Context, id, idemKey string) error
	StopSandbox(ctx context.Context, id string) error
	ExtendSandbox(ctx context.Context, id string, timeoutSec int, idemKey string) error
	ResizeSandbox(ctx context.Context, id string, cpu, memoryMB int, idemKey string) (SandboxUsage, error)
	DeleteSandbox(ctx context.Context, id string) error
	SandboxUsage(ctx context.Context, id string) (SandboxUsage, error)

	Exec(ctx context.Context, computerID, command string, timeoutSec int) (ExecResult, error)
	ExecPython(ctx context.Context, computerID, code string, timeoutSec int) (ExecResult, error)
	SandboxExec(ctx context.Context, sandboxID, command string, timeoutSec int) (ExecResult, error)

	ListFiles(ctx context.Context, computerID, path string) ([]FileEntry, error)
	WriteFile(ctx context.Context, computerID, path string, data []byte) error
	ReadFile(ctx context.Context, computerID, path string) ([]byte, error)
	SandboxWriteFile(ctx context.Context, sandboxID, path string, data []byte) error
	SandboxListFiles(ctx context.Context, sandboxID, path string) ([]FileEntry, error)
	SandboxReadFile(ctx context.Context, sandboxID, path string) ([]byte, error)

	CreditsBalance(ctx context.Context) (CreditsBalance, error)
	CreditsUsage(ctx context.Context) (CreditsUsage, error)
	CreditsTransactions(ctx context.Context, page, perPage int) ([]Transaction, error)
	UsageSummary(ctx context.Context) (UsageSummary, error)
	UsageSessions(ctx context.Context, computerID, cursor string, limit int) (SessionsPage, error)

	// P6 (M06 §6.1): rename and import tagging, auto-stop, resize with a
	// recreate, the untyped catalogue reads, the exec stream and webhooks.
	UpdateComputer(ctx context.Context, id string, name *string, metadata map[string]string) (Computer, error)
	UpdateSandbox(ctx context.Context, id string, metadata map[string]string) (Sandbox, error)
	GetAutoStop(ctx context.Context, id string) (int, error)
	SetAutoStop(ctx context.Context, id string, seconds int) error
	ResizeSandboxWith(ctx context.Context, id string, in ResizeSandboxInput, idemKey string) (ResizeResult, error)
	Sizes(ctx context.Context) (json.RawMessage, error)
	Pricing(ctx context.Context) (json.RawMessage, error)
	Templates(ctx context.Context) (json.RawMessage, error)
	ExecStream(ctx context.Context, kind, id string) (ExecConn, error)
	RegisterWebhook(ctx context.Context, url string, events []string, secret, idemKey string) error

	ListHosts(ctx context.Context) ([]Host, error)
	RegisterHost(ctx context.Context, in RegisterHostInput, idemKey string) (Host, error)
	DeleteHost(ctx context.Context, id string) error
}

// REST is the HTTP implementation. With no key every call answers 503
// not_configured.
type REST struct {
	base    string
	key     string
	hc      *http.Client
	fake    bool
	retries int
	backoff time.Duration
}

// Options configures a REST client.
type Options struct {
	BaseURL string
	APIKey  string
	HTTP    *http.Client
	Retries int           // default 3
	Backoff time.Duration // first retry wait, doubling; default 500 ms
	Fake    bool          // the transport is the in-process fake
}

// NewREST builds the client.
func NewREST(o Options) *REST {
	if o.BaseURL == "" {
		o.BaseURL = DefaultBaseURL
	}
	if o.HTTP == nil {
		o.HTTP = platform.OutboundClient("miosa", 60*time.Second)
	}
	if !o.Fake {
		o.HTTP = platform.OutboundWrap("miosa", o.HTTP) // guarded, and a MIOSA error never carries the key (§6.8)
	}
	if o.Retries == 0 {
		o.Retries = 3
	}
	if o.Retries < 0 {
		o.Retries = 0
	}
	if o.Backoff <= 0 {
		o.Backoff = 500 * time.Millisecond
	}
	return &REST{base: strings.TrimRight(o.BaseURL, "/"), key: o.APIKey, hc: o.HTTP, fake: o.Fake, retries: o.Retries, backoff: o.Backoff}
}

// Fake reports whether this client talks to the in-process fake.
func (c *REST) Fake() bool { return c.fake }

// NewIdempotencyKey makes a fresh key for a create or money action.
func NewIdempotencyKey() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return "fos-" + hex.EncodeToString(b)
}

// Error is a MIOSA error with its request id.
type Error struct {
	Status    int
	Code      string
	Message   string
	RequestID string
}

func (e *Error) Error() string {
	s := fmt.Sprintf("MIOSA HTTP %d", e.Status)
	if e.Code != "" {
		s += " " + e.Code
	}
	if e.Message != "" {
		s += ": " + e.Message
	}
	if e.RequestID != "" {
		s += " (request " + e.RequestID + ")"
	}
	return s
}

// platformError maps a MIOSA error onto the §6.3 statuses.
func platformError(err error) error {
	var pe *platform.Error
	if errors.As(err, &pe) {
		return pe
	}
	var me *Error
	if !errors.As(err, &me) {
		return platform.UpstreamFailed("MIOSA", err)
	}
	switch {
	case me.Status == http.StatusNotFound:
		return platform.NotFound()
	case me.Status == http.StatusTooManyRequests:
		return platform.RateLimited("MIOSA is rate limiting this install; try again shortly.")
	case me.Status == http.StatusPaymentRequired:
		return &platform.Error{Status: 422, Code: "miosa_credits", Message: "MIOSA refused: not enough credits. " + me.Message, Cause: err}
	case me.Status == http.StatusBadRequest || me.Status == http.StatusUnprocessableEntity || me.Status == http.StatusConflict:
		return &platform.Error{Status: 422, Code: "provider_refused", Message: "MIOSA refused: " + me.Error(), Cause: err}
	default:
		return platform.UpstreamFailed("MIOSA", err)
	}
}

func (c *REST) do(ctx context.Context, method, path string, body any, idemKey string, out any) error {
	if c.key == "" {
		return platform.NotConfigured("MIOSA (FOS_MIOSA_API_KEY)", "/connections#miosa")
	}
	var payload []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = b
	}
	safe := method == http.MethodGet || method == http.MethodDelete || idemKey != ""
	var lastErr error
	for attempt := 0; ; attempt++ {
		var rd io.Reader
		if payload != nil {
			rd = bytes.NewReader(payload)
		}
		req, err := http.NewRequestWithContext(ctx, method, c.base+path, rd)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+c.key)
		req.Header.Set("Accept", "application/json")
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if idemKey != "" {
			req.Header.Set("Idempotency-Key", idemKey)
		}
		resp, err := c.hc.Do(req)
		var wait time.Duration
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			var pe *platform.Error
			if errors.As(err, &pe) {
				return pe // the in-process fake's scenario: no retry
			}
			lastErr = err
		} else {
			raw, rerr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
			resp.Body.Close()
			if rerr != nil {
				lastErr = rerr
			} else if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				if out == nil || len(bytes.TrimSpace(raw)) == 0 {
					return nil
				}
				if b, ok := out.(*[]byte); ok {
					*b = raw
					return nil
				}
				if err := json.Unmarshal(raw, out); err != nil {
					return platform.UpstreamFailed("MIOSA", fmt.Errorf("decode %s %s: %w", method, path, err))
				}
				return nil
			} else {
				me := &Error{Status: resp.StatusCode, RequestID: resp.Header.Get("X-Request-Id")}
				var env struct {
					Error     json.RawMessage `json:"error"`
					Message   string          `json:"message"`
					RequestID string          `json:"request_id"`
				}
				if json.Unmarshal(raw, &env) == nil {
					var inner struct {
						Code    string `json:"code"`
						Message string `json:"message"`
					}
					if json.Unmarshal(env.Error, &inner) == nil {
						me.Code, me.Message = inner.Code, inner.Message
					} else {
						var s string
						if json.Unmarshal(env.Error, &s) == nil {
							me.Message = s
						}
					}
					if me.Message == "" {
						me.Message = env.Message
					}
					if me.RequestID == "" {
						me.RequestID = env.RequestID
					}
				}
				lastErr = me
				if resp.StatusCode != http.StatusTooManyRequests && resp.StatusCode < 500 {
					return platformError(me)
				}
				if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s >= 0 {
					wait = time.Duration(s) * time.Second
				}
			}
		}
		if !safe || attempt >= c.retries {
			return platformError(lastErr)
		}
		if wait == 0 {
			wait = c.backoff << attempt
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		case <-t.C:
		}
	}
}

// many decodes a list under any of keys, {data}, or a bare array.
func many[T any](raw json.RawMessage, keys ...string) ([]T, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) > 0 && raw[0] == '[' {
		var v []T
		err := json.Unmarshal(raw, &v)
		return v, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	for _, k := range append(keys, "data", "items") {
		if b, ok := m[k]; ok && len(b) > 0 && b[0] == '[' {
			var v []T
			err := json.Unmarshal(b, &v)
			return v, err
		}
	}
	return []T{}, nil
}

func (c *REST) getOne(ctx context.Context, path string, out any) error {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, path, nil, "", &raw); err != nil {
		return err
	}
	return decodeOne(raw, out)
}

func decodeOne(raw json.RawMessage, out any) error {
	var w struct {
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &w) == nil && len(w.Data) > 0 && w.Data[0] == '{' {
		raw = w.Data
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return platform.UpstreamFailed("MIOSA", fmt.Errorf("decode: %w", err))
	}
	return nil
}

func tagged(meta map[string]string, ws uuid.UUID) (map[string]string, error) {
	if ws == uuid.Nil {
		return nil, fmt.Errorf("miosa: a workspace id is required to tag the resource")
	}
	out := map[string]string{}
	for k, v := range meta {
		out[k] = v
	}
	out[WorkspaceTag] = ws.String()
	return out, nil
}

func esc(s string) string { return url.PathEscape(s) }

// ---- computers ----

func (c *REST) ListComputers(ctx context.Context) ([]Computer, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/computers?per_page=100", nil, "", &raw); err != nil {
		return nil, err
	}
	return many[Computer](raw, "computers")
}

func (c *REST) GetComputer(ctx context.Context, id string) (Computer, error) {
	var v Computer
	err := c.getOne(ctx, "/computers/"+esc(id), &v)
	return v, err
}

func (c *REST) CreateComputer(ctx context.Context, in CreateComputerInput, idemKey string) (Computer, error) {
	meta, err := tagged(in.Metadata, in.WorkspaceID)
	if err != nil {
		return Computer{}, err
	}
	in.Metadata = meta
	if in.TemplateType == "" {
		in.TemplateType = "miosa-desktop"
	}
	if in.Visibility == "" {
		in.Visibility = DefaultVisibility
	}
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/computers", in, idemKey, &raw); err != nil {
		return Computer{}, err
	}
	var v Computer
	return v, decodeOne(raw, &v)
}

func (c *REST) DeleteComputer(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/computers/"+esc(id), nil, "", nil)
}

func (c *REST) action(ctx context.Context, path, idemKey string, money bool) error {
	if money && idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	return c.do(ctx, http.MethodPost, path, nil, idemKey, nil)
}

func (c *REST) StartComputer(ctx context.Context, id, idemKey string) error {
	return c.action(ctx, "/computers/"+esc(id)+"/start", idemKey, true)
}

func (c *REST) StopComputer(ctx context.Context, id string) error {
	return c.action(ctx, "/computers/"+esc(id)+"/stop", "", false)
}

func (c *REST) RestartComputer(ctx context.Context, id, idemKey string) error {
	return c.action(ctx, "/computers/"+esc(id)+"/restart", idemKey, true)
}

func (c *REST) ResizeComputer(ctx context.Context, id, size, idemKey string) (Computer, error) {
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/computers/"+esc(id)+"/resize", map[string]string{"size": size}, idemKey, &raw); err != nil {
		return Computer{}, err
	}
	var v Computer
	return v, decodeOne(raw, &v)
}

func (c *REST) ComputerEmbed(ctx context.Context, id string) (Embed, error) {
	var v Embed
	err := c.getOne(ctx, "/computers/"+esc(id)+"/embed", &v)
	return v, err
}

func (c *REST) ComputerStreamToken(ctx context.Context, id string) (StreamToken, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/computers/"+esc(id)+"/stream-token", nil, "", &raw); err != nil {
		return StreamToken{}, err
	}
	var v StreamToken
	return v, decodeOne(raw, &v)
}

// ---- sandboxes ----

func (c *REST) ListSandboxes(ctx context.Context) ([]Sandbox, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/sandboxes?limit=50", nil, "", &raw); err != nil {
		return nil, err
	}
	return many[Sandbox](raw, "sandboxes")
}

func (c *REST) GetSandbox(ctx context.Context, id string) (Sandbox, error) {
	var v Sandbox
	err := c.getOne(ctx, "/sandboxes/"+esc(id), &v)
	return v, err
}

func (c *REST) CreateSandbox(ctx context.Context, in CreateSandboxInput, idemKey string) (Sandbox, error) {
	meta, err := tagged(in.Metadata, in.WorkspaceID)
	if err != nil {
		return Sandbox{}, err
	}
	in.Metadata = meta
	if in.NoMetadata {
		in.Metadata = nil
	}
	if in.Visibility == "" {
		in.Visibility = DefaultVisibility
	}
	if in.TimeoutSec < 0 || in.TimeoutSec > 86400 {
		return Sandbox{}, platform.BadRequest("invalid_timeout", "A sandbox lives 1 second to 24 hours.")
	}
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/sandboxes", in, idemKey, &raw); err != nil {
		return Sandbox{}, err
	}
	var v Sandbox
	return v, decodeOne(raw, &v)
}

func (c *REST) PauseSandbox(ctx context.Context, id string) error {
	return c.action(ctx, "/sandboxes/"+esc(id)+"/pause", "", false)
}

func (c *REST) ResumeSandbox(ctx context.Context, id, idemKey string) error {
	return c.action(ctx, "/sandboxes/"+esc(id)+"/resume", idemKey, true)
}

func (c *REST) StopSandbox(ctx context.Context, id string) error {
	return c.action(ctx, "/sandboxes/"+esc(id)+"/stop", "", false)
}

func (c *REST) ExtendSandbox(ctx context.Context, id string, timeoutSec int, idemKey string) error {
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	return c.do(ctx, http.MethodPost, "/sandboxes/"+esc(id)+"/extend", map[string]int{"timeout_sec": timeoutSec}, idemKey, nil)
}

// ResizeSandbox may recreate the sandbox with a new id (GladOS saw
// restarted: true); the result says so and the registry must follow it.
func (c *REST) ResizeSandbox(ctx context.Context, id string, cpu, memoryMB int, idemKey string) (SandboxUsage, error) {
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPatch, "/sandboxes/"+esc(id)+"/resources", map[string]int{"cpu_count": cpu, "memory_mb": memoryMB}, idemKey, &raw); err != nil {
		return SandboxUsage{}, err
	}
	var v SandboxUsage
	return v, decodeOne(raw, &v)
}

func (c *REST) DeleteSandbox(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/sandboxes/"+esc(id), nil, "", nil)
}

func (c *REST) SandboxUsage(ctx context.Context, id string) (SandboxUsage, error) {
	var v SandboxUsage
	err := c.getOne(ctx, "/sandboxes/"+esc(id)+"/usage", &v)
	return v, err
}

// ---- exec and files ----

func (c *REST) exec(ctx context.Context, path string, body any) (ExecResult, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, path, body, "", &raw); err != nil {
		return ExecResult{}, err
	}
	var v ExecResult
	return v, decodeOne(raw, &v)
}

func (c *REST) Exec(ctx context.Context, computerID, command string, timeoutSec int) (ExecResult, error) {
	return c.exec(ctx, "/computers/"+esc(computerID)+"/exec", map[string]any{"command": command, "timeout": timeoutSec})
}

func (c *REST) ExecPython(ctx context.Context, computerID, code string, timeoutSec int) (ExecResult, error) {
	return c.exec(ctx, "/computers/"+esc(computerID)+"/exec/python", map[string]any{"code": code, "timeout": timeoutSec})
}

func (c *REST) SandboxExec(ctx context.Context, sandboxID, command string, timeoutSec int) (ExecResult, error) {
	return c.exec(ctx, "/sandboxes/"+esc(sandboxID)+"/exec", map[string]any{"command": command, "timeout": timeoutSec})
}

func (c *REST) ListFiles(ctx context.Context, computerID, path string) ([]FileEntry, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/computers/"+esc(computerID)+"/files?path="+url.QueryEscape(path), nil, "", &raw); err != nil {
		return nil, err
	}
	return many[FileEntry](raw, "files", "entries")
}

func (c *REST) WriteFile(ctx context.Context, computerID, path string, data []byte) error {
	return c.do(ctx, http.MethodPost, "/computers/"+esc(computerID)+"/files/write",
		map[string]string{"path": path, "content_base64": base64.StdEncoding.EncodeToString(data)}, "", nil)
}

func (c *REST) ReadFile(ctx context.Context, computerID, path string) ([]byte, error) {
	var b []byte
	err := c.do(ctx, http.MethodGet, "/computers/"+esc(computerID)+"/files/download?path="+url.QueryEscape(path), nil, "", &b)
	return b, err
}

func (c *REST) SandboxWriteFile(ctx context.Context, sandboxID, path string, data []byte) error {
	return c.do(ctx, http.MethodPost, "/sandboxes/"+esc(sandboxID)+"/files/write",
		map[string]string{"path": path, "content_base64": base64.StdEncoding.EncodeToString(data)}, "", nil)
}

// SandboxListFiles and SandboxReadFile mirror the computer file routes on
// /sandboxes/:id/files. The sandbox read path is UNVERIFIED (M06 §6.1); the
// first live call records the real shape in BUILD-LOG.md.
func (c *REST) SandboxListFiles(ctx context.Context, sandboxID, path string) ([]FileEntry, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/sandboxes/"+esc(sandboxID)+"/files?path="+url.QueryEscape(path), nil, "", &raw); err != nil {
		return nil, err
	}
	return many[FileEntry](raw, "files")
}

func (c *REST) SandboxReadFile(ctx context.Context, sandboxID, path string) ([]byte, error) {
	var b []byte
	err := c.do(ctx, http.MethodGet, "/sandboxes/"+esc(sandboxID)+"/files/download?path="+url.QueryEscape(path), nil, "", &b)
	return b, err
}

// ScrubVendor replaces the vendor name with "FounderOS Compute" in provider
// words shown in the UI (X02; GladOS lib/compute/miosa.ts does the same).
// Host names and URLs keep it: a match touching '.', '/', '-' or '_' is part
// of a name, not prose.
func ScrubVendor(s string) string {
	var b strings.Builder
	last := 0
	for _, m := range vendorWord.FindAllStringIndex(s, -1) {
		if (m[0] > 0 && strings.ContainsRune("./-_", rune(s[m[0]-1]))) || (m[1] < len(s) && strings.ContainsRune("./-_", rune(s[m[1]]))) {
			continue
		}
		b.WriteString(s[last:m[0]])
		b.WriteString("FounderOS Compute")
		last = m[1]
	}
	b.WriteString(s[last:])
	return strings.ReplaceAll(b.String(), "FounderOS Compute Compute", "FounderOS Compute")
}

var vendorWord = regexp.MustCompile(`(?i)\bmiosa\b`)

// ---- credits and usage ----

func (c *REST) CreditsBalance(ctx context.Context) (CreditsBalance, error) {
	var v CreditsBalance
	err := c.getOne(ctx, "/credits/balance", &v)
	return v, err
}

func (c *REST) CreditsUsage(ctx context.Context) (CreditsUsage, error) {
	var v CreditsUsage
	err := c.getOne(ctx, "/credits/usage", &v)
	return v, err
}

func (c *REST) CreditsTransactions(ctx context.Context, page, perPage int) ([]Transaction, error) {
	if page <= 0 {
		page = 1
	}
	if perPage <= 0 {
		perPage = 50
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, fmt.Sprintf("/credits/transactions?page=%d&per_page=%d", page, perPage), nil, "", &raw); err != nil {
		return nil, err
	}
	return many[Transaction](raw, "transactions")
}

func (c *REST) UsageSummary(ctx context.Context) (UsageSummary, error) {
	var v UsageSummary
	err := c.getOne(ctx, "/usage/summary", &v)
	return v, err
}

func (c *REST) UsageSessions(ctx context.Context, computerID, cursor string, limit int) (SessionsPage, error) {
	q := url.Values{}
	if computerID != "" {
		q.Set("computer_id", computerID)
	}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	path := "/usage/sessions"
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, path, nil, "", &raw); err != nil {
		return SessionsPage{}, err
	}
	sessions, err := many[UsageSession](raw, "sessions")
	if err != nil {
		return SessionsPage{}, platform.UpstreamFailed("MIOSA", err)
	}
	var meta struct {
		NextCursor *string `json:"next_cursor"`
	}
	_ = json.Unmarshal(raw, &meta)
	return SessionsPage{Sessions: sessions, NextCursor: meta.NextCursor}, nil
}

// ---- openComputers ----

func (c *REST) ListHosts(ctx context.Context) ([]Host, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/opencomputers/hosts", nil, "", &raw); err != nil {
		return nil, err
	}
	return many[Host](raw, "hosts")
}

func (c *REST) RegisterHost(ctx context.Context, in RegisterHostInput, idemKey string) (Host, error) {
	labels, err := tagged(in.Labels, in.WorkspaceID)
	if err != nil {
		return Host{}, err
	}
	in.Labels = labels
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/opencomputers/hosts", in, idemKey, &raw); err != nil {
		return Host{}, err
	}
	var v Host
	return v, decodeOne(raw, &v)
}

func (c *REST) DeleteHost(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/opencomputers/hosts/"+esc(id), nil, "", nil)
}

// Health reads the credit balance (research/05 §3.8: MIOSA reads live only
// after credits.balance() succeeds).
func (c *REST) Health(ctx context.Context) platform.ServiceHealth {
	if c.key == "" {
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "FOS_MIOSA_API_KEY is not set."}
	}
	b, err := c.CreditsBalance(ctx)
	if err != nil {
		return platform.ServiceHealth{State: platform.StateError, Fake: c.fake, Detail: err.Error()}
	}
	h := platform.ServiceHealth{State: platform.StateLive, Fake: c.fake, Detail: "Credits balance read."}
	if b.Balance != nil {
		h.Detail = fmt.Sprintf("Credits balance read: %.0f credits.", *b.Balance)
	}
	return h
}

var _ Client = (*REST)(nil)
