//go:build fos_hosted

package founderos_test

// W13-34: the hosted build (-tags fos_hosted) has no local shell or Canopy
// code path: no desktop, local operator or Canopy route, no /canopy root
// route, and neither the desktophost nor the canopy package in the server's
// dependency graph. Run: go test -tags fos_hosted ./internal/founderos/... -run TestHostedBuildHasNoLocalShellOrCanopy

import (
	"os/exec"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestHostedBuildHasNoLocalShellOrCanopy(t *testing.T) {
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
		for _, bad := range []string{"/canopy", "/fos/local/", "/fos/desktop/", "/fos/canopy/"} {
			if strings.Contains(r.Path, bad) {
				t.Errorf("the hosted build registers %s %s", r.Method, r.Path)
			}
		}
	}
	out, err := exec.Command("go", "list", "-tags", "fos_hosted", "-deps", "github.com/rhl/businessos-backend/cmd/server").CombinedOutput()
	if err != nil {
		t.Fatalf("go list: %v\n%s", err, out)
	}
	for _, pkg := range []string{"internal/founderos/desktophost", "internal/founderos/canopy"} {
		if strings.Contains(string(out), "/"+pkg+"\n") {
			t.Errorf("the hosted server depends on %s", pkg)
		}
	}
	// And the local build does (so the check above can fail).
	out, err = exec.Command("go", "list", "-deps", "github.com/rhl/businessos-backend/cmd/server").CombinedOutput()
	if err != nil || !strings.Contains(string(out), "/internal/founderos/canopy\n") {
		t.Fatalf("the local build lost canopy: %v", err)
	}
}
