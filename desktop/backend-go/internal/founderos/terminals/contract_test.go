package terminals_test

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
	"gopkg.in/yaml.v3"
)

// T-50: every terminals route is in the bundled contract with its class and
// role, the contract documents no route that doesn't exist, and
// terminal.status is declared on the workspace stream.
func TestRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]struct {
			Class  string `yaml:"x-action-class"`
			Role   string `yaml:"x-min-role"`
			Events []struct {
				Event string `yaml:"event"`
			} `yaml:"x-sse-events"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	param := regexp.MustCompile(`:([A-Za-z_]+)`)
	ours := map[string]bool{}
	for _, r := range e.d.Routes.All() {
		if r.Module != terminals.Module || !strings.HasPrefix(r.Path, "/api/v1/fos/terminals") {
			continue
		}
		p := param.ReplaceAllString(r.Path, "{$1}")
		ours[r.Method+" "+p] = true
		op, ok := doc.Paths[p][strings.ToLower(r.Method)]
		if !ok {
			t.Errorf("%s %s isn't in the contract", r.Method, p)
			continue
		}
		if op.Class != string(r.Class) {
			t.Errorf("%s %s: class %q, route %q", r.Method, p, op.Class, r.Class)
		}
		if r.Kind == platform.KindSession && op.Role != r.MinRole.String() {
			t.Errorf("%s %s: role %q, route %q", r.Method, p, op.Role, r.MinRole)
		}
	}
	for p, ops := range doc.Paths {
		if !strings.HasPrefix(p, "/api/v1/fos/terminals") {
			continue
		}
		for m := range ops {
			if !ours[strings.ToUpper(m)+" "+p] {
				t.Errorf("the contract documents %s %s, which doesn't exist", strings.ToUpper(m), p)
			}
		}
	}
	if len(ours) < 18 {
		t.Fatalf("only %d terminals routes", len(ours))
	}
	found := false
	for _, ev := range doc.Paths["/api/v1/fos/events"]["get"].Events {
		found = found || ev.Event == terminals.StreamTopic
	}
	if !found {
		t.Error("the terminals topic (terminal.status) isn't in the workspace stream's x-sse-events")
	}
}
