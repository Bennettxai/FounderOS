package graph

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts GET /graph (SPEC §7.4). Each view's module switch is
// checked per view, so the route itself belongs to the platform.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	d.Routes.Route(r, platform.R{
		Method: http.MethodGet, Path: "/graph", Perm: "platform.graph.read", Module: "platform",
		Min: platform.RoleMember, Class: platform.ClassRead,
	}, func(c *gin.Context) {
		view := strings.TrimSpace(c.Query("view"))
		if view == "" {
			platform.Fail(c, platform.BadRequest("unknown_view", "Name a graph view: view=knowledge, skills, team or blueprint."))
			return
		}
		p, err := s.Get(c.Request.Context(), view)
		if err != nil {
			platform.Fail(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, p)
	})
}
