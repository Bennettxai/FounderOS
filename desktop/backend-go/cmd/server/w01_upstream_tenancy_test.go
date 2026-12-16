package main

// FounderOS 2.1 W01-SEC-04a (research 06 SEC-04, master CR1): the upstream
// tenancy suite, tied to the route firewall's allow-list. Every upstream
// route the firewall lets through has a case here, and a route added to the
// allow-list without one fails TestUpstreamTenancyCoversAllowList (a W13
// remount lands with its case in the same commit, D24). Each case is called
// as a user of workspace B, naming workspace A and A's ids:
//
//   - refuse: the route takes an id or a workspace. It must answer 403 or
//     404, from the handler (the spy proves it got past the firewall), and
//     leave A's rows as they were;
//   - own: the route acts only on the caller (their session, their
//     notifications, their new workspace). Whatever it answers, A's rows
//     don't change;
//   - public: no session data (health, CSRF, sign-in, OAuth callbacks with
//     a state the caller can't forge). Probed with B's session and A's
//     workspace header anyway.
//
// For every case, no response carries any of A's markers (ids, emails,
// names, tokens, titles). TestUpstreamTenancySuiteCatchesMissingCase proves
// the coverage check and the runner fail when they should.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/integrations"
	"github.com/rhl/businessos-backend/internal/services"
)

// tb is the part of testing.TB the runner uses, so a test can check that
// the runner fails (TestUpstreamTenancySuiteCatchesMissingCase).
type tb interface {
	Helper()
	Errorf(format string, args ...any)
}

type caseKind string

const (
	kindRefuse caseKind = "refuse"
	kindOwn    caseKind = "own"
	kindPublic caseKind = "public"
)

// tenancySeed is workspace A (the victim) and workspace B (the caller).
type tenancySeed struct {
	pool                *pgxpool.Pool
	wsA, wsB            uuid.UUID
	ownerA, memberA     fostest.User
	ownerB              fostest.User
	nameA               string
	inviteID            uuid.UUID
	inviteToken         string
	inviteEmail         string
	notifID             uuid.UUID
	notifTitle          string
	onboardID           uuid.UUID
	onboardMarker       string
	markers             []string // anything of A's that must never reach B
	freshB              func(string) fostest.User
	stateForA           string // a correctly signed OAuth state for A (B never holds one)
	forgedStateForA     string // the old unsigned form naming A
	providerCallbackNum int
}

type tenancyCase struct {
	kind   caseKind
	why    string
	path   func(s *tenancySeed) string // nil: the pattern with A's workspace for :id
	body   func(s *tenancySeed) string
	caller func(s *tenancySeed) fostest.User // nil: B's owner
	stream bool                              // SSE: read for a moment, then cancel
	after  func(t tb, s *tenancySeed, w *httptest.ResponseRecorder)
}

func wsPath(tail string) func(*tenancySeed) string {
	return func(s *tenancySeed) string { return "/api/v1/workspaces/" + s.wsA.String() + tail }
}

func fixed(p string) func(*tenancySeed) string { return func(*tenancySeed) string { return p } }

func jsonBody(f func(s *tenancySeed) string) func(*tenancySeed) string { return f }

// unchanged fails when q (with args) no longer returns want.
func unchanged(q, want string, args ...func(*tenancySeed) any) func(tb, *tenancySeed, *httptest.ResponseRecorder) {
	return func(t tb, s *tenancySeed, _ *httptest.ResponseRecorder) {
		t.Helper()
		vals := make([]any, len(args))
		for i, a := range args {
			vals[i] = a(s)
		}
		var got string
		if err := s.pool.QueryRow(context.Background(), q, vals...).Scan(&got); err != nil {
			t.Errorf("state check %q: %v", q, err)
			return
		}
		if got != want {
			t.Errorf("A's state changed: %q gives %q, want %q", q, got, want)
		}
	}
}

func wsA(s *tenancySeed) any      { return s.wsA }
func memberA(s *tenancySeed) any  { return s.memberA.ID }
func ownerA(s *tenancySeed) any   { return s.ownerA.ID }
func inviteID(s *tenancySeed) any { return s.inviteID }
func notifID(s *tenancySeed) any  { return s.notifID }

var (
	memberAStillMember = unchanged(`SELECT role || '/' || status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, "member/active", wsA, memberA)
	inviteStillPending = unchanged(`SELECT status FROM workspace_invites WHERE id = $1`, "pending", inviteID)
	notifStillUnread   = unchanged(`SELECT is_read::text FROM notifications WHERE id = $1`, "false", notifID)
	invitesOfA         = unchanged(`SELECT count(*)::text FROM workspace_invites WHERE workspace_id = $1`, "1", wsA)
	membersOfA         = unchanged(`SELECT count(*)::text FROM workspace_members WHERE workspace_id = $1`, "2", wsA)
	aHasNoIntegrations = unchanged(`SELECT count(*)::text FROM user_integrations WHERE user_id = $1`, "0", ownerA)
)

func all(fs ...func(tb, *tenancySeed, *httptest.ResponseRecorder)) func(tb, *tenancySeed, *httptest.ResponseRecorder) {
	return func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
		t.Helper()
		for _, f := range fs {
			f(t, s, w)
		}
	}
}

// aStillSignedIn: A's own session keeps working.
func aStillSignedIn(r *gin.Engine) func(tb, *tenancySeed, *httptest.ResponseRecorder) {
	return func(t tb, s *tenancySeed, _ *httptest.ResponseRecorder) {
		t.Helper()
		w := send(r, http.MethodGet, "/api/v1/auth/session", s.ownerA, s.wsA, nil)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), s.ownerA.ID) {
			t.Errorf("A's session stopped working: %d", w.Code)
		}
	}
}

// providerCallback is the case for an integration OAuth callback: state is
// the only identity it has, and B can't make one that names A. A forged
// state (the old unsigned JSON naming A) and a state signed for B but
// replayed are refused before any code exchange, and A gets no integration.
func providerCallback(provider string) tenancyCase {
	return tenancyCase{
		kind: kindPublic,
		why:  "M10 OAuth callback for " + provider + ": the user comes only from a signed, 15-minute state (integrations.ExtractUserIDFromState); B can't forge one for A",
		path: func(s *tenancySeed) string {
			return "/api/v1/integrations/" + provider + "/callback?code=attacker-code&state=" + url.QueryEscape(s.forgedStateForA)
		},
		after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
			t.Helper()
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "Invalid state") {
				t.Errorf("%s callback with a forged state naming A: %d %s, want 400 Invalid state", provider, w.Code, w.Body.String())
			}
			aHasNoIntegrations(t, s, w)
		},
	}
}

func authCallback(provider string) tenancyCase {
	return tenancyCase{
		kind: kindPublic,
		why:  "upstream's older " + provider + " callback: the state must match the oauth_state cookie bound to the caller's own session (oauth_slack.go validateSessionBoundState)",
		path: func(s *tenancySeed) string {
			return "/api/v1/auth/" + provider + "/callback?code=attacker-code&state=" + url.QueryEscape(s.forgedStateForA)
		},
		after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
			t.Helper()
			if w.Code < 300 || w.Code == http.StatusOK {
				t.Errorf("%s auth callback with a forged state: %d", provider, w.Code)
			}
			if loc := w.Header().Get("Location"); strings.Contains(loc, "success") {
				t.Errorf("%s auth callback redirected to success: %s", provider, loc)
			}
			aHasNoIntegrations(t, s, w)
		},
	}
}

func canopyCase(why string) tenancyCase {
	return tenancyCase{kind: kindRefuse, why: why,
		path: func(s *tenancySeed) string { return "/canopy/api/workspaces/" + s.wsA.String() }}
}

// upstreamTenancyCases is every allow-listed upstream route's case, keyed by
// firewall.Key. A route the firewall allows without a case here fails the
// suite.
func upstreamTenancyCases(r *gin.Engine) map[string]tenancyCase {
	cs := map[string]tenancyCase{
		// ---- workspaces, members, invites (upstream.yaml) ----
		"GET /api/v1/workspaces": {kind: kindOwn, why: "lists the caller's own workspaces"},
		"POST /api/v1/workspaces": {kind: kindOwn, why: "creates a workspace owned by the caller",
			body:  jsonBody(func(s *tenancySeed) string { return `{"name":"b-made-` + uuid.NewString()[:6] + `"}` }),
			after: all(membersOfA, invitesOfA)},
		"GET /api/v1/workspaces/{}/members":  {kind: kindRefuse, why: "A's member list", path: wsPath("/members")},
		"GET /api/v1/workspaces/{}/invites":  {kind: kindRefuse, why: "A's invites", path: wsPath("/invites")},
		"POST /api/v1/workspaces/{}/invites": {kind: kindRefuse, why: "an invite into A", path: wsPath("/invites"), body: jsonBody(func(*tenancySeed) string { return `{"email":"b-plant@test.invalid","role":"member"}` }), after: invitesOfA},
		"DELETE /api/v1/workspaces/{}/invites/{}": {kind: kindRefuse, why: "revoking A's invite",
			path: func(s *tenancySeed) string {
				return "/api/v1/workspaces/" + s.wsA.String() + "/invites/" + s.inviteID.String()
			}, after: inviteStillPending},
		"PUT /api/v1/workspaces/{}/members/{}": {kind: kindRefuse, why: "changing A's member's role",
			path: func(s *tenancySeed) string {
				return "/api/v1/workspaces/" + s.wsA.String() + "/members/" + s.memberA.ID
			},
			body: jsonBody(func(*tenancySeed) string { return `{"role":"admin"}` }), after: memberAStillMember},
		"DELETE /api/v1/workspaces/{}/members/{}": {kind: kindRefuse, why: "removing A's member",
			path: func(s *tenancySeed) string {
				return "/api/v1/workspaces/" + s.wsA.String() + "/members/" + s.memberA.ID
			}, after: all(memberAStillMember, membersOfA)},
		"POST /api/v1/workspaces/invites/accept": {kind: kindRefuse, why: "accepting A's invite (made for another email)",
			body:  jsonBody(func(s *tenancySeed) string { return `{"token":"` + s.inviteToken + `"}` }),
			after: all(inviteStillPending, membersOfA)},
		"POST /api/v1/workspaces/invites/validate": {kind: kindPublic, why: "an invite token is the capability; without A's token the caller learns nothing",
			body: jsonBody(func(*tenancySeed) string { return `{"token":"not-a-token-` + uuid.NewString() + `"}` })},

		// ---- auth ----
		"GET /api/v1/auth/session": {kind: kindOwn, why: "the caller's own session"},
		"GET /api/v1/auth/csrf":    {kind: kindPublic, why: "a CSRF token, no data"},
		"GET /api/v1/auth/config":  {kind: kindPublic, why: "whether this request must sign in, no data"},
		"POST /api/v1/auth/local": {kind: kindPublic, why: "the owner's session for a request from this machine only; another machine's request is 403 and gets no session",
			after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
				if w.Code != http.StatusForbidden || strings.Contains(w.Header().Get("Set-Cookie"), "session_token") {
					t.Errorf("a request from another machine got a local session: %d", w.Code)
				}
			}},
		"POST /api/v1/auth/sign-out": {kind: kindOwn, why: "ends the caller's own session, never A's",
			caller: func(s *tenancySeed) fostest.User { return s.freshB("signout") }, after: aStillSignedIn(r)},
		"POST /api/v1/auth/sign-in/email": {kind: kindPublic, why: "credentials; A's email with a wrong password gets no session",
			body: jsonBody(func(s *tenancySeed) string {
				return `{"email":"` + s.ownerA.Email + `","password":"not-A's-password-1"}`
			}),
			after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
				if w.Code == http.StatusOK || strings.Contains(w.Header().Get("Set-Cookie"), "session") {
					t.Errorf("sign-in as A with a wrong password: %d, cookie %q", w.Code, w.Header().Get("Set-Cookie"))
				}
			}},
		"POST /api/v1/auth/sign-up/email": {kind: kindPublic, why: "A's email can't be signed up again or taken over (W01-SEC-02b, 06f)",
			body: jsonBody(func(s *tenancySeed) string {
				return `{"email":"` + s.ownerA.Email + `","password":"Takeover-Password-123!","name":"Mallory"}`
			}),
			after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
				if w.Code < 400 {
					t.Errorf("sign-up with A's email: %d", w.Code)
				}
				unchanged(`SELECT count(*)::text FROM "user" WHERE lower(email) = lower($1)`, "1", func(s *tenancySeed) any { return s.ownerA.Email })(t, s, w)
			}},
		"POST /api/v1/auth/forget-password": {kind: kindPublic, why: "a reset mail to an address; the answer never says whose (W01-SEC-06f)",
			body: jsonBody(func(*tenancySeed) string { return `{"email":"nobody-` + uuid.NewString()[:8] + `@test.invalid"}` })},
		"POST /api/v1/auth/reset-password": {kind: kindPublic, why: "the reset token is the capability; a made-up one changes nothing",
			body: jsonBody(func(*tenancySeed) string {
				return `{"token":"made-up-` + uuid.NewString() + `","newPassword":"Another-Password-123!"}`
			}),
			after: aStillSignedIn(r)},
		"GET /api/v1/auth/google": {kind: kindPublic, why: "starts Google sign-in; redirects to Google with a fresh state, no data"},
		"GET /api/v1/auth/google/callback/login": {kind: kindPublic, why: "Google sign-in callback: the state must match the caller's own cookie; a forged one makes no session",
			path: func(s *tenancySeed) string {
				return "/api/v1/auth/google/callback/login?code=attacker-code&state=forged"
			},
			after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
				if strings.Contains(w.Header().Get("Set-Cookie"), "session_token") {
					t.Errorf("a forged Google callback set a session cookie: %d", w.Code)
				}
			}},
		"GET /api/v1/auth/oauth/google/callback": {kind: kindPublic, why: "the same Google callback under its alias",
			path: func(s *tenancySeed) string {
				return "/api/v1/auth/oauth/google/callback?code=attacker-code&state=forged"
			},
			after: func(t tb, s *tenancySeed, w *httptest.ResponseRecorder) {
				if strings.Contains(w.Header().Get("Set-Cookie"), "session_token") {
					t.Errorf("a forged Google callback set a session cookie: %d", w.Code)
				}
			}},

		// ---- notifications (per user) ----
		"GET /api/v1/notifications":              {kind: kindOwn, why: "the caller's own notifications"},
		"GET /api/v1/notifications/unread-count": {kind: kindOwn, why: "the caller's own count"},
		"GET /api/v1/notifications/preferences":  {kind: kindOwn, why: "the caller's own preferences"},
		"PUT /api/v1/notifications/preferences": {kind: kindOwn, why: "the caller's own preferences",
			body:  jsonBody(func(*tenancySeed) string { return `{"email_enabled":false}` }),
			after: unchanged(`SELECT count(*)::text FROM notification_preferences WHERE user_id = $1`, "0", ownerA)},
		"GET /api/v1/notifications/stream":    {kind: kindOwn, why: "the caller's own live stream", stream: true},
		"POST /api/v1/notifications/read-all": {kind: kindOwn, why: "marks the caller's own read", after: notifStillUnread},
		"POST /api/v1/notifications/{}/read": {kind: kindRefuse, why: "marking A's notification read by its id",
			path: func(s *tenancySeed) string { return "/api/v1/notifications/" + s.notifID.String() + "/read" }, after: notifStillUnread},
		"GET /api/v1/notifications/push/vapid-public-key": {kind: kindPublic, why: "the install's public push key (registered only with VAPID keys)"},
		"POST /api/v1/notifications/push/subscribe": {kind: kindOwn, why: "subscribes the caller's own browser (registered only with VAPID keys)",
			after: unchanged(`SELECT count(*)::text FROM push_subscriptions WHERE user_id = $1`, "0", ownerA)},
		"POST /api/v1/notifications/push/unsubscribe": {kind: kindOwn, why: "the caller's own subscription (registered only with VAPID keys)"},

		// ---- onboarding (per user) ----
		"GET /api/v1/onboarding/status": {kind: kindOwn, why: "the caller's own onboarding"},
		"POST /api/v1/onboarding/sessions": {kind: kindOwn, why: "starts the caller's own onboarding",
			after: unchanged(`SELECT count(*)::text FROM onboarding_sessions WHERE user_id = $1`, "1", ownerA)},
		"GET /api/v1/onboarding/sessions/{}": {kind: kindRefuse, why: "A's onboarding session by its id",
			path: func(s *tenancySeed) string { return "/api/v1/onboarding/sessions/" + s.onboardID.String() }},

		// ---- integrations (M10) ----
		"GET /api/v1/integrations/providers": {kind: kindPublic, why: "the provider catalogue"},
		"GET /api/v1/integrations/status":    {kind: kindOwn, why: "the caller's own connections"},
		"GET /api/v1/integrations/connected": {kind: kindOwn, why: "the caller's own connections"},

		// ---- health ----
		"GET /health":  {kind: kindPublic, why: "liveness"},
		"GET /ready":   {kind: kindPublic, why: "readiness"},
		"GET /healthz": {kind: kindPublic, why: "liveness"},
		"GET /readyz":  {kind: kindPublic, why: "readiness"},

		// ---- W13: the desktop's boot set (folds cmd/server's TestDesktopBootSetTenancy in) ----
		"GET /api/v1/osa/health": {kind: kindPublic, why: "W13-41 boot set: OSA's on or off state, the same for every caller"},
		"GET /api/v1/osa/modes":  {kind: kindPublic, why: "W13-41 boot set: five fixed mode labels"},

		// ---- W13: Canopy (operator mode only; this router has none) ----
		"GET /canopy":        {kind: kindPublic, why: "W13 Canopy: a redirect to /canopy/ (no data); what's under it is the refuse case below", path: fixed("/canopy")},
		"GET /canopy/{*}":    canopyCase("W13 Canopy SPA and API reads: operator mode, and Canopy's instance must belong to the current workspace"),
		"POST /canopy/{*}":   canopyCase("W13 Canopy API writes: operator mode and the workspace's own instance"),
		"PUT /canopy/{*}":    canopyCase("W13 Canopy API writes"),
		"PATCH /canopy/{*}":  canopyCase("W13 Canopy API writes"),
		"DELETE /canopy/{*}": canopyCase("W13 Canopy API deletes"),
	}
	for _, p := range []string{"google", "microsoft", "notion", "slack", "linear", "hubspot", "clickup", "airtable"} {
		cs["GET /api/v1/integrations/"+p+"/callback"] = providerCallback(p)
	}
	for _, p := range []string{"slack", "notion", "microsoft", "linear"} {
		cs["GET /api/v1/auth/"+p+"/callback"] = authCallback(p)
	}
	return cs
}

// coverage reports allow-listed upstream routes in rs with no case
// (missing) and cases for routes that aren't allowed or registered (stale).
func coverage(rs gin.RoutesInfo, allow firewall.List, cases map[string]tenancyCase, conditional map[string]string) (missing, stale []string) {
	registered := map[string]bool{}
	for _, rt := range rs {
		k := firewall.Key(rt.Method, rt.Path)
		registered[k] = true
		if firewall.IsFounderOS(rt.Path) || !allow.Allows(rt.Method, rt.Path) {
			continue
		}
		if _, ok := cases[k]; !ok {
			missing = append(missing, k)
		}
	}
	for k := range cases {
		method, pattern, _ := strings.Cut(k, " ")
		// The hosted build compiles no Canopy (W13-34): its allow-list
		// entries register nothing there.
		hostedCanopy := hosting.HostedBuild && strings.Contains(pattern, "/canopy")
		if !allow.Allows(method, pattern) || (!registered[k] && conditional[k] == "" && !hostedCanopy) {
			stale = append(stale, k)
		}
	}
	sort.Strings(missing)
	sort.Strings(stale)
	return missing, stale
}

// tenancyRouter is registerRoutes with the upstream services bootstrap
// wires (workspace, roles, invites, audit), the firewall and spy first.
func tenancyRouter(t *testing.T) (*gin.Engine, *spy, *pgxpool.Pool) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	fcfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	fcfg.StorageDir = t.TempDir()
	fcfg.SecretKey = "w01-tenancy-secret"
	founderos.Install(founderos.Build(fcfg, app, nil))
	t.Cleanup(func() { founderos.Install(nil) })
	t.Setenv("ENVIRONMENT", "development")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.Use(firewall.Middleware(firewall.Default()))
	s := &spy{seen: map[string]int{}}
	r.Use(s.middleware(), gin.Recovery())
	appSvc := &AppServices{cfg: cfg, router: r, pool: up, fosPool: app, dbConnected: true, instanceID: "w01tenancy", startTime: time.Now()}
	h := handlers.NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, services.NewNotificationService(up, services.NewSSEBroadcaster()), nil, nil)
	h.SetWorkspaceService(services.NewWorkspaceService(up))
	h.SetRoleContextService(services.NewRoleContextService(up))
	h.SetInviteService(services.NewWorkspaceInviteService(up))
	h.SetAuditService(services.NewWorkspaceAuditService(up))
	appSvc.handlers = h
	appSvc.jobsHandler = handlers.NewBackgroundJobsHandler(up)
	registerRoutes(appSvc, nil, nil)
	return r, s, owner
}

func seedTenancy(t *testing.T, pool *pgxpool.Pool) *tenancySeed {
	t.Helper()
	ctx := context.Background()
	hex := strings.ReplaceAll(uuid.NewString(), "-", "")[:10]
	s := &tenancySeed{pool: pool, nameA: "tenancy-a-" + hex}
	s.ownerA = fostest.NewUser(t, pool, "ten-owner-a")
	s.wsA = fostest.NewWorkspace(t, pool, s.ownerA, s.nameA)
	s.memberA = fostest.NewUser(t, pool, "ten-member-a")
	fostest.AddMember(t, pool, s.wsA, s.memberA, "member")
	s.ownerB = fostest.NewUser(t, pool, "ten-owner-b")
	s.wsB = fostest.NewWorkspace(t, pool, s.ownerB, "tenancy-b-"+hex)
	for _, ws := range []uuid.UUID{s.wsA, s.wsB} {
		if _, err := pool.Exec(ctx, `SELECT seed_default_workspace_roles($1)`, ws); err != nil {
			t.Fatal(err)
		}
	}
	s.inviteEmail = "a-invitee-" + hex + "@test.invalid"
	s.inviteToken = "a-invite-token-" + hex + uuid.NewString()
	if err := pool.QueryRow(ctx, `INSERT INTO workspace_invites (workspace_id, email, role, token, status, expires_at, invited_by)
		VALUES ($1, $2, 'member', $3, 'pending', now() + interval '7 days', $4) RETURNING id`, s.wsA, s.inviteEmail, s.inviteToken, s.ownerA.ID).Scan(&s.inviteID); err != nil {
		t.Fatal(err)
	}
	s.notifTitle = "A-private-notification-" + hex
	if err := pool.QueryRow(ctx, `INSERT INTO notifications (user_id, workspace_id, type, title, body) VALUES ($1, $2, 'system', $3::text, $3::text) RETURNING id`,
		s.ownerA.ID, s.wsA, s.notifTitle).Scan(&s.notifID); err != nil {
		t.Fatal(err)
	}
	s.onboardMarker = "A-onboarding-" + hex
	if err := pool.QueryRow(ctx, `INSERT INTO onboarding_sessions (user_id, workspace_id, extracted_data) VALUES ($1, $2, jsonb_build_object('company', $3::text)) RETURNING id`,
		s.ownerA.ID, s.wsA, s.onboardMarker).Scan(&s.onboardID); err != nil {
		t.Fatal(err)
	}
	s.stateForA = integrations.GenerateUserState(s.ownerA.ID)
	s.forgedStateForA = fmt.Sprintf(`{"user_id":%q,"timestamp":%q}`, s.ownerA.ID, time.Now().UTC().Format(time.RFC3339))
	n := 0
	s.freshB = func(name string) fostest.User {
		n++
		u := fostest.NewUser(t, pool, fmt.Sprintf("ten-b-%s-%d", name, n))
		fostest.AddMember(t, pool, s.wsB, u, "member")
		return u
	}
	s.markers = []string{s.wsA.String(), s.ownerA.ID, s.ownerA.Email, s.memberA.ID, s.memberA.Email, s.nameA,
		s.inviteToken, s.inviteEmail, s.inviteID.String(), s.notifTitle, s.notifID.String(), s.onboardMarker, s.onboardID.String()}
	return s
}

var caseIP int

// runCase calls one case as B, reports what went wrong and returns the status.
func runCase(t tb, r *gin.Engine, sp *spy, s *tenancySeed, key string, c tenancyCase) int {
	t.Helper()
	method, pattern, _ := strings.Cut(key, " ")
	path := ""
	if c.path != nil {
		path = c.path(s)
	} else {
		path = strings.ReplaceAll(fill(pattern), "{}", s.wsA.String())
	}
	caller := s.ownerB
	if c.caller != nil {
		caller = c.caller(s)
	}
	body := `{}`
	if c.body != nil {
		body = c.body(s)
	}
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(platform.WorkspaceHeader, s.wsA.String()) // B names A's workspace on every call
	req.AddCookie(caller.Cookie())
	// Each case from its own address, so upstream's per-IP limits on the
	// auth routes never answer 429 in place of the handler.
	caseIP++
	req.RemoteAddr = fmt.Sprintf("10.44.%d.%d:4000", caseIP/250, caseIP%250+1)
	w := httptest.NewRecorder()
	if c.stream {
		ctx, cancel := context.WithTimeout(req.Context(), 300*time.Millisecond)
		defer cancel()
		req = req.WithContext(ctx)
	}
	r.ServeHTTP(w, req)
	rawPath, _, _ := strings.Cut(path, "?")
	if !sp.reached(method, rawPath) {
		t.Errorf("%s: %s %s never got past the firewall (%d); the case proves nothing", key, method, path, w.Code)
	}
	if c.kind == kindRefuse && w.Code != http.StatusForbidden && w.Code != http.StatusNotFound {
		t.Errorf("%s: B with A's ids got %d %s, want 403 or 404", key, w.Code, truncate(w.Body.String()))
	}
	// A server error is never an answer here; 503 means "not configured on
	// this install" (Google sign-in, reset mail), which is honest, not a leak.
	if w.Code == http.StatusTooManyRequests {
		t.Errorf("%s: 429, a rate limit answered instead of the handler; the case proves nothing", key)
	}
	if w.Code >= 500 && !(w.Code == http.StatusServiceUnavailable && c.kind != kindRefuse) {
		t.Errorf("%s: %d %s (a refusal must be a 4xx, never a server error)", key, w.Code, truncate(w.Body.String()))
	}
	out := w.Body.String() + fmt.Sprint(w.Header())
	for _, m := range s.markers {
		if m != "" && strings.Contains(out, m) {
			t.Errorf("%s: the answer to B carries A's %q", key, m)
		}
	}
	if c.after != nil {
		c.after(t, s, w)
	}
	return w.Code
}

func truncate(s string) string {
	if len(s) > 200 {
		return s[:200] + "..."
	}
	return s
}

func TestUpstreamTenancyCoversAllowList(t *testing.T) {
	r, sp, pool := tenancyRouter(t)
	cases := upstreamTenancyCases(r)
	allow := firewall.Default()
	missing, stale := coverage(r.Routes(), allow, cases, conditionalRoutes)
	if len(missing) > 0 {
		t.Errorf("allow-listed upstream routes with no tenancy case (add one in the same commit as the allow-list entry): %v", missing)
	}
	if len(stale) > 0 {
		t.Errorf("tenancy cases for routes the firewall no longer allows or nothing registers: %v", stale)
	}
	for k, c := range cases {
		if c.why == "" || (c.kind != kindRefuse && c.kind != kindOwn && c.kind != kindPublic) {
			t.Errorf("%s: case without a reason or kind", k)
		}
	}
	// Every allow-listed upstream route with an id or a workspace in its
	// path is a refuse case.
	for k, c := range cases {
		if strings.Contains(k, "{}") && c.kind != kindRefuse {
			t.Errorf("%s takes an id but its case is %s, not refuse", k, c.kind)
		}
	}

	s := seedTenancy(t, pool)
	registered := map[string]bool{}
	for _, rt := range r.Routes() {
		registered[firewall.Key(rt.Method, rt.Path)] = true
	}
	keys := make([]string, 0, len(cases))
	for k := range cases {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	ran := 0
	for _, k := range keys {
		if !registered[k] {
			continue // conditional (VAPID push), not mounted on this router
		}
		ran++
		code := runCase(t, r, sp, s, k, cases[k])
		t.Logf("%-7s %-58s %d", cases[k].kind, k, code)
	}
	// A is unharmed overall, and A still reads its own rows (the suite
	// isn't passing because nothing works).
	for _, f := range []func(tb, *tenancySeed, *httptest.ResponseRecorder){memberAStillMember, inviteStillPending, notifStillUnread, membersOfA, invitesOfA} {
		f(t, s, nil)
	}
	if w := send(r, http.MethodGet, "/api/v1/workspaces/"+s.wsA.String()+"/members", s.ownerA, s.wsA, nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), s.memberA.ID) {
		t.Errorf("A's owner can't read A's members: %d", w.Code)
	}
	if w := send(r, http.MethodGet, "/api/v1/onboarding/sessions/"+s.onboardID.String(), s.ownerA, s.wsA, nil); w.Code != http.StatusOK {
		t.Errorf("A's owner can't read A's onboarding session: %d", w.Code)
	}
	if w := send(r, http.MethodPost, "/api/v1/notifications/"+s.notifID.String()+"/read", s.ownerA, s.wsA, nil); w.Code != http.StatusOK {
		t.Errorf("A marks its own notification read: %d %s", w.Code, w.Body.String())
	}
	// The signed state still works for its own user: the callback gets past
	// the state check (then fails on the code exchange, which it never
	// reaches with a forged state).
	if got := integrations.ExtractUserIDFromState(s.stateForA); got != s.ownerA.ID {
		t.Errorf("a signed state doesn't name its user: %q", got)
	}
	if got := integrations.ExtractUserIDFromState(s.forgedStateForA); got != "" {
		t.Errorf("an unsigned state names %q", got)
	}
	tampered := strings.Replace(s.stateForA, s.ownerA.ID, s.ownerB.ID, 1)
	if got := integrations.ExtractUserIDFromState(tampered); got != "" {
		t.Errorf("a re-pointed signed state names %q", got)
	}
	t.Logf("%d upstream routes allowed, %d cases run as workspace B against A", len(cases), ran)
	if ran < 40 {
		t.Fatalf("only %d cases ran", ran)
	}
}

func TestUpstreamTenancySuiteCatchesMissingCase(t *testing.T) {
	r, sp, pool := tenancyRouter(t)
	cases := upstreamTenancyCases(r)
	allow := firewall.Default()

	// 1. A remount without a case: a route added to the allow-list (as a
	// W13 remount would) and registered is reported missing.
	extra := gin.New()
	extra.GET("/api/v1/crm/deals/:id", func(c *gin.Context) {})
	extra.GET("/api/v1/tasks/:id", func(c *gin.Context) {})
	routes := append(r.Routes(), extra.Routes()...)
	widened := firewall.List{}
	for k, v := range allow {
		widened[k] = v
	}
	widened[firewall.Key(http.MethodGet, "/api/v1/tasks/:id")] = "a hypothetical remount"
	missing, _ := coverage(routes, widened, cases, conditionalRoutes)
	if len(missing) != 1 || missing[0] != "GET /api/v1/tasks/{}" {
		t.Errorf("a remounted route with no case: missing %v, want [GET /api/v1/tasks/{}]", missing)
	}
	// A removed path stays covered by the firewall: CRM is on firewall.Removed,
	// so even an allow-list entry for it isn't a route needing a case.
	widened[firewall.Key(http.MethodGet, "/api/v1/crm/deals/:id")] = "a mistaken entry"
	if missing, _ := coverage(routes, widened, cases, conditionalRoutes); len(missing) != 1 {
		t.Errorf("a removed path counted as allowed: %v", missing)
	}

	// 2. A case deleted from the suite is reported missing.
	trimmed := map[string]tenancyCase{}
	for k, v := range cases {
		trimmed[k] = v
	}
	delete(trimmed, "PUT /api/v1/workspaces/{}/members/{}")
	if missing, _ := coverage(r.Routes(), allow, trimmed, conditionalRoutes); len(missing) != 1 || missing[0] != "PUT /api/v1/workspaces/{}/members/{}" {
		t.Errorf("a deleted case: missing %v", missing)
	}
	// 3. A case for a route the allow-list dropped is reported stale.
	narrowed := firewall.List{}
	for k, v := range allow {
		narrowed[k] = v
	}
	delete(narrowed, "GET /api/v1/onboarding/status")
	if _, stale := coverage(r.Routes(), narrowed, cases, conditionalRoutes); len(stale) != 1 || stale[0] != "GET /api/v1/onboarding/status" {
		t.Errorf("a stale case: stale %v", stale)
	}

	// 4. The runner catches a handler that leaks: a refuse case on a route
	// that answers B with A's data fails, and so does one that answers 200.
	s := seedTenancy(t, pool)
	leaky := gin.New()
	leakSpy := &spy{seen: map[string]int{}}
	leaky.Use(leakSpy.middleware())
	leaky.GET("/api/v1/leaky/:id", func(c *gin.Context) { c.String(http.StatusOK, "members of "+s.nameA) })
	leaky.GET("/api/v1/silent/:id", func(c *gin.Context) { c.String(http.StatusOK, "ok") })
	leaky.POST("/api/v1/mutating/:id", func(c *gin.Context) {
		_, _ = s.pool.Exec(context.Background(), `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2`, s.wsA, s.memberA.ID)
		c.Status(http.StatusForbidden)
	})
	for key, want := range map[string]string{
		"GET /api/v1/leaky/{}":     "carries A's",
		"GET /api/v1/silent/{}":    "want 403 or 404",
		"POST /api/v1/mutating/{}": "A's state changed",
	} {
		ft := &failRecorder{}
		c := tenancyCase{kind: kindRefuse, why: "probe", after: memberAStillMember}
		runCase(ft, leaky, leakSpy, s, key, c)
		if !ft.contains(want) {
			t.Errorf("%s: the runner didn't fail with %q (got %v)", key, want, ft.msgs)
		}
	}
	// Restore A's member for anything after.
	_, _ = s.pool.Exec(context.Background(), `UPDATE workspace_members SET role = 'member' WHERE workspace_id = $1 AND user_id = $2`, s.wsA, s.memberA.ID)

	// 5. The real suite's refuse cases do refuse: one is re-run here.
	runCase(t, r, sp, s, "GET /api/v1/workspaces/{}/members", cases["GET /api/v1/workspaces/{}/members"])
}

// failRecorder collects failures instead of failing the test.
type failRecorder struct{ msgs []string }

func (f *failRecorder) Helper() {}
func (f *failRecorder) Errorf(format string, args ...any) {
	f.msgs = append(f.msgs, fmt.Sprintf(format, args...))
}
func (f *failRecorder) contains(s string) bool {
	for _, m := range f.msgs {
		if strings.Contains(m, s) {
			return true
		}
	}
	return false
}
