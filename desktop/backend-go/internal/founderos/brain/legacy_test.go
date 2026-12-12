package brain_test

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M07-B11: GladOS's old brain is gone. No FounderOS route is /database,
// /knowledge or /drift, and the scripts/fos guard (its name is built below,
// so this file passes its own scan) finds none of its names in web/src or
// internal/founderos.
func TestNoGBrainRoutes(t *testing.T) {
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), func(c *gin.Context) { c.Next() }, d)
	for _, r := range e.Routes() {
		for _, banned := range []string{"/database", "/knowledge", "/drift"} {
			if strings.Contains(r.Path, banned) {
				t.Errorf("%s %s: the %s route is removed (M07-B11)", r.Method, r.Path, banned)
			}
		}
	}
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..")
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	out, err := exec.Command(node, filepath.Join(root, "scripts", "fos", "no-g"+"brain")).CombinedOutput()
	if err != nil {
		t.Fatalf("the guard failed: %v\n%s", err, out)
	}
}
