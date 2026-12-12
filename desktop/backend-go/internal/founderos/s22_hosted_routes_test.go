//go:build fos_hosted

package founderos_test

// S-H-10's hosted half (s22_hosted_test.go runs it with -tags fos_hosted):
// the hosted route table mounts no harness bridge, and harnesses are off in
// the hosted build even with a fully local operator mode installed.

import (
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

func TestHostedRouteTableHasNoHarness(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	e := gin.New()
	noAuth := func(c *gin.Context) { c.Next() }
	founderos.RegisterRoutes(e.Group("/api/v1"), noAuth, d)
	founderos.RegisterRoot(e, noAuth, d)
	if len(e.Routes()) < 100 {
		t.Fatalf("only %d routes: is the router built?", len(e.Routes()))
	}
	for _, r := range e.Routes() {
		if r.Path == terminals.BridgePath || strings.Contains(r.Path, "/local/harness") || strings.Contains(strings.ToLower(r.Path), "harness") {
			t.Errorf("the hosted build registers %s %s", r.Method, r.Path)
		}
	}

	t.Setenv("FOS_HARNESSES", "on")
	security.InstallOperator(security.Operator{Secret: strings.Repeat("s", 40), LoopbackBind: true})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	if on, reason := security.HarnessesOn(); on || reason != security.HarnessesReasonHosted {
		t.Fatalf("hosted build: HarnessesOn = (%v, %q)", on, reason)
	}
}
