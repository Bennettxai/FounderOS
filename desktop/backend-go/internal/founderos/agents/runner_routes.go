package agents

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// registerRunnerRoutes mounts A's runner and tray reads (A §6.1; contract:
// docs/founderos/openapi/conductor.yaml). Register calls it before the
// /agents/:id routes.
//
//   - GET /agents/runners/health: the three runners and the cloud uptime (A-23)
//   - GET /agents/runs: every run with where it ran (A-26's Runs tab)
//   - GET /agents/costs?window=7d|30d: spend per agent and runner (A-26)
//   - GET /agents/needs-you: the tray's rows (A-28)
func registerRunnerRoutes(ag *gin.RouterGroup, d *platform.Deps, s *Service) {
	read := func(path, perm string, h func(c *gin.Context) (any, error)) {
		d.Routes.Route(ag, platform.R{Method: http.MethodGet, Path: path, Perm: perm, Min: platform.RoleMember, Class: platform.ClassRead, Module: Module},
			func(c *gin.Context) {
				out, err := h(c)
				if err != nil {
					platform.Fail(c, err)
					return
				}
				c.JSON(http.StatusOK, out)
			})
	}
	read("/runners/health", "agents.runners.health", func(c *gin.Context) (any, error) { return s.RunnersHealth(c.Request.Context()) })
	read("/runs", "agents.runs.list_all", func(c *gin.Context) (any, error) {
		p, err := platform.ParsePage(c)
		if err != nil {
			return nil, err
		}
		return s.ListRuns(c.Request.Context(), c.Query("runner"), p)
	})
	read("/costs", "agents.costs.read", func(c *gin.Context) (any, error) { return s.AgentCosts(c.Request.Context(), c.Query("window")) })
	read("/needs-you", "agents.needs_you.list", func(c *gin.Context) (any, error) { return s.NeedsYou(c.Request.Context()) })
}
