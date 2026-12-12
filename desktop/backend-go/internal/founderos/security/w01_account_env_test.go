package security_test

// The harness for W01's account tests (SEC-06b, 06e, 06f, 16a): FounderOS's
// real routes plus upstream's real sign-up, sign-in, Google callback, reset
// and sign-out handlers, on the package database's fos_app and bos_app
// logins, with a clock the TOTP checks read.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/mfaroutes"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/middleware"
)

type clock struct {
	mu sync.Mutex
	at time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.at }

// step moves to the next TOTP time step (a code works once per step).
func (c *clock) step() {
	c.mu.Lock()
	c.at = c.at.Add(security.TOTPPeriod * time.Second)
	c.mu.Unlock()
}

type acctEnv struct {
	t                *testing.T
	owner, app, up   *pgxpool.Pool
	d                *platform.Deps
	r                *gin.Engine
	clk              *clock
	google           *httptest.Server
	googleEmail      string
	restoreGoogle    func()
	googleHandler    *handlers.GoogleAuthHandler
	resetHandlerPath string
}

var envMu sync.Mutex

func newAcctEnv(t *testing.T, mode security.SignupMode) *acctEnv {
	t.Helper()
	return newAcctEnvMode(t, fostest.DB(t), mode)
}

// newAcctEnvOn is the harness on owner's database (a fresh install), with
// invite-only sign-up.
func newAcctEnvOn(t *testing.T, owner *pgxpool.Pool) *acctEnv {
	t.Helper()
	return newAcctEnvMode(t, owner, security.SignupInvite)
}

func newAcctEnvMode(t *testing.T, owner *pgxpool.Pool, mode security.SignupMode) *acctEnv {
	t.Helper()
	envMu.Lock()
	t.Cleanup(envMu.Unlock)
	gin.SetMode(gin.TestMode)
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("SECRET_KEY", "w01-account-tests-secret-0123456789abcdef")
	t.Setenv("APP_URL", "http://127.0.0.1:5370")
	t.Setenv("REDIS_URL", "")
	app, up := fostest.AppFor(t, owner), fostest.UpstreamFor(t, owner)
	var key [32]byte
	_, _ = rand.Read(key[:])
	enc := base64.StdEncoding.EncodeToString(key[:])
	cfg := platform.ConfigFrom(func(k string) string {
		switch k {
		case "FOS_FAKES":
			return strings.Join(platform.KnownFakes, ",")
		case "TOKEN_ENCRYPTION_KEY":
			return enc
		}
		return ""
	})
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "w01-account-tests"
	d := founderos.Build(cfg, app, nil)
	d.Upstream = up
	clk := &clock{at: time.Now().UTC()}
	m := platform.MFAOf(d)
	m.Now = clk.now
	security.InstallMFA(m)
	security.InstallGate(security.Gate{DB: app, Mode: mode})
	// A lenient limiter, so a suite of deliberate refusals isn't throttled;
	// useLimiter swaps in the real policy where a test checks the limits.
	lenient := middleware.AuthLimitRule{Free: 10_000, Base: time.Second, Cap: time.Second, Window: time.Minute}
	e0 := middleware.NewAuthLimiter(nil, middleware.AuthLimitPolicy{Pair: lenient, IP: lenient, Account: lenient, Global: lenient})
	handlers.SetAuthLimiter(e0)
	mfaroutes.Limiter = func() *middleware.AuthLimiter { return e0 }

	e := &acctEnv{t: t, owner: owner, app: app, up: up, d: d, clk: clk}
	e.google = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			_, _ = w.Write([]byte(`{"access_token":"fake-access","token_type":"Bearer","expires_in":3600}`))
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "g-" + e.googleEmail, "email": e.googleEmail, "name": "Google User", "verified_email": true})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(e.google.Close)

	r := gin.New()
	api := r.Group("/api/v1")
	founderos.RegisterRoutes(api, middleware.AuthMiddleware(up), d)
	email := handlers.NewEmailAuthHandler(up, &config.Config{}, nil, nil, slog.Default())
	g := handlers.NewGoogleAuthHandler(up, &config.Config{GoogleClientID: "cid", GoogleClientSecret: "csecret",
		GoogleRedirectURI: "http://127.0.0.1/api/v1/auth/google/callback/login"}, nil)
	e.restoreGoogle = g.UseFakeGoogle(e.google.URL)
	e.googleHandler = g
	handlers.InstallFounderOSAuthHooks(g, up)
	reset := handlers.NewPasswordResetHandler(up)
	api.POST("/auth/sign-up/email", email.SignUp)
	api.POST("/auth/sign-in/email", email.SignIn)
	api.POST("/auth/sign-out", g.Logout)
	api.GET("/auth/session", g.GetCurrentSession)
	api.GET("/auth/google", g.InitiateGoogleLogin)
	api.GET("/auth/google/callback/login", g.HandleGoogleLoginCallback)
	api.POST("/auth/forget-password", reset.ForgetPassword)
	api.POST("/auth/reset-password", reset.ResetPassword)
	e.r = r
	t.Cleanup(func() {
		e.restoreGoogle()
		security.InstallGate(security.Gate{})
		security.InstallMFA(nil)
		security.InstallSessionIssuer(nil)
		mfaroutes.Limiter = nil
		handlers.SetAuthLimiter(nil)
	})
	return e
}

// useLimiter installs a limiter with the real policy for sign-in and codes.
func (e *acctEnv) useLimiter() *middleware.AuthLimiter {
	l := middleware.NewAuthLimiter(nil, middleware.DefaultAuthLimitPolicy)
	handlers.SetAuthLimiter(l)
	mfaroutes.Limiter = func() *middleware.AuthLimiter { return l }
	return l
}

type res struct {
	code int
	body []byte
	hdr  http.Header
}

func (r res) json(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(r.body, &m); err != nil {
		t.Fatalf("decode %d %s: %v", r.code, r.body, err)
	}
	return m
}

// errCode reads either error shape: FounderOS's {"error":{"code"}} or
// upstream's {"code"}.
func (r res) errCode(t *testing.T) string {
	t.Helper()
	m := r.json(t)
	if e, ok := m["error"].(map[string]any); ok {
		c, _ := e["code"].(string)
		return c
	}
	c, _ := m["code"].(string)
	return c
}

// sessionCookie is the session cookie the response set, or nil.
func (r res) sessionCookie() *http.Cookie {
	resp := http.Response{Header: r.hdr}
	for _, c := range resp.Cookies() {
		if c.Name == middleware.SessionCookieName && c.Value != "" && c.MaxAge >= 0 {
			return c
		}
	}
	return nil
}

func (e *acctEnv) do(method, path string, cookie *http.Cookie, ws uuid.UUID, body any, hdr ...string) res {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(&http.Cookie{Name: cookie.Name, Value: cookie.Value})
	}
	if ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, ws.String())
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	req.RemoteAddr = "192.0.2.44:5000"
	w := httptest.NewRecorder()
	e.r.ServeHTTP(w, req)
	return res{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

// account is a signed-up user with a password and their session cookie.
type account struct {
	id, email, password string
	cookie              *http.Cookie
	ws                  uuid.UUID // their default workspace (they own it)
}

func (e *acctEnv) signUp(name string) account {
	e.t.Helper()
	a := account{email: strings.ToLower(name) + "-" + uuid.NewString()[:8] + "@w01.test", password: "Correct-Horse-9-battery"}
	r := e.do(http.MethodPost, "/api/v1/auth/sign-up/email", nil, uuid.Nil, map[string]string{"email": a.email, "password": a.password, "name": name})
	if r.code != http.StatusCreated {
		e.t.Fatalf("sign up %s: %d %s", name, r.code, r.body)
	}
	a.id, _ = r.json(e.t)["user"].(map[string]any)["id"].(string)
	a.cookie = r.sessionCookie()
	if a.cookie == nil {
		e.t.Fatalf("sign up %s set no session cookie", name)
	}
	if err := e.owner.QueryRow(context.Background(), `SELECT id FROM workspaces WHERE owner_id = $1 ORDER BY created_at LIMIT 1`, a.id).Scan(&a.ws); err != nil {
		e.t.Fatalf("sign up %s: no workspace: %v", name, err)
	}
	return a
}

// signUpWith signs up email with invite; false when refused.
func (e *acctEnv) signUpWith(email, invite string) (res, bool) {
	e.t.Helper()
	r := e.do(http.MethodPost, "/api/v1/auth/sign-up/email", nil, uuid.Nil, map[string]string{"email": email, "password": "Correct-Horse-9-battery", "name": "Invited", "invite": invite})
	return r, r.code == http.StatusCreated
}

func (e *acctEnv) signIn(a account) res {
	e.t.Helper()
	return e.do(http.MethodPost, "/api/v1/auth/sign-in/email", nil, uuid.Nil, map[string]string{"email": a.email, "password": a.password})
}

// enrol turns on TOTP for a through the API and returns the secret and the
// ten recovery codes.
func (e *acctEnv) enrol(a account) ([]byte, []string) {
	e.t.Helper()
	r := e.do(http.MethodPost, "/api/v1/fos/account/mfa/totp", a.cookie, uuid.Nil, map[string]string{})
	if r.code != http.StatusOK {
		e.t.Fatalf("enrol: %d %s", r.code, r.body)
	}
	b := r.json(e.t)
	uri, _ := b["otpauth_uri"].(string)
	sec, _ := b["secret"].(string)
	if !strings.HasPrefix(uri, "otpauth://totp/FounderOS:") || !strings.Contains(uri, "secret="+sec) {
		e.t.Fatalf("enrol: otpauth uri %q", uri)
	}
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(sec)
	if err != nil || len(secret) != 20 {
		e.t.Fatalf("enrol: secret %q: %v", sec, err)
	}
	r = e.do(http.MethodPost, "/api/v1/fos/account/mfa/totp/confirm", a.cookie, uuid.Nil, map[string]string{"code": security.TOTP(secret, e.clk.now())})
	if r.code != http.StatusOK {
		e.t.Fatalf("confirm: %d %s", r.code, r.body)
	}
	var codes []string
	for _, c := range r.json(e.t)["recovery_codes"].([]any) {
		codes = append(codes, c.(string))
	}
	if len(codes) != security.RecoveryCodeCount {
		e.t.Fatalf("confirm: %d recovery codes", len(codes))
	}
	e.clk.step()
	return secret, codes
}

func (e *acctEnv) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.owner.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (e *acctEnv) sessions(uid string) int {
	return e.count(`SELECT count(*) FROM session WHERE "userId" = $1`, uid)
}

func (e *acctEnv) events(action security.Action) int {
	return e.count(`SELECT count(*) FROM fos_security_events WHERE action = $1`, string(action))
}
