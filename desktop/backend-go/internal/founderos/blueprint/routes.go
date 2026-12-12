package blueprint

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts M09's routes (§5.2) and its agent tools (§7). The graph
// itself is GET /graph?view=blueprint on the shared graph service.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	type rt = platform.R
	member, manager := platform.RoleMember, platform.RoleManager
	read, write, spend := platform.ClassRead, platform.ClassWrite, platform.ClassSpend
	g := r.Group("/blueprint")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/summary", Perm: "blueprint.summary.read", Min: member, Class: read}, h.summary},
		{rt{Method: http.MethodGet, Path: "/nodes/*id", Perm: "blueprint.nodes.get", Min: member, Class: read}, h.node},
		{rt{Method: http.MethodPost, Path: "/recompile", Perm: "blueprint.recompile.run", Min: manager, Class: read}, h.recompile},
		{rt{Method: http.MethodPost, Path: "/ask", Perm: "blueprint.ask.create", Min: member, Class: spend, Idempotent: true}, h.ask},
		{rt{Method: http.MethodGet, Path: "/asks", Perm: "blueprint.asks.list", Min: member, Class: read}, h.asks},
		{rt{Method: http.MethodGet, Path: "/prefs", Perm: "blueprint.prefs.read", Min: member, Class: read}, h.getPrefs},
		{rt{Method: http.MethodPut, Path: "/prefs", Perm: "blueprint.prefs.update", Min: member, Class: write}, h.putPrefs},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	registerTools(d, s)
}
