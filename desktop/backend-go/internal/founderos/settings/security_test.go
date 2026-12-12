package settings_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/middleware"
	"golang.org/x/crypto/bcrypt"
)

// secondSession signs u in again (another device) and returns that login.
func (e *env) secondSession(u fostest.User, ua string) (fostest.User, string) {
	e.t.Helper()
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	tok := hex.EncodeToString(b)
	id := "s_" + tok[:16]
	e.exec(`INSERT INTO session (id, "userId", token, "expiresAt", "userAgent", "ipAddress") VALUES ($1, $2, $3, $4, $5, '203.0.113.9')`,
		id, u.ID, middleware.HashToken(tok), time.Now().Add(48*time.Hour), ua)
	other := u
	other.Token = tok
	return other, id
}

func (e *env) setPassword(u fostest.User, pw string) {
	e.t.Helper()
	h, _ := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.MinCost)
	e.exec(`INSERT INTO account (id, "userId", "accountId", "providerId", password) VALUES ($1, $2, $2, 'credential', $3)`, "acc_"+u.ID, u.ID, string(h))
}

func TestSessionListNoToken(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("sess")
	phone, _ := e.secondSession(a.member, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Safari/604.1")
	r := e.do("GET", base+"/security/sessions", &a.member, a.ws, nil)
	want(t, r, 200)
	if bytes.Contains(r.body, []byte(a.member.Token)) || bytes.Contains(r.body, []byte(phone.Token)) || bytes.Contains(r.body, []byte(`"token"`)) {
		t.Fatalf("session list leaks a token: %s", r.body)
	}
	var list struct {
		Items []struct {
			ID      string  `json:"id"`
			Current bool    `json:"current"`
			Device  string  `json:"device"`
			Browser string  `json:"browser"`
			IP      *string `json:"ip"`
		} `json:"items"`
	}
	r.json(t, &list)
	if len(list.Items) != 2 {
		t.Fatalf("sessions: %s", r.body)
	}
	cur := 0
	for _, s := range list.Items {
		if s.Current {
			cur++
		}
		if !s.Current && (s.Device != "iPhone" || s.Browser != "Safari" || s.IP == nil || *s.IP != "203.0.113.9") {
			t.Fatalf("phone session: %+v", s)
		}
	}
	if cur != 1 {
		t.Fatalf("%d current sessions", cur)
	}
	// Only the caller's own sessions.
	r = e.do("GET", base+"/security/sessions", &a.owner, a.ws, nil)
	r.json(t, &list)
	if len(list.Items) != 1 {
		t.Fatalf("owner sees %d sessions", len(list.Items))
	}
}

func TestRevokeOtherUsersSession404(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("sess-other")
	_, ownerPhone := e.secondSession(a.owner, "curl/8")
	// The admin can't revoke the owner's session: it isn't theirs.
	want(t, e.do("DELETE", base+"/security/sessions/"+ownerPhone, &a.admin, a.ws, nil), 404)
	if e.count(`SELECT count(*) FROM session WHERE id = $1`, ownerPhone) != 1 {
		t.Fatal("another user's session was deleted")
	}
	// The current session is a 409; another of your own goes, and its cookie stops working.
	var cur string
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM session WHERE token = $1`, middleware.HashToken(a.member.Token)).Scan(&cur); err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.do("DELETE", base+"/security/sessions/"+cur, &a.member, a.ws, nil), 409, "current_session")
	laptop, laptopID := e.secondSession(a.member, "Mozilla/5.0 (Macintosh) Chrome/140")
	want(t, e.do("GET", base+"/profile", &laptop, a.ws, nil), 200)
	want(t, e.do("DELETE", base+"/security/sessions/"+laptopID, &a.member, a.ws, nil), 204)
	want(t, e.do("GET", base+"/profile", &laptop, a.ws, nil), 401)
	// Revoke others keeps this one.
	e.secondSession(a.member, "x")
	e.secondSession(a.member, "y")
	r := e.do("POST", base+"/security/sessions/revoke-others", &a.member, a.ws, nil)
	want(t, r, 200)
	var out struct{ Revoked int }
	r.json(t, &out)
	if out.Revoked != 2 {
		t.Fatalf("revoked %d", out.Revoked)
	}
	want(t, e.do("GET", base+"/profile", &a.member, a.ws, nil), 200)
	// Sign out everywhere: every session goes, the cookie is cleared.
	r = e.do("POST", base+"/security/sign-out-everywhere", &a.member, a.ws, nil)
	want(t, r, 204)
	if c := r.hdr.Get("Set-Cookie"); !bytes.Contains([]byte(c), []byte("better-auth.session_token=;")) {
		t.Fatalf("cookie not cleared: %q", c)
	}
	if e.count(`SELECT count(*) FROM session WHERE "userId" = $1`, a.member.ID) != 0 {
		t.Fatal("sessions left after sign out everywhere")
	}
	want(t, e.do("GET", base+"/profile", &a.member, a.ws, nil), 401)
}

func TestPasswordChangeRevokesOthers(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("pw")
	e.setPassword(a.member, "old password here")
	other, _ := e.secondSession(a.member, "elsewhere")
	wantErr(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "old password here", "new_password": "short"}), 400, "invalid_password")
	wantErr(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "wrong", "new_password": "a much longer one"}), 401, "wrong_password")
	want(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "old password here", "new_password": "a much longer one"}), 204)
	var hash string
	if err := e.pool.QueryRow(context.Background(), `SELECT password FROM account WHERE "userId" = $1`, a.member.ID).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if cost, _ := bcrypt.Cost([]byte(hash)); cost != 12 || bcrypt.CompareHashAndPassword([]byte(hash), []byte("a much longer one")) != nil {
		t.Fatalf("new hash cost %d", cost)
	}
	want(t, e.do("GET", base+"/profile", &other, a.ws, nil), 401)
	want(t, e.do("GET", base+"/profile", &a.member, a.ws, nil), 200)
}

func TestPasswordRateLimit(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("pw-rate")
	e.setPassword(a.member, "old password here")
	for i := 0; i < 5; i++ {
		wantErr(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "nope", "new_password": "a much longer one"}), 401, "wrong_password")
	}
	wantErr(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "old password here", "new_password": "a much longer one"}), 429, "rate_limited")
	// Per user: someone else isn't limited.
	e.setPassword(a.admin, "old password here")
	want(t, e.do("POST", base+"/security/password", &a.admin, a.ws, map[string]string{"current_password": "old password here", "new_password": "a much longer one"}), 204)
}

func TestGoogleOnlyPassword409(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("pw-google")
	e.exec(`INSERT INTO account (id, "userId", "accountId", "providerId") VALUES ($1, $2, 'g-123', 'google')`, "acc_g_"+a.member.ID, a.member.ID)
	r := e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "", "new_password": "a much longer one"})
	wantErr(t, r, 409, "google_only")
	if r.message(t) != "This account signs in with Google. Use Forgot password to set one." {
		t.Fatalf("message %q", r.message(t))
	}
}
