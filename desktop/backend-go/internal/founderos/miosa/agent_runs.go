package miosa

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// MIOSA agent runs (2.2 A §3.9, D51, A-22): a harness runs an instruction
// on a MIOSA sandbox or computer, under the user's own harness account.
// MIOSA refuses a run without one (OWN_CREDENTIALS_REQUIRED), and A shows
// that refusal as not_configured.
//
// Shapes are from research/v3-miosa/docs/api-reference/agent-runs.md (read
// 2026-12-10) and unverified until a live call confirms them (SPEC §13.1):
//
//	POST /agent-runs {prompt, target_id, target_kind, provider, timeout, metadata}
//	GET  /agent-runs/{id}            (status; not on the docs page, assumed)
//	GET  /agent-runs/{id}/events
//	POST /agent-runs/{id}/cancel
//
// Each call here is one attempt: no retry. The caller (A's MIOSA runner)
// owns the retry schedule, the start timeout, the circuit breaker and the
// fallback, and needs each attempt's own outcome to record it. MIOSA has no
// server-side dedupe, so every create carries FounderOS's dispatch id in
// metadata (fos_dispatch_id) and its run id (fos_run_id).

// AgentRunInput starts a run.
type AgentRunInput struct {
	WorkspaceID uuid.UUID `json:"-"`
	Prompt      string    `json:"prompt"`
	TargetID    string    `json:"target_id"`
	TargetKind  string    `json:"target_kind"`        // sandbox | computer
	Provider    string    `json:"provider,omitempty"` // the harness: claude-code, codex, osa, ...
	TimeoutSec  int       `json:"timeout,omitempty"`
	RunID       string    `json:"-"` // fos_run_id
	DispatchID  string    `json:"-"` // fos_dispatch_id
}

// AgentRun is MIOSA's run record.
type AgentRun struct {
	ID         string            `json:"id"`
	Status     string            `json:"status"` // queued, running, waiting_for_approval, succeeded|completed, failed, canceled
	Output     string            `json:"output"`
	Stderr     string            `json:"stderr"`
	ExitCode   *int              `json:"exit_code"`
	TargetKind string            `json:"target_kind"`
	TargetID   string            `json:"target_id"`
	Provider   string            `json:"provider"`
	Metadata   map[string]any    `json:"metadata"`
	StartedAt  string            `json:"started_at"`
	FinishedAt string            `json:"finished_at"`
	Extra      map[string]string `json:"-"`
}

// Terminal reports whether the run has ended, and how.
func (r AgentRun) Terminal() (done bool, ok bool) {
	switch strings.ToLower(r.Status) {
	case "succeeded", "completed", "complete", "success":
		return true, true
	case "failed", "error", "canceled", "cancelled":
		return true, false
	}
	return false, false
}

// Cancelled reports a cancelled run.
func (r AgentRun) Cancelled() bool {
	s := strings.ToLower(r.Status)
	return s == "canceled" || s == "cancelled"
}

// Started reports a run past queued (running, waiting, or already ended).
func (r AgentRun) Started() bool {
	switch strings.ToLower(r.Status) {
	case "", "queued", "pending", "created":
		return false
	}
	return true
}

// AgentRunEvent is one durable run event.
type AgentRunEvent struct {
	Type string          `json:"type"`
	At   string          `json:"at"`
	Data json.RawMessage `json:"data,omitempty"`
}

// RunAttemptError is one failed call, classified for the retry rule (§3.9:
// retry timeouts, 5xx and 429 session_ceiling; never other 4xx).
type RunAttemptError struct {
	Status     int // 0 for a transport failure or a timeout
	Code       string
	Message    string
	RetryAfter time.Duration
	Timeout    bool
}

func (e *RunAttemptError) Error() string {
	switch {
	case e.Timeout:
		return "MIOSA didn't answer in time"
	case e.Status == 0:
		return "MIOSA couldn't be reached: " + e.Message
	}
	s := fmt.Sprintf("MIOSA HTTP %d", e.Status)
	if e.Code != "" {
		s += " " + e.Code
	}
	if e.Message != "" {
		s += ": " + e.Message
	}
	return s
}

// Retryable reports whether the attempt may be tried again.
func (e *RunAttemptError) Retryable() bool {
	switch {
	case e.Timeout, e.Status == 0:
		return true
	case e.Status >= 500:
		return true
	case e.Status == http.StatusTooManyRequests:
		return strings.EqualFold(e.Code, "session_ceiling")
	}
	return false
}

// NotConfigured reports MIOSA's refusal for a missing harness account (or
// a missing key), which A shows as not_configured.
func (e *RunAttemptError) NotConfigured() bool {
	c := strings.ToUpper(e.Code)
	return c == "OWN_CREDENTIALS_REQUIRED" || c == "NOT_CONFIGURED" || e.Status == http.StatusUnauthorized
}

// AgentRuns is the agent-run API (A's MIOSA runner uses it).
type AgentRuns interface {
	StartAgentRun(ctx context.Context, in AgentRunInput) (AgentRun, error)
	GetAgentRun(ctx context.Context, id string) (AgentRun, error)
	AgentRunEvents(ctx context.Context, id string) ([]AgentRunEvent, error)
	CancelAgentRun(ctx context.Context, id string) error
	Fake() bool
}

// AgentRunsFor is the agent-run client ctx's scope resolves to: the real
// REST client on FOS_MIOSA_API_KEY, or the agent-run fake (fakes/
// miosa_agent_runs.go) when the scope reaches MIOSA's fake (FOS_FAKES=miosa
// or a demo workspace). The second value is false when MIOSA isn't set up.
func AgentRunsFor(ctx context.Context, d *platform.Deps) (AgentRuns, bool) {
	c := From(d)
	if sc, ok := c.(*Scoped); ok {
		c = sc.For(ctx)
	}
	r, ok := c.(*REST)
	if !ok || r == nil {
		return nil, false
	}
	if r.fake {
		var sw *fakes.Switch
		if s := ScopedFrom(d); s != nil && s.TheFake() != nil {
			sw = s.TheFake().Switch
		}
		return r.agentRunsFake(sw), true
	}
	if r.key == "" {
		return r, false
	}
	return r, true
}

// agentRunsFake is a copy of the fake client whose transport is the
// agent-run fake.
func (c *REST) agentRunsFake(sw *fakes.Switch) *REST {
	cp := *c
	cp.hc = platform.InProcessClient(agentRunsTransport{h: fakes.MiosaAgentRunsFake(), sw: sw}, 30*time.Second)
	return &cp
}

// agentRunsTransport serves the agent-run fake in process, behind MIOSA's
// own scenario switch (ok, slow, error, not_configured).
type agentRunsTransport struct {
	h  http.Handler
	sw *fakes.Switch
}

func (t agentRunsTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if t.sw != nil {
		if err := t.sw.Apply(r.Context(), "MIOSA"); err != nil {
			return nil, err
		}
	}
	w := newRecorder()
	t.h.ServeHTTP(w, r)
	return w.result(r), nil
}

// once makes one request and classifies a failure. No retry.
func (c *REST) once(ctx context.Context, method, path string, body any, out any) error {
	if c.key == "" {
		return &RunAttemptError{Status: http.StatusUnauthorized, Code: "NOT_CONFIGURED", Message: "MIOSA isn't set up (FOS_MIOSA_API_KEY)."}
	}
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, rd)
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
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return &RunAttemptError{Timeout: true, Message: "timeout"}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var pe *platform.Error
		if errors.As(err, &pe) { // the in-process fake's scenario switch
			if pe.Code == "not_configured" {
				return &RunAttemptError{Status: http.StatusUnauthorized, Code: "NOT_CONFIGURED", Message: pe.Message}
			}
			return &RunAttemptError{Status: 503, Code: pe.Code, Message: pe.Message}
		}
		return &RunAttemptError{Message: ScrubVendor(err.Error())}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return &RunAttemptError{Message: "read: " + err.Error()}
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if out == nil || len(bytes.TrimSpace(raw)) == 0 {
			return nil
		}
		return decodeOne(raw, out)
	}
	e := &RunAttemptError{Status: resp.StatusCode}
	var env struct {
		Error   json.RawMessage `json:"error"`
		Code    string          `json:"code"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(raw, &env) == nil {
		var inner struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if json.Unmarshal(env.Error, &inner) == nil {
			e.Code, e.Message = inner.Code, inner.Message
		} else {
			var s string
			if json.Unmarshal(env.Error, &s) == nil {
				e.Message = s
			}
		}
		if e.Code == "" {
			e.Code = env.Code
		}
		if e.Message == "" {
			e.Message = env.Message
		}
	}
	if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s >= 0 {
		e.RetryAfter = time.Duration(s) * time.Second
	}
	return e
}

// StartAgentRun creates a run (one attempt).
func (c *REST) StartAgentRun(ctx context.Context, in AgentRunInput) (AgentRun, error) {
	if strings.TrimSpace(in.Prompt) == "" || in.TargetID == "" {
		return AgentRun{}, &RunAttemptError{Status: 400, Code: "invalid", Message: "A cloud run needs a prompt and a target."}
	}
	meta, err := tagged(map[string]string{"fos_run_id": in.RunID, "fos_dispatch_id": in.DispatchID}, in.WorkspaceID)
	if err != nil {
		return AgentRun{}, err
	}
	body := map[string]any{"prompt": in.Prompt, "target_id": in.TargetID, "target_kind": in.TargetKind, "metadata": meta}
	if in.Provider != "" {
		body["provider"] = in.Provider
	}
	if in.TimeoutSec > 0 {
		body["timeout"] = in.TimeoutSec
	}
	var run AgentRun
	err = c.once(ctx, http.MethodPost, "/agent-runs", body, &run)
	return run, err
}

// GetAgentRun reads a run's status.
func (c *REST) GetAgentRun(ctx context.Context, id string) (AgentRun, error) {
	var run AgentRun
	err := c.once(ctx, http.MethodGet, "/agent-runs/"+esc(id), nil, &run)
	return run, err
}

// AgentRunEvents lists a run's durable events.
func (c *REST) AgentRunEvents(ctx context.Context, id string) ([]AgentRunEvent, error) {
	var raw json.RawMessage
	if err := c.once(ctx, http.MethodGet, "/agent-runs/"+esc(id)+"/events", nil, &raw); err != nil {
		return nil, err
	}
	return many[AgentRunEvent](raw, "events")
}

// CancelAgentRun cancels a run.
func (c *REST) CancelAgentRun(ctx context.Context, id string) error {
	return c.once(ctx, http.MethodPost, "/agent-runs/"+esc(id)+"/cancel", map[string]any{}, nil)
}

// ---- a tiny response recorder (no httptest in production code) ----

type recorder struct {
	code int
	hdr  http.Header
	buf  bytes.Buffer
}

func newRecorder() *recorder                    { return &recorder{code: 200, hdr: http.Header{}} }
func (r *recorder) Header() http.Header         { return r.hdr }
func (r *recorder) Write(b []byte) (int, error) { return r.buf.Write(b) }
func (r *recorder) WriteHeader(code int)        { r.code = code }
func (r *recorder) result(req *http.Request) *http.Response {
	return &http.Response{StatusCode: r.code, Header: r.hdr, Body: io.NopCloser(bytes.NewReader(r.buf.Bytes())),
		Request: req, ContentLength: int64(r.buf.Len())}
}
