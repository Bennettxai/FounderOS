package security_test

// FounderOS 2.1 W01-SEC-05g (server half): POST /api/v1/fos/auth/desktop/exchange.

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/desktopauth"
)

func b64(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// pkce is what the desktop app keeps in memory for one sign-in.
type pkce struct{ state, verifier, challenge string }

func newPKCE() pkce {
	v := b64(32)
	return pkce{state: b64(32), verifier: v, challenge: security.S256(v)}
}

type exchangeEnv struct {
	engine *gin.Engine
	mu     sync.Mutex
	issued []string // users the session issuer made a session for
}

func newExchangeEnv(t *testing.T, limit gin.HandlerFunc) *exchangeEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	app := fostest.App(t)
	security.InstallGate(security.Gate{DB: app, Mode: security.SignupInvite})
	t.Cleanup(func() { security.InstallGate(security.Gate{}) })
	x := &exchangeEnv{}
	security.InstallSessionIssuer(func(c *gin.Context, uid string) error {
		x.mu.Lock()
		x.issued = append(x.issued, uid)
		x.mu.Unlock()
		http.SetCookie(c.Writer, &http.Cookie{Name: "better-auth.session_token", Value: "s-" + uid, Path: "/", HttpOnly: true})
		return nil
	})
	t.Cleanup(func() { security.InstallSessionIssuer(nil) })
	prev := desktopauth.RateLimit
	desktopauth.RateLimit = func() gin.HandlerFunc {
		if limit != nil {
			return limit
		}
		return func(c *gin.Context) { c.Next() }
	}
	t.Cleanup(func() { desktopauth.RateLimit = prev })

	d := platform.NewDeps(platform.ConfigFrom(func(string) string { return "" }), app, nil, nil)
	x.engine = gin.New()
	api := x.engine.Group("/api/v1")
	signed := api.Group("/fos")
	account := api.Group("/fos")
	d.Routes.MountPublic(signed, account)
	desktopauth.Register(d)
	return x
}

func (x *exchangeEnv) post(body any, hdr map[string]string) *httptest.ResponseRecorder {
	var raw []byte
	switch b := body.(type) {
	case string:
		raw = []byte(b)
	default:
		raw, _ = json.Marshal(b)
	}
	req := httptest.NewRequest(http.MethodPost, desktopauth.Path, strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		if v == "" {
			req.Header.Del(k)
		} else {
			req.Header.Set(k, v)
		}
	}
	w := httptest.NewRecorder()
	x.engine.ServeHTTP(w, req)
	return w
}

func exch(code, verifier string) map[string]string {
	return map[string]string{"code": code, "code_verifier": verifier}
}

func TestDesktopAuthExchange(t *testing.T) {
	owner := fostest.DB(t)
	x := newExchangeEnv(t, nil)
	ctx := context.Background()
	u := fostest.NewUser(t, owner, "desktop")

	// The flow: a code bound to the app's challenge, traded with its verifier.
	p := newPKCE()
	code, err := security.IssueDesktopCode(ctx, u.ID, p.challenge, p.state)
	if err != nil {
		t.Fatal(err)
	}
	w := x.post(exch(code, p.verifier), nil)
	if w.Code != http.StatusNoContent || !strings.Contains(w.Header().Get("Set-Cookie"), "better-auth.session_token=s-"+u.ID) {
		t.Fatalf("valid exchange: %d %q", w.Code, w.Header().Get("Set-Cookie"))
	}
	if len(x.issued) != 1 || x.issued[0] != u.ID {
		t.Fatalf("sessions issued for %v", x.issued)
	}

	refused := func(name string, w *httptest.ResponseRecorder) {
		t.Helper()
		if w.Code != http.StatusNotFound {
			t.Errorf("%s: %d %s, want the one 404", name, w.Code, w.Body.String())
		}
		if c := w.Header().Get("Set-Cookie"); c != "" {
			t.Errorf("%s: set a cookie %q", name, c)
		}
	}
	// Replay: the same code and verifier again.
	refused("replay", x.post(exch(code, p.verifier), nil))

	// A wrong verifier is refused and burns the code: the right one then fails too.
	p2 := newPKCE()
	code2, err := security.IssueDesktopCode(ctx, u.ID, p2.challenge, p2.state)
	if err != nil {
		t.Fatal(err)
	}
	refused("wrong verifier", x.post(exch(code2, newPKCE().verifier), nil))
	refused("right verifier after a wrong one", x.post(exch(code2, p2.verifier), nil))
	// The challenge itself is not the verifier.
	p3 := newPKCE()
	code3, _ := security.IssueDesktopCode(ctx, u.ID, p3.challenge, p3.state)
	refused("the challenge sent as the verifier", x.post(exch(code3, p3.challenge), nil))

	// Expired: a code past its 60 seconds.
	p4 := newPKCE()
	code4, err := security.IssueDesktopCode(ctx, u.ID, p4.challenge, p4.state)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `UPDATE fos_auth_challenges SET created_at = now() - interval '2 minutes', expires_at = now() - interval '1 second'
		WHERE code_sha256 = sha256(convert_to($1, 'UTF8'))`, code4); err != nil {
		t.Fatal(err)
	}
	refused("expired", x.post(exch(code4, p4.verifier), nil))

	// Unknown and malformed codes, and bodies that aren't the app's.
	refused("unknown code", x.post(exch(b64(32), newPKCE().verifier), nil))
	refused("malformed code", x.post(exch("short", p.verifier), nil))
	refused("no body", x.post("", nil))
	refused("not JSON", x.post("code=x&code_verifier=y", nil))
	p5 := newPKCE()
	code5, _ := security.IssueDesktopCode(ctx, u.ID, p5.challenge, p5.state)
	refused("a form post (not JSON)", x.post(exch(code5, p5.verifier), map[string]string{"Content-Type": "application/x-www-form-urlencoded"}))
	refused("a foreign browser origin", x.post(exch(code5, p5.verifier), map[string]string{"Origin": "https://evil.example"}))
	// No token path: a session token in the body is not a credential.
	refused("a token instead of a code", x.post(map[string]string{"token": "s-" + u.ID}, nil))

	// Stored hashed: the database never holds a usable code.
	var plain int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM fos_auth_challenges WHERE encode(code_sha256, 'escape') = $1 OR pkce_challenge = $2`, code, p.verifier).Scan(&plain); err != nil || plain != 0 {
		t.Fatalf("a code or verifier stored in plain: %d (%v)", plain, err)
	}
	var stateHashed bool
	if err := owner.QueryRow(ctx, `SELECT state_sha256 = sha256(convert_to($1, 'UTF8')) FROM fos_auth_challenges WHERE code_sha256 = sha256(convert_to($2, 'UTF8'))`, p.state, code).Scan(&stateHashed); err != nil || !stateHashed {
		t.Fatalf("the code isn't bound to the app's state: %v %v", stateHashed, err)
	}
	if len(x.issued) != 1 {
		t.Fatalf("a refused exchange made a session: %v", x.issued)
	}

	// Issue refuses a start without a valid state and S256 challenge.
	for name, c := range map[string][2]string{"no state": {"", p.challenge}, "padded challenge": {p.state, p.challenge[:42] + "="}, "short challenge": {p.state, "abc"}} {
		if _, err := security.IssueDesktopCode(ctx, u.ID, c[1], c[0]); err == nil {
			t.Errorf("issued a code with %s", name)
		}
	}
	if security.ValidDesktopStart(p.state, p.challenge, "plain") {
		t.Error("code_challenge_method plain accepted")
	}

	// fos_app can't read or write the codes directly.
	var n int
	if err := fostest.App(t).QueryRow(ctx, `SELECT count(*) FROM fos_auth_challenges`).Scan(&n); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("fos_app read fos_auth_challenges: %v", err)
	}

	// No session issuer installed (upstream auth not mounted): 503, nothing burned.
	security.InstallSessionIssuer(nil)
	p6 := newPKCE()
	code6, _ := security.IssueDesktopCode(ctx, u.ID, p6.challenge, p6.state)
	if w := x.post(exch(code6, p6.verifier), nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("no issuer: %d", w.Code)
	}
}

func TestDesktopAuthExchangeRateLimited(t *testing.T) {
	x := newExchangeEnv(t, desktopauth.RateLimit())
	// The real limiter: a burst of 5, then 429 (no handler work).
	codes := map[int]int{}
	for i := 0; i < 8; i++ {
		req := httptest.NewRequest(http.MethodPost, desktopauth.Path, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "198.51.100.7:5555"
		w := httptest.NewRecorder()
		x.engine.ServeHTTP(w, req)
		codes[w.Code]++
	}
	if codes[http.StatusTooManyRequests] < 3 || codes[http.StatusNotFound] > 5 {
		t.Fatalf("rate limit: %v (want 5 through, the rest 429)", codes)
	}
}
