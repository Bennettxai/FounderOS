package security_test

// W01-SEC-16a, 16b: the minimal security event log (one row per event, the
// real paths that write them) and its append-only guarantee. W01-SEC-06f:
// sign-up doesn't say whether an email has an account.

import (
	"bytes"
	"context"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/middleware"
	"golang.org/x/crypto/bcrypt"
)

func (e *acctEnv) lastEvents() string {
	rows, err := e.owner.Query(context.Background(), `SELECT action || ' ' || coalesce(target_id, '') || ' ' || detail::text FROM fos_security_events ORDER BY occurred_at DESC LIMIT 4`)
	if err != nil {
		return err.Error()
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		_ = rows.Scan(&s)
		out = append(out, s)
	}
	return strings.Join(out, "; ")
}

func (e *acctEnv) eventCounts() map[string]int {
	e.t.Helper()
	// The workspace's OptimalEngine link mints its own key in the background
	// (links repair, a real key_created of its own, at a time no step
	// controls); it isn't counted against a step.
	rows, err := e.owner.Query(context.Background(), `SELECT action, count(*) FROM fos_security_events WHERE coalesce(target_id, '') <> 'oe/workspace_key' GROUP BY 1`)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var a string
		var n int
		_ = rows.Scan(&a, &n)
		out[a] = n
	}
	return out
}

// expectEvents runs step and checks that it wrote exactly want (action ->
// rows) to the log and nothing else.
func (e *acctEnv) expectEvents(name string, want map[security.Action]int, step func()) {
	e.t.Helper()
	before := e.eventCounts()
	step()
	after := e.eventCounts()
	got := map[string]int{}
	for a, n := range after {
		if d := n - before[a]; d != 0 {
			got[a] = d
		}
	}
	exp := map[string]int{}
	for a, n := range want {
		exp[string(a)] = n
	}
	if len(got) != len(exp) {
		e.t.Fatalf("%s: wrote %v, want %v (%s)", name, got, exp, e.lastEvents())
	}
	for a, n := range exp {
		if got[a] != n {
			e.t.Fatalf("%s: wrote %v, want %v (%s)", name, got, exp, e.lastEvents())
		}
	}
}

func TestEachSecurityEventWritesOneRow(t *testing.T) {
	e := newAcctEnv(t, security.SignupOpen)
	ctx := context.Background()
	began := time.Now().Add(-time.Second)

	// The database's list of actions is the Go list.
	var def string
	if err := e.owner.QueryRow(ctx, `SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
		WHERE t.relname = 'fos_security_events' AND pg_get_constraintdef(c.oid) LIKE '%action%'`).Scan(&def); err != nil {
		t.Fatal(err)
	}
	var inDB []string
	for _, m := range regexp.MustCompile(`'([a-z_]+)'::text`).FindAllStringSubmatch(def, -1) {
		inDB = append(inDB, m[1])
	}
	var inGo []string
	for _, a := range security.Actions {
		inGo = append(inGo, string(a))
	}
	sort.Strings(inDB)
	sort.Strings(inGo)
	if strings.Join(inDB, ",") != strings.Join(inGo, ",") {
		t.Fatalf("actions: database %v, Go %v", inDB, inGo)
	}

	covered := map[security.Action]bool{}
	run := func(name string, want map[security.Action]int, step func()) {
		e.expectEvents(name, want, step)
		for a := range want {
			covered[a] = true
		}
	}
	one := func(a security.Action) map[security.Action]int { return map[security.Action]int{a: 1} }

	owner := e.signUp("Owner")
	run("sign_in", one(security.ActSignIn), func() {
		if r := e.signIn(owner); r.code != http.StatusOK {
			t.Fatalf("sign in: %d %s", r.code, r.body)
		}
	})
	run("sign_in_failed", one(security.ActSignInFailed), func() {
		bad := owner
		bad.password = "Wrong-Horse-9-battery"
		if r := e.signIn(bad); r.code != http.StatusUnauthorized {
			t.Fatalf("wrong password: %d", r.code)
		}
	})
	run("sign_in_failed (no such account)", one(security.ActSignInFailed), func() {
		ghost := account{email: "nobody-" + uuid.NewString()[:6] + "@w01.test", password: "Whatever-9-x"}
		if r := e.signIn(ghost); r.code != http.StatusUnauthorized {
			t.Fatalf("no such account: %d", r.code)
		}
	})
	var secret []byte
	var codes []string
	run("mfa enrol", map[security.Action]int{security.ActMFAEnrolled: 1, security.ActMFACodesCreated: 1}, func() {
		secret, codes = e.enrol(owner)
	})
	run("mfa_challenge_failed", one(security.ActMFAChallengeFailed), func() {
		ch, _ := e.signIn(owner).json(t)["challenge"].(string)
		if r := e.do(http.MethodPost, "/api/v1/fos/auth/mfa/verify", nil, uuid.Nil, map[string]string{"challenge": ch, "code": "000000"}); r.code != http.StatusBadRequest {
			t.Fatalf("wrong code: %d", r.code)
		}
	})
	run("mfa_recovery_code_used and the sign-in", map[security.Action]int{security.ActMFACodeUsed: 1, security.ActSignIn: 1}, func() {
		ch, _ := e.signIn(owner).json(t)["challenge"].(string)
		r := e.do(http.MethodPost, "/api/v1/fos/auth/mfa/verify", nil, uuid.Nil, map[string]string{"challenge": ch, "code": codes[0]})
		if r.code != http.StatusNoContent {
			t.Fatalf("recovery code: %d %s", r.code, r.body)
		}
		owner.cookie = r.sessionCookie()
	})
	run("mfa_recovery_codes_created", one(security.ActMFACodesCreated), func() {
		if r := e.do(http.MethodPost, "/api/v1/fos/account/mfa/recovery-codes", owner.cookie, uuid.Nil, map[string]string{}); r.code != http.StatusOK {
			t.Fatalf("new codes: %d %s", r.code, r.body)
		}
	})
	run("reauth_failed", one(security.ActReauthFailed), func() {
		if r := e.do(http.MethodPost, "/api/v1/fos/account/reauth", owner.cookie, uuid.Nil, map[string]string{"password": "nope", "code": "000000"}); r.code != http.StatusBadRequest {
			t.Fatalf("wrong re-auth: %d %s", r.code, r.body)
		}
	})
	e.clk.step()
	run("reauth", one(security.ActReauth), func() {
		if r := e.do(http.MethodPost, "/api/v1/fos/account/reauth", owner.cookie, uuid.Nil, map[string]string{"password": owner.password, "code": security.TOTP(secret, e.clk.now())}); r.code != http.StatusNoContent {
			t.Fatalf("re-auth: %d %s", r.code, r.body)
		}
	})

	// Workspace events, as the (now enrolled) owner.
	member := fostest.NewUser(t, e.owner, "member")
	fostest.AddMember(t, e.owner, owner.ws, member, "member")
	run("role_changed", one(security.ActRoleChanged), func() {
		if r := e.do(http.MethodPatch, "/api/v1/fos/settings/members/"+member.ID, owner.cookie, owner.ws, map[string]string{"role": "manager"}); r.code != http.StatusOK {
			t.Fatalf("role change: %d %s", r.code, r.body)
		}
	})
	put := func(v string) {
		if r := e.do(http.MethodPut, "/api/v1/fos/connections/attio/secrets", owner.cookie, owner.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": v}}); r.code != http.StatusOK {
			t.Fatalf("save key: %d %s", r.code, r.body)
		}
	}
	// The workspace's OptimalEngine link mints its own key in the background
	// (links repair, against the fake): a real key_created of its own. Let
	// it land first, so the steps below count only their own rows.
	_ = e.do(http.MethodGet, "/api/v1/fos/connections", owner.cookie, owner.ws, nil)
	for i := 0; i < 50 && e.count(`SELECT count(*) FROM fos_security_events WHERE target_id = 'oe/workspace_key'`) == 0; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	run("key_created", one(security.ActKeyCreated), func() { put("attio-key-one-123456") })
	run("key_replaced", one(security.ActKeyReplaced), func() { put("attio-key-two-123456") })
	run("key_deleted", one(security.ActKeyDeleted), func() {
		if r := e.do(http.MethodDelete, "/api/v1/fos/connections/attio/secrets/ATTIO_API_KEY", owner.cookie, owner.ws, map[string]bool{"confirm": true}); r.code != http.StatusNoContent {
			t.Fatalf("delete key: %d %s", r.code, r.body)
		}
	})
	if err := e.d.Approvals.RegisterKind(platform.ApprovalKind{Name: "w01.event_test", Class: platform.ClassWrite,
		Execute: func(context.Context, platform.Approval) (any, error) { return nil, nil }}); err != nil {
		t.Fatal(err)
	}
	ask := func() platform.Approval {
		ap, err := e.d.Approvals.Request(platform.WithScope(ctx, platform.Scope{WorkspaceID: owner.ws, Actor: platform.ActorAgent, ActorID: "agent"}),
			platform.ApprovalRequest{Kind: "w01.event_test", Summary: "Do the thing"})
		if err != nil {
			t.Fatal(err)
		}
		return ap
	}
	run("approval_approved", one(security.ActApprovalApproved), func() {
		ap := ask()
		if r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", owner.cookie, owner.ws, map[string]any{}, "Idempotency-Key", ap.ID.String()); r.code != http.StatusOK {
			t.Fatalf("approve: %d %s", r.code, r.body)
		}
	})
	run("approval_rejected", one(security.ActApprovalRejected), func() {
		ap := ask()
		if r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/reject", owner.cookie, owner.ws, map[string]any{"reason": "Not now"}, "Idempotency-Key", ap.ID.String()); r.code != http.StatusOK {
			t.Fatalf("reject: %d %s", r.code, r.body)
		}
	})
	run("export", one(security.ActExport), func() {
		if r := e.do(http.MethodGet, "/api/v1/fos/usage/export", owner.cookie, owner.ws, nil); r.code != http.StatusOK {
			t.Fatalf("export: %d %s", r.code, r.body)
		}
	})
	run("demo_egress_refused", one(security.ActDemoEgressRefused), func() {
		demo := fostest.NewDemoWorkspace(t, e.owner, fostest.User{ID: owner.id}, owner.ws)
		platform.NoteDemoWorkspace(demo)
		dctx := platform.WithScope(ctx, platform.Scope{WorkspaceID: demo, Actor: platform.ActorSystem, ActorID: "w01.test", Demo: true})
		req, _ := http.NewRequestWithContext(dctx, http.MethodGet, "https://egress.example.invalid/", nil)
		if resp, err := platform.OutboundClient("fetch", 2*time.Second).Do(req); err == nil {
			resp.Body.Close()
			t.Fatal("a demo scope reached outside")
		}
	})
	run("password_reset", one(security.ActPasswordReset), func() {
		tok := "w01-reset-" + uuid.NewString()
		if _, err := e.owner.Exec(ctx, `INSERT INTO verification (id, identifier, value, "expiresAt") VALUES ($1, $2, $3, now() + interval '1 hour')`,
			uuid.NewString(), "password-reset:"+owner.id, middleware.HashToken(tok)); err != nil {
			t.Fatal(err)
		}
		if r := e.do(http.MethodPost, "/api/v1/auth/reset-password", nil, uuid.Nil, map[string]string{"token": tok, "newPassword": "Another-Horse-9-battery"}); r.code != http.StatusOK {
			t.Fatalf("reset: %d %s", r.code, r.body)
		}
	})
	// mfa_removed last (the reset revoked the owner's sessions; sign in again).
	owner.password = "Another-Horse-9-battery"
	e.clk.step()
	ch, _ := e.signIn(owner).json(t)["challenge"].(string)
	if r := e.do(http.MethodPost, "/api/v1/fos/auth/mfa/verify", nil, uuid.Nil, map[string]string{"challenge": ch, "code": security.TOTP(secret, e.clk.now())}); r.code == http.StatusNoContent {
		owner.cookie = r.sessionCookie()
	} else {
		t.Fatalf("sign in after reset: %d %s", r.code, r.body)
	}
	run("mfa_removed", one(security.ActMFARemoved), func() {
		if r := e.do(http.MethodDelete, "/api/v1/fos/account/mfa/totp", owner.cookie, uuid.Nil, nil); r.code != http.StatusNoContent {
			t.Fatalf("remove: %d %s", r.code, r.body)
		}
	})

	for _, a := range security.Actions {
		if !covered[a] {
			t.Errorf("no real path in this test wrote %s", a)
		}
	}

	// Account events are install rows; workspace events carry the workspace.
	install := map[string]bool{"sign_in": true, "sign_in_failed": true, "mfa_challenge_failed": true, "mfa_enrolled": true, "mfa_removed": true,
		"mfa_recovery_codes_created": true, "mfa_recovery_code_used": true, "reauth": true, "reauth_failed": true, "password_reset": true}
	rows, err := e.owner.Query(ctx, `SELECT action, workspace_id IS NULL, coalesce(ip, ''), detail::text FROM fos_security_events WHERE occurred_at >= $1`, began)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var act, ip, detail string
		var isInstall bool
		_ = rows.Scan(&act, &isInstall, &ip, &detail)
		if isInstall != install[act] {
			t.Errorf("%s: install row %v, want %v", act, isInstall, install[act])
		}
		if act != "demo_egress_refused" && ip != "192.0.2.44" {
			t.Errorf("%s: ip %q, want the client's", act, ip)
		}
		for _, leak := range []string{owner.password, "attio-key", codes[1], string(secret)} {
			if strings.Contains(detail, leak) {
				t.Errorf("%s: detail carries a secret: %s", act, detail)
			}
		}
	}
	rows.Close()

	// fos_app reads only its workspace's rows, never an install row.
	var seen, installSeen int
	if err := platform.WithWorkspaceTx(platform.WithScope(ctx, platform.Scope{WorkspaceID: owner.ws, Actor: platform.ActorSystem, ActorID: "t"}), e.app,
		func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE workspace_id IS NULL) FROM fos_security_events`).Scan(&seen, &installSeen)
		}); err != nil {
		t.Fatal(err)
	}
	if seen == 0 || installSeen != 0 {
		t.Fatalf("fos_app in the owner's workspace sees %d rows, %d of them install rows", seen, installSeen)
	}
	var none int
	if err := e.app.QueryRow(ctx, `SELECT count(*) FROM fos_security_events`).Scan(&none); err != nil || none != 0 {
		t.Fatalf("fos_app with no workspace sees %d rows (%v)", none, err)
	}
}

func TestSecurityEventsAppendOnly(t *testing.T) {
	owner := fostest.DB(t)
	app, up := fostest.AppFor(t, owner), fostest.UpstreamFor(t, owner)
	ctx := context.Background()
	u := fostest.NewUser(t, owner, "append")
	ws := fostest.NewWorkspace(t, owner, u, "append")
	other := fostest.NewWorkspace(t, owner, fostest.NewUser(t, owner, "append-b"), "append-b")
	sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: platform.RoleOwner})
	if err := platform.RecordSecurityEvent(sc, app, security.Event{Action: security.ActRoleChanged, TargetKind: "member", TargetID: "x"}); err != nil {
		t.Fatal(err)
	}
	if err := security.RecordInstall(ctx, app, security.Event{Action: security.ActSignIn, ActorUser: u.ID}); err != nil {
		t.Fatal(err)
	}

	inWS := func(q string, args ...any) error {
		return platform.WithWorkspaceTx(sc, app, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, q, args...)
			return err
		})
	}
	denied := func(what string, err error) {
		t.Helper()
		if err == nil {
			t.Fatalf("%s: allowed", what)
		}
	}
	// fos_app: no UPDATE, no DELETE, no TRUNCATE, in its own workspace.
	denied("fos_app UPDATE", inWS(`UPDATE fos_security_events SET outcome = 'error'`))
	denied("fos_app DELETE", inWS(`DELETE FROM fos_security_events`))
	denied("fos_app TRUNCATE", inWS(`TRUNCATE fos_security_events`))
	// fos_app can only add its own workspace's rows: not an install row
	// (that is fos_record_install_event's), not another workspace's.
	denied("fos_app inserts an install row", inWS(`INSERT INTO fos_security_events (workspace_id, actor_kind, action, outcome) VALUES (NULL, 'system', 'sign_in', 'ok')`))
	denied("fos_app inserts another workspace's row", inWS(`INSERT INTO fos_security_events (workspace_id, actor_kind, action, outcome) VALUES ($1, 'system', 'role_changed', 'ok')`, other))
	// bos_app: nothing at all.
	for _, q := range []string{`SELECT count(*) FROM fos_security_events`, `UPDATE fos_security_events SET outcome = 'error'`,
		`DELETE FROM fos_security_events`, `INSERT INTO fos_security_events (workspace_id, actor_kind, action, outcome) VALUES (NULL, 'system', 'sign_in', 'ok')`} {
		_, err := up.Exec(ctx, q)
		if err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Fatalf("bos_app %q: %v", q, err)
		}
	}
	// Not even the owner: the trigger refuses UPDATE, DELETE and TRUNCATE.
	for _, q := range []string{`UPDATE fos_security_events SET outcome = 'error'`, `DELETE FROM fos_security_events`, `TRUNCATE fos_security_events`} {
		_, err := owner.Exec(ctx, q)
		if err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Fatalf("owner %q: %v", q, err)
		}
	}
	// Both rows are still there, unchanged.
	var n int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM fos_security_events WHERE (workspace_id = $1 AND action = 'role_changed') OR (workspace_id IS NULL AND actor_user_id = $2 AND action = 'sign_in') AND outcome = 'ok'`, ws, u.ID).Scan(&n); err != nil || n != 2 {
		t.Fatalf("rows after the refusals: %d (%v)", n, err)
	}
	// The install writer returns nothing to read back with.
	var rt string
	if err := owner.QueryRow(ctx, `SELECT pg_get_function_result('fos_record_install_event'::regproc)`).Scan(&rt); err != nil || rt != "void" {
		t.Fatalf("fos_record_install_event returns %q (%v)", rt, err)
	}
}

func TestSignUpDoesNotRevealAccounts(t *testing.T) {
	owner := fostest.FreshInstall(t, "w01sixf")
	e := newAcctEnvOn(t, owner)
	first := e.signUp("First") // the first account on an empty install
	users := func() int { return e.count(`SELECT count(*) FROM "user"`) }
	nUsers := users()

	bodyOf := func(email, invite string) (res, time.Duration) {
		start := time.Now()
		r := e.do(http.MethodPost, "/api/v1/auth/sign-up/email", nil, uuid.Nil, map[string]string{"email": email, "password": "Correct-Horse-9-battery", "name": "Someone", "invite": invite})
		return r, time.Since(start)
	}
	_ = bcrypt.DefaultCost
	fresh := func() string { return "new-" + uuid.NewString()[:8] + "@w01.test" }
	// A real-looking invite token for a workspace that exists, with a wrong secret.
	badInvite := first.ws.String() + ".AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	good := invite(t, owner, first.ws, nil, "")
	cases := map[string][2]string{
		"an existing email with a valid invite": {first.email, good},
		"an existing email, other case, valid":  {strings.ToUpper(first.email), good},
		"an existing email":                     {first.email, ""},
		"an existing email, other case":         {strings.ToUpper(first.email), ""},
		"an existing email with an invite":      {first.email, badInvite},
		"a new email with an invalid invite":    {fresh(), badInvite},
		"a new email with no invite":            {fresh(), ""},
		"a new email with a garbage invite":     {fresh(), "not-an-invite"},
	}
	var ref []byte
	for name, c := range cases {
		hashes := handlers.SignUpHashCount()
		r, _ := bodyOf(c[0], c[1])
		if r.code != http.StatusForbidden || r.errCode(t) != "cannot_sign_up" || r.sessionCookie() != nil {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
		if ref == nil {
			ref = r.body
		} else if !bytes.Equal(ref, r.body) {
			t.Fatalf("%s: body %s, other refusals %s", name, r.body, ref)
		}
		// Every refusal pays for exactly one bcrypt hash, as a sign-up that
		// goes ahead does, so its timing can't tell an existing account from
		// a bad invite.
		if n := handlers.SignUpHashCount() - hashes; n != 1 {
			t.Fatalf("%s: %d bcrypt hashes, want 1", name, n)
		}
	}
	hashes := handlers.SignUpHashCount()
	if _, ok := e.signUpWith(fresh(), good); !ok || handlers.SignUpHashCount()-hashes != 1 {
		t.Fatal("a sign-up that goes ahead doesn't hash once")
	}
	nUsers++
	if users() != nUsers {
		t.Fatal("a refused sign-up made an account")
	}
	// The 409 that named existing accounts is gone.
	if r, _ := bodyOf(first.email, ""); r.code == http.StatusConflict {
		t.Fatal("sign-up still answers 409 for an existing email")
	}
}
