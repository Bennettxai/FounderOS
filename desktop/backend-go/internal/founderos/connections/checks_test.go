package connections_test

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M10-B04: every check against its recorded fixtures.

// fixtureCreds are stand-in credentials (never real keys).
var fixtureCreds = map[string]string{
	"OPTIMAL_ENGINE_URL": "http://unused", "OPTIMAL_BOOTSTRAP_KEY": "oe-fixture-bootstrap-key",
	"FOS_MIOSA_API_KEY": "msk_fixture_key_000", "CINTEL_URL": "http://unused", "CINTEL_INTERNAL_KEY": "cintel-fixture-internal-key-0000000000",
	"ANTHROPIC_API_KEY": "sk-ant-fixture-000", "APIFY_TOKEN": "apify_api_fixture", "ATTIO_API_KEY": "attio-fixture",
	"GHL_API_KEY": "ghl-fixture", "GHL_LOCATION_ID": "loc_fixture", "STRIPE_SECRET_KEY": "sk_test_fixture", "MANYCHAT_API_KEY": "mc-fixture",
}

func TestCheckFixtures(t *testing.T) {
	slugs := connections.CheckSlugs()
	dirs, err := os.ReadDir(filepath.Join("testdata", "checks"))
	if err != nil {
		t.Fatal(err)
	}
	var have []string
	for _, d := range dirs {
		have = append(have, d.Name())
	}
	sort.Strings(have)
	if strings.Join(have, ",") != strings.Join(slugs, ",") {
		t.Fatalf("fixture dirs %v, checks %v: every check needs testdata/checks/<slug>/{ok,unauthorized,timeout}.json", have, slugs)
	}
	// 11 services and 9 providers: zernio and trakyo (no pinned path, Q4)
	// and fathom (no identity call) have none.
	if len(slugs) != 18 {
		t.Fatalf("%d checks, want 18", len(slugs))
	}
	for slug := range connections.NoCheckDetails {
		if connections.HasCheck(slug) {
			t.Errorf("%s has both a check and a no-check line", slug)
		}
	}
	hc := &http.Client{Timeout: 5 * time.Second}
	for _, slug := range slugs {
		t.Run(slug, func(t *testing.T) {
			for _, name := range []string{"ok", "unauthorized", "timeout"} {
				srv := serveFixture(t, loadFixture(t, slug, name))
				ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
				res := connections.RunCheckFn(ctx, slug, fixtureCreds, "oauth-fixture-token", srv.URL, hc)
				cancel()
				switch name {
				case "ok":
					if !res.OK || res.ErrorCode != "" {
						t.Fatalf("ok fixture: %+v", res)
					}
					if slug == "contentlab" && (!res.Caps["apify"].OK || !res.Caps["gemini"].OK) {
						t.Fatalf("contentlab capabilities: %+v", res.Caps)
					}
					if slug == "stripe" && res.Meta["livemode"] != false {
						t.Fatalf("stripe livemode: %+v", res.Meta)
					}
				case "unauthorized":
					if res.OK || res.ErrorCode != connections.CodeUnauthorized {
						t.Fatalf("unauthorized fixture: %+v", res)
					}
				case "timeout":
					if res.OK || res.ErrorCode != connections.CodeTimeout {
						t.Fatalf("timeout fixture: %+v", res)
					}
				}
				if strings.Contains(res.Detail, "fixture") && strings.Contains(res.Detail, "key") {
					t.Fatalf("detail may echo a credential: %q", res.Detail)
				}
			}
		})
	}
}

// The OE check sends the workspace's scoped key when the link exists, and
// a degraded engine stays OK with its warning in words.
func TestOECheckUsesScopedKeyAndDegraded(t *testing.T) {
	f := loadFixture(t, "optimalengine", "ok")
	f.Body = []byte(`{"status":"degraded","live":true,"degraded":["embedder_unavailable"],"warnings":[]}`)
	srv := serveFixture(t, f)
	creds := map[string]string{"OPTIMAL_ENGINE_URL": srv.URL, "OPTIMAL_BOOTSTRAP_KEY": "boot-key-123456", "workspace_key": "scoped-key-abcdef"}
	res := connections.RunCheckFn(context.Background(), "optimalengine", creds, "", "", http.DefaultClient)
	if !res.OK || !res.Degraded || len(res.Warnings) != 1 || res.Warnings[0] != "Embedder down. Search is keyword only." {
		t.Fatalf("degraded: %+v", res)
	}
	if got := srv.headers()[0].Get("Authorization"); got != "Bearer scoped-key-abcdef" {
		t.Fatalf("OE check sent %q, want the scoped key", got)
	}
}

// TestCheckAgainstLiveOE is the one live check that is free (§13.1): the
// local engine with auth on, through the workspace's scoped key.
func TestCheckAgainstLiveOE(t *testing.T) {
	url, key := fostest.LiveOE(t)
	e := newEnv(t, func(c *platform.Config) { c.OE.URL, c.OE.BootstrapKey = url, key })
	a := e.tenant("liveoe")
	ctx := platform.JobScope(context.Background(), a.ws, "test")
	var l links.Link
	var err error
	for i := 0; i < 5; i++ { // the engine may be restarting under a parallel update
		if l, err = links.From(e.d).Ensure(ctx, false); err == nil && l.OEWorkspaceID != nil {
			break
		}
		time.Sleep(3 * time.Second)
	}
	if err != nil || l.OEWorkspaceID == nil {
		t.Fatalf("links: %v %+v", err, l)
	}
	t.Cleanup(func() { fostest.ArchiveOEWorkspace(url, key, *l.OEWorkspaceID) })
	e.s.SetTimeout(10 * time.Second)
	e.s.SetBase("optimalengine", "") // the engine itself, not the test's deny server
	var state connections.State
	for i := 0; i < 5; i++ {
		state, _, err = e.s.CheckNow(as(a.ws, a.owner, platform.RoleOwner), "optimalengine", "")
		if err == nil && state == connections.StateLive {
			break
		}
		time.Sleep(3 * time.Second)
	}
	if err != nil || state != connections.StateLive {
		d := e.entry(a, &a.owner, "optimalengine")
		t.Fatalf("live OE: %v %s %+v", err, state, d.LastCheck)
	}
	var meta string
	if err := e.pool.QueryRow(context.Background(), `SELECT meta->>'key' FROM fos_connection_status WHERE workspace_id = $1 AND slug = 'optimalengine'`, a.ws).Scan(&meta); err != nil || meta != "workspace" {
		t.Fatalf("the live check didn't use the scoped key: %q %v", meta, err)
	}
	d := e.entry(a, &a.owner, "optimalengine")
	if d.State != connections.StateLive || d.LastCheck == nil || d.LastCheck.LatencyMS == nil {
		t.Fatalf("detail: %+v", d)
	}
	t.Logf("live OE check: %s in %d ms, degraded=%v %v", d.State, *d.LastCheck.LatencyMS, d.LastCheck.Degraded, d.LastCheck.Warnings)
	_ = oe.StatusOf
}
