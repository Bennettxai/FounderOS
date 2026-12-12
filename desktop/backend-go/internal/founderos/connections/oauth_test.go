package connections_test

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/integrations"
)

// M10-B06: OAuth against an httptest OAuth server.

// oauthServer is a stand-in provider: an authorize endpoint and Gmail's
// identity call, which answers only the token it issued.
func oauthServer(t *testing.T, goodToken string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/authorize":
			w.WriteHeader(http.StatusOK)
		case strings.HasSuffix(r.URL.Path, "/users/me/profile"):
			w.Header().Set("Content-Type", "application/json")
			if r.Header.Get("Authorization") != "Bearer "+goodToken {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":{"code":401,"message":"Request had invalid authentication credentials."}}`))
				return
			}
			_, _ = w.Write([]byte(`{"emailAddress":"founder@example.com","messagesTotal":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestOAuthStartState(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("oauth-start")
	srv := oauthServer(t, "tok")
	g := newFakeProvider("google", srv.URL+"/authorize")
	e.providers(g)

	// No OAuth app on the install: 409, and the sheet says so.
	wantErr(t, e.do("POST", base+"/gmail/oauth/start", &a.member, a.ws, map[string]string{}), 409, "no_oauth_app")
	if d := e.entry(a, &a.member, "gmail"); d.State != connections.StateNotSetUp || d.Detail != "This install has no Google OAuth app." || d.OAuth == nil || d.OAuth.AppConfigured {
		t.Fatalf("no app: %+v %+v", d.EntryView, d.OAuth)
	}
	e.vars.set("GOOGLE_CLIENT_ID", "client")
	wantErr(t, e.do("POST", base+"/stripe/oauth/start", &a.member, a.ws, nil), 404, "not_found")
	wantErr(t, e.do("POST", base+"/zoom/oauth/start", &a.member, a.ws, nil), 404, "not_found")

	r := e.do("POST", base+"/email/oauth/start", &a.member, a.ws, map[string]string{"return_to": "/studio"})
	want(t, r, 200)
	var out struct {
		AuthURL string `json:"auth_url"`
	}
	r.json(t, &out)
	u, err := url.Parse(out.AuthURL)
	if err != nil || !strings.HasPrefix(out.AuthURL, srv.URL+"/authorize") {
		t.Fatalf("auth url %q", out.AuthURL)
	}
	state := u.Query().Get("state")
	if integrations.ExtractUserIDFromState(state) != a.member.ID {
		t.Fatalf("state carries user %q", integrations.ExtractUserIDFromState(state))
	}
	redirect := integrations.ExtractRedirectFromState(state)
	if redirect != "http://localhost:5300/connections?return=%2Fstudio#gmail" || !e.s.AllowedRedirect(redirect) {
		t.Fatalf("redirect %q", redirect)
	}
	// The packaged app gets the signed hand-off to founderos://.
	r = e.do("POST", base+"/gmail/oauth/start", &a.member, a.ws, nil, map[string]string{"Origin": connections.DesktopOrigin})
	want(t, r, 200)
	r.json(t, &out)
	u, _ = url.Parse(out.AuthURL)
	redirect = integrations.ExtractRedirectFromState(u.Query().Get("state"))
	if !strings.HasPrefix(redirect, "http://localhost:8001/api/v1/fos/connections/oauth/done/gmail.") || !e.s.AllowedRedirect(redirect) {
		t.Fatalf("desktop redirect %q", redirect)
	}
	tok := redirect[strings.LastIndex(redirect, "/")+1:]
	r = e.do("GET", base+"/oauth/done/"+tok, nil, [16]byte{}, nil)
	if r.code != http.StatusFound {
		t.Fatalf("done: %d %s", r.code, r.body)
	}
	if loc := e.lastLocation(base + "/oauth/done/" + tok); loc != "founderos://connections/gmail" {
		t.Fatalf("done redirects to %q", loc)
	}
	want(t, e.do("GET", base+"/oauth/done/gmail.forged", nil, [16]byte{}, nil), 403)
	want(t, e.do("GET", base+"/oauth/done/stripe."+strings.Split(tok, ".")[1], nil, [16]byte{}, nil), 403)
}

func (e *env) lastLocation(path string) string {
	req := httptest.NewRequest("GET", path, nil)
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w.Header().Get("Location")
}

func TestOAuthRedirectAllowList(t *testing.T) {
	e := newEnv(t)
	for target, ok := range map[string]bool{
		"founderos://connections/gmail":                                     true,
		"founderos://connections/slack":                                     true,
		"founderos://connections/stripe":                                    false, // not OAuth
		"founderos://connections/email":                                     false, // aliases resolve before, never in a target
		"founderos://evil/gmail":                                            false,
		"businessos://connections/gmail":                                    false,
		"http://localhost:5300/connections#gmail":                           true,
		"http://127.0.0.1:5300/connections#notion":                          true,
		"http://localhost:5300/connections?return=%2Fstudio#gmail":          true,
		"http://localhost:5300/connections?return=%2F%2Fevil#gmail":         false,
		"http://localhost:5300/connections?return=https%3A%2F%2Fevil#gmail": false,
		"http://localhost:5301/connections#gmail":                           false,
		"https://evil.example/connections#gmail":                            false,
		"http://localhost:5300/connections#zoom":                            false,
		"http://localhost:5300/settings#gmail":                              false,
		"http://localhost:8001/api/v1/fos/connections/oauth/done/gmail.bad": false,
		"javascript:alert(1)":                                               false,
		"":                                                                  false,
	} {
		if got := e.s.AllowedRedirect(target); got != ok {
			t.Errorf("AllowedRedirect(%q) = %v, want %v", target, got, ok)
		}
	}
	for in, out := range map[string]string{"/studio": "/studio", "//evil": "", "https://x": "", "studio": "", "/a#b": "", "/ok?x=1": "/ok?x=1"} {
		if got := connections.SafeReturn(in); got != out {
			t.Errorf("SafeReturn(%q) = %q, want %q", in, got, out)
		}
	}
	// A bad return path is dropped, never passed on.
	target, _ := e.s.RedirectTarget("gmail", "http://localhost:5300", "//evil")
	if target != "http://localhost:5300/connections#gmail" {
		t.Fatalf("target %q", target)
	}
}

func TestOAuthPerUser(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("oauth-user")
	e.vars.set("GOOGLE_CLIENT_ID", "client")
	srv := oauthServer(t, "owner-token")
	g := newFakeProvider("google", srv.URL+"/authorize")
	g.connect(a.owner.ID, "owner@example.com", "owner-token", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/calendar")
	g.connect(a.manager.ID, "manager@example.com", "revoked-token", "gmail.readonly")
	e.providers(g)
	e.connectRow(a.owner, "google")
	e.connectRow(a.manager, "google")
	e.s.SetBase("gmail", srv.URL)

	if st, _, err := e.s.CheckNow(as(a.ws, a.owner, platform.RoleOwner), "gmail", a.owner.ID); err != nil || st != connections.StateLive {
		t.Fatalf("owner check: %s %v", st, err)
	}
	if st, _, err := e.s.CheckNow(as(a.ws, a.manager, platform.RoleManager), "gmail", a.manager.ID); err != nil || st != connections.StateError {
		t.Fatalf("manager check: %s %v", st, err)
	}
	owner := e.entry(a, &a.owner, "gmail")
	if owner.State != connections.StateLive || owner.OAuth == nil || !owner.OAuth.ConnectedForMe || owner.OAuth.AccountHint == nil || *owner.OAuth.AccountHint != "o***@example.com" {
		t.Fatalf("owner view: %+v %+v", owner.EntryView, owner.OAuth)
	}
	if owner.ConnectedMembers == nil || *owner.ConnectedMembers != 2 {
		t.Fatalf("connected members %v", owner.ConnectedMembers)
	}
	caps := map[string]connections.State{}
	for _, c := range owner.Capabilities {
		caps[c.ID] = c.State
	}
	if caps["read"] != connections.StateLive || caps["send"] != connections.StateNotSetUp {
		t.Fatalf("owner capabilities %v (send scope not granted)", caps)
	}
	if m := e.entry(a, &a.manager, "gmail"); m.State != connections.StateError {
		t.Fatalf("manager sees %s", m.State)
	}
	if m := e.entry(a, &a.member, "gmail"); m.State != connections.StateNotSetUp || m.OAuth.ConnectedForMe || m.Detail != "You haven't connected Gmail." {
		t.Fatalf("member sees %+v", m.EntryView)
	}
	// Tokens stay per user.
	if v, err := e.s.OAuthToken(as(a.ws, a.owner, platform.RoleOwner), "gmail", a.owner.ID); err != nil || v.Reveal() != "owner-token" {
		t.Fatalf("owner token: %v", err)
	}
	if _, err := e.s.OAuthToken(as(a.ws, a.member, platform.RoleMember), "gmail", a.member.ID); err == nil {
		t.Fatal("member got a token")
	}
	// Disconnect: own tokens only, after the 412.
	wantErr(t, e.do("DELETE", base+"/gmail/oauth", &a.member, a.ws, map[string]bool{"confirm": true}), 404, "not_found")
	r := e.do("DELETE", base+"/gmail/oauth", &a.manager, a.ws, nil)
	wantErr(t, r, 412, "confirm_required")
	if !strings.Contains(string(r.body), "Gmail and Google Calendar disconnect for you") {
		t.Fatalf("412 loss: %s", r.body)
	}
	want(t, e.do("DELETE", base+"/gmail/oauth", &a.manager, a.ws, map[string]bool{"confirm": true}), 204)
	if len(g.gone) != 1 || g.gone[0] != a.manager.ID {
		t.Fatalf("disconnected %v", g.gone)
	}
	if o := e.entry(a, &a.owner, "gmail"); o.State != connections.StateLive {
		t.Fatalf("the owner's connection changed: %s", o.State)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'connections.oauth_disconnected'`, a.ws) != 1 {
		t.Fatal("no oauth_disconnected activity")
	}
}

func TestFathomCapsAtKeySaved(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("fathom")
	f := newFakeProvider("fathom", "")
	f.connect(a.owner.ID, "", "fathom-api-key")
	e.providers(f)
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	if st, checked, err := e.s.CheckNow(ctx, "fathom", a.owner.ID); err != nil || checked || st != connections.StateKeySaved {
		t.Fatalf("fathom check: %s %v %v", st, checked, err)
	}
	d := e.entry(a, &a.owner, "fathom")
	if d.State != connections.StateKeySaved || d.Detail != "Signed in, not checked." || !d.Usable {
		t.Fatalf("fathom: %+v", d.EntryView)
	}
	// Fathom has no OAuth sign-in to start.
	wantErr(t, e.do("POST", base+"/fathom/oauth/start", &a.owner, a.ws, nil), 409, "no_oauth_flow")
}
