package skills

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts M08's routes (§5.2) and its agent tools (§7). Members
// read and propose; managers create, edit, link, import and reindex;
// archiving and restoring need admin, which Patch checks (§5.1). W07 adds
// the timeline and view prefs: member reads, and a member write that
// touches only the caller's own prefs row (W07-24).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	type rt = platform.R
	member, manager := platform.RoleMember, platform.RoleManager
	read, write := platform.ClassRead, platform.ClassWrite
	g := r.Group("/skills")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "", Perm: "skills.skills.list", Min: member, Class: read}, h.list},
		{rt{Method: http.MethodGet, Path: "/groups", Perm: "skills.groups.list", Min: member, Class: read}, h.groups},
		// W07-12 and W07-14: the replay's timeline and the caller's own view prefs.
		{rt{Method: http.MethodGet, Path: "/timeline", Perm: "skills.timeline.list", Min: member, Class: read}, h.timeline},
		{rt{Method: http.MethodGet, Path: "/view-prefs", Perm: "skills.view_prefs.get", Min: member, Class: read}, h.viewPrefs},
		{rt{Method: http.MethodPut, Path: "/view-prefs", Perm: "skills.view_prefs.update", Min: member, Class: write}, h.putViewPrefs},
		{rt{Method: http.MethodGet, Path: "/:slug", Perm: "skills.skills.get", Min: member, Class: read}, h.get},
		{rt{Method: http.MethodGet, Path: "/:slug/files", Perm: "skills.files.list", Min: member, Class: read}, h.files},
		{rt{Method: http.MethodGet, Path: "/:slug/files/content", Perm: "skills.files.read", Min: member, Class: read}, h.fileContent},
		{rt{Method: http.MethodGet, Path: "/:slug/versions", Perm: "skills.versions.list", Min: member, Class: read}, h.versions},
		{rt{Method: http.MethodGet, Path: "/:slug/versions/:sha", Perm: "skills.versions.get", Min: member, Class: read}, h.version},
		{rt{Method: http.MethodGet, Path: "/:slug/runs", Perm: "skills.runs.list", Min: member, Class: read}, h.runs},
		{rt{Method: http.MethodPost, Path: "/propose", Perm: "skills.propose.read", Min: member, Class: read, Idempotent: true}, h.propose},
		{rt{Method: http.MethodPost, Path: "", Perm: "skills.skills.create", Min: manager, Class: write, Idempotent: true}, h.create},
		{rt{Method: http.MethodPatch, Path: "/:slug", Perm: "skills.skills.update", Min: manager, Class: write}, h.patch},
		{rt{Method: http.MethodPut, Path: "/:slug/body", Perm: "skills.body.update", Min: manager, Class: write}, h.putBody},
		{rt{Method: http.MethodPost, Path: "/:slug/agents", Perm: "skills.agents.link", Min: manager, Class: write, Idempotent: true}, h.link},
		{rt{Method: http.MethodDelete, Path: "/:slug/agents/:agent_id", Perm: "skills.agents.unlink", Min: manager, Class: write}, h.unlink},
		{rt{Method: http.MethodPost, Path: "/:slug/deps", Perm: "skills.deps.create", Min: manager, Class: write, Idempotent: true}, h.addDep},
		{rt{Method: http.MethodDelete, Path: "/:slug/deps/:builds_on", Perm: "skills.deps.delete", Min: manager, Class: write}, h.removeDep},
		{rt{Method: http.MethodPost, Path: "/:slug/reindex", Perm: "skills.reindex.create", Min: manager, Class: write, Idempotent: true}, h.reindex},
		{rt{Method: http.MethodPost, Path: "/import", Perm: "skills.import.create", Min: manager, Class: write, Idempotent: true}, h.importDryRun},
		{rt{Method: http.MethodPost, Path: "/import/:id/commit", Perm: "skills.import.commit", Min: manager, Class: write, Idempotent: true}, h.importCommit},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	registerTools(d, s)
}
