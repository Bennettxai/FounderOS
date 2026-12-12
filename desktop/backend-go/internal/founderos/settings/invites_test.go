package settings_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

func mustInvite(t *testing.T, e *env, u *fostest.User, ws uuid.UUID, body map[string]any) settings.CreatedInvite {
	t.Helper()
	r := e.do("POST", base+"/invites", u, ws, body)
	want(t, r, 201)
	var c settings.CreatedInvite
	r.json(t, &c)
	return c
}

func tokenOf(link string) string { return strings.TrimPrefix(link, settings.InviteLinkScheme) }

func TestInviteStoredAsSHA256(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-sha")
	c := mustInvite(t, e, &a.manager, a.ws, map[string]any{"role": "member", "note": "for Sam"})
	if !strings.HasPrefix(c.Link, "founderos://join/"+a.ws.String()+".") {
		t.Fatalf("link %q", c.Link)
	}
	_, secret, _ := strings.Cut(tokenOf(c.Link), ".")
	raw, err := base64.RawURLEncoding.DecodeString(secret)
	if err != nil || len(raw) != 32 {
		t.Fatalf("secret %q is not 32 random bytes", secret)
	}
	sum := sha256.Sum256(raw)
	var stored []byte
	if err := e.pool.QueryRow(context.Background(), `SELECT token_sha256 FROM fos_invites WHERE id = $1`, c.ID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(stored, sum[:]) {
		t.Fatal("stored hash is not sha256 of the secret")
	}
	// The secret appears nowhere in the database row or the list.
	if e.count(`SELECT count(*) FROM fos_invites WHERE row_to_json(fos_invites)::text LIKE '%' || $1 || '%'`, secret) != 0 {
		t.Fatal("the secret is stored")
	}
	r := e.do("GET", base+"/invites", &a.manager, a.ws, nil)
	want(t, r, 200)
	if bytes.Contains(r.body, []byte(secret)) || bytes.Contains(r.body, []byte("link")) {
		t.Fatalf("list leaks the token: %s", r.body)
	}
	// Managers see only their own; admins see all.
	mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "manager"})
	var list struct {
		Items []settings.Invite `json:"items"`
	}
	e.do("GET", base+"/invites", &a.manager, a.ws, nil).json(t, &list)
	if len(list.Items) != 1 || list.Items[0].State != "open" || *list.Items[0].Note != "for Sam" {
		t.Fatalf("manager list: %+v", list.Items)
	}
	e.do("GET", base+"/invites", &a.admin, a.ws, nil).json(t, &list)
	if len(list.Items) != 2 {
		t.Fatalf("admin list: %+v", list.Items)
	}
	// Revoke: the creator can; another manager's invite is 404 to a manager.
	want(t, e.do("DELETE", base+"/invites/"+c.ID.String(), &a.manager, a.ws, nil), 204)
	e.do("GET", base+"/invites", &a.manager, a.ws, nil).json(t, &list)
	if list.Items[0].State != "revoked" {
		t.Fatalf("revoked state: %+v", list.Items[0])
	}
	want(t, e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": tokenOf(c.Link)}), 404)
}

func TestInviteRedeemOnceConcurrent(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-race")
	c := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "manager"})
	users := make([]fostest.User, 8)
	for i := range users {
		users[i] = fostest.NewUser(t, e.pool, "racer")
	}
	codes := make([]int, len(users))
	var wg sync.WaitGroup
	for i := range users {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = e.do("POST", "/api/v1/fos/invites/redeem", &users[i], uuid.Nil, map[string]string{"token": tokenOf(c.Link)}).code
		}(i)
	}
	wg.Wait()
	ok := 0
	for _, c := range codes {
		switch c {
		case 200:
			ok++
		case 404:
		default:
			t.Fatalf("unexpected code %d in %v", c, codes)
		}
	}
	if ok != 1 {
		t.Fatalf("%d redeems succeeded (%v), want 1", ok, codes)
	}
	if n := e.count(`SELECT count(*) FROM workspace_members WHERE workspace_id = $1 AND role = 'manager'`, a.ws); n != 2 {
		t.Fatalf("%d managers, want 2", n)
	}
	if e.count(`SELECT count(*) FROM fos_invites WHERE id = $1 AND used_at IS NOT NULL AND used_by IS NOT NULL`, c.ID) != 1 {
		t.Fatal("invite not marked used")
	}
	// Reuse is the same dead-link 404.
	late := fostest.NewUser(t, e.pool, "late")
	wantErr(t, e.do("POST", "/api/v1/fos/invites/redeem", &late, uuid.Nil, map[string]string{"token": tokenOf(c.Link)}), 404, "not_found")
}

func TestInviteExpired404(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-exp")
	c := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "member", "expires_in_days": 1})
	e.exec(`UPDATE fos_invites SET created_at = now() - interval '3 days', expires_at = now() - interval '1 second' WHERE id = $1`, c.ID)
	u := fostest.NewUser(t, e.pool, "expired")
	wantErr(t, e.do("POST", "/api/v1/fos/invites/redeem", &u, uuid.Nil, map[string]string{"token": tokenOf(c.Link)}), 404, "not_found")
	wantErr(t, e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": tokenOf(c.Link)}), 404, "not_found")
	var list struct {
		Items []settings.Invite `json:"items"`
	}
	e.do("GET", base+"/invites", &a.admin, a.ws, nil).json(t, &list)
	if list.Items[0].State != "expired" {
		t.Fatalf("state %q", list.Items[0].State)
	}
	// Expiry is 1 to 30 days, and the database refuses longer.
	wantErr(t, e.do("POST", base+"/invites", &a.admin, a.ws, map[string]any{"role": "member", "expires_in_days": 31}), 400, "invalid_expiry")
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_invites SET expires_at = created_at + interval '31 days' WHERE id = $1`, c.ID); err == nil {
		t.Fatal("the database allowed a 31-day invite")
	}
}

func TestInviteRoleCeiling(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-ceil")
	wantErr(t, e.do("POST", base+"/invites", &a.manager, a.ws, map[string]any{"role": "admin"}), 403, "role_above_own")
	wantErr(t, e.do("POST", base+"/invites", &a.owner, a.ws, map[string]any{"role": "owner"}), 403, "invite_role_ceiling")
	wantErr(t, e.do("POST", base+"/invites", &a.member, a.ws, map[string]any{"role": "member"}), 403, "role_required")
	mustInvite(t, e, &a.manager, a.ws, map[string]any{"role": "manager"})
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_invites SET role = 'owner' WHERE workspace_id = $1`, a.ws); err == nil {
		t.Fatal("the database allowed an owner invite")
	}
}

func TestInviteEmailBinding(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-mail")
	right := fostest.NewUser(t, e.pool, "invitee")
	wrong := fostest.NewUser(t, e.pool, "someone")
	c := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "member", "email": strings.ToUpper(right.Email)})
	r := e.do("POST", "/api/v1/fos/invites/redeem", &wrong, uuid.Nil, map[string]string{"token": tokenOf(c.Link)})
	wantErr(t, r, 409, "invite_email_mismatch")
	if bytes.Contains(r.body, []byte(right.Email)) || !bytes.Contains(r.body, []byte("i***@test.invalid")) {
		t.Fatalf("mismatch body should hold only the masked address: %s", r.body)
	}
	r = e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": tokenOf(c.Link)})
	want(t, r, 200)
	var p settings.InvitePeek
	r.json(t, &p)
	if p.WorkspaceName != "inv-mail" || p.Role != "member" || p.InvitedByName != "inv-mail-admin" || p.EmailHint == nil || *p.EmailHint != "i***@test.invalid" {
		t.Fatalf("peek: %s", r.body)
	}
	r = e.do("POST", "/api/v1/fos/invites/redeem", &right, uuid.Nil, map[string]string{"token": tokenOf(c.Link)})
	want(t, r, 200)
	// Already a member: 409, and the invite isn't burned by it.
	c2 := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "member"})
	wantErr(t, e.do("POST", "/api/v1/fos/invites/redeem", &a.member, uuid.Nil, map[string]string{"token": tokenOf(c2.Link)}), 409, "already_member")
	if e.count(`SELECT count(*) FROM fos_invites WHERE id = $1 AND used_at IS NULL`, c2.ID) != 1 {
		t.Fatal("already-member redeem burned the invite")
	}
	// Redeem needs a session.
	want(t, e.do("POST", "/api/v1/fos/invites/redeem", nil, uuid.Nil, map[string]string{"token": tokenOf(c2.Link)}), 401)
}

func TestInvitePeekNoOracle(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("inv-oracle")
	b := e.tenant("inv-oracle-b")
	good := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "member"})
	used := mustInvite(t, e, &a.admin, a.ws, map[string]any{"role": "member"})
	u := fostest.NewUser(t, e.pool, "oracle-user")
	want(t, e.do("POST", "/api/v1/fos/invites/redeem", &u, uuid.Nil, map[string]string{"token": tokenOf(used.Link)}), 200)
	_, secret, _ := strings.Cut(tokenOf(good.Link), ".")
	cases := map[string]string{
		"empty":                "",
		"garbage":              "not-a-token",
		"no secret":            a.ws.String(),
		"short secret":         a.ws.String() + ".abc",
		"unknown secret":       a.ws.String() + "." + base64.RawURLEncoding.EncodeToString(make([]byte, 32)),
		"other workspace":      b.ws.String() + "." + secret,
		"workspace that isn't": "00000000-0000-0000-0000-000000000000." + secret,
		"used":                 tokenOf(used.Link),
	}
	var first []byte
	for name, tok := range cases {
		r := e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": tok})
		if r.code != 404 {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
		// Same body apart from the request ref.
		body := []byte(strings.Split(string(r.body), `"ref"`)[0])
		if first == nil {
			first = body
		} else if !bytes.Equal(first, body) {
			t.Fatalf("%s: body differs: %s vs %s", name, body, first)
		}
	}
	want(t, e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": tokenOf(good.Link)}), 200)
}
