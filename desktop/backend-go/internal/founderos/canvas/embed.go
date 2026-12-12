package canvas

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/brain/fetch"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The embed check (C §3.10 tier 1, C-50): before a browser_embed window
// loads a page, Go sends one GET through M07's ingest URL guard (fetch.Public:
// no loopback, private or link-local address, checked at dial time on every
// hop, no proxy), at most 3 redirects and 5 s, and reads X-Frame-Options and
// CSP frame-ancestors. It answers yes, no or unknown, cached 10 minutes per
// origin. Only the headers are read; the body is never kept.

// Embeddable is the check's answer.
type Embeddable string

const (
	EmbedYes     Embeddable = "yes"
	EmbedNo      Embeddable = "no"
	EmbedUnknown Embeddable = "unknown"
)

// EmbedResult is GET /canvas/embed-check's body.
type EmbedResult struct {
	Embeddable Embeddable `json:"embeddable"`
	Reason     string     `json:"reason,omitempty"`
}

const (
	embedTimeout      = 5 * time.Second
	embedMaxRedirects = 3
	embedCacheTTL     = 10 * time.Minute
	embedCacheMax     = 2048
)

type embedEntry struct {
	res EmbedResult
	at  time.Time
}

type embedChecker struct {
	mu    sync.Mutex
	cache map[string]embedEntry
	// policy is fetch.Public in production; tests allow their loopback
	// server here, never in production code.
	policy fetch.Policy
	// fetches counts network checks (tests read it for the cache).
	fetches int
}

func newEmbedChecker() *embedChecker {
	return &embedChecker{cache: map[string]embedEntry{}, policy: fetch.Public}
}

// SetEmbedPolicyForTest replaces the dial policy (tests only).
func (s *Service) SetEmbedPolicyForTest(p fetch.Policy) {
	s.embed.mu.Lock()
	s.embed.policy = p
	s.embed.cache = map[string]embedEntry{}
	s.embed.mu.Unlock()
}

// EmbedFetches is how many checks went to the network (tests).
func (s *Service) EmbedFetches() int {
	s.embed.mu.Lock()
	defer s.embed.mu.Unlock()
	return s.embed.fetches
}

// parseEmbedURL accepts http and https URLs with a host and no user info.
func parseEmbedURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u == nil || u.Host == "" || u.Hostname() == "" {
		return nil, errInvalid("url must be an http or https web address.")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	default:
		return nil, errInvalid("Only http and https pages can be shown in a window.")
	}
	if u.User != nil {
		return nil, errInvalid("Web addresses with a user name or password can't be shown in a window.")
	}
	return u, nil
}

// Check answers for rawURL, from the cache when the origin was checked
// within 10 minutes.
func (s *Service) EmbedCheck(ctx context.Context, rawURL string) (EmbedResult, error) {
	u, err := parseEmbedURL(rawURL)
	if err != nil {
		return EmbedResult{}, err
	}
	origin := strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
	now := s.Now()
	c := s.embed
	c.mu.Lock()
	if e, ok := c.cache[origin]; ok && now.Sub(e.at) < embedCacheTTL {
		c.mu.Unlock()
		return e.res, nil
	}
	policy := c.policy
	c.fetches++
	c.mu.Unlock()

	res := probeEmbed(ctx, u, policy)

	c.mu.Lock()
	if len(c.cache) >= embedCacheMax {
		for k, e := range c.cache {
			if now.Sub(e.at) >= embedCacheTTL {
				delete(c.cache, k)
			}
		}
		if len(c.cache) >= embedCacheMax {
			c.cache = map[string]embedEntry{}
		}
	}
	c.cache[origin] = embedEntry{res: res, at: now}
	c.mu.Unlock()
	return res, nil
}

type refusedAddr struct{ error }

func probeEmbed(ctx context.Context, u *url.URL, policy fetch.Policy) EmbedResult {
	check := func(raw *url.URL) error {
		switch strings.ToLower(raw.Scheme) {
		case "http", "https":
		default:
			return refusedAddr{errors.New("scheme")}
		}
		if ip := net.ParseIP(raw.Hostname()); ip != nil {
			if err := policy(ip); err != nil {
				return refusedAddr{err}
			}
		}
		return nil
	}
	if err := check(u); err != nil {
		return EmbedResult{Embeddable: EmbedUnknown, Reason: "private_address"}
	}
	dialer := &net.Dialer{
		Timeout: embedTimeout,
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return refusedAddr{err}
			}
			if err := policy(net.ParseIP(host)); err != nil {
				return refusedAddr{err}
			}
			return nil
		},
	}
	tr := &http.Transport{
		Proxy:                 nil,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   embedTimeout,
		ResponseHeaderTimeout: embedTimeout,
		DisableKeepAlives:     true,
	}
	client := platform.OutboundWrap("fetch", &http.Client{
		Transport: tr,
		Timeout:   embedTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > embedMaxRedirects {
				return fmt.Errorf("too many redirects")
			}
			return check(req.URL)
		},
	})
	ctx, cancel := context.WithTimeout(ctx, embedTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return EmbedResult{Embeddable: EmbedUnknown, Reason: "unreachable"}
	}
	req.Header.Set("User-Agent", fetch.UserAgent)
	req.Header.Set("Accept", "text/html,*/*;q=0.5")
	resp, err := client.Do(req)
	if err != nil {
		var ra refusedAddr
		if errors.As(err, &ra) {
			return EmbedResult{Embeddable: EmbedUnknown, Reason: "private_address"}
		}
		if strings.Contains(err.Error(), "too many redirects") {
			return EmbedResult{Embeddable: EmbedUnknown, Reason: "too_many_redirects"}
		}
		return EmbedResult{Embeddable: EmbedUnknown, Reason: "unreachable"}
	}
	_, _ = io.CopyN(io.Discard, resp.Body, 1)
	_ = resp.Body.Close()
	return judgeFrameHeaders(resp.Header)
}

// judgeFrameHeaders reads X-Frame-Options and CSP frame-ancestors. Our app
// is never the page's own origin, so SAMEORIGIN, 'self', 'none' and any
// source list that isn't a bare * all refuse framing. CSP wins over XFO, as
// browsers apply it.
func judgeFrameHeaders(h http.Header) EmbedResult {
	for _, csp := range h.Values("Content-Security-Policy") {
		for _, dir := range strings.Split(csp, ";") {
			f := strings.Fields(strings.TrimSpace(dir))
			if len(f) == 0 || !strings.EqualFold(f[0], "frame-ancestors") {
				continue
			}
			srcs := f[1:]
			if len(srcs) == 1 && srcs[0] == "*" {
				return EmbedResult{Embeddable: EmbedYes}
			}
			return EmbedResult{Embeddable: EmbedNo, Reason: "frame_ancestors"}
		}
	}
	if xfo := strings.TrimSpace(h.Get("X-Frame-Options")); xfo != "" {
		switch strings.ToUpper(strings.Fields(xfo)[0]) {
		case "DENY", "SAMEORIGIN", "ALLOW-FROM":
			return EmbedResult{Embeddable: EmbedNo, Reason: "x_frame_options"}
		}
	}
	return EmbedResult{Embeddable: EmbedYes}
}
