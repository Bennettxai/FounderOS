package platform_test

// X30 (SPEC §9 P10, §6.2): the tenancy suite's reach, counted against the
// gin route table. TestTenancy probes every route IsFounderOSPath accepts;
// this test proves that set is the whole FounderOS surface (with fakes off
// and on), that every gin route is in the registry and every registry entry
// is mounted, and that each exemption the suite allows carries a written
// reason in the source.

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// outsidePrefixes are gin routes that look like FounderOS but sit outside
// the three prefixes, so the tenancy suite doesn't probe them. Each needs a
// reason.
var outsidePrefixes = map[string]string{
	"GET /api/v1/fos-fake/miosa/desktop/:id": "mounted only with FOS_FAKES=miosa; a static HTML page that echoes the escaped id and carries no workspace data",
}

// signedRoutes authenticate with a signed capability in the path instead of
// a session; the suite probes each with a forged one (403).
var signedRoutes = map[string]string{
	"GET /api/v1/fos/media/:token":                  "storage media link: HMAC over key and expiry, 15 min max (TestMediaExpired403, TestTraversalRefused)",
	"HEAD /api/v1/fos/media/:token":                 "same capability as GET, for Range probes",
	"GET /api/v1/fos/connections/oauth/done/:token": "M10 OAuth hand-off: a signed, short-lived token back to the desktop app (TestOAuthStartState)",
}

// hookRoutes are provider webhooks; each names how its signature is checked.
var hookRoutes = map[string]string{
	"POST /api/v1/fos-hooks/stripe": "Stripe-Signature, verified by usage.StripeHook (TestStripeWebhookSignatureAndDedupe)",
	"POST /api/v1/fos-hooks/miosa":  "UNVERIFIED stub scheme (X-Miosa-Signature hmac-sha256), off and 404 unless FOS_MIOSA_WEBHOOK_SECRET and FOS_MIOSA_WEBHOOK_SCHEME are set (M06-B17 blocked on MIOSA's webhook docs)",
}

func x30Engine(t *testing.T, fakes string) (*gin.Engine, *platform.Deps) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return fakes
		}
		return ""
	})
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "x30-route-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	auth := middleware.AuthMiddleware(fostest.UpstreamFor(t, pool))
	founderos.RegisterRoutes(e.Group("/api"), auth, d) // upstream mounts twice; only /api/v1 takes
	founderos.RegisterRoutes(e.Group("/api/v1"), auth, d)
	return e, d
}

func TestTenancyCoversRouteTable(t *testing.T) {
	offEngine, offDeps := x30Engine(t, "")
	onEngine, _ := x30Engine(t, strings.Join(platform.KnownFakes, ","))

	off := map[string]bool{}
	counts := map[platform.RouteKind]int{}
	prefixCount := map[string]int{}
	for _, r := range offEngine.Routes() {
		key := r.Method + " " + r.Path
		if strings.HasPrefix(r.Path, "/api/fos") {
			t.Errorf("%s: FounderOS route on legacy /api", key)
		}
		if !platform.IsFounderOSPath(r.Path) {
			if strings.Contains(r.Path, "/fos") && outsidePrefixes[key] == "" {
				t.Errorf("%s: looks like FounderOS but sits outside the three prefixes (the tenancy suite won't probe it)", key)
			}
			continue
		}
		off[key] = true
		for _, p := range []string{platform.PrefixWorker, platform.PrefixHooks, platform.PrefixSession} {
			if r.Path == p || strings.HasPrefix(r.Path, p+"/") {
				prefixCount[p]++
				break
			}
		}
		info, ok := offDeps.Routes.Lookup(r.Method, r.Path)
		if !ok {
			t.Errorf("%s: mounted on gin but not in platform.Routes (no declared gate)", key)
			continue
		}
		counts[info.Kind]++
		switch info.Kind {
		case platform.KindSession:
			if hasParams(r.Path) {
				if _, ok := paramFixtures[r.Path]; !ok {
					t.Errorf("%s: path params without a tenancy fixture", key)
				}
			}
		case platform.KindPublic:
			if !platform.PublicRoutes[key] {
				t.Errorf("%s: public route not on platform.PublicRoutes", key)
			}
		case platform.KindSigned:
			if signedRoutes[key] == "" {
				t.Errorf("%s: signed-capability route without a reason in signedRoutes", key)
			}
		case platform.KindHook:
			if hookRoutes[key] == "" {
				t.Errorf("%s: webhook route without a declared signature check in hookRoutes", key)
			}
		case platform.KindWorker:
		default:
			t.Errorf("%s: unknown route kind %q", key, info.Kind)
		}
	}
	// Every registry entry is mounted (no gate declared for a route that
	// never serves, and no route the registry knows under another path).
	for _, ri := range offDeps.Routes.All() {
		if !off[ri.Method+" "+ri.Path] {
			t.Errorf("%s %s: in platform.Routes but not mounted on gin", ri.Method, ri.Path)
		}
	}
	// Fakes don't add FounderOS routes the suite (fakes off) never sees.
	for _, r := range onEngine.Routes() {
		key := r.Method + " " + r.Path
		if platform.IsFounderOSPath(r.Path) && !off[key] {
			t.Errorf("%s: only mounted with fakes on, so the tenancy suite never probes it", key)
		}
		if !platform.IsFounderOSPath(r.Path) && strings.Contains(r.Path, "/fos") && outsidePrefixes[key] == "" {
			t.Errorf("%s: looks like FounderOS but sits outside the three prefixes", key)
		}
	}
	// Stale exemptions fail too: each must still name a live route.
	// The hosted build compiles no local desktop (W01-SEC-07d), so its two
	// public routes are absent there; anywhere else they must be mounted.
	localOnly := map[string]bool{"GET /api/v1/fos/desktop/apps": true, "GET /api/v1/fos/local/operator": true}
	for key := range platform.PublicRoutes {
		if hosting.HostedBuild && localOnly[key] {
			if off[key] {
				t.Errorf("hosted build mounts %s, a local-desktop route", key)
			}
			continue
		}
		if !off[key] {
			t.Errorf("platform.PublicRoutes lists %s, which isn't mounted", key)
		}
	}
	for key := range compute.OpenWorkerRoutes {
		if !off[key] {
			t.Errorf("compute.OpenWorkerRoutes lists %s, which isn't mounted", key)
		}
	}
	for path := range globalParams {
		found := false
		for key := range off {
			if strings.HasSuffix(key, " "+path) {
				found = true
			}
		}
		if !found {
			t.Errorf("globalParams lists %s, which isn't mounted", path)
		}
	}
	for _, m := range []map[string]string{signedRoutes, hookRoutes} {
		for key := range m {
			if !off[key] {
				t.Errorf("%s is exempted here but isn't mounted", key)
			}
		}
	}
	if prefixCount[platform.PrefixSession] == 0 || prefixCount[platform.PrefixWorker] == 0 || prefixCount[platform.PrefixHooks] == 0 {
		t.Fatalf("a prefix has no routes: %v", prefixCount)
	}
	kinds := make([]string, 0, len(counts))
	for k, n := range counts {
		kinds = append(kinds, string(k)+"="+strconv.Itoa(n))
	}
	sort.Strings(kinds)
	t.Logf("gin route table: %d FounderOS routes (%s %d, %s %d, %s %d); by gate: %s",
		len(off), platform.PrefixSession, prefixCount[platform.PrefixSession], platform.PrefixWorker, prefixCount[platform.PrefixWorker],
		platform.PrefixHooks, prefixCount[platform.PrefixHooks], strings.Join(kinds, " "))
}

// TestTenancyExemptionsHaveReasons parses the exemption lists and fails on
// an entry without a comment: on its own line, or a comment line that opens
// the run of entries it belongs to.
func TestTenancyExemptionsHaveReasons(t *testing.T) {
	root := platform.RepoRoot()
	be := filepath.Join(root, "desktop", "backend-go", "internal", "founderos")
	for _, c := range []struct{ file, name string }{
		{filepath.Join(be, "platform", "tenancy_test.go"), "globalParams"},
		{filepath.Join(be, "platform", "routes.go"), "PublicRoutes"},
		{filepath.Join(be, "compute", "routes.go"), "OpenWorkerRoutes"},
	} {
		for _, miss := range unreasonedEntries(t, c.file, c.name) {
			t.Errorf("%s in %s: entry %s has no written reason", c.name, filepath.Base(c.file), miss)
		}
	}
	for _, m := range []map[string]string{outsidePrefixes, signedRoutes, hookRoutes} {
		for k, why := range m {
			if strings.TrimSpace(why) == "" {
				t.Errorf("%s: empty reason", k)
			}
		}
	}
	// The MIOSA receiver stays marked unverified in its source until MIOSA
	// documents its scheme.
	src, err := os.ReadFile(filepath.Join(be, "compute", "webhook.go"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "UNVERIFIED") {
		t.Error("compute/webhook.go no longer marks the MIOSA signature scheme UNVERIFIED")
	}
}

func unreasonedEntries(t *testing.T, file, varName string) []string {
	t.Helper()
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, file, nil, parser.ParseComments)
	if err != nil {
		t.Fatal(err)
	}
	var lit *ast.CompositeLit
	ast.Inspect(f, func(n ast.Node) bool {
		vs, ok := n.(*ast.ValueSpec)
		if !ok {
			return true
		}
		for i, id := range vs.Names {
			if id.Name == varName && i < len(vs.Values) {
				lit, _ = vs.Values[i].(*ast.CompositeLit)
			}
		}
		return lit == nil
	})
	if lit == nil {
		t.Fatalf("%s: var %s not found", file, varName)
	}
	commentEnd := map[int]bool{}  // lines a comment ends on
	commentLine := map[int]bool{} // lines holding a comment
	for _, cg := range f.Comments {
		for _, c := range cg.List {
			commentLine[fset.Position(c.Pos()).Line] = true
		}
		commentEnd[fset.Position(cg.End()).Line] = true
	}
	var out []string
	covered, prevEnd := false, -10
	for _, el := range lit.Elts {
		start, end := fset.Position(el.Pos()).Line, fset.Position(el.End()).Line
		switch {
		case commentEnd[start-1]:
			covered = true // a comment opens this run
		case start != prevEnd+1:
			covered = false // a blank line ends the run
		}
		if !covered && !commentLine[end] {
			kv, _ := el.(*ast.KeyValueExpr)
			name := "?"
			if kv != nil {
				name = exprString(kv.Key)
			}
			out = append(out, name)
		}
		prevEnd = end
	}
	return out
}

func exprString(e ast.Expr) string {
	switch v := e.(type) {
	case *ast.BasicLit:
		return v.Value
	case *ast.BinaryExpr:
		return exprString(v.X) + "+" + exprString(v.Y)
	case *ast.SelectorExpr:
		return exprString(v.X) + "." + v.Sel.Name
	case *ast.Ident:
		return v.Name
	}
	return "?"
}

// TestHookRoutesRefuseUnsigned checks every webhook route refuses a
// delivery without a valid signature, and the MIOSA one answers a signed
// delivery 404 (off) while its env is unset. The signature checks with the
// secrets set are in usage and compute (hookRoutes names them).
func TestHookRoutesRefuseUnsigned(t *testing.T) {
	t.Setenv("FOS_MIOSA_WEBHOOK_SECRET", "")
	t.Setenv("FOS_MIOSA_WEBHOOK_SCHEME", "")
	e, d := x30Engine(t, "")
	for _, ri := range d.Routes.All() {
		if ri.Kind != platform.KindHook {
			continue
		}
		for _, sig := range []map[string]string{nil, {"Stripe-Signature": "t=1,v1=deadbeef", compute.WebhookSignatureHeader: "sha256=deadbeef"}} {
			req, _ := http.NewRequest(ri.Method, ri.Path, strings.NewReader(`{"id":"evt_x30","type":"x30.probe"}`))
			req.Header.Set("Content-Type", "application/json")
			for k, v := range sig {
				req.Header.Set(k, v)
			}
			w := httptest.NewRecorder()
			e.ServeHTTP(w, req)
			// A refusal: a 4xx, or 503 not_configured while the
			// provider's signing secret isn't set. Never processed.
			if (w.Code < 400 || w.Code >= 500) && w.Code != http.StatusServiceUnavailable {
				t.Errorf("%s %s with signature %v: got %d, want a refusal", ri.Method, ri.Path, sig, w.Code)
			}
			if ri.Path == platform.PrefixHooks+"/miosa" && sig != nil && w.Code != http.StatusNotFound {
				t.Errorf("the MIOSA receiver answered a signed delivery %d while FOS_MIOSA_WEBHOOK_SECRET is unset, want 404 (off)", w.Code)
			}
		}
	}
}
