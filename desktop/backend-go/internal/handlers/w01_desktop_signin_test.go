package handlers

// FounderOS 2.1 W01-SEC-05g (server half), end to end: the app's Google
// sign-in start, upstream's callback, and the exchange. The callback hands
// back a one-time code bound to the app's PKCE challenge and its state, never
// a session token; the exchange trades code plus verifier for the session.

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/desktopauth"
	"github.com/rhl/businessos-backend/internal/middleware"
	"golang.org/x/oauth2"
)

func rnd() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func TestGoogleDesktopSignInIssuesCodeNotToken(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("SECRET_KEY", "w01-desktop-signin-secret-0123456789")
	owner := fostest.DB(t)
	up, app := fostest.Upstream(t), fostest.App(t)
	u := fostest.NewUser(t, owner, "google-desktop")

	// A fake Google: the token endpoint and userinfo for an existing account.
	google := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			_, _ = w.Write([]byte(`{"access_token":"fake-access","token_type":"Bearer","expires_in":3600}`))
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "g-1", "email": u.Email, "name": "Desktop User", "verified_email": true})
		default:
			http.NotFound(w, r)
		}
	}))
	defer google.Close()
	prevInfo := googleUserInfoURL
	googleUserInfoURL = google.URL + "/userinfo"
	defer func() { googleUserInfoURL = prevInfo }()

	security.InstallGate(security.Gate{DB: app, Mode: security.SignupInvite})
	t.Cleanup(func() { security.InstallGate(security.Gate{}); security.InstallSessionIssuer(nil) })
	g := NewGoogleAuthHandler(up, &config.Config{GoogleClientID: "cid", GoogleClientSecret: "csecret", GoogleRedirectURI: "http://127.0.0.1/api/v1/auth/google/callback/login"}, nil)
	g.oauthConfig.Endpoint = oauth2.Endpoint{AuthURL: google.URL + "/auth", TokenURL: google.URL + "/token"}
	installDesktopSessionIssuer(g)

	r := gin.New()
	r.GET("/api/v1/auth/google", g.InitiateGoogleLogin)
	r.GET("/api/v1/auth/google/callback/login", g.HandleGoogleLoginCallback)
	d := platform.NewDeps(platform.ConfigFrom(func(string) string { return "" }), app, nil, nil)
	api := r.Group("/api/v1")
	d.Routes.MountPublic(api.Group("/fos"), api.Group("/fos"))
	desktopauth.Register(d)

	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		return w
	}
	start := func(redirect string, pk map[string]string) *httptest.ResponseRecorder {
		q := url.Values{"redirect": {redirect}}
		for k, v := range pk {
			q.Set(k, v)
		}
		return get("/api/v1/auth/google?" + q.Encode())
	}
	googleState := func(w *httptest.ResponseRecorder) string {
		t.Helper()
		loc, err := url.Parse(w.Header().Get("Location"))
		if err != nil || w.Code != http.StatusTemporaryRedirect {
			t.Fatalf("start: %d %q", w.Code, w.Header().Get("Location"))
		}
		return loc.Query().Get("state")
	}
	sessions := func() int {
		var n int
		if err := owner.QueryRow(context.Background(), `SELECT count(*) FROM session WHERE "userId" = $1`, u.ID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// A desktop start without PKCE is refused.
	if w := start(security.DesktopCallback, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("desktop start without PKCE: %d", w.Code)
	}
	if w := start(security.DesktopCallback, map[string]string{"desktop_state": rnd(), "code_challenge": rnd(), "code_challenge_method": "plain"}); w.Code != http.StatusBadRequest {
		t.Fatalf("desktop start with method plain: %d", w.Code)
	}
	// Upstream's businessos:// token hand-off is no longer a valid target.
	if isValidRedirectURL("businessos://auth/callback") || isDesktopSessionHandoff("businessos://auth/callback") {
		t.Fatal("businessos:// is still a desktop hand-off target")
	}

	// The deep-link flow.
	verifier, appState := rnd(), rnd()
	pk := map[string]string{"desktop_state": appState, "code_challenge": security.S256(verifier), "code_challenge_method": "S256"}
	before := sessions()
	st := googleState(start(security.DesktopCallback, pk))
	w := get("/api/v1/auth/google/callback/login?" + url.Values{"state": {st}, "code": {"google-code"}}.Encode())
	page := w.Body.String()
	if w.Code != http.StatusOK || strings.Contains(page, "token=") {
		t.Fatalf("callback: %d, page carries a token: %v", w.Code, strings.Contains(page, "token="))
	}
	if sc := w.Header().Get("Set-Cookie"); strings.Contains(sc, middleware.SessionCookieName) {
		t.Fatalf("the browser leg of a desktop sign-in set a session cookie: %q", sc)
	}
	if sessions() != before {
		t.Fatal("the browser leg made a session")
	}
	m := regexp.MustCompile(`founderos://auth/callback\?code=([A-Za-z0-9_-]{43})&amp;state=([A-Za-z0-9_-]+)`).FindStringSubmatch(page)
	if m == nil {
		m = regexp.MustCompile(`founderos://auth/callback\?code=([A-Za-z0-9_-]{43})&state=([A-Za-z0-9_-]+)`).FindStringSubmatch(page)
	}
	if m == nil || m[2] != appState {
		t.Fatalf("no founderos://auth/callback?code=&state=<the app's state> on the page:\n%s", page)
	}
	code := m[1]

	exchange := func(code, verifier string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(map[string]string{"code": code, "code_verifier": verifier})
		req := httptest.NewRequest(http.MethodPost, desktopauth.Path, strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	ok := exchange(code, verifier)
	if ok.Code != http.StatusNoContent || !strings.Contains(ok.Header().Get("Set-Cookie"), middleware.SessionCookieName+"=") || sessions() != before+1 {
		t.Fatalf("exchange: %d %q, sessions %d -> %d", ok.Code, ok.Header().Get("Set-Cookie"), before, sessions())
	}
	if again := exchange(code, verifier); again.Code != http.StatusNotFound {
		t.Fatalf("replayed exchange: %d", again.Code)
	}
	// A replayed callback (Google's state is single use) gets nothing either.
	if w := get("/api/v1/auth/google/callback/login?" + url.Values{"state": {st}, "code": {"google-code"}}.Encode()); w.Code == http.StatusOK && strings.Contains(w.Body.String(), "founderos://") {
		t.Fatal("a replayed Google callback issued another code")
	}

	// The dev relay gets the same code and state, never a token.
	verifier2, appState2 := rnd(), rnd()
	st2 := googleState(start("http://127.0.0.1:43821/auth/callback", map[string]string{"desktop_state": appState2, "code_challenge": security.S256(verifier2), "code_challenge_method": "S256"}))
	w2 := get("/api/v1/auth/google/callback/login?" + url.Values{"state": {st2}, "code": {"google-code"}}.Encode())
	loc, _ := url.Parse(w2.Header().Get("Location"))
	if w2.Code != http.StatusTemporaryRedirect || loc == nil || loc.Query().Get("token") != "" || loc.Query().Get("state") != appState2 || loc.Query().Get("code") == "" {
		t.Fatalf("dev relay: %d %q", w2.Code, w2.Header().Get("Location"))
	}
	if w := exchange(loc.Query().Get("code"), rnd()); w.Code != http.StatusNotFound {
		t.Fatalf("dev relay code with a wrong verifier: %d", w.Code)
	}
}
