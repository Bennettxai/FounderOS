package agents

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// RegisterCreatures mounts B's creature route (instrument.yaml; SPEC CR44):
// GET /agents/:id/creature (member) and PUT (manager and up, CR73). It is
// mounted from founderos.go next to Register, so A's routes.go is untouched.
func RegisterCreatures(r *gin.RouterGroup, d *platform.Deps) {
	h := &handlers{s: From(d)}
	ag := r.Group("/agents")
	for _, x := range []struct {
		r platform.R
		h gin.HandlerFunc
	}{
		{platform.R{Method: http.MethodGet, Path: "/:id/creature", Perm: "agents.creature.read", Min: platform.RoleMember, Class: platform.ClassRead}, h.getCreature},
		{platform.R{Method: http.MethodPut, Path: "/:id/creature", Perm: "agents.creature.update", Min: platform.RoleManager, Class: platform.ClassWrite, Idempotent: true}, h.putCreature},
	} {
		x.r.Module = Module
		d.Routes.Route(ag, x.r, x.h)
	}
}

func (h *handlers) getCreature(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	out, err := h.s.GetCreature(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) putCreature(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var in CreatureInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.PutCreature(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
