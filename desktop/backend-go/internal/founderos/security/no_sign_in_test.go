package security_test

// No sign-in on a local install (FOS_SIGN_IN unset): only a request from this
// machine, to a loopback name, from an allowed origin, skips sign-in; two-step
// and fresh sign-in don't apply to it. FOS_SIGN_IN=1 turns it all off.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func localRequest(method, target string) *http.Request {
	r := httptest.NewRequest(method, target, nil)
	r.RemoteAddr = "127.0.0.1:50123"
	r.Host = "127.0.0.1:8801"
	return r
}

func TestLocalNoSignInGuard(t *testing.T) {
	t.Setenv("FOS_SIGN_IN", "")
	t.Setenv("ALLOWED_ORIGINS", "http://127.0.0.1:5300, app://localhost")
	for _, c := range []struct {
		name string
		edit func(*http.Request)
		want bool
	}{
		{"loopback, no Origin", func(*http.Request) {}, true},
		{"IPv6 loopback", func(r *http.Request) { r.RemoteAddr = "[::1]:5000"; r.Host = "[::1]:8801" }, true},
		{"localhost", func(r *http.Request) { r.Host = "localhost:8801" }, true},
		{"a Host without a port", func(r *http.Request) { r.Host = "127.0.0.1" }, true},
		{"the web app's origin", func(r *http.Request) { r.Header.Set("Origin", "http://127.0.0.1:5300") }, true},
		{"the server's own origin (the packaged app)", func(r *http.Request) { r.Header.Set("Origin", "http://127.0.0.1:8801") }, true},
		{"another machine", func(r *http.Request) { r.RemoteAddr = "192.168.1.20:5000" }, false},
		{"a foreign Host (DNS rebinding)", func(r *http.Request) { r.Host = "evil.example:8801" }, false},
		{"a Host that only starts like loopback", func(r *http.Request) { r.Host = "127.0.0.1.evil.example" }, false},
		{"a disallowed Origin", func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }, false},
		{"an opaque Origin", func(r *http.Request) { r.Header.Set("Origin", "null") }, false},
		{"a proxy on this machine forwarding another one", func(r *http.Request) { r.Header.Set("X-Forwarded-For", "203.0.113.9") }, false},
		{"a Forwarded header", func(r *http.Request) { r.Header.Set("Forwarded", "for=203.0.113.9") }, false},
	} {
		r := localRequest(http.MethodPost, "/api/v1/auth/local")
		c.edit(r)
		if got := security.LocalNoSignIn(r); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
	t.Setenv("FOS_SIGN_IN", "1")
	if security.LocalNoSignIn(localRequest(http.MethodPost, "/api/v1/auth/local")) {
		t.Error("FOS_SIGN_IN=1 still skips sign-in")
	}
}

func TestNoSignInSkipsTwoStepFromThisMachine(t *testing.T) {
	e := newAcctEnv(t, security.SignupOpen)
	t.Setenv("FOS_SIGN_IN", "")
	owner := e.signUp("Owner") // an owner without a factor
	local := func(method, path string, ws uuid.UUID) res {
		t.Helper()
		r := localRequest(method, path)
		r.AddCookie(&http.Cookie{Name: owner.cookie.Name, Value: owner.cookie.Value})
		if ws != uuid.Nil {
			r.Header.Set(platform.WorkspaceHeader, ws.String())
		}
		w := httptest.NewRecorder()
		e.r.ServeHTTP(w, r)
		return res{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
	}
	members := "/api/v1/fos/settings/members"

	if r := local(http.MethodGet, members, owner.ws); r.code != http.StatusOK {
		t.Fatalf("owner without a factor, from this machine: %d %s", r.code, r.body)
	}
	if st := local(http.MethodGet, "/api/v1/fos/account/mfa", uuid.Nil); st.code != http.StatusOK || st.json(t)["required"] != false {
		t.Fatalf("status from this machine: %d %s", st.code, st.body)
	}
	// A session past the fresh sign-in window: a sensitive route doesn't ask
	// for a re-auth (there is no password to ask for).
	if _, err := e.owner.Exec(t.Context(), `UPDATE session SET "createdAt" = now() - interval '1 hour' WHERE "userId" = $1`, owner.id); err != nil {
		t.Fatal(err)
	}
	if r := local(http.MethodPost, "/api/v1/fos/settings/danger/transfer-ownership", owner.ws); r.code == http.StatusUnauthorized {
		t.Fatalf("a sensitive route from this machine asked for a re-auth: %s", r.body)
	}

	// From another machine, and with FOS_SIGN_IN=1, two-step sign-in applies.
	if r := e.do(http.MethodGet, members, owner.cookie, owner.ws, nil); r.code != http.StatusForbidden || r.errCode(t) != "mfa_required" {
		t.Fatalf("from another machine: %d %s", r.code, r.body)
	}
	t.Setenv("FOS_SIGN_IN", "1")
	if r := local(http.MethodGet, members, owner.ws); r.code != http.StatusForbidden || r.errCode(t) != "mfa_required" {
		t.Fatalf("FOS_SIGN_IN=1 from this machine: %d %s", r.code, r.body)
	}
}
