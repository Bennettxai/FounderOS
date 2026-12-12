package cintel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// HTTPClient is the real client: the fork's internal/v1 on CINTEL_URL with
// CINTEL_INTERNAL_KEY (M03-B01). Its transport is platform.RedactingClient,
// so a provider error that echoes the key never reaches a response, a log,
// an idempotency row or an activity row (X30); Do also scrubs any secret it
// sent in a body (the per-run Apify key) from an error reply.
type HTTPClient struct {
	base string
	key  string
	hc   *http.Client
}

// NewHTTP builds the client (hc nil: a 30 s client).
func NewHTTP(base, key string, hc *http.Client) *HTTPClient {
	if hc == nil {
		hc = platform.OutboundClient("cintel", 30*time.Second)
	}
	return &HTTPClient{base: strings.TrimRight(base, "/"), key: key, hc: platform.OutboundWrap("cintel", hc)}
}

// Fake is false.
func (c *HTTPClient) Fake() bool { return false }

func (c *HTTPClient) req(ctx context.Context, method, path string, q url.Values, body any, call Call) (*http.Request, []string, error) {
	var rd io.Reader
	var secrets []string
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, nil, err
		}
		rd = bytes.NewReader(b)
		secrets = call.Secrets
	}
	u := c.base + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	r, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, nil, err
	}
	r.Header.Set("X-Internal-Key", c.key)
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if call.Acting != "" {
		r.Header.Set("X-Acting-Workspace", call.Acting)
	}
	if call.FOS != uuid.Nil {
		r.Header.Set("X-FOS-Workspace", call.FOS.String())
	}
	if call.Ref != "" {
		r.Header.Set("X-Request-Id", call.Ref)
	}
	if call.Idem != "" {
		r.Header.Set("Idempotency-Key", call.Idem)
	}
	return r, secrets, nil
}

func scrub(b []byte, secrets []string) []byte {
	for _, s := range secrets {
		if len(s) >= 6 {
			b = bytes.ReplaceAll(b, []byte(s), []byte("[redacted]"))
		}
	}
	return b
}

// Do sends one allow-listed internal call. 2xx and the fork's 4xx come back
// as a Response (the caller passes 404, 409 and 422 through); a refused
// connection, a timeout or a 5xx is a 502 with the fork's real error.
func (c *HTTPClient) Do(ctx context.Context, call Call) (Response, error) {
	if Match(call.Method, call.Path) == "" {
		return Response{}, ErrNotAllowed
	}
	r, secrets, err := c.req(ctx, call.Method, call.Path, call.Query, call.Body, call)
	if err != nil {
		return Response{}, platform.Internal(err)
	}
	resp, err := c.hc.Do(r)
	if err != nil {
		return Response{}, platform.UpstreamFailed("The Content Lab service", errors.New(scrubErr(err.Error(), append(secrets, c.key))))
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	b = scrub(b, append(secrets, c.key))
	if resp.StatusCode >= 500 {
		return Response{Status: resp.StatusCode, Body: b}, platform.UpstreamFailed("The Content Lab service", errors.New(forkMessage(b, resp.StatusCode)))
	}
	return Response{Status: resp.StatusCode, Body: b}, nil
}

func scrubErr(s string, secrets []string) string {
	for _, x := range secrets {
		if len(x) >= 6 {
			s = strings.ReplaceAll(s, x, "[redacted]")
		}
	}
	return s
}

// forkMessage is the fork's own error message, else the status.
func forkMessage(b []byte, status int) string {
	var e struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(b, &e) == nil && e.Error.Message != "" {
		return e.Error.Message
	}
	return fmt.Sprintf("answered %d", status)
}

// EnsureWorkspace is POST /internal/v1/workspaces (idempotent on the id).
func (c *HTTPClient) EnsureWorkspace(ctx context.Context, fos uuid.UUID) (Workspace, error) {
	res, err := c.Do(ctx, Call{Method: http.MethodPost, Path: "/internal/v1/workspaces", Body: map[string]any{"fos_workspace_id": fos.String(), "name": "FounderOS workspace"}})
	if err != nil {
		return Workspace{}, err
	}
	if res.Status >= 300 {
		return Workspace{}, platform.UpstreamFailed("The Content Lab service", errors.New(forkMessage(res.Body, res.Status)))
	}
	var out struct {
		ID string `json:"cintel_workspace_id"`
	}
	if err := json.Unmarshal(res.Body, &out); err != nil || out.ID == "" {
		return Workspace{}, platform.UpstreamFailed("The Content Lab service", errors.New("no workspace id in its reply"))
	}
	return Workspace{ID: out.ID, Slug: Slug(fos)}, nil
}

// Details is GET /api/v1/health/details with the key.
func (c *HTTPClient) Details(ctx context.Context) (Details, error) {
	r, _, err := c.req(ctx, http.MethodGet, "/api/v1/health/details", nil, nil, Call{})
	if err != nil {
		return Details{}, err
	}
	resp, err := c.hc.Do(r)
	if err != nil {
		return Details{}, platform.UpstreamFailed("The Content Lab service", errors.New(scrubErr(err.Error(), []string{c.key})))
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return Details{}, platform.UpstreamFailed("The Content Lab service", fmt.Errorf("health details answered %d", resp.StatusCode))
	}
	var d Details
	if err := json.Unmarshal(scrub(b, []string{c.key}), &d); err != nil {
		return Details{}, platform.UpstreamFailed("The Content Lab service", errors.New("health details were not JSON"))
	}
	return d, nil
}

// Health is GET /api/v1/health then the details (Live only when both pass).
func (c *HTTPClient) Health(ctx context.Context) platform.ServiceHealth {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	r, _, _ := c.req(ctx, http.MethodGet, "/api/v1/health", nil, nil, Call{})
	resp, err := c.hc.Do(r)
	if err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: "Content Lab service is not running."}
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return platform.ServiceHealth{State: platform.StateError, Detail: fmt.Sprintf("Content Lab health answered %d.", resp.StatusCode)}
	}
	d, err := c.Details(ctx)
	if err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: err.Error()}
	}
	if !d.OK {
		return platform.ServiceHealth{State: platform.StateError, Detail: "Content Lab reports its database or queue is down."}
	}
	return platform.ServiceHealth{State: platform.StateLive, Detail: "Content Lab " + d.Version + " (" + d.SourceSHA + ")"}
}
