package founderos_test

// FounderOS 2.1 W01-SEC-06e: sensitive routes need a fresh sign-in. The
// named routes carry FreshAuth in the real route table (and every export
// does, so a new one can't slip past); on a session signed in more than ten
// minutes ago each answers 401 reauth_required before its handler; a re-auth
// on that session (with MFA, for a user who has it) lets it through, and a
// re-auth on another session doesn't.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// freshAuthRoutes are W01-SEC-06e's named routes.
var freshAuthRoutes = []string{
	"POST /api/v1/fos/settings/danger/transfer-ownership", // owner transfer
	"POST /api/v1/fos/settings/danger/delete-workspace",   // workspace delete
	"PATCH /api/v1/fos/settings/members/:userId",          // member role change
	"PUT /api/v1/fos/connections/:slug/secrets",           // connection secret save
	"DELETE /api/v1/fos/connections/:slug/secrets/:field", // and remove
	"GET /api/v1/fos/usage/export",                        // exports
	"GET /api/v1/fos/studio/tracker/export",
	"DELETE /api/v1/fos/account/mfa/totp",         // turning MFA off
	"POST /api/v1/fos/account/mfa/recovery-codes", // new recovery codes
}

func TestSensitiveRoutesNeedFreshAuth(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("SECRET_KEY", "w01-fresh-auth-secret-0123456789abcdef")
	owner := fostest.DB(t)
	app := fostest.AppFor(t, owner)
	cfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "w01-fresh"
	d := founderos.Build(cfg, app, nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, owner)), d)

	// The named routes are flagged, and every export is.
	flagged := map[string]bool{}
	for _, r := range d.Routes.All() {
		key := r.Method + " " + r.Path
		if r.FreshAuth {
			flagged[key] = true
		}
		if strings.Contains(r.Path, "export") && !r.FreshAuth {
			t.Errorf("%s is an export without FreshAuth", key)
		}
	}
	for _, k := range freshAuthRoutes {
		if !flagged[k] {
			t.Errorf("%s isn't flagged FreshAuth", k)
		}
	}
	if len(flagged) != len(freshAuthRoutes) {
		t.Errorf("%d FreshAuth routes, want exactly the %d named: %v", len(flagged), len(freshAuthRoutes), flagged)
	}

	u := fostest.NewUser(t, owner, "fresh-owner")
	ws := fostest.NewWorkspace(t, owner, u, "fresh")
	other := fostest.NewUser(t, owner, "fresh-member")
	fostest.AddMember(t, owner, ws, other, "member")
	ctx := context.Background()
	hash := middleware.HashToken(u.Token)
	age := func(minutes int) {
		t.Helper()
		if _, err := owner.Exec(ctx, `UPDATE session SET "createdAt" = now() - make_interval(mins => $2) WHERE token = $1`, hash, minutes); err != nil {
			t.Fatal(err)
		}
	}
	call := func(key string) *httptest.ResponseRecorder {
		method, path, _ := strings.Cut(key, " ")
		path = strings.NewReplacer(":userId", other.ID, ":slug", "attio", ":field", "ATTIO_API_KEY").Replace(path)
		var body *strings.Reader
		if method == http.MethodGet || method == http.MethodDelete {
			body = strings.NewReader("")
		} else {
			body = strings.NewReader(`{}`)
		}
		req := httptest.NewRequest(method, path, body)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(platform.WorkspaceHeader, ws.String())
		req.AddCookie(u.Cookie())
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		return w
	}
	reauthCode := func(w *httptest.ResponseRecorder) bool {
		return w.Code == http.StatusUnauthorized && strings.Contains(w.Body.String(), `"reauth_required"`)
	}

	// Turning MFA off really runs once the gate passes, so it is called
	// through only once, last.
	const removeMFA = "DELETE /api/v1/fos/account/mfa/totp"
	passing := func() []string {
		var out []string
		for _, k := range freshAuthRoutes {
			if k != removeMFA {
				out = append(out, k)
			}
		}
		return out
	}
	// A session signed in a minute ago is fresh: no route asks again.
	age(1)
	for _, k := range passing() {
		if w := call(k); reauthCode(w) {
			t.Errorf("%s on a fresh sign-in: %d %s", k, w.Code, w.Body)
		}
	}
	// Eleven minutes old: every one of them is 401 reauth_required, and
	// nothing else is.
	age(11)
	for _, k := range freshAuthRoutes {
		if w := call(k); !reauthCode(w) {
			t.Errorf("%s on a stale sign-in: %d %s, want 401 reauth_required", k, w.Code, w.Body)
		}
	}
	if w := call("GET /api/v1/fos/settings/members"); w.Code != http.StatusOK {
		t.Fatalf("an ordinary route on a stale sign-in: %d %s", w.Code, w.Body)
	}
	m := platform.MFAOf(d)
	// A re-auth without a code doesn't count for a user with MFA (the seed
	// gives every user a verified factor).
	if ok, err := m.RecordReauth(ctx, u.ID, hash, false); err != nil || !ok {
		t.Fatalf("record re-auth: %v %v", ok, err)
	}
	if w := call(freshAuthRoutes[0]); !reauthCode(w) {
		t.Fatalf("a password-only re-auth for a user with MFA: %d %s", w.Code, w.Body)
	}
	// A re-auth on another session of the same user doesn't count either.
	second := fostest.NewUser(t, owner, "fresh-second")
	if _, err := owner.Exec(ctx, `UPDATE session SET "userId" = $1 WHERE token = $2`, u.ID, middleware.HashToken(second.Token)); err != nil {
		t.Fatal(err)
	}
	if ok, err := m.RecordReauth(ctx, u.ID, middleware.HashToken(second.Token), true); err != nil || !ok {
		t.Fatalf("record re-auth on the second session: %v %v", ok, err)
	}
	if w := call(freshAuthRoutes[0]); !reauthCode(w) {
		t.Fatalf("a re-auth on another session: %d %s", w.Code, w.Body)
	}
	// Another user's session can't be marked as this user's.
	if ok, _ := m.RecordReauth(ctx, other.ID, hash, true); ok {
		t.Fatal("a re-auth was recorded on someone else's session")
	}
	// A re-auth with a code on this session: through, for ten minutes.
	if ok, err := m.RecordReauth(ctx, u.ID, hash, true); err != nil || !ok {
		t.Fatalf("record re-auth: %v %v", ok, err)
	}
	for _, k := range passing() {
		if w := call(k); reauthCode(w) {
			t.Errorf("%s after a re-auth: %d %s", k, w.Code, w.Body)
		}
	}
	if _, err := owner.Exec(ctx, `UPDATE fos_auth_reauth SET reauthed_at = now() - interval '11 minutes' WHERE session_token_sha256 = $1`, hash); err != nil {
		t.Fatal(err)
	}
	if w := call(freshAuthRoutes[0]); !reauthCode(w) {
		t.Fatalf("a re-auth eleven minutes old: %d %s", w.Code, w.Body)
	}
	// Re-authed again: turning MFA off goes through (and the owner is then
	// sent to set it up again by RequireWorkspace).
	if ok, err := m.RecordReauth(ctx, u.ID, hash, true); err != nil || !ok {
		t.Fatalf("record re-auth: %v %v", ok, err)
	}
	if w := call(removeMFA); w.Code != http.StatusNoContent {
		t.Fatalf("%s after a re-auth: %d %s", removeMFA, w.Code, w.Body)
	}
}
