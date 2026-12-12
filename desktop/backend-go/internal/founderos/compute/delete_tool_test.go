package compute_test

import (
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M06-B13: deleting a computer is a person's call. No agent tool can do it,
// whatever its name or class.
func TestAgentDeleteHasNoTool(t *testing.T) {
	e := newEnv(t)
	tools := agents.Tools(e.d)
	seen := 0
	for _, tl := range tools {
		if tl.Module != "compute" && !strings.HasPrefix(tl.Name, "compute_") {
			continue
		}
		seen++
		if tl.Class == platform.ClassDestroy || strings.Contains(tl.Name, "delete") || strings.Contains(tl.Name, "destroy") || strings.Contains(tl.Name, "remove") {
			t.Fatalf("compute exposes a delete-shaped tool to agents: %s (%s)", tl.Name, tl.Class)
		}
	}
	if seen == 0 {
		t.Fatal("no compute tools registered: the check would pass vacuously")
	}
}
