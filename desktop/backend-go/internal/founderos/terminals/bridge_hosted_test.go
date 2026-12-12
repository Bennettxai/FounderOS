//go:build fos_hosted

package terminals_test

// T-54 in the hosted build: go test -tags fos_hosted ./internal/founderos/terminals -run TestBridgeRouteAbsentHosted

import (
	"context"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

func TestBridgeRouteAbsentHosted(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), func(c *gin.Context) { c.Next() }, d)
	terminalsRoutes := 0
	for _, r := range e.Routes() {
		if strings.Contains(r.Path, "/local/harness") {
			t.Errorf("the hosted build registers %s %s", r.Method, r.Path)
		}
		if strings.HasPrefix(r.Path, "/api/v1/fos/terminals/") {
			terminalsRoutes++
		}
	}
	if terminalsRoutes == 0 {
		t.Fatal("no terminals routes at all: is the router built?")
	}
	if ok, why := terminals.From(d).Bridge().Available(context.Background()); ok || why != terminals.ReasonOperatorOnly {
		t.Fatalf("hosted bridge available %v %q", ok, why)
	}
}
