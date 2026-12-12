package funnel

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ReadTimeout is each source read's budget (§6.1).
const ReadTimeout = 10 * time.Second

// client is one source's HTTP client for one workspace's credentials. The
// fakes and the sample world use the same client over an in-memory handler,
// so every reply goes through the same parsers.
type client struct {
	slug     string
	base     string
	key      string
	location string // GoHighLevel
	account  string // Trakyo
	hc       *http.Client
	tag      string // cache key part: a hash of the credentials, or the fake's name
}

func credTag(parts ...string) string {
	h := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(h[:6])
}

// handlerTransport answers requests from an http.Handler in process.
type handlerTransport struct{ h http.Handler }

func (t handlerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if err := r.Context().Err(); err != nil {
		return nil, err
	}
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		t.h.ServeHTTP(w, r)
	}()
	select {
	case <-done:
		return w.Result(), nil
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
}

// providerError is a failed provider call, already worded for a person.
type providerError struct {
	slug       string
	status     int // provider status (0: unreachable or timeout)
	scope      string
	retryAfter int
	msg        string
}

func (e *providerError) Error() string { return e.msg }

// apiError maps a provider failure to the API error (§6.3, M04-B09): 429
// with retry seconds, 403 naming the missing scope (as a 502), a timeout or
// any other failure as 502 with the real error.
func apiError(err error) *platform.Error {
	var pe *providerError
	if !errors.As(err, &pe) {
		return platform.AsError(err)
	}
	detail := map[string]any{"slug": pe.slug, "provider_status": pe.status}
	if pe.status == http.StatusTooManyRequests {
		detail["retry_after"] = pe.retryAfter
		return platform.RateLimited(pe.msg).WithDetail(detail)
	}
	if pe.scope != "" {
		detail["scope"] = pe.scope
	}
	return &platform.Error{Status: http.StatusBadGateway, Code: "upstream_failed", Message: pe.msg, Detail: detail, Cause: err}
}

func failureOf(slug string, err error) SourceFailure {
	e := apiError(err)
	f := SourceFailure{Slug: slug, Code: e.Code, Message: e.Message}
	var pe *providerError
	if errors.As(err, &pe) && pe.status == http.StatusTooManyRequests {
		ra := pe.retryAfter
		f.RetryAfter = &ra
	}
	return f
}

func retryAfter(h string, now time.Time) int {
	h = strings.TrimSpace(h)
	if n, err := strconv.Atoi(h); err == nil && n >= 0 {
		return min(n, 3600)
	}
	if t, err := http.ParseTime(h); err == nil {
		return max(1, min(int(t.Sub(now).Seconds()), 3600))
	}
	return 30
}

// do sends one request and decodes the JSON reply into out.
func (c *client) do(ctx context.Context, method, path string, body any, scope string, out any) error {
	name := SourceName(c.slug)
	ctx, cancel := context.WithTimeout(ctx, ReadTimeout)
	defer cancel()
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.base, "/")+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	switch c.slug {
	case SourceGHL:
		req.Header.Set("Version", GHLVersion)
	case SourceTrakyo:
		if c.account != "" {
			req.Header.Set("X-Trakyo-Account", c.account)
		}
	}
	res, err := c.hc.Do(req)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return &providerError{slug: c.slug, msg: fmt.Sprintf("%s did not answer within %d s.", name, int(ReadTimeout.Seconds()))}
		}
		return &providerError{slug: c.slug, msg: name + " is unreachable. Try again shortly."}
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return &providerError{slug: c.slug, status: res.StatusCode, msg: name + " sent a reply that couldn't be read."}
	}
	if res.StatusCode >= 300 {
		pe := &providerError{slug: c.slug, status: res.StatusCode}
		switch res.StatusCode {
		case http.StatusUnauthorized:
			pe.msg = name + " rejected the API key. Check it in Connections."
		case http.StatusForbidden:
			if scope != "" {
				pe.scope = scope
				pe.msg = fmt.Sprintf("The %s key needs %s. Enable that scope in %s.", name, scope, name)
			} else {
				pe.msg = name + " refused this read for the saved key."
			}
		case http.StatusTooManyRequests:
			pe.retryAfter = retryAfter(res.Header.Get("Retry-After"), time.Now())
			pe.msg = fmt.Sprintf("%s is rate limiting. Retrying in %d s.", name, pe.retryAfter)
		default:
			pe.msg = fmt.Sprintf("%s returned HTTP %d.", name, res.StatusCode)
			if m := providerMessage(b); m != "" {
				pe.msg += " " + m
			}
		}
		return pe
	}
	if out == nil {
		return nil
	}
	if raw, ok := out.(*json.RawMessage); ok {
		if !json.Valid(b) {
			return &providerError{slug: c.slug, status: res.StatusCode, msg: name + " sent a reply that isn't JSON."}
		}
		*raw = append((*raw)[:0], b...)
		return nil
	}
	if err := json.Unmarshal(b, out); err != nil {
		return &providerError{slug: c.slug, status: res.StatusCode, msg: name + " sent a reply in a shape FounderOS doesn't read."}
	}
	return nil
}

// providerMessage pulls a short message out of a provider's error body.
func providerMessage(b []byte) string {
	var m struct {
		Message string `json:"message"`
		Error   any    `json:"error"`
	}
	if json.Unmarshal(b, &m) != nil {
		return ""
	}
	s := strings.TrimSpace(m.Message)
	if s == "" {
		if e, ok := m.Error.(string); ok {
			s = strings.TrimSpace(e)
		}
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}
