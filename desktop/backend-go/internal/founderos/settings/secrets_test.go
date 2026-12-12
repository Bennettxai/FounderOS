package settings_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

// TestNoSecretInLogsOrIdempotency runs invite create, peek, redeem and a
// password change with logging captured, and asserts no token, secret or
// password text reaches slog, fos_idempotency or fos_activity.
func TestNoSecretInLogsOrIdempotency(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(prev)

	e := newEnv(t)
	a := e.tenant("secrets")
	r := e.do("POST", base+"/invites", &a.admin, a.ws, map[string]any{"role": "member"}, map[string]string{"Idempotency-Key": "invite-1"})
	want(t, r, 201)
	if r.hdr.Get("Cache-Control") != "no-store" {
		t.Fatal("the invite link response may be cached")
	}
	var c struct{ Link string }
	r.json(t, &c)
	token := tokenOf(c.Link)
	_, secret, _ := strings.Cut(token, ".")
	u := fostest.NewUser(t, e.pool, "joiner")
	want(t, e.do("POST", "/api/v1/fos/invites/peek", nil, uuid.Nil, map[string]string{"token": token}), 200)
	want(t, e.do("POST", "/api/v1/fos/invites/redeem", &u, uuid.Nil, map[string]string{"token": token}), 200)
	want(t, e.do("POST", "/api/v1/fos/invites/redeem", &u, uuid.Nil, map[string]string{"token": token}), 404)
	e.setPassword(a.member, "the old secret phrase")
	want(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "the old secret phrase", "new_password": "the brand new phrase"}), 204)
	wantErr(t, e.do("POST", base+"/security/password", &a.member, a.ws, map[string]string{"current_password": "a wrong guess here", "new_password": "another new phrase"}), 401, "wrong_password")

	logs := buf.String()
	if !strings.Contains(logs, "fos api error") {
		t.Fatal("log capture caught nothing")
	}
	needles := []string{secret, token, "the old secret phrase", "the brand new phrase", "a wrong guess here", "another new phrase"}
	for _, n := range needles {
		if strings.Contains(logs, n) {
			t.Fatalf("slog output holds %q", n)
		}
	}
	ctx := context.Background()
	for _, q := range []string{
		`SELECT coalesce(string_agg(convert_from(response_body, 'UTF8'), ' '), '') FROM fos_idempotency WHERE workspace_id = $1`,
		`SELECT coalesce(string_agg(coalesce(summary, '') || ' ' || coalesce(data::text, ''), ' '), '') FROM fos_activity WHERE workspace_id = $1`,
	} {
		var text string
		if err := e.pool.QueryRow(ctx, q, a.ws).Scan(&text); err != nil {
			t.Fatal(err)
		}
		for _, n := range needles {
			if strings.Contains(text, n) {
				t.Fatalf("%q holds %q", q, n)
			}
		}
	}
}
