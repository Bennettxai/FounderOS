package founderos_test

// The contract check (SPEC §6.4, X09), run by scripts/fos/contract-check.
// It enumerates the gin routes under /api/v1/fos/, /api/v1/fos-worker/ and
// /api/v1/fos-hooks/ and fails on any route missing from
// docs/founderos/openapi.yaml, or any yaml /api/v1/fos* path with no route.
// It also checks each operation's declared gate against the registry and
// that every $ref resolves.

import (
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"gopkg.in/yaml.v3"
)

type operation struct {
	ActionClass string           `yaml:"x-action-class"`
	MinRole     string           `yaml:"x-min-role"`
	SSEEvents   []map[string]any `yaml:"x-sse-events"`
	Parameters  []map[string]any `yaml:"parameters"`
	Security    []map[string]any `yaml:"security"`
	Responses   map[string]any   `yaml:"responses"`
}

var methods = []string{"get", "put", "post", "delete", "options", "head", "patch"}

func specPath(t *testing.T) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	// .../desktop/backend-go/internal/founderos/contract_test.go -> repo root
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "docs", "founderos", "openapi.yaml")
}

var ginParam = regexp.MustCompile(`[:*]([A-Za-z_][A-Za-z0-9_]*)`)

func toOpenAPI(p string) string { return ginParam.ReplaceAllString(p, "{$1}") }

func isFOS(p string) bool {
	return strings.HasPrefix(p, "/api/v1/fos/") || strings.HasPrefix(p, "/api/v1/fos-worker/") ||
		strings.HasPrefix(p, "/api/v1/fos-hooks/") || p == "/api/v1/fos"
}

func TestContract(t *testing.T) {
	gin.SetMode(gin.TestMode)
	raw, err := os.ReadFile(specPath(t))
	if err != nil {
		t.Fatalf("read contract: %v", err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse contract: %v", err)
	}
	if v, _ := doc["openapi"].(string); !strings.HasPrefix(v, "3.1") {
		t.Fatalf("openapi version %q, want 3.1.x", v)
	}
	var spec struct {
		Paths map[string]map[string]operation `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("parse paths: %v", err)
	}

	// The live route table.
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	e := gin.New()
	noAuth := func(c *gin.Context) { c.Next() }
	founderos.RegisterRoutes(e.Group("/api"), noAuth, d)
	founderos.RegisterRoutes(e.Group("/api/v1"), noAuth, d)

	routes := map[string]platform.RouteInfo{}
	for _, r := range e.Routes() {
		if strings.HasPrefix(r.Path, "/api/fos") {
			t.Errorf("%s %s is mounted on legacy /api", r.Method, r.Path)
		}
		if !isFOS(r.Path) {
			continue
		}
		info, ok := d.Routes.Lookup(r.Method, r.Path)
		if !ok {
			t.Errorf("%s %s is not registered through platform.Routes", r.Method, r.Path)
		}
		routes[r.Method+" "+toOpenAPI(r.Path)] = info
	}
	if len(routes) == 0 {
		t.Fatal("no FounderOS routes found")
	}

	documented := map[string]operation{}
	for p, item := range spec.Paths {
		if !strings.HasPrefix(p, "/api/v1/fos") {
			continue
		}
		for _, m := range methods {
			if op, ok := item[m]; ok {
				documented[strings.ToUpper(m)+" "+p] = op
			}
		}
	}

	var missing, orphan []string
	for k := range routes {
		if _, ok := documented[k]; !ok {
			missing = append(missing, k)
		}
	}
	// The hosted build compiles no local desktop and no Canopy on the host
	// (W01-SEC-07d): the contract documents those routes for the Mac, and in
	// the hosted build each must be absent rather than mounted.
	hostOnly := map[string]bool{
		"GET /api/v1/fos/desktop/apps":       true,
		"GET /api/v1/fos/local/operator":     true,
		"GET /api/v1/fos/canopy/status":      true,
		"POST /api/v1/fos/canopy/instance":   true,
		"DELETE /api/v1/fos/canopy/instance": true,
		// 2.2 T (CR68): the HarnessBridge socket, local build only.
		"GET /api/v1/fos/local/harness/ws": true,
		// The harness pins and events routes Electron main calls (S-H-07,
		// S-H-14), local build only.
		"GET /api/v1/fos/local/harness/pins":    true,
		"POST /api/v1/fos/local/harness/pins":   true,
		"POST /api/v1/fos/local/harness/events": true,
	}
	for k := range documented {
		_, mounted := routes[k]
		if hosting.HostedBuild && hostOnly[k] {
			if mounted {
				t.Errorf("hosted build mounts %s, a route for the Mac only", k)
			}
			continue
		}
		if !mounted {
			orphan = append(orphan, k)
		}
	}
	sort.Strings(missing)
	sort.Strings(orphan)
	for _, k := range missing {
		t.Errorf("route missing from docs/founderos/openapi.yaml: %s", k)
	}
	for _, k := range orphan {
		t.Errorf("openapi.yaml documents a route that doesn't exist: %s", k)
	}

	// Declared gates match the registry.
	for k, info := range routes {
		op, ok := documented[k]
		if !ok {
			continue
		}
		if op.ActionClass != string(info.Class) {
			t.Errorf("%s: x-action-class %q, route declares %q", k, op.ActionClass, info.Class)
		}
		switch info.Kind {
		case platform.KindSession:
			if op.MinRole != info.MinRole.String() {
				t.Errorf("%s: x-min-role %q, route declares %q", k, op.MinRole, info.MinRole)
			}
			if !hasSecurity(op, "sessionCookie") {
				t.Errorf("%s: session route without sessionCookie security", k)
			}
			if !hasParam(op, "WorkspaceHeader") && !hasParam(op, "WorkspaceHeaderOptional") {
				t.Errorf("%s: session route without the X-Workspace-ID parameter", k)
			}
		case platform.KindWorker:
			if !hasSecurity(op, "machineToken") {
				t.Errorf("%s: worker route without machineToken security", k)
			}
		}
		if info.Idempotent && !hasParam(op, "IdempotencyKey") {
			t.Errorf("%s: accepts Idempotency-Key but doesn't document it", k)
		}
		if streams(op) && len(op.SSEEvents) == 0 {
			t.Errorf("%s: SSE route without x-sse-events", k)
		}
	}

	// Every $ref resolves.
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for key, val := range x {
				if key == "$ref" {
					ref, _ := val.(string)
					if !resolves(doc, ref) {
						t.Errorf("unresolved $ref %q", ref)
					}
				}
				walk(val)
			}
		case []any:
			for _, val := range x {
				walk(val)
			}
		}
	}
	walk(doc)
}

func hasSecurity(op operation, name string) bool {
	for _, s := range op.Security {
		if _, ok := s[name]; ok {
			return true
		}
	}
	return false
}

func hasParam(op operation, name string) bool {
	for _, p := range op.Parameters {
		if ref, _ := p["$ref"].(string); strings.HasSuffix(ref, "/"+name) {
			return true
		}
	}
	return false
}

func streams(op operation) bool {
	ok, _ := op.Responses["200"].(map[string]any)
	content, _ := ok["content"].(map[string]any)
	_, sse := content["text/event-stream"]
	return sse
}

func resolves(doc map[string]any, ref string) bool {
	if !strings.HasPrefix(ref, "#/") {
		return false
	}
	var cur any = doc
	for _, part := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		m, ok := cur.(map[string]any)
		if !ok {
			return false
		}
		if cur, ok = m[part]; !ok {
			return false
		}
	}
	return true
}
