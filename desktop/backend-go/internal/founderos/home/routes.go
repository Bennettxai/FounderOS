// Package home is M01 Home, the owner view at / (spec/modules/M01-home.md).
// Home reads; it owns only each member's prefs (migration 202). One
// aggregate route serves every card, each section with its own state,
// source and budget, so a failing or slow source degrades only its card.
package home

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Attach wires Home on d: its service, the providers for every module and
// the team graph view. founderos.Build calls it after the modules attach.
func Attach(d *platform.Deps) *Service {
	s := From(d)
	s.SetupHref = connections.SetupHref
	attachProviders(d)
	registerTeamView(d)
	return s
}

// Register mounts Home's routes (§5.1) and its agent tool (§7).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	h := &handlers{s: s}
	g := r.Group("/home")
	read, write := platform.ClassRead, platform.ClassWrite
	d.Routes.Route(g, platform.R{Method: http.MethodGet, Path: "", Perm: "home.payload.read", Module: Module, Min: platform.RoleMember, Class: read}, h.get)
	d.Routes.Route(g, platform.R{Method: http.MethodGet, Path: "/prefs", Perm: "home.prefs.read", Module: Module, Min: platform.RoleMember, Class: read}, h.getPrefs)
	d.Routes.Route(g, platform.R{Method: http.MethodPut, Path: "/prefs", Perm: "home.prefs.update", Module: Module, Min: platform.RoleMember, Class: write}, h.putPrefs)
	registerTools(d)
}
