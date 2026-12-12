package demo_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/demo"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// restart builds a new server process's deps on the same database: nothing
// in memory survives, as after a restart.
func (e *env) restart() {
	e.t.Helper()
	cfg := e.d.Config
	d := founderos.Build(cfg, fostest.AppFor(e.t, e.pool), nil)
	d.Upstream = fostest.UpstreamFor(e.t, e.pool)
	e.d, e.s, e.engine = d, demo.From(d), gin.New()
	e.s.SetAllowed(true)
	e.s.Sync = true
	founderos.RegisterRoutes(e.engine.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(e.t, e.pool)), d)
	e.s.Boot(context.Background())
}

// TestDemoFakeStateSurvivesRestart (W12-09): a service connected while
// filming is still connected after a restart (fos_demo_fake_state).
func TestDemoFakeStateSurvivesRestart(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	before := e.call(http.MethodGet, "/api/v1/fos/connections", e.owner, d, nil)
	if strings.Contains(string(before.raw), `"slug":"hubspot"`) {
		t.Fatal("hubspot connected before the test connected it")
	}
	r := e.call(http.MethodPost, "/api/v1/fos/connections/hubspot/oauth/start", e.owner, d, map[string]any{})
	if r.code >= 300 {
		t.Fatalf("connect: %d %s", r.code, r.raw)
	}
	e.restart()
	after := e.call(http.MethodGet, "/api/v1/fos/connections", e.owner, d, nil)
	if !strings.Contains(string(after.raw), `"slug":"hubspot"`) {
		t.Fatalf("after a restart hubspot isn't connected: %.300s", after.raw)
	}
	if n := e.count(`SELECT count(*) FROM fos_demo_fake_state WHERE workspace_id = $1 AND fake = 'connections' AND key = 'hubspot'`, d); n != 1 {
		t.Fatalf("fake state rows %d", n)
	}
}

// TestDemoFakesSeededAtBoot (W12-09): after a restart the in-memory fakes
// (computers, the Brain's corpus) are the world's again.
func TestDemoFakesSeededAtBoot(t *testing.T) {
	e := newEnv(t)
	d := e.turnOn()
	e.restart()
	comp := e.call(http.MethodGet, "/api/v1/fos/compute/computers", e.owner, d, nil)
	if comp.code != 200 || !strings.Contains(string(comp.raw), "Render box") {
		t.Fatalf("computers after restart: %d %.300s", comp.code, comp.raw)
	}
	brain := e.call(http.MethodGet, "/api/v1/fos/brain/search?q=Fern+Hollow", e.owner, d, nil)
	if brain.code != 200 || !strings.Contains(string(brain.raw), "Client brief: Fern Hollow Dental") {
		t.Fatalf("brain search after restart: %d %.300s", brain.code, brain.raw)
	}
}

// TestInstallFakesStayInMemory (W12-09): install-wide test fakes
// (FOS_FAKES) never write fake state, and a real workspace can't hold any.
func TestInstallFakesStayInMemory(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{"miosa": true, "oe": true} })
	_ = e.turnOn()
	r := e.call(http.MethodPost, "/api/v1/fos/connections/hubspot/oauth/start", e.owner, e.ws, map[string]any{})
	_ = r
	if n := e.count(`SELECT count(*) FROM fos_demo_fake_state WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("the real workspace has %d fake-state rows", n)
	}
	if err := e.d.DemoStatePut(platform.JobScope(context.Background(), e.ws, "test"), "miosa", "k", 1); err == nil {
		t.Fatal("fake state written for a real workspace")
	}
}
