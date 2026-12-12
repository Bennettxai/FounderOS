//go:build fos_hosted

package terminals_test

// T-04's Go half: the hosted build has no local terminal path. There is no
// PTY daemon to supervise on a server, so nothing in the hosted route table
// reaches this Mac: no /fos/local/ route at all (the HarnessBridge socket,
// the harness pins and events routes, the operator answer), and the
// terminals package compiles neither bridge_local.go nor harness_local.go.
// The harness answer stays off and the bridge unavailable even with a fully
// local operator mode installed and FOS_HARNESSES forced on.
//
//	go test -tags fos_hosted ./internal/founderos/... -run TestHostedBuildHasNoLocalTerminals

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

func TestHostedBuildHasNoLocalTerminals(t *testing.T) {
	if !hosting.HostedBuild {
		t.Fatal("run with -tags fos_hosted")
	}
	gin.SetMode(gin.TestMode)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	e := gin.New()
	noAuth := func(c *gin.Context) { c.Next() }
	founderos.RegisterRoutes(e.Group("/api/v1"), noAuth, d)
	founderos.RegisterRoot(e, noAuth, d)
	termRoutes := 0
	for _, r := range e.Routes() {
		if strings.Contains(r.Path, "/fos/local/") || strings.Contains(r.Path, "/local/harness") {
			t.Errorf("the hosted build registers %s %s", r.Method, r.Path)
		}
		if strings.HasPrefix(r.Path, "/api/v1/fos/terminals/") {
			termRoutes++
		}
	}
	if termRoutes == 0 {
		t.Fatal("no terminals routes at all: is the router built?")
	}

	// The package's hosted file list.
	out, err := exec.Command("go", "list", "-tags", "fos_hosted", "-f", "{{.GoFiles}}", "github.com/rhl/businessos-backend/internal/founderos/terminals").CombinedOutput()
	if err != nil {
		t.Fatalf("go list: %v\n%s", err, out)
	}
	files := strings.Fields(strings.Trim(strings.TrimSpace(string(out)), "[]"))
	for _, f := range files {
		if f == "bridge_local.go" || f == "harness_local.go" {
			t.Errorf("the hosted build compiles %s", f)
		}
	}
	have := map[string]bool{}
	for _, f := range files {
		have[filepath.Base(f)] = true
	}
	if !have["bridge_hosted.go"] || !have["harness_hosted.go"] {
		t.Fatalf("the hosted stubs are missing from %v: is this test looking at the right files?", files)
	}

	// Operator mode installed and the env forcing harnesses on: still off.
	t.Setenv("FOS_HARNESSES", "on")
	security.InstallOperator(security.Operator{Secret: strings.Repeat("s", 40), LoopbackBind: true})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	if on, why := security.HarnessesOn(); on || why != security.HarnessesReasonHosted {
		t.Fatalf("HarnessesOn = (%v, %q)", on, why)
	}
	if ok, why := terminals.From(d).Bridge().Available(context.Background()); ok || why != terminals.ReasonOperatorOnly {
		t.Fatalf("bridge available %v %q", ok, why)
	}
}
