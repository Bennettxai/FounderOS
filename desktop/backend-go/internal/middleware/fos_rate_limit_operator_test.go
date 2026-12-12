package middleware

// FounderOS 2.2 (T-41's Electron run found it): a cold page load from
// loopback spends the per-IP burst, and Electron main's operator check and
// machine registration then got 429, which main read as "not the operator".
// Those two routes skip the per-IP count only with a valid operator secret
// from loopback (security.RateLimitExempt); nothing else does.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

const testOperatorSecret = "fos-test-operator-secret-0123456789abcdef"

func operatorLimitedRouter(op security.Operator) *gin.Engine {
	gin.SetMode(gin.TestMode)
	cfg := DefaultRateLimiterConfig()
	cfg.RequestsPerSecond = 0.001 // no refill within the test
	cfg.BurstSize = 3
	rl := NewHTTPRateLimiter(cfg)
	rl.SetIPExempt(op.RateLimitExempt)
	r := gin.New()
	r.Use(RateLimitMiddleware(rl))
	r.NoRoute(func(c *gin.Context) { c.String(http.StatusOK, "ok") })
	return r
}

type limitReq struct {
	method, path, remote, secret, forwarded string
}

func send(r *gin.Engine, q limitReq) int {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(q.method, q.path, strings.NewReader(""))
	req.RemoteAddr = q.remote
	if q.secret != "" {
		req.Header.Set(security.OperatorHeader, q.secret)
	}
	if q.forwarded != "" {
		req.Header.Set("X-Forwarded-For", q.forwarded)
	}
	r.ServeHTTP(w, req)
	return w.Code
}

// spend uses up an address's burst the way a cold page load does.
func spend(t *testing.T, r *gin.Engine, remote string) {
	t.Helper()
	limited := false
	for i := 0; i < 10; i++ {
		if send(r, limitReq{method: http.MethodGet, path: "/api/v1/fos/canvas/spaces", remote: remote}) == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Fatalf("%s: the page's own requests never hit the per-IP limit", remote)
	}
}

func TestOperatorRoutesSkipPerIPLimitOnlyWithSecretOnLoopback(t *testing.T) {
	op := security.Operator{Secret: testOperatorSecret, LoopbackBind: true}
	r := operatorLimitedRouter(op)
	const lo = "127.0.0.1:50000"
	spend(t, r, lo)

	// Main's own calls, with the secret, from loopback: never 429, however many.
	for i := 0; i < 50; i++ {
		if code := send(r, limitReq{method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: lo, secret: testOperatorSecret}); code != http.StatusOK {
			t.Fatalf("operator check %d with the secret on loopback: %d", i, code)
		}
		if code := send(r, limitReq{method: http.MethodPost, path: "/api/v1/fos/compute/machines", remote: lo, secret: testOperatorSecret}); code != http.StatusOK {
			t.Fatalf("machine registration %d with the secret on loopback: %d", i, code)
		}
	}
	// IPv6 loopback too.
	spend(t, r, "[::1]:50000")
	if code := send(r, limitReq{method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: "[::1]:50000", secret: testOperatorSecret}); code != http.StatusOK {
		t.Fatalf("operator check on ::1: %d", code)
	}

	// Everything else stays counted, so it is still 429 once the burst is gone.
	counted := map[string]limitReq{
		"no secret":                {method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: lo},
		"wrong secret":             {method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: lo, secret: testOperatorSecret + "x"},
		"secret's prefix":          {method: http.MethodPost, path: "/api/v1/fos/compute/machines", remote: lo, secret: testOperatorSecret[:32]},
		"another route":            {method: http.MethodGet, path: "/api/v1/fos/terminals/projects", remote: lo, secret: testOperatorSecret},
		"a route under it":         {method: http.MethodGet, path: "/api/v1/fos/local/operator/x", remote: lo, secret: testOperatorSecret},
		"another method":           {method: http.MethodPost, path: "/api/v1/fos/local/operator", remote: lo, secret: testOperatorSecret},
		"machines listed, not add": {method: http.MethodGet, path: "/api/v1/fos/compute/machines", remote: lo, secret: testOperatorSecret},
		"trailing slash":           {method: http.MethodGet, path: "/api/v1/fos/local/operator/", remote: lo, secret: testOperatorSecret},
	}
	for name, q := range counted {
		if code := send(r, q); code != http.StatusTooManyRequests {
			t.Errorf("%s: %d, want 429 (counted)", name, code)
		}
	}

	// Not loopback: the secret alone exempts nothing, and a forwarded
	// header claiming loopback doesn't either (the socket's peer is checked).
	const lan = "192.168.1.20:50000"
	spend(t, r, lan)
	for name, q := range map[string]limitReq{
		"lan peer":               {method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: lan, secret: testOperatorSecret},
		"lan peer, xff loopback": {method: http.MethodPost, path: "/api/v1/fos/compute/machines", remote: lan, secret: testOperatorSecret, forwarded: "127.0.0.1"},
	} {
		if code := send(r, q); code != http.StatusTooManyRequests {
			t.Errorf("%s: %d, want 429", name, code)
		}
	}
	// A loopback peer forwarding for someone else (a proxy on this Mac,
	// such as Tailscale Serve; gin.New trusts every proxy) is that client's
	// request: its ClientIP isn't loopback, so it is counted.
	spend(t, r, "100.64.0.9:1")
	if code := send(r, limitReq{method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: lo, secret: testOperatorSecret, forwarded: "100.64.0.9"}); code != http.StatusTooManyRequests {
		t.Errorf("loopback peer forwarding for 100.64.0.9: %d, want 429", code)
	}
}

func TestOperatorRateLimitExemptNeedsOperatorMode(t *testing.T) {
	q := limitReq{method: http.MethodGet, path: "/api/v1/fos/local/operator", remote: "127.0.0.1:50000", secret: testOperatorSecret}
	for name, op := range map[string]security.Operator{
		"production":          {Secret: testOperatorSecret, LoopbackBind: true, Production: true},
		"not a loopback bind": {Secret: testOperatorSecret, LoopbackBind: false},
		"short secret":        {Secret: testOperatorSecret[:31], LoopbackBind: true},
		"no secret":           {LoopbackBind: true},
	} {
		r := operatorLimitedRouter(op)
		spend(t, r, q.remote)
		s := q
		if op.Secret != "" {
			s.secret = op.Secret
		}
		if code := send(r, s); code != http.StatusTooManyRequests {
			t.Errorf("%s: %d, want 429", name, code)
		}
	}
	// The zero Operator (before FounderOS boots) exempts nothing.
	zero := httptest.NewRequest(http.MethodGet, q.path, nil)
	zero.RemoteAddr = q.remote
	zero.Header.Set(security.OperatorHeader, testOperatorSecret)
	if security.RateLimitExempt(zero, "127.0.0.1") {
		t.Error("the package-level check exempted a request before an operator was installed")
	}
}
