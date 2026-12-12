package handlers

// FounderOS 2.1 W01-SEC-07a (master D8): the host shell and files only in
// local operator mode. W01-SEC-02b: upstream's sign-up runs the gate.

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// hostShellRouter registers the infra routes under the operator mode op.
func hostShellRouter(t *testing.T, op security.Operator) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	security.InstallOperator(op)
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	up := fostest.Upstream(t)
	// config.Load as bootstrap does; it also sets config.AppConfig, which
	// the integration providers in registerInfraRoutes read.
	t.Setenv("ENVIRONMENT", "development")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	r := gin.New()
	h.registerInfraRoutes(r.Group("/api/v1"), middleware.AuthMiddleware(up))
	return r
}

func TestHostShellOperatorModeOnly(t *testing.T) {
	if !HostFilesBuilt {
		t.Skip("the hosted build has no host shell or host files (W01-SEC-07d); internal/terminal's TestHostedBuildExcludesHostPTY and cmd/server's TestHostedProfileHasNoHostShell cover it")
	}
	owner := fostest.DB(t)
	ctx := context.Background()
	operator := fostest.NewUser(t, owner, "operator")
	other := fostest.NewUser(t, owner, "other-owner")
	fostest.NewWorkspace(t, owner, other, "another owner's workspace") // an owner, not the operator
	if _, err := owner.Exec(ctx, `DELETE FROM fos_install_operator`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `INSERT INTO fos_install_operator (user_id, claim_email) VALUES ($1, lower($2))`, operator.ID, operator.Email); err != nil {
		t.Fatal(err)
	}
	secret := strings.Repeat("k", 48)
	live := security.Operator{Secret: secret, LoopbackBind: true, DB: fostest.App(t)}

	r := hostShellRouter(t, live)
	call := func(u fostest.User, path, header string) int {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(u.Cookie())
		if header != "" {
			req.Header.Set(security.OperatorHeader, header)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	for _, path := range []string{"/api/v1/terminal/sessions", "/api/v1/filesystem/quick-access"} {
		if c := call(other, path, secret); c != http.StatusForbidden {
			t.Errorf("%s: another account (a workspace owner) with the secret: %d, want 403", path, c)
		}
		if c := call(operator, path, ""); c != http.StatusForbidden {
			t.Errorf("%s: the operator without the secret: %d, want 403", path, c)
		}
		if c := call(operator, path, secret[:47]+"x"); c != http.StatusForbidden {
			t.Errorf("%s: the operator with a wrong secret: %d, want 403", path, c)
		}
		if c := call(operator, path, secret); c != http.StatusOK {
			t.Errorf("%s: the operator with the secret on loopback: %d, want 200", path, c)
		}
	}

	// The operator, the secret and loopback upgrade the terminal WebSocket.
	srv := httptest.NewServer(r)
	defer srv.Close()
	dial := func(u fostest.User, withSecret bool) (*websocket.Conn, int) {
		hdr := http.Header{}
		hdr.Set("Origin", srv.URL) // same host
		hdr.Set("Cookie", u.Cookie().String())
		if withSecret {
			hdr.Set(security.OperatorHeader, secret)
		}
		c, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/terminal/ws?cols=80&rows=24", hdr)
		code := 0
		if resp != nil {
			code = resp.StatusCode
		}
		if err != nil {
			return nil, code
		}
		return c, code
	}
	if c, code := dial(other, true); c != nil || code != http.StatusForbidden {
		if c != nil {
			c.Close()
		}
		t.Errorf("another account upgraded the terminal (%d)", code)
	}
	c, code := dial(operator, true)
	if c == nil || code != http.StatusSwitchingProtocols {
		t.Fatalf("the operator's terminal didn't upgrade: %d", code)
	}
	_, msg, err := c.ReadMessage() // the "connected" status
	c.Close()
	if err != nil || !bytes.Contains(msg, []byte(`"connected"`)) {
		t.Fatalf("no connected status from the operator's terminal: %v %s", err, msg)
	}

	// Production, a non-loopback bind, or no secret: the routes don't exist.
	for name, op := range map[string]security.Operator{
		"production":        {Secret: secret, LoopbackBind: true, Production: true, DB: live.DB},
		"non-loopback bind": {Secret: secret, LoopbackBind: false, DB: live.DB},
		"no secret":         {LoopbackBind: true, DB: live.DB},
		"a short secret":    {Secret: "short", LoopbackBind: true, DB: live.DB},
	} {
		rr := hostShellRouter(t, op)
		for _, rt := range rr.Routes() {
			if strings.HasPrefix(rt.Path, "/api/v1/terminal") || strings.HasPrefix(rt.Path, "/api/v1/filesystem") {
				t.Errorf("%s: %s %s is registered", name, rt.Method, rt.Path)
			}
		}
	}
	security.InstallOperator(live)
	if !security.IsLoopbackHost("") || !security.IsLoopbackHost("127.0.0.1") || !security.IsLoopbackHost("::1") || security.IsLoopbackHost("0.0.0.0") || security.IsLoopbackHost("192.168.1.2") {
		t.Error("IsLoopbackHost is wrong")
	}
}

// TestSignUpGateOnUpstreamHandler: upstream's POST /auth/sign-up/email asks
// the gate before it creates anything, and refuses with one 403 body.
func TestSignUpGateOnUpstreamHandler(t *testing.T) {
	owner := fostest.FreshInstall(t, "handler_signup")
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	security.InstallGate(security.Gate{DB: app, Mode: security.SignupInvite})
	t.Cleanup(func() { security.InstallGate(security.Gate{}) })
	t.Setenv("SECRET_KEY", "w01-signup-handler-secret-0123456789")

	h := NewEmailAuthHandler(up, &config.Config{Environment: "development"}, nil, nil, nil)
	r := gin.New()
	r.POST("/api/v1/auth/sign-up/email", h.SignUp)
	signUp := func(email, invite string) (int, map[string]any) {
		body, _ := json.Marshal(map[string]string{"email": email, "password": "Str0ng!Passw0rd", "name": "N", "invite": invite})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sign-up/email", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	if code, out := signUp("first@test.invalid", ""); code >= 300 {
		t.Fatalf("first account: %d %v", code, out)
	}
	var n int
	if err := owner.QueryRow(context.Background(), `SELECT count(*) FROM "user"`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("users after the first sign-up: %d (%v)", n, err)
	}
	code, out := signUp("second@test.invalid", "")
	if code != http.StatusForbidden || out["code"] != "cannot_sign_up" || out["error"] != security.CannotSignUpMessage {
		t.Fatalf("second sign-up without an invite: %d %v", code, out)
	}
	if code2, out2 := signUp("third@test.invalid", "00000000-0000-0000-0000-000000000000.AAAA"); code2 != code || out2["error"] != out["error"] {
		t.Fatalf("a bad invite must get the same answer as none: %d %v", code2, out2)
	}
	if err := owner.QueryRow(context.Background(), `SELECT count(*) FROM "user"`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("a refused sign-up created an account: %d users", n)
	}
}
