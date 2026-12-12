package connections_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"sync"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// §9: the honesty test M10 owns (Go side), the secret scan and the
// migration checks (M10-B02).

// TestHonestyForcedNotSetUp: with FOS_TEST_FORCE_CONNECTIONS=not_set_up and
// every fake on, and a credential present for every entry, every route
// shows every entry Not set up, nothing Live, nothing usable, no source,
// and no module can get a credential.
func TestHonestyForcedNotSetUp(t *testing.T) {
	e := newEnv(t, allCreds, func(c *platform.Config) {
		for _, f := range platform.KnownFakes {
			c.Fakes[f] = true
		}
	})
	e.setServiceEnv()
	a := e.tenant("honesty")
	e.connectAll(a.owner)
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	// A Live row first, so the force flag has something to hide.
	srv := serveFixture(t, loadFixture(t, "attio", "ok"))
	e.s.SetBase("attio", srv.URL)
	if _, _, err := e.s.CheckNow(ctx, "attio", ""); err != nil {
		t.Fatal(err)
	}
	if st, _ := e.s.Status(ctx, "attio"); st.State != connections.StateLive {
		t.Fatalf("attio before the flag: %s", st.State)
	}
	e.vars.set(connections.ForceEnv, "not_set_up")
	e.vars.set("ENVIRONMENT", "test")
	e.s.SetEnv(e.vars.get)

	l := e.list(a, &a.owner, "")
	if len(l.Items) != 69 || l.Summary.Live != 0 || l.Summary.KeySaved != 0 || l.Summary.Error != 0 || l.Summary.NotSetUp != 69 || l.Summary.Connectable != 21 {
		t.Fatalf("summary %+v (%d items)", l.Summary, len(l.Items))
	}
	for _, v := range l.Items {
		if v.State != connections.StateNotSetUp || v.Usable || v.Source != nil || v.CheckedAt != nil || v.Label != "Not set up" || v.SetupHref != "/connections#"+v.Slug {
			t.Fatalf("%s: %+v", v.Slug, v)
		}
		for _, c := range v.Capabilities {
			if c.State != connections.StateNotSetUp {
				t.Fatalf("%s.%s: %s", v.Slug, c.ID, c.State)
			}
		}
	}
	var sum connections.Summary
	r := e.do("GET", base+"/summary", &a.member, a.ws, nil)
	want(t, r, 200)
	r.json(t, &sum)
	if sum.NotSetUp != 69 || sum.Live != 0 {
		t.Fatalf("summary route %+v", sum)
	}
	for _, slug := range connections.Connectable() {
		d := e.entry(a, &a.owner, slug)
		if d.State != connections.StateNotSetUp || d.LastCheck != nil || (d.OAuth != nil && d.OAuth.ConnectedForMe) {
			t.Fatalf("%s detail: %+v", slug, d.EntryView)
		}
		for _, f := range d.Fields {
			if f.Set || f.Last4 != nil {
				t.Fatalf("%s field %s shows as set", slug, f.Name)
			}
		}
		if err := e.s.Require(ctx, slug); err == nil {
			t.Fatalf("%s: Require passed", slug)
		}
	}
	if _, err := e.s.Credential(ctx, "attio", "ATTIO_API_KEY"); err == nil {
		t.Fatal("a credential came out under the force flag")
	}
	if _, err := e.s.OAuthToken(ctx, "gmail", a.owner.ID); err == nil {
		t.Fatal("a token came out under the force flag")
	}
	if l := e.list(a, &a.owner, "?state=live"); len(l.Items) != 0 {
		t.Fatalf("live filter: %d", len(l.Items))
	}
}

// syncBuf is a goroutine-safe log sink.
type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) String() string              { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

// TestSecretsNeverEchoed saves a marker through every write path, makes a
// provider echo it back, then scans every connections response, the slog
// output, fos_activity, fos_idempotency and fos_connection_status for it.
func TestSecretsNeverEchoed(t *testing.T) {
	logs := &syncBuf{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	e := newEnv(t)
	a := e.tenant("echo")
	const marker = "MARKER-sk-never-echo-0123456789"
	var bodies []string
	keep := func(r resp) { bodies = append(bodies, string(r.body)) }
	// Every secret field of every workspace-scoped entry, with an
	// Idempotency-Key header for good measure.
	for _, en := range connections.Catalogue() {
		if en.Scope != connections.ScopeWorkspaceOrInstall {
			continue
		}
		for _, f := range en.Fields {
			if !f.Secret {
				continue
			}
			v := marker
			if strings.HasPrefix(f.Name, "STRIPE_SECRET") {
				v = "sk_test_" + marker
			}
			if f.Name == "STRIPE_WEBHOOK_SECRET" {
				v = "whsec_" + marker
			}
			r := e.do("PUT", base+"/"+en.Slug+"/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{f.Name: v}}, map[string]string{"Idempotency-Key": "echo-" + en.Slug + f.Name})
			want(t, r, 200)
			keep(r)
		}
	}
	// A provider that echoes the key into its error.
	f := loadFixture(t, "apify", "unauthorized")
	f.Body = []byte(`{"error":{"message":"token ` + marker + ` is not valid; Bearer ` + marker + `"}}`)
	srv := serveFixture(t, f)
	e.s.SetBase("apify", srv.URL)
	e.s.Wait()
	_, _, _ = e.s.CheckNow(as(a.ws, a.owner, platform.RoleOwner), "apify", "")
	r := e.do("POST", base+"/apify/test", &a.manager, a.ws, nil)
	keep(r)
	// Wrong-shape writes that fail, and the removal round trip.
	keep(e.do("PUT", base+"/apify/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"APIFY_TOKEN": marker}}))
	keep(e.do("PUT", base+"/apify/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"NOT_A_FIELD": marker}}))
	keep(e.do("DELETE", base+"/zernio/secrets/ZERNIO_API_KEY", &a.admin, a.ws, nil))
	// Every read, at every role.
	for _, cur := range []fostest.User{a.owner, a.admin, a.manager, a.member} {
		cur := cur
		keep(e.do("GET", base, &cur, a.ws, nil))
		keep(e.do("GET", base+"/summary", &cur, a.ws, nil))
		for _, en := range connections.Catalogue() {
			keep(e.do("GET", base+"/"+en.Slug, &cur, a.ws, nil))
		}
	}
	for _, b := range bodies {
		if strings.Contains(b, marker) {
			t.Fatalf("a response holds the marker: %.300s", b)
		}
	}
	if strings.Contains(logs.String(), marker) {
		t.Fatal("the log output holds the marker")
	}
	for _, q := range []string{
		`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND (summary LIKE '%' || $2 || '%' OR data::text LIKE '%' || $2 || '%')`,
		`SELECT count(*) FROM fos_idempotency WHERE workspace_id = $1 AND convert_from(coalesce(response_body, ''::bytea), 'UTF8') LIKE '%' || $2 || '%'`,
		`SELECT count(*) FROM fos_connection_status WHERE workspace_id = $1 AND (coalesce(detail, '') LIKE '%' || $2 || '%' OR warnings::text LIKE '%' || $2 || '%' OR meta::text LIKE '%' || $2 || '%')`,
		`SELECT count(*) FROM fos_workspace_secrets WHERE workspace_id = $1 AND (coalesce(verify_error, '') LIKE '%' || $2 || '%' OR position(convert_to($2, 'UTF8') in ciphertext) > 0)`,
	} {
		if n := e.count(q, a.ws, marker); n != 0 {
			t.Fatalf("%d rows hold the marker: %s", n, q)
		}
	}
	if e.count(`SELECT count(*) FROM fos_connection_status WHERE workspace_id = $1 AND slug = 'apify' AND detail LIKE '%[redacted]%'`, a.ws) != 1 {
		t.Fatal("the echoed key wasn't redacted in place")
	}
}

func TestConnectionTablesHaveRLS(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("rls-a")
	b := e.tenant("rls-b")
	for _, ws := range []any{a.ws, b.ws} {
		e.exec(`INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, ok_at, cred_fp, fake) VALUES ($1, 'attio', true, now(), now(), '\x00000000000000000000000000000000', false)`, ws)
		e.exec(`INSERT INTO fos_connection_config (workspace_id, slug, name, value) VALUES ($1, 'gohighlevel', 'GHL_LOCATION_ID', 'loc')`, ws)
	}
	for _, tbl := range []string{"fos_connection_status", "fos_connection_config"} {
		var rls, forced bool
		if err := e.pool.QueryRow(context.Background(), `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil || !rls || !forced {
			t.Fatalf("%s: rls %v forced %v %v", tbl, rls, forced, err)
		}
		if e.count(`SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass AND polname = 'fos_workspace_isolation'`, tbl) != 1 {
			t.Fatalf("%s: no workspace policy", tbl)
		}
		if e.count(`SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'fos_app' AND table_name = $1 AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')`, tbl) != 4 {
			t.Fatalf("%s: fos_app grants", tbl)
		}
		// As fos_app: no setting, nothing; A's setting, only A.
		for _, c := range []struct {
			ws   string
			want int
		}{{"", 0}, {a.ws.String(), 1}} {
			tx, err := e.pool.Begin(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			_, _ = tx.Exec(context.Background(), `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true)`, c.ws)
			var n int
			_ = tx.QueryRow(context.Background(), `SELECT count(*) FROM `+tbl).Scan(&n)
			_ = tx.Rollback(context.Background())
			if n != c.want {
				t.Fatalf("%s as fos_app with %q: %d rows, want %d", tbl, c.ws, n, c.want)
			}
		}
	}
	// One latest row per subject; a bad error code or a short fingerprint is refused.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, cred_fp, fake) VALUES ($1, 'attio', true, now(), '\x00000000000000000000000000000000', false)`, a.ws); err == nil {
		t.Fatal("a second main row for the same subject was accepted")
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, cred_fp, fake, error_code) VALUES ($1, 'apify', false, now(), '\x00000000000000000000000000000000', false, 'made_up')`, a.ws); err == nil {
		t.Fatal("an unknown error code was accepted")
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, cred_fp, fake) VALUES ($1, 'stripe', true, now(), '\x00', false)`, a.ws); err == nil {
		t.Fatal("a short cred_fp was accepted")
	}
}
