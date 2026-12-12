package funnel

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts M04's routes (§5) and agent tools (§7). Members read;
// managers refresh and keep the lead magnets register; admins change the
// settings. POST /refresh is a read (it only busts the cache).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	type rt = platform.R
	member, manager, admin := platform.RoleMember, platform.RoleManager, platform.RoleAdmin
	read, write, destroy := platform.ClassRead, platform.ClassWrite, platform.ClassDestroy
	g := r.Group("/funnel")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/status", Perm: "funnel.status.read", Min: member, Class: read}, h.status},
		{rt{Method: http.MethodGet, Path: "/overview", Perm: "funnel.overview.read", Min: member, Class: read}, h.overview},
		{rt{Method: http.MethodGet, Path: "/attention", Perm: "funnel.attention.list", Min: member, Class: read}, h.attention},
		{rt{Method: http.MethodGet, Path: "/journeys", Perm: "funnel.journeys.list", Min: member, Class: read}, h.journeys},
		{rt{Method: http.MethodGet, Path: "/journeys/:id", Perm: "funnel.journeys.get", Min: member, Class: read}, h.journey},
		{rt{Method: http.MethodGet, Path: "/archive", Perm: "funnel.archive.list", Min: member, Class: read}, h.archive},
		{rt{Method: http.MethodGet, Path: "/attribution", Perm: "funnel.attribution.read", Min: member, Class: read}, h.attribution},
		{rt{Method: http.MethodGet, Path: "/attribution/leads", Perm: "funnel.attribution_leads.list", Min: member, Class: read}, h.attributionLeads},
		{rt{Method: http.MethodGet, Path: "/attribution/leads/:id/events", Perm: "funnel.attribution_lead_events.list", Min: member, Class: read}, h.leadEvents},
		{rt{Method: http.MethodPost, Path: "/refresh", Perm: "funnel.refresh.create", Min: manager, Class: read}, h.refresh},
		{rt{Method: http.MethodGet, Path: "/settings", Perm: "funnel.settings.read", Min: member, Class: read}, h.settings},
		{rt{Method: http.MethodPut, Path: "/settings", Perm: "funnel.settings.update", Min: admin, Class: write}, h.putSettings},
		{rt{Method: http.MethodGet, Path: "/lead-magnets", Perm: "funnel.lead_magnets.list", Min: member, Class: read}, h.listMagnets},
		{rt{Method: http.MethodGet, Path: "/lead-magnets/charts", Perm: "funnel.lead_magnet_charts.read", Min: member, Class: read}, h.charts},
		{rt{Method: http.MethodPost, Path: "/lead-magnets", Perm: "funnel.lead_magnets.create", Min: manager, Class: write, Idempotent: true}, h.createMagnet},
		{rt{Method: http.MethodPatch, Path: "/lead-magnets/:id", Perm: "funnel.lead_magnets.update", Min: manager, Class: write}, h.patchMagnet},
		{rt{Method: http.MethodDelete, Path: "/lead-magnets/:id", Perm: "funnel.lead_magnets.delete", Min: manager, Class: destroy}, h.deleteMagnet},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	registerTools(d, s)
}
