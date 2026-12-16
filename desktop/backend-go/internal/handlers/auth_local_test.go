package handlers

// No sign-in on a local install: POST /api/v1/auth/local signs this machine's
// browser in as the install's owner, made on first use the way sign-up makes
// an account. FOS_SIGN_IN=1 keeps accounts as they were.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestLocalSession(t *testing.T) {
	gin.SetMode(gin.TestMode)
	owner := fostest.FreshInstall(t, "no_sign_in")
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	security.InstallGate(security.Gate{DB: app, Mode: security.SignupInvite})
	t.Cleanup(func() { security.InstallGate(security.Gate{}); SetAuthLimiter(nil) })
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("SECRET_KEY", "no-sign-in-secret-0123456789abcdef0123")
	t.Setenv("ALLOWED_ORIGINS", "http://127.0.0.1:5300")
	t.Setenv("FOS_SIGN_IN", "")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, nil, nil, nil).registerAuthRoutes(r.Group("/api/v1"), func(c *gin.Context) { c.Next() })

	n := 0
	// call is a request from this machine's web app unless edit changes it.
	call := func(method, path string, body any, cookie *http.Cookie, edit func(*http.Request)) (*httptest.ResponseRecorder, map[string]any) {
		t.Helper()
		var rd *strings.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = strings.NewReader(string(b))
		} else {
			rd = strings.NewReader("")
		}
		req := httptest.NewRequest(method, path, rd)
		req.Header.Set("Content-Type", "application/json")
		n++
		req.RemoteAddr = fmt.Sprintf("127.0.0.%d:5000", n) // 127/8 is all loopback; past the per-IP strict limiter
		req.Host = "127.0.0.1:8801"
		req.Header.Set("Origin", "http://127.0.0.1:5300")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		if edit != nil {
			edit(req)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w, out
	}
	ctx := context.Background()
	count := func(q string, args ...any) int {
		t.Helper()
		var c int
		if err := owner.QueryRow(ctx, q, args...).Scan(&c); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return c
	}
	remote := func(req *http.Request) { req.RemoteAddr = "192.0.2.7:5000" }

	if _, out := call(http.MethodGet, "/api/v1/auth/config", nil, nil, nil); out["sign_in"] != false {
		t.Errorf("config from this machine: %v", out)
	}
	if _, out := call(http.MethodGet, "/api/v1/auth/config", nil, nil, remote); out["sign_in"] != true {
		t.Errorf("config from another machine: %v", out)
	}

	// An empty install: the first visit makes the owner, signs it in.
	w, out := call(http.MethodPost, "/api/v1/auth/local", nil, nil, nil)
	cookie := sessionCookieOf(w)
	if w.Code != http.StatusOK || cookie == nil {
		t.Fatalf("first local session: %d %v", w.Code, out)
	}
	var uid, name string
	var operator bool
	if err := owner.QueryRow(ctx, `SELECT id, name, fos_is_operator(id) FROM "user" WHERE email = 'owner@localhost'`).Scan(&uid, &name, &operator); err != nil {
		t.Fatalf("no local owner: %v", err)
	}
	if name != "Owner" || !operator {
		t.Errorf("owner %q, operator %v", name, operator)
	}
	if count(`SELECT count(*) FROM workspace_members WHERE user_id = $1 AND role = 'owner'`, uid) != 1 {
		t.Error("the owner has no default workspace")
	}
	if count(`SELECT count(*) FROM account WHERE "userId" = $1 AND password IS NOT NULL`, uid) != 0 {
		t.Error("the local owner has a password")
	}
	if _, s := call(http.MethodGet, "/api/v1/auth/session", nil, cookie, nil); fmt.Sprint(s["user"].(map[string]any)["id"]) != uid {
		t.Fatalf("the session isn't the owner's: %v", s)
	}

	// The next visit signs the same owner in.
	if w, _ := call(http.MethodPost, "/api/v1/auth/local", nil, nil, nil); w.Code != http.StatusOK || sessionCookieOf(w) == nil {
		t.Fatalf("second local session: %d", w.Code)
	}
	if count(`SELECT count(*) FROM "user"`) != 1 || count(`SELECT count(*) FROM session WHERE "userId" = $1`, uid) != 2 {
		t.Error("the second visit made another account, or no session")
	}

	// Not from this machine, not to a loopback name, not from an allowed origin: no session.
	for name, edit := range map[string]func(*http.Request){
		"another machine": remote,
		"a foreign Host":  func(req *http.Request) { req.Host = "evil.example" },
		"a disallowed Origin": func(req *http.Request) {
			req.Header.Set("Origin", "https://evil.example")
		},
	} {
		if w, out := call(http.MethodPost, "/api/v1/auth/local", nil, nil, edit); w.Code != http.StatusForbidden || out["code"] != "sign_in_required" || sessionCookieOf(w) != nil {
			t.Errorf("%s: %d %v", name, w.Code, out)
		}
	}

	// FOS_SIGN_IN=1: accounts as before, and no local session.
	t.Setenv("FOS_SIGN_IN", "1")
	if w, out := call(http.MethodPost, "/api/v1/auth/local", nil, nil, nil); w.Code != http.StatusForbidden || sessionCookieOf(w) != nil {
		t.Errorf("FOS_SIGN_IN=1 local session: %d %v", w.Code, out)
	}
	if _, out := call(http.MethodGet, "/api/v1/auth/config", nil, nil, nil); out["sign_in"] != true {
		t.Errorf("FOS_SIGN_IN=1 config: %v", out)
	}
	security.InstallGate(security.Gate{DB: app, Mode: security.SignupOpen})
	account := map[string]string{"email": "acct-" + uuid.NewString()[:8] + "@test.invalid", "password": "Str0ng!Passw0rd", "name": "Acct"}
	if w, out := call(http.MethodPost, "/api/v1/auth/sign-up/email", account, nil, nil); w.Code != http.StatusCreated {
		t.Fatalf("FOS_SIGN_IN=1 sign-up: %d %v", w.Code, out)
	}
	if w, out := call(http.MethodPost, "/api/v1/auth/sign-in/email", account, nil, nil); w.Code != http.StatusOK {
		t.Errorf("FOS_SIGN_IN=1 sign-in: %d %v", w.Code, out)
	}
}
