package connections_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M10-B05: derive, cred_fp, the status store, freshness.

// allCreds gives every connectable entry a credential: the install config
// for the fields the platform reads, env for the rest, and an OAuth
// connection for every provider.
func allCreds(c *platform.Config) {
	c.OE.URL, c.OE.BootstrapKey = "http://oe.invalid", "oe-boot-key-0001"
	c.MIOSA.APIKey = "msk_test_key_00001"
	c.CINTEL.URL, c.CINTEL.InternalKey = "http://cintel.invalid", "cintel-internal-key-00000000000000001"
	c.LLM.AnthropicKey = "sk-ant-test-0000001"
}

func (e *env) setServiceEnv() {
	for k, v := range map[string]string{
		"ZERNIO_API_KEY": "zernio-key-00001", "APIFY_TOKEN": "apify-token-00001", "TRAKYO_API_KEY": "trakyo-key-00001",
		"ATTIO_API_KEY": "attio-key-00001", "GHL_API_KEY": "ghl-key-00001", "GHL_LOCATION_ID": "loc_1",
		"STRIPE_SECRET_KEY": "sk_test_000001", "MANYCHAT_API_KEY": "manychat-key-00001",
		"GOOGLE_CLIENT_ID": "g", "MICROSOFT_CLIENT_ID": "m", "SLACK_CLIENT_ID": "s", "NOTION_CLIENT_ID": "n",
		"LINEAR_CLIENT_ID": "l", "HUBSPOT_CLIENT_ID": "h", "CLICKUP_CLIENT_ID": "c", "AIRTABLE_CLIENT_ID": "a",
	} {
		e.vars.set(k, v)
	}
}

func (e *env) connectAll(u fostest.User) {
	var ps []*fakeProvider
	seen := map[string]bool{}
	for _, en := range connections.Catalogue() {
		if en.Kind != connections.KindOAuth || seen[en.Provider] {
			continue
		}
		seen[en.Provider] = true
		p := newFakeProvider(en.Provider, "https://oauth.invalid/"+en.Provider)
		p.connect(u.ID, u.ID+"@example.com", "tok-"+en.Provider+"-0001", "gmail.readonly", "gmail.send", "calendar", "Mail.Read", "Calendars.Read")
		ps = append(ps, p)
	}
	e.providers(ps...)
}

// TestKeyPresentIsNeverLive: over all 21 connectable entries, a present key
// is Live only with a passing check against that key under 15 minutes old.
// No check, a stale fingerprint, an old success and a failed check never
// read Live (§9.5).
func TestKeyPresentIsNeverLive(t *testing.T) {
	e := newEnv(t, allCreds)
	e.setServiceEnv()
	a := e.tenant("neverlive")
	e.connectAll(a.owner)
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	state := func(slug string) connections.State {
		t.Helper()
		st, err := e.s.Status(ctx, slug)
		if err != nil {
			t.Fatal(err)
		}
		return st.State
	}
	for _, slug := range connections.Connectable() {
		t.Run(slug, func(t *testing.T) {
			e.exec(`DELETE FROM fos_connection_status WHERE workspace_id = $1 AND slug = $2`, a.ws, slug)
			if got := state(slug); got != connections.StateKeySaved {
				t.Fatalf("no check: %s, want key_saved", got)
			}
			if !connections.HasCheck(slug) {
				// No free check: Key saved whatever is stored.
				e.exec(`INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, ok_at, cred_fp, fake)
					VALUES ($1, $2, true, now(), now(), '\x00000000000000000000000000000000', false)`, a.ws, slug)
				if got := state(slug); got != connections.StateKeySaved {
					t.Fatalf("no free check, forged row: %s", got)
				}
				return
			}
			ok := serveFixture(t, loadFixture(t, slug, "ok"))
			e.s.SetBase(slug, ok.URL)
			if _, checked, err := e.s.CheckNow(ctx, slug, a.owner.ID); err != nil || !checked {
				t.Fatalf("check: %v %v", checked, err)
			}
			if got := state(slug); got != connections.StateLive {
				t.Fatalf("fresh ok: %s, want live", got)
			}
			e.exec(`UPDATE fos_connection_status SET ok_at = now() - interval '16 minutes', checked_at = now() - interval '16 minutes'
				WHERE workspace_id = $1 AND slug = $2`, a.ws, slug)
			if got := state(slug); got != connections.StateKeySaved {
				t.Fatalf("ok older than 15 min: %s", got)
			}
			e.exec(`UPDATE fos_connection_status SET ok_at = now(), checked_at = now(), cred_fp = '\x0102030405060708090a0b0c0d0e0f10'
				WHERE workspace_id = $1 AND slug = $2`, a.ws, slug)
			if got := state(slug); got != connections.StateKeySaved {
				t.Fatalf("stale fingerprint: %s", got)
			}
			bad := serveFixture(t, loadFixture(t, slug, "unauthorized"))
			e.s.SetBase(slug, bad.URL)
			if _, _, err := e.s.CheckNow(ctx, slug, a.owner.ID); err != nil {
				t.Fatal(err)
			}
			if got := state(slug); got != connections.StateError {
				t.Fatalf("failed check: %s, want error", got)
			}
		})
	}
	// No credential anywhere: Not set up.
	b := e.tenant("neverlive-empty")
	e2 := newEnv(t)
	for _, slug := range connections.Connectable() {
		st, err := e2.s.Status(as(b.ws, b.owner, platform.RoleOwner), slug)
		if err != nil || st.State != connections.StateNotSetUp || st.Usable {
			t.Fatalf("%s without a key: %+v %v", slug, st, err)
		}
	}
}

func TestStaleCheckIsKeySaved(t *testing.T) {
	now := time.Date(2026, 11, 22, 14, 30, 0, 0, time.UTC)
	fp := connections.CredFP([]byte("k"), map[string]string{"A": "v"})
	at := func(d time.Duration) *time.Time { x := now.Add(-d); return &x }
	row := func(okAgo time.Duration) *connections.StatusRow {
		return &connections.StatusRow{OK: true, CheckedAt: *at(okAgo), OKAt: at(okAgo), CredFP: fp}
	}
	in := connections.DeriveInput{HasCred: true, FP: fp, Now: now}
	in.Check = row(14 * time.Minute)
	if d := connections.Derive(in); d.State != connections.StateLive || !d.Usable {
		t.Fatalf("14 min old: %+v", d)
	}
	in.Check = row(16 * time.Minute)
	d := connections.Derive(in)
	if d.State != connections.StateKeySaved || !d.Usable || d.Detail != "Not checked since 14:14 UTC." {
		t.Fatalf("16 min old: %+v", d)
	}
	in.Check = &connections.StatusRow{OK: false, CheckedAt: now, OKAt: at(time.Minute), CredFP: fp, Detail: strPtr("Stripe refused the key (HTTP 401).")}
	if d := connections.Derive(in); d.State != connections.StateError || d.Usable || !strings.Contains(d.Detail, "401") {
		t.Fatalf("failed: %+v", d)
	}
	in.Check, in.HasCred = nil, true
	if d := connections.Derive(in); d.State != connections.StateKeySaved || d.Detail != "Not checked yet." {
		t.Fatalf("no check: %+v", d)
	}
	if d := connections.Derive(connections.DeriveInput{Catalogue: true, HasCred: true, FakeActive: true}); d.State != connections.StateNotSetUp {
		t.Fatalf("catalogue: %+v", d)
	}
	// The fingerprint is stable, key-bound and value-bound.
	if string(connections.CredFP([]byte("k"), map[string]string{"A": "v"})) != string(fp) ||
		string(connections.CredFP([]byte("k2"), map[string]string{"A": "v"})) == string(fp) ||
		string(connections.CredFP([]byte("k"), map[string]string{"A": "w"})) == string(fp) || len(fp) != 16 {
		t.Fatal("cred_fp is not a 16-byte HMAC of key and values")
	}
	if got := connections.CronFor(10 * time.Minute); got != "*/10 * * * *" {
		t.Fatalf("cron %q", got)
	}
}

func strPtr(s string) *string { return &s }

// TestFakeNeverLive: every fake, every scenario, through the real check
// path: never Live, always marked fake; without a credential, Not set up
// but usable (§9.5, §6.13).
func TestFakeNeverLive(t *testing.T) {
	all := []string{"llm", "miosa", "cintel", "zernio", "apify", "oe", "stripe"}
	e := newEnv(t, allCreds, func(c *platform.Config) {
		for _, f := range all {
			c.Fakes[f] = true
		}
	})
	e.setServiceEnv()
	a := e.tenant("fakes")
	ctx := as(a.ws, a.owner, platform.RoleOwner)
	var faked []string
	for _, en := range connections.Catalogue() {
		if en.Fake != "" {
			faked = append(faked, en.Slug)
		}
	}
	if len(faked) != len(all) {
		t.Fatalf("faked entries %v, want one per fake %v", faked, all)
	}
	for _, sc := range []fakes.Scenario{fakes.ScenarioOK, fakes.ScenarioSlow, fakes.ScenarioError, fakes.ScenarioNotConfigured} {
		for _, f := range all {
			e.s.SetFakeScenario(f, sc)
		}
		for _, slug := range faked {
			st, _, err := e.s.CheckNow(ctx, slug, "")
			if err != nil {
				t.Fatalf("%s/%s: %v", slug, sc, err)
			}
			info, _ := e.s.Status(ctx, slug)
			if st == connections.StateLive || info.State == connections.StateLive || !info.Fake {
				t.Fatalf("%s/%s: %s %+v", slug, sc, st, info)
			}
			if sc == fakes.ScenarioOK && info.State != connections.StateKeySaved {
				t.Fatalf("%s ok: %+v", slug, info)
			}
		}
	}
	// The board says so too.
	l := e.list(a, &a.owner, "")
	for _, v := range l.Items {
		if v.Fake && v.State == connections.StateLive {
			t.Fatalf("%s is fake and live", v.Slug)
		}
	}
	if len(l.Summary.Fakes) != len(all) {
		t.Fatalf("summary fakes %v", l.Summary.Fakes)
	}
	// Without a credential a fake is Not set up, and still usable.
	e2 := newEnv(t, func(c *platform.Config) { c.Fakes["zernio"] = true })
	b := e2.tenant("fakes-empty")
	st, err := e2.s.Status(as(b.ws, b.owner, platform.RoleOwner), "zernio")
	if err != nil || st.State != connections.StateNotSetUp || !st.Usable || !st.Fake {
		t.Fatalf("fake without a key: %+v %v", st, err)
	}
}

func TestForceFlagRefusedOutsideTest(t *testing.T) {
	envOf := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	if on, err := connections.ForceFlag(envOf(map[string]string{connections.ForceEnv: "not_set_up", "ENVIRONMENT": "development"})); err == nil || on {
		t.Fatal("the force flag was accepted outside ENVIRONMENT=test")
	}
	if on, err := connections.ForceFlag(envOf(map[string]string{connections.ForceEnv: "not_set_up", "ENVIRONMENT": "test"})); err != nil || !on {
		t.Fatalf("test environment: %v %v", on, err)
	}
	if on, err := connections.ForceFlag(envOf(map[string]string{connections.ForceEnv: "live", "ENVIRONMENT": "test"})); err == nil || on {
		t.Fatal("the flag only takes not_set_up")
	}
	if on, err := connections.ForceFlag(envOf(map[string]string{})); err != nil || on {
		t.Fatal("unset flag")
	}
	// Register refuses to boot with it.
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	connections.From(d).SetEnv(envOf(map[string]string{connections.ForceEnv: "not_set_up", "ENVIRONMENT": "production"}))
	defer func() {
		if recover() == nil {
			t.Fatal("Register booted with the force flag outside test")
		}
	}()
	connections.Register(gin.New().Group("/api/v1/fos"), d)
}

var _ = context.Background
