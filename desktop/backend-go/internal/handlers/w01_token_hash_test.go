package handlers

// FounderOS W01-SEC-06c (F-15): session and reset tokens are stored as
// sha256 hashes. W01-SEC-06d (F-16): reset mail needs APP_URL.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

var hashedToken = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

type mailbox struct {
	mu    sync.Mutex
	links []string
}

func (m *mailbox) capture(t *testing.T) {
	prev := sendResetMail
	sendResetMail = func(_ context.Context, _, _, link, _, _ string) error {
		m.mu.Lock()
		m.links = append(m.links, link)
		m.mu.Unlock()
		return nil
	}
	t.Cleanup(func() { sendResetMail = prev })
}

func (m *mailbox) last(t *testing.T) string {
	t.Helper()
	for i := 0; i < 50; i++ {
		m.mu.Lock()
		n := len(m.links)
		var l string
		if n > 0 {
			l = m.links[n-1]
		}
		m.mu.Unlock()
		if l != "" {
			return l
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("no reset mail was sent")
	return ""
}

func authRouter(t *testing.T) (*gin.Engine, *EmailAuthHandler) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	security.InstallGate(security.Gate{DB: app, Mode: security.SignupOpen})
	t.Cleanup(func() { security.InstallGate(security.Gate{}) })
	SetAuthLimiter(middleware.NewAuthLimiter(nil, middleware.DefaultAuthLimitPolicy))
	t.Cleanup(func() { SetAuthLimiter(nil) })
	email := NewEmailAuthHandler(up, &config.Config{}, nil, nil, nil)
	reset := NewPasswordResetHandler(up)
	g := NewGoogleAuthHandler(up, &config.Config{}, nil)
	r := gin.New()
	r.POST("/api/v1/auth/sign-up/email", email.SignUp)
	r.POST("/api/v1/auth/sign-in/email", email.SignIn)
	r.GET("/api/v1/auth/session", g.GetCurrentSession)
	r.POST("/api/v1/auth/sign-out", g.Logout)
	r.POST("/api/v1/auth/forget-password", reset.ForgetPassword)
	r.POST("/api/v1/auth/reset-password", reset.ResetPassword)
	return r, email
}

func post(r *gin.Engine, path string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	if cookie != nil {
		req.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func sessionCookieOf(w *httptest.ResponseRecorder) *http.Cookie {
	for _, c := range (&http.Response{Header: w.Header()}).Cookies() {
		if c.Name == middleware.SessionCookieName && c.Value != "" && c.MaxAge >= 0 {
			return c
		}
	}
	return nil
}

func TestSessionTokenStoredHashed(t *testing.T) {
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("SECRET_KEY", "w01-token-hash-secret-0123456789abcdef")
	t.Setenv("APP_URL", "http://127.0.0.1:5370")
	r, _ := authRouter(t)
	owner := fostest.DB(t)
	ctx := context.Background()
	var mb mailbox
	mb.capture(t)

	email := "hash-" + time.Now().Format("150405.000000") + "@w01.test"
	pw := "Correct-Horse-9-battery"
	if w := post(r, "/api/v1/auth/sign-up/email", map[string]string{"email": email, "password": pw, "name": "Hash"}, nil); w.Code != http.StatusCreated {
		t.Fatalf("sign up: %d %s", w.Code, w.Body)
	}
	w := post(r, "/api/v1/auth/sign-in/email", map[string]string{"email": email, "password": pw}, nil)
	c := sessionCookieOf(w)
	if w.Code != http.StatusOK || c == nil {
		t.Fatalf("sign in: %d %s", w.Code, w.Body)
	}
	raw, err := url.QueryUnescape(c.Value)
	if err != nil {
		t.Fatal(err)
	}
	rawToken := raw[:strings.LastIndex(raw, ".")] // the cookie is <token>.<hmac>
	var uid string
	if err := owner.QueryRow(ctx, `SELECT id FROM "user" WHERE email = $1`, email).Scan(&uid); err != nil {
		t.Fatal(err)
	}
	rows, err := owner.Query(ctx, `SELECT token FROM session WHERE "userId" = $1`, uid)
	if err != nil {
		t.Fatal(err)
	}
	var stored []string
	for rows.Next() {
		var s string
		_ = rows.Scan(&s)
		stored = append(stored, s)
	}
	rows.Close()
	if len(stored) != 2 {
		t.Fatalf("%d sessions, want 2 (sign-up and sign-in)", len(stored))
	}
	found := false
	for _, s := range stored {
		if !hashedToken.MatchString(s) {
			t.Fatalf("session.token %q isn't sha256:<hex>", s)
		}
		if s == rawToken || strings.Contains(s, rawToken) || strings.Contains(raw, strings.TrimPrefix(s, "sha256:")) {
			t.Fatal("session.token holds the cookie's raw token")
		}
		found = found || s == middleware.HashToken(rawToken)
	}
	if !found {
		t.Fatal("no stored session is the hash of the cookie's token")
	}
	// The cookie still signs in: lookups hash what is presented.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
	req.AddCookie(c)
	sw := httptest.NewRecorder()
	r.ServeHTTP(sw, req)
	var sess struct {
		User *struct{ ID string } `json:"user"`
	}
	_ = json.Unmarshal(sw.Body.Bytes(), &sess)
	if sess.User == nil || sess.User.ID != uid {
		t.Fatalf("the hashed session doesn't sign in: %s", sw.Body)
	}
	// The stored hash itself is no credential.
	forged := &http.Cookie{Name: middleware.SessionCookieName, Value: url.QueryEscape(mustSign(t, stored[0]))}
	req = httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
	req.AddCookie(forged)
	fw := httptest.NewRecorder()
	r.ServeHTTP(fw, req)
	if strings.Contains(fw.Body.String(), uid) {
		t.Fatal("a cookie carrying the stored hash signed in")
	}
	// The middleware's lookup (every protected route) works on the raw cookie.
	mw := gin.New()
	mw.GET("/me", middleware.AuthMiddleware(fostest.UpstreamFor(t, owner)), func(c *gin.Context) { c.String(200, middleware.GetCurrentUser(c).ID) })
	req = httptest.NewRequest(http.MethodGet, "/me", nil)
	req.AddCookie(c)
	mr := httptest.NewRecorder()
	mw.ServeHTTP(mr, req)
	if mr.Code != 200 || mr.Body.String() != uid {
		t.Fatalf("AuthMiddleware on a hashed session: %d %s", mr.Code, mr.Body)
	}
	// Sign-out deletes the hashed row.
	if w := post(r, "/api/v1/auth/sign-out", map[string]string{}, c); w.Code != http.StatusOK {
		t.Fatalf("sign out: %d", w.Code)
	}
	var left int
	_ = owner.QueryRow(ctx, `SELECT count(*) FROM session WHERE token = $1`, middleware.HashToken(rawToken)).Scan(&left)
	if left != 0 {
		t.Fatal("sign-out left the hashed session")
	}

	// A reset token: the link carries the raw token, the table its hash.
	if w := post(r, "/api/v1/auth/forget-password", map[string]string{"email": email}, nil); w.Code != http.StatusOK {
		t.Fatalf("forget: %d %s", w.Code, w.Body)
	}
	link := mb.last(t)
	u, err := url.Parse(link)
	if err != nil || !strings.HasPrefix(link, "http://127.0.0.1:5370/reset-password?token=") {
		t.Fatalf("reset link %q", link)
	}
	tok := u.Query().Get("token")
	var value string
	if err := owner.QueryRow(ctx, `SELECT value FROM verification WHERE identifier = $1`, "password-reset:"+uid).Scan(&value); err != nil {
		t.Fatal(err)
	}
	if !hashedToken.MatchString(value) || value == tok || value != middleware.HashToken(tok) {
		t.Fatalf("verification.value %q for link token %q", value, tok)
	}
	// The stored hash doesn't reset; the link's token does, once.
	if w := post(r, "/api/v1/auth/reset-password", map[string]string{"token": value, "newPassword": "Another-Horse-9-battery"}, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("reset with the stored hash: %d", w.Code)
	}
	if w := post(r, "/api/v1/auth/reset-password", map[string]string{"token": tok, "newPassword": "Another-Horse-9-battery"}, nil); w.Code != http.StatusOK {
		t.Fatalf("reset: %d %s", w.Code, w.Body)
	}
	if w := post(r, "/api/v1/auth/reset-password", map[string]string{"token": tok, "newPassword": "Third-Horse-9-battery"}, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("reset link reused: %d", w.Code)
	}

	// Migration 224 converts rows written raw before it (here: by hand).
	legacy := "legacy-raw-token-" + time.Now().Format("150405.000")
	if _, err := owner.Exec(ctx, `INSERT INTO session (id, "userId", token, "expiresAt") VALUES ($1, $2, $3, now() + interval '1 day')`, "s_legacy_"+legacy[len(legacy)-6:], uid, legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `UPDATE session SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE token NOT LIKE 'sha256:%'`); err != nil {
		t.Fatal(err)
	}
	var conv string
	_ = owner.QueryRow(ctx, `SELECT token FROM session WHERE id = $1`, "s_legacy_"+legacy[len(legacy)-6:]).Scan(&conv)
	if conv != middleware.HashToken(legacy) {
		t.Fatalf("migration 224's conversion gives %q, the lookup hash is %q", conv, middleware.HashToken(legacy))
	}
}

func mustSign(t *testing.T, token string) string {
	t.Helper()
	v, err := middleware.SignSessionCookieValue(token)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestResetRefusesWithoutAppURL(t *testing.T) {
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("SECRET_KEY", "w01-app-url-secret-0123456789abcdef")
	r, _ := authRouter(t)
	var mb mailbox
	mb.capture(t)
	owner := fostest.DB(t)
	u := fostest.NewUser(t, owner, "appurl")

	before := func() int {
		var n int
		_ = owner.QueryRow(context.Background(), `SELECT count(*) FROM verification WHERE identifier = $1`, "password-reset:"+u.ID).Scan(&n)
		return n
	}
	for name, v := range map[string]string{
		"unset":            "",
		"relative":         "/app",
		"no host":          "https://",
		"a query":          "https://app.example.test/?next=evil",
		"another scheme":   "javascript://app.example.test",
		"with credentials": "https://user:pw@app.example.test",
	} {
		t.Setenv("APP_URL", v)
		n := before()
		// An existing account and a made-up one get the same 503, before any
		// lookup, so the refusal says nothing about which emails exist.
		for _, email := range []string{u.Email, "nobody@w01.test"} {
			w := post(r, "/api/v1/auth/forget-password", map[string]string{"email": email}, nil)
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"not_configured"`) {
				t.Fatalf("APP_URL %s, %s: %d %s", name, email, w.Code, w.Body)
			}
		}
		if before() != n {
			t.Fatalf("APP_URL %s: a reset token was stored", name)
		}
	}
	// Production also needs https.
	t.Setenv("ENVIRONMENT", "production")
	t.Setenv("APP_URL", "http://app.example.test")
	if w := post(r, "/api/v1/auth/forget-password", map[string]string{"email": u.Email}, nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("production with an http APP_URL: %d", w.Code)
	}
	t.Setenv("ENVIRONMENT", "development")
	mb.mu.Lock()
	sent := len(mb.links)
	mb.mu.Unlock()
	if sent != 0 {
		t.Fatalf("%d reset mails sent without a valid APP_URL", sent)
	}
	// With it, the link is APP_URL's, never upstream's app.businessos.dev.
	t.Setenv("APP_URL", "https://app.example.test/")
	if w := post(r, "/api/v1/auth/forget-password", map[string]string{"email": u.Email}, nil); w.Code != http.StatusOK {
		t.Fatalf("with APP_URL: %d %s", w.Code, w.Body)
	}
	if l := mb.last(t); !strings.HasPrefix(l, "https://app.example.test/reset-password?token=") || strings.Contains(l, "businessos") {
		t.Fatalf("reset link %q", l)
	}
	// And a production server refuses to boot without it (W15-18's check).
	env := map[string]string{"ENVIRONMENT": "production", "BASE_URL": "https://app.example.test", "APP_URL": ""}
	if err := hosting.CheckProduction(func(k string) string { return env[k] }, platform.RepoRoot()).Err(); err == nil || !strings.Contains(err.Error(), "APP_URL") {
		t.Fatalf("production boot without APP_URL: %v", err)
	}
}
