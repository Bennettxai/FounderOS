package security_test

// W01-SEC-06b (master D26): TOTP and recovery codes, required for a
// workspace's owner and admins, and the sign-in challenge on every path that
// issues a session (email, Google, the desktop exchange).

import (
	"context"
	"crypto/sha1" //nolint:gosec // RFC 6238 test vectors
	"crypto/sha256"
	"crypto/sha512"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/desktopauth"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func TestTOTPVectors(t *testing.T) {
	// RFC 4226 Appendix D: HOTP for counters 0 to 9.
	hotp := []string{"755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"}
	key := []byte("12345678901234567890")
	for i, want := range hotp {
		if got := security.HOTP(sha1.New, key, uint64(i), 6); got != want {
			t.Errorf("HOTP(%d) = %s, want %s", i, got, want)
		}
	}
	// RFC 6238 Appendix B: TOTP, 8 digits, SHA-1, SHA-256 and SHA-512.
	seeds := map[string][]byte{
		"sha1":   []byte("12345678901234567890"),
		"sha256": []byte("12345678901234567890123456789012"),
		"sha512": []byte("1234567890123456789012345678901234567890123456789012345678901234"),
	}
	vectors := []struct {
		unix               int64
		sha1, s256, sha512 string
	}{
		{59, "94287082", "46119246", "90693936"},
		{1111111109, "07081804", "68084774", "25091201"},
		{1111111111, "14050471", "67062674", "99943326"},
		{1234567890, "89005924", "91819424", "93441116"},
		{2000000000, "69279037", "90698825", "38618901"},
		{20000000000, "65353130", "77737706", "47863826"},
	}
	for _, v := range vectors {
		step := uint64(v.unix / security.TOTPPeriod)
		if got := security.HOTP(sha1.New, seeds["sha1"], step, 8); got != v.sha1 {
			t.Errorf("TOTP-SHA1 at %d = %s, want %s", v.unix, got, v.sha1)
		}
		if got := security.HOTP(sha256.New, seeds["sha256"], step, 8); got != v.s256 {
			t.Errorf("TOTP-SHA256 at %d = %s, want %s", v.unix, got, v.s256)
		}
		if got := security.HOTP(sha512.New, seeds["sha512"], step, 8); got != v.sha512 {
			t.Errorf("TOTP-SHA512 at %d = %s, want %s", v.unix, got, v.sha512)
		}
		// What apps show: 6 digits, SHA-1 (the last six of the 8-digit value).
		if got := security.TOTP(seeds["sha1"], time.Unix(v.unix, 0)); got != v.sha1[2:] {
			t.Errorf("TOTP at %d = %s, want %s", v.unix, got, v.sha1[2:])
		}
	}
	// The otpauth URI an app reads.
	uri := security.OTPAuthURI(seeds["sha1"], "owner@example.com")
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "otpauth" || u.Host != "totp" || u.Query().Get("secret") != "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" ||
		u.Query().Get("issuer") != "FounderOS" || u.Query().Get("digits") != "6" || u.Query().Get("period") != "30" {
		t.Fatalf("otpauth uri %q", uri)
	}
}

// cookieHeader is a Cookie header with every cookie r set.
func cookieHeader(r res) string {
	resp := http.Response{Header: r.hdr}
	var parts []string
	for _, c := range resp.Cookies() {
		parts = append(parts, c.Name+"="+c.Value)
	}
	return strings.Join(parts, "; ")
}

func TestMFARequiredForAdmins(t *testing.T) {
	e := newAcctEnv(t, security.SignupOpen)
	owner := e.signUp("Owner")
	people := map[string]account{}
	for _, role := range []string{"admin", "manager", "member"} {
		a := e.signUp(strings.ToUpper(role[:1]) + role[1:])
		fostest.AddMember(t, e.owner, owner.ws, fostest.User{ID: a.id}, role)
		people[role] = a
	}
	// An admin by role_name only (upstream keeps both columns).
	byName := e.signUp("Named")
	if _, err := e.owner.Exec(context.Background(), `INSERT INTO workspace_members (workspace_id, user_id, role, role_name, status) VALUES ($1, $2, 'member', 'admin', 'active')`, owner.ws, byName.id); err != nil {
		t.Fatal(err)
	}
	route := "/api/v1/fos/settings/members"
	call := func(a account) res { return e.do(http.MethodGet, route, a.cookie, owner.ws, nil) }

	// Without a factor: owner and admins get 403 mfa_required with the setup
	// link; managers and members go through.
	for name, a := range map[string]account{"owner": owner, "admin": people["admin"], "admin by role_name": byName} {
		r := call(a)
		if r.code != http.StatusForbidden || r.errCode(t) != "mfa_required" {
			t.Fatalf("%s without MFA: %d %s", name, r.code, r.body)
		}
		if setup, _ := r.json(t)["error"].(map[string]any)["setup"].(string); setup != platform.MFASetupHref {
			t.Fatalf("%s: setup link %q, want %q", name, setup, platform.MFASetupHref)
		}
	}
	for _, role := range []string{"manager", "member"} {
		if r := call(people[role]); r.code != http.StatusOK {
			t.Fatalf("%s without MFA: %d %s", role, r.code, r.body)
		}
	}
	// Every workspace route, not one: a write too.
	if r := e.do(http.MethodPut, "/api/v1/fos/settings/appearance", owner.cookie, owner.ws, map[string]any{}); r.code != http.StatusForbidden || r.errCode(t) != "mfa_required" {
		t.Fatalf("owner write without MFA: %d %s", r.code, r.body)
	}

	// The account routes stay open, so they can set it up; status says why.
	st := e.do(http.MethodGet, "/api/v1/fos/account/mfa", owner.cookie, uuid.Nil, nil)
	if st.code != http.StatusOK || st.json(t)["required"] != true || st.json(t)["enrolled"] != false || st.json(t)["available"] != true {
		t.Fatalf("owner status: %d %s", st.code, st.body)
	}
	// Required means owner or admin anywhere: everyone who signs up owns a
	// default workspace, so a member of only someone else's workspace is the
	// one who isn't asked.
	guest := fostest.NewUser(t, e.owner, "guest")
	fostest.WithoutMFA(t, e.owner, guest)
	fostest.AddMember(t, e.owner, owner.ws, guest, "member")
	if st := e.do(http.MethodGet, "/api/v1/fos/account/mfa", guest.Cookie(), uuid.Nil, nil); st.json(t)["required"] != false {
		t.Fatalf("a member of one workspace only: %s", st.body)
	}
	if st := e.do(http.MethodGet, "/api/v1/fos/account/mfa", people["member"].cookie, uuid.Nil, nil); st.json(t)["required"] != true {
		t.Fatalf("a member who owns their own default workspace: %s", st.body)
	}

	// Enrolment: a wrong first code is refused and leaves MFA off; the right
	// one turns it on and the owner is through.
	r := e.do(http.MethodPost, "/api/v1/fos/account/mfa/totp", owner.cookie, uuid.Nil, map[string]string{})
	if r.code != http.StatusOK {
		t.Fatalf("enrol: %d %s", r.code, r.body)
	}
	if r := e.do(http.MethodPost, "/api/v1/fos/account/mfa/totp/confirm", owner.cookie, uuid.Nil, map[string]string{"code": "000000"}); r.code != http.StatusBadRequest || r.errCode(t) != "invalid_code" {
		t.Fatalf("confirm with a wrong code: %d %s", r.code, r.body)
	}
	if r := call(owner); r.code != http.StatusForbidden {
		t.Fatalf("owner after a refused confirm: %d", r.code)
	}
	secret, _ := e.enrol(owner) // starts again with a new secret
	if r := call(owner); r.code != http.StatusOK {
		t.Fatalf("owner with MFA: %d %s", r.code, r.body)
	}
	// A second enrolment while one is on is refused (409), so a stolen
	// session can't swap the factor.
	if r := e.do(http.MethodPost, "/api/v1/fos/account/mfa/totp", owner.cookie, uuid.Nil, map[string]string{}); r.code != http.StatusConflict {
		t.Fatalf("enrol over a verified factor: %d %s", r.code, r.body)
	}
	_ = secret

	// The sealed secret is bound to its user: a copy on another account
	// doesn't open.
	if _, err := e.owner.Exec(context.Background(), `INSERT INTO fos_auth_factors (user_id, secret_sealed, verified_at)
		SELECT $2, secret_sealed, now() FROM fos_auth_factors WHERE user_id = $1`, owner.id, people["admin"].id); err != nil {
		t.Fatal(err)
	}
	if _, err := platform.MFAOf(e.d).Verify(context.Background(), people["admin"].id, security.TOTP(secret, e.clk.now())); err == nil {
		t.Fatal("a sealed secret copied to another user opened for them")
	}
	if _, err := e.owner.Exec(context.Background(), `DELETE FROM fos_auth_factors WHERE user_id = $1`, people["admin"].id); err != nil {
		t.Fatal(err)
	}

	// Removing the factor puts the owner back behind the gate.
	if r := e.do(http.MethodDelete, "/api/v1/fos/account/mfa/totp", owner.cookie, uuid.Nil, nil); r.code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", r.code, r.body)
	}
	if r := call(owner); r.code != http.StatusForbidden || r.errCode(t) != "mfa_required" {
		t.Fatalf("owner after removing MFA: %d %s", r.code, r.body)
	}
	// Signed out: the account routes are 401, never another user's state.
	if r := e.do(http.MethodGet, "/api/v1/fos/account/mfa", nil, uuid.Nil, nil); r.code != http.StatusUnauthorized {
		t.Fatalf("status signed out: %d", r.code)
	}
}

func TestSignInChallenge(t *testing.T) {
	e := newAcctEnv(t, security.SignupOpen)
	ctx := context.Background()

	// Without a factor, sign-in makes a session as before.
	plain := e.signUp("Plain")
	if r := e.signIn(plain); r.code != http.StatusOK || r.sessionCookie() == nil || r.json(t)["mfa_required"] != nil {
		t.Fatalf("sign-in without MFA: %d %s", r.code, r.body)
	}

	a := e.signUp("Mfa")
	secret, codes := e.enrol(a)
	before := e.sessions(a.id)

	// Email: a right password with a factor is a challenge, not a session.
	r := e.signIn(a)
	body := r.json(t)
	ch, _ := body["challenge"].(string)
	if r.code != http.StatusOK || body["mfa_required"] != true || len(ch) != 43 || r.sessionCookie() != nil || body["user"] != nil {
		t.Fatalf("sign-in with MFA: %d %s cookie=%v", r.code, r.body, r.sessionCookie())
	}
	if e.sessions(a.id) != before {
		t.Fatal("a challenge made a session")
	}
	// The challenge is stored as a hash only.
	if e.count(`SELECT count(*) FROM fos_auth_challenges WHERE code_sha256 = $1 AND purpose = 'mfa'`, security.HashSHA256(ch)) != 1 {
		t.Fatal("the challenge isn't stored as its sha256")
	}
	// A wrong password is still the plain 401, never a challenge.
	if r := e.do(http.MethodPost, "/api/v1/auth/sign-in/email", nil, uuid.Nil, map[string]string{"email": a.email, "password": "Wrong-Horse-9-battery"}); r.code != http.StatusUnauthorized || strings.Contains(string(r.body), "challenge") {
		t.Fatalf("wrong password with MFA: %d %s", r.code, r.body)
	}

	verify := func(ch, code string) res {
		return e.do(http.MethodPost, "/api/v1/fos/auth/mfa/verify", nil, uuid.Nil, map[string]string{"challenge": ch, "code": code})
	}
	// Refusals, one by one.
	if r := verify(ch, "123456"); r.code != http.StatusBadRequest || r.errCode(t) != "invalid_code" || r.sessionCookie() != nil {
		t.Fatalf("wrong code: %d %s", r.code, r.body)
	}
	e.clk.mu.Lock()
	prevStep := e.clk.at.Add(-security.TOTPPeriod * time.Second)
	e.clk.mu.Unlock()
	if r := verify(ch, security.TOTP(secret, prevStep)); r.code != http.StatusBadRequest {
		t.Fatalf("the confirm step's code replayed: %d %s", r.code, r.body)
	}
	if r := verify("not-a-challenge", security.TOTP(secret, e.clk.now())); r.code != http.StatusNotFound || r.errCode(t) != "challenge_expired" {
		t.Fatalf("unknown challenge: %d %s", r.code, r.body)
	}
	if r := e.do(http.MethodPost, "/api/v1/fos/auth/mfa/verify", nil, uuid.Nil, nil); r.code != http.StatusBadRequest {
		t.Fatalf("no body: %d", r.code)
	}
	// The right code: 204 and the session cookie.
	good := verify(ch, security.TOTP(secret, e.clk.now()))
	if good.code != http.StatusNoContent || good.sessionCookie() == nil || e.sessions(a.id) != before+1 {
		t.Fatalf("right code: %d %s", good.code, good.body)
	}
	if s := e.do(http.MethodGet, "/api/v1/auth/session", good.sessionCookie(), uuid.Nil, nil); s.json(t)["user"] == nil {
		t.Fatalf("the MFA session isn't a session: %s", s.body)
	}
	// The challenge burned; the same code in the same step is a replay.
	if r := verify(ch, security.TOTP(secret, e.clk.now())); r.code != http.StatusNotFound {
		t.Fatalf("reused challenge: %d %s", r.code, r.body)
	}
	r2 := e.signIn(a)
	ch2, _ := r2.json(t)["challenge"].(string)
	if r := verify(ch2, security.TOTP(secret, e.clk.now())); r.code != http.StatusBadRequest {
		t.Fatalf("a code used once, on a new challenge: %d %s", r.code, r.body)
	}

	// Five wrong codes burn a challenge: the sixth try, right or wrong, is 404.
	e.clk.step()
	r3 := e.signIn(a)
	ch3, _ := r3.json(t)["challenge"].(string)
	for i := 0; i < 4; i++ {
		if r := verify(ch3, "000000"); r.code != http.StatusBadRequest {
			t.Fatalf("wrong code %d: %d", i+1, r.code)
		}
	}
	if r := verify(ch3, "000000"); r.code != http.StatusBadRequest {
		t.Fatalf("fifth wrong code: %d", r.code)
	}
	if r := verify(ch3, security.TOTP(secret, e.clk.now())); r.code != http.StatusNotFound {
		t.Fatalf("right code after five wrong ones: %d %s", r.code, r.body)
	}

	// An expired challenge is refused.
	r4 := e.signIn(a)
	ch4, _ := r4.json(t)["challenge"].(string)
	if _, err := e.owner.Exec(ctx, `UPDATE fos_auth_challenges SET created_at = now() - interval '10 minutes', expires_at = now() - interval '5 minutes' WHERE code_sha256 = $1`, security.HashSHA256(ch4)); err != nil {
		t.Fatal(err)
	}
	if r := verify(ch4, security.TOTP(secret, e.clk.now())); r.code != http.StatusNotFound {
		t.Fatalf("expired challenge: %d", r.code)
	}

	// A recovery code works once, typed any way.
	r5 := e.signIn(a)
	ch5, _ := r5.json(t)["challenge"].(string)
	if r := verify(ch5, strings.ToUpper(strings.ReplaceAll(codes[0], "-", " "))); r.code != http.StatusNoContent {
		t.Fatalf("recovery code: %d %s", r.code, r.body)
	}
	r6 := e.signIn(a)
	ch6, _ := r6.json(t)["challenge"].(string)
	if r := verify(ch6, codes[0]); r.code != http.StatusBadRequest {
		t.Fatalf("recovery code reused: %d %s", r.code, r.body)
	}
	if st := e.do(http.MethodGet, "/api/v1/fos/account/mfa", good.sessionCookie(), uuid.Nil, nil); st.json(t)["recovery_codes_left"] != float64(9) {
		t.Fatalf("recovery codes left: %s", st.body)
	}
	// Codes are stored as sha256 only.
	if e.count(`SELECT count(*) FROM fos_auth_recovery_codes WHERE user_id = $1 AND octet_length(code_sha256) = 32`, a.id) != 10 {
		t.Fatal("recovery codes aren't ten sha256 rows")
	}

	// Google: the callback for an account with a factor redirects to the
	// app's sign-in page with a challenge, never a session cookie.
	e.googleEmail = a.email
	start := e.do(http.MethodGet, "/api/v1/auth/google?redirect=%2Fstudio", nil, uuid.Nil, nil)
	loc, _ := url.Parse(start.hdr.Get("Location"))
	if start.code != http.StatusTemporaryRedirect || loc == nil {
		t.Fatalf("google start: %d %q", start.code, start.hdr.Get("Location"))
	}
	beforeG := e.sessions(a.id)
	cb := e.do(http.MethodGet, "/api/v1/auth/google/callback/login?"+url.Values{"state": {loc.Query().Get("state")}, "code": {"g"}}.Encode(), nil, uuid.Nil, nil, "Cookie", cookieHeader(start))
	to, _ := url.Parse(cb.hdr.Get("Location"))
	if cb.code != http.StatusTemporaryRedirect || to == nil || to.Path != "/login" || len(to.Query().Get("challenge")) != 43 || to.Query().Get("redirect") != "/studio" {
		t.Fatalf("google callback with MFA: %d %q", cb.code, cb.hdr.Get("Location"))
	}
	if cb.sessionCookie() != nil || e.sessions(a.id) != beforeG {
		t.Fatal("the Google callback made a session for an account with MFA")
	}
	e.clk.step()
	if r := verify(to.Query().Get("challenge"), security.TOTP(secret, e.clk.now())); r.code != http.StatusNoContent || r.sessionCookie() == nil {
		t.Fatalf("google challenge completed: %d %s", r.code, r.body)
	}
	// Google for an account without a factor still signs in at once.
	e.googleEmail = plain.email
	start = e.do(http.MethodGet, "/api/v1/auth/google?redirect=%2F", nil, uuid.Nil, nil)
	loc, _ = url.Parse(start.hdr.Get("Location"))
	cb = e.do(http.MethodGet, "/api/v1/auth/google/callback/login?"+url.Values{"state": {loc.Query().Get("state")}, "code": {"g"}}.Encode(), nil, uuid.Nil, nil, "Cookie", cookieHeader(start))
	if cb.code != http.StatusTemporaryRedirect || cb.sessionCookie() == nil || strings.Contains(cb.hdr.Get("Location"), "challenge") {
		t.Fatalf("google without MFA: %d %q", cb.code, cb.hdr.Get("Location"))
	}

	// The desktop exchange: a valid code for an account with a factor gets a
	// challenge, not the cookie.
	verifier := strings.Repeat("v", 50)
	code, err := security.IssueDesktopCode(ctx, a.id, security.S256(verifier), strings.Repeat("s", 20))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]string{"code": code, "code_verifier": verifier})
	req := httptest.NewRequest(http.MethodPost, desktopauth.Path, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	e.r.ServeHTTP(w, req)
	dx := res{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
	if dx.code != http.StatusOK || dx.json(t)["mfa_required"] != true || dx.sessionCookie() != nil {
		t.Fatalf("desktop exchange with MFA: %d %s", dx.code, dx.body)
	}
	e.clk.step()
	if r := verify(dx.json(t)["challenge"].(string), security.TOTP(secret, e.clk.now())); r.code != http.StatusNoContent || r.sessionCookie() == nil {
		t.Fatalf("desktop challenge completed: %d %s", r.code, r.body)
	}

	// Each completed challenge is a sign_in event with its method; each wrong
	// code an mfa_challenge_failed.
	if n := e.count(`SELECT count(*) FROM fos_security_events WHERE action = 'sign_in' AND actor_user_id = $1 AND detail->>'method' LIKE 'mfa_%'`, a.id); n != 4 {
		t.Fatalf("%d sign_in events with an MFA method, want 4", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_security_events WHERE action = 'mfa_challenge_failed' AND actor_user_id = $1`, a.id); n < 7 {
		t.Fatalf("%d mfa_challenge_failed events, want at least 7", n)
	}

	// The limits (W01-SEC-06a) cover the code step too: past the free
	// tries one address waits, with Retry-After, and is refused unchecked.
	e.useLimiter()
	e.clk.step()
	challenge := func() string {
		r := e.signIn(a)
		c, _ := r.json(t)["challenge"].(string)
		return c
	}
	chs := []string{challenge(), challenge()}
	for i := 0; i < 6; i++ {
		// Three wrong codes on each of two challenges: none burns, and six
		// failures from this address are past the pair's five free tries.
		if r := verify(chs[i/3], "000000"); r.code != http.StatusBadRequest {
			t.Fatalf("wrong code %d: %d %s", i+1, r.code, r.body)
		}
	}
	lim := verify(chs[1], security.TOTP(secret, e.clk.now()))
	if lim.code != http.StatusTooManyRequests || lim.hdr.Get("Retry-After") == "" || lim.sessionCookie() != nil {
		t.Fatalf("the seventh try, past the limit: %d %q %s", lim.code, lim.hdr.Get("Retry-After"), lim.body)
	}
	// Refused unchecked: the right code wasn't spent, the challenge is live.
	if e.count(`SELECT count(*) FROM fos_auth_challenges WHERE code_sha256 = $1 AND used_at IS NULL`, security.HashSHA256(chs[1])) != 1 {
		t.Fatal("a refused try touched the challenge")
	}
	_ = middleware.SessionCookieName
}
