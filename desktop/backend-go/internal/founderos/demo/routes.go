package demo

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts the Settings switch's routes (docs/founderos/openapi/
// demo.yaml). Every one is owner only, answers 404 unless
// FOS_DEMO_WORKSPACE=allow, and answers 404 inside a demo workspace.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := Attach(d)
	g := r.Group("/settings/demo")
	own := platform.RoleOwner
	d.Routes.Route(g, platform.R{Method: http.MethodGet, Path: "", Perm: "settings.demo.read", Module: "settings", Min: own, Class: platform.ClassRead}, s.handleGet)
	d.Routes.Route(g, platform.R{Method: http.MethodPut, Path: "", Perm: "settings.demo.update", Module: "settings", Min: own, Class: platform.ClassDestroy}, s.handlePut)
	d.Routes.Route(g, platform.R{Method: http.MethodPost, Path: "/regenerate", Perm: "settings.demo.regenerate", Module: "settings", Min: own, Class: platform.ClassDestroy}, s.handleRegenerate)
}

func (s *Service) handleGet(c *gin.Context) {
	st, err := s.Status(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

func (s *Service) handlePut(c *gin.Context) {
	if _, err := s.guard(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	var body struct {
		On *bool `json:"on"`
	}
	b, _ := io.ReadAll(io.LimitReader(c.Request.Body, 4096))
	if err := json.Unmarshal(b, &body); err != nil || body.On == nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "Send {\"on\": true} or {\"on\": false}."))
		return
	}
	st, err := s.SetOn(c.Request.Context(), *body.On)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, st)
}

func (s *Service) handleRegenerate(c *gin.Context) {
	st, err := s.Regenerate(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, st)
}
