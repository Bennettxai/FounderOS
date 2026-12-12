package terminals

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts T's REST routes (§6.1, docs/founderos/openapi/terminals.yaml)
// under /api/v1/fos/terminals. Every route is a member route under the
// /api/v1/fos/ prefix the firewall allows; the ones that touch this Mac
// check local operator mode and the machine inside the handler, after the
// row is found, so another workspace's id is always not_found. The
// HarnessBridge socket is registered by registerBridge, and Electron main's
// harness pins and events routes by registerHarnessLocal (local build only).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	h := &handlers{s: s}
	g := r.Group("/terminals")
	m := platform.RoleMember
	read, write := platform.ClassRead, platform.ClassWrite
	route := func(method, path, perm string, class platform.ActionClass, fn gin.HandlerFunc) {
		d.Routes.Route(g, platform.R{Method: method, Path: path, Perm: perm, Module: Module, Min: m, Class: class}, fn)
	}
	route(http.MethodGet, "/projects", "terminals.projects.list", read, h.listProjects)
	route(http.MethodPost, "/projects", "terminals.projects.create", write, h.createProject)
	route(http.MethodPatch, "/projects/:id", "terminals.projects.update", write, h.patchProject)
	route(http.MethodDelete, "/projects/:id", "terminals.projects.delete", write, h.deleteProject)
	route(http.MethodGet, "/projects/:id/config-approval", "terminals.config_approval.read", read, h.getApproval)
	route(http.MethodPost, "/projects/:id/config-approval", "terminals.config_approval.create", write, h.approve)

	route(http.MethodGet, "/workspaces", "terminals.workspaces.list", read, h.listWorkspaces)
	route(http.MethodPost, "/workspaces", "terminals.workspaces.create", write, h.createWorkspace)
	route(http.MethodPatch, "/workspaces/:id", "terminals.workspaces.update", write, h.patchWorkspace)
	route(http.MethodGet, "/workspaces/:id/layout", "terminals.layout.read", read, h.getLayout)
	route(http.MethodPut, "/workspaces/:id/layout", "terminals.layout.update", write, h.putLayout)

	route(http.MethodGet, "/sessions", "terminals.sessions.list", read, h.listSessions)
	route(http.MethodPost, "/sessions", "terminals.sessions.create", write, h.createSession)
	route(http.MethodPatch, "/sessions/:id", "terminals.sessions.update", write, h.patchSession)
	route(http.MethodPost, "/sessions/:id/move-to-cloud", "terminals.sessions.move_to_cloud", write, h.moveToCloud)
	route(http.MethodGet, "/sessions/:id/mirror", "terminals.mirror.read", read, h.mirrorSocket)

	// T-30: agent presets as data (member read, operator write).
	route(http.MethodGet, "/presets", "terminals.presets.list", read, h.listPresets)
	route(http.MethodPost, "/presets", "terminals.presets.create", write, h.createPreset)
	route(http.MethodPatch, "/presets/:id", "terminals.presets.update", write, h.patchPreset)
	route(http.MethodDelete, "/presets/:id", "terminals.presets.delete", write, h.deletePreset)

	// T-48: the demo workspace's scripted terminal (the fake's transcript).
	route(http.MethodGet, "/scripted", "terminals.scripted.read", read, h.scripted)

	route(http.MethodPost, "/import", "terminals.import.create", write, h.importCommit)
	route(http.MethodGet, "/imports", "terminals.imports.list", read, h.listImports)

	registerBridge(d, s)
	registerHarnessLocal(r, d, h)
}
