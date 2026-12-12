package agents

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts M05's core routes (§5.2, §5.3) and the workspace-create
// hook that adds the built-in agents. Start (from founderos.Boot) settles
// the runs a restart cut off.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	h := &handlers{s: s}
	type rt = platform.R
	min, mgr := platform.RoleMember, platform.RoleManager
	read, write, spend := platform.ClassRead, platform.ClassWrite, platform.ClassSpend

	ag := r.Group("/agents")
	registerRunnerRoutes(ag, d, s) // 2.2 A-20 to A-23 (runner_routes.go)
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "", Perm: "agents.agents.list", Min: min, Class: read}, h.listAgents},
		{rt{Method: http.MethodPost, Path: "", Perm: "agents.agents.create", Min: mgr, Class: write, Idempotent: true}, h.createAgent},
		{rt{Method: http.MethodGet, Path: "/tools", Perm: "agents.tools.list", Min: min, Class: read}, h.listTools},
		{rt{Method: http.MethodGet, Path: "/stats", Perm: "agents.stats.read", Min: min, Class: read}, h.stats},
		{rt{Method: http.MethodGet, Path: "/models", Perm: "agents.models.list", Min: min, Class: read}, h.models},
		{rt{Method: http.MethodGet, Path: "/activity", Perm: "agents.activity.list", Min: min, Class: read}, h.activity},
		{rt{Method: http.MethodGet, Path: "/people", Perm: "agents.people.list", Min: min, Class: read}, h.people},
		{rt{Method: http.MethodPost, Path: "/people", Perm: "agents.people.create", Min: mgr, Class: write, Idempotent: true}, h.seatPerson},
		{rt{Method: http.MethodDelete, Path: "/people/:id", Perm: "agents.people.delete", Min: mgr, Class: write}, h.unseatPerson},
		{rt{Method: http.MethodGet, Path: "/tasks", Perm: "agents.tasks.list", Min: min, Class: read}, h.listTasks},
		{rt{Method: http.MethodPost, Path: "/tasks", Perm: "agents.tasks.create", Min: min, Class: write, Idempotent: true}, h.createTask},
		{rt{Method: http.MethodPatch, Path: "/tasks/:id", Perm: "agents.tasks.update", Min: min, Class: write}, h.updateTask},
		{rt{Method: http.MethodPost, Path: "/tasks/:id/run", Perm: "agents.tasks.run", Min: min, Class: spend, Idempotent: true}, h.runTask},
		{rt{Method: http.MethodGet, Path: "/schedules", Perm: "agents.schedules.list", Min: min, Class: read}, h.listSchedules},
		{rt{Method: http.MethodGet, Path: "/schedules/preview", Perm: "agents.schedules.preview", Min: min, Class: read}, h.previewSchedule},
		{rt{Method: http.MethodPost, Path: "/schedules", Perm: "agents.schedules.create", Min: mgr, Class: write, Idempotent: true}, h.createSchedule},
		{rt{Method: http.MethodPatch, Path: "/schedules/:id", Perm: "agents.schedules.update", Min: mgr, Class: write}, h.updateSchedule},
		{rt{Method: http.MethodGet, Path: "/deliverables", Perm: "agents.deliverables.list", Min: min, Class: read}, h.deliverables},
		{rt{Method: http.MethodPost, Path: "/broadcast", Perm: "agents.broadcast.create", Min: mgr, Class: spend, Idempotent: true}, h.broadcast},
		{rt{Method: http.MethodGet, Path: "/broadcasts", Perm: "agents.broadcasts.list", Min: min, Class: read}, h.broadcasts},
		{rt{Method: http.MethodPost, Path: "/dispatch", Perm: "agents.dispatch.create", Min: min, Class: spend, Idempotent: true}, h.dispatch},
		{rt{Method: http.MethodGet, Path: "/runs/:run_id", Perm: "agents.runs.get", Min: min, Class: read}, h.runDetail},
		{rt{Method: http.MethodGet, Path: "/avatars/catalog", Perm: "agents.avatars.catalog", Min: min, Class: read}, h.avatarCatalog},
		{rt{Method: http.MethodGet, Path: "/:id", Perm: "agents.agents.get", Min: min, Class: read}, h.getAgent},
		{rt{Method: http.MethodPatch, Path: "/:id", Perm: "agents.agents.update", Min: mgr, Class: write}, h.updateAgent},
		{rt{Method: http.MethodPut, Path: "/:id/tools", Perm: "agents.agent_tools.update", Min: mgr, Class: write}, h.setTools},
		{rt{Method: http.MethodPut, Path: "/:id/avatar", Perm: "agents.avatar.update", Min: mgr, Class: write}, h.putAvatar},
		{rt{Method: http.MethodDelete, Path: "/:id/avatar", Perm: "agents.avatar.delete", Min: mgr, Class: write}, h.deleteAvatar},
		{rt{Method: http.MethodGet, Path: "/:id/runs", Perm: "agents.runs.list", Min: min, Class: read}, h.agentRuns},
		{rt{Method: http.MethodPost, Path: "/:id/run", Perm: "agents.runs.create", Min: min, Class: spend, Idempotent: true}, h.runAgent},
		{rt{Method: http.MethodGet, Path: "/:id/works-with", Perm: "agents.works_with.list", Min: min, Class: read}, h.worksWith},
		{rt{Method: http.MethodGet, Path: "/:id/connected", Perm: "agents.connected.read", Min: min, Class: read}, h.connected},
	} {
		x.r.Module = Module
		d.Routes.Route(ag, x.r, x.h)
	}

	th := r.Group("/threads")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "", Perm: "chat.threads.list", Min: min, Class: read}, h.listThreads},
		{rt{Method: http.MethodPost, Path: "", Perm: "chat.threads.create", Min: min, Class: write, Idempotent: true}, h.openThread},
		{rt{Method: http.MethodGet, Path: "/team", Perm: "chat.team_thread.read", Min: min, Class: read}, h.teamThread},
		{rt{Method: http.MethodGet, Path: "/context", Perm: "chat.context.read", Min: min, Class: read}, h.threadContext},
		{rt{Method: http.MethodGet, Path: "/dock", Perm: "chat.dock.read", Min: min, Class: read}, h.getDock},
		{rt{Method: http.MethodPut, Path: "/dock", Perm: "chat.dock.update", Min: min, Class: write}, h.putDock},
		{rt{Method: http.MethodPost, Path: "/attachments", Perm: "chat.attachments.create", Min: min, Class: write, Idempotent: true}, h.upload},
		{rt{Method: http.MethodPatch, Path: "/:id", Perm: "chat.threads.update", Min: min, Class: write}, h.updateThread},
		{rt{Method: http.MethodDelete, Path: "/:id", Perm: "chat.threads.delete", Min: min, Class: write}, h.deleteThread},
		{rt{Method: http.MethodGet, Path: "/:id/messages", Perm: "chat.messages.list", Min: min, Class: read}, h.listMessages},
		{rt{Method: http.MethodPost, Path: "/:id/messages", Perm: "chat.messages.create", Min: min, Class: write, Idempotent: true}, h.postMessage},
		{rt{Method: http.MethodPatch, Path: "/:id/messages/:mid", Perm: "chat.messages.edit", Min: min, Class: write}, h.editMessage},
		{rt{Method: http.MethodPost, Path: "/:id/messages/:mid/retry", Perm: "chat.messages.retry", Min: min, Class: write}, h.retry},
		{rt{Method: http.MethodGet, Path: "/:id/stream", Perm: "chat.stream.read", Min: min, Class: read}, h.stream},
		{rt{Method: http.MethodPost, Path: "/:id/runs/:run_id/cancel", Perm: "chat.runs.cancel", Min: min, Class: write}, h.cancelRun},
		{rt{Method: http.MethodPost, Path: "/:id/commit", Perm: "chat.memory.commit", Min: min, Class: write}, h.commit},
	} {
		x.r.Module = ChatModule
		d.Routes.Route(th, x.r, x.h)
	}

	d.OnWorkspaceSeen("agents.builtins", func(ctx context.Context, ws uuid.UUID) {
		if err := s.EnsureBuiltins(ctx); err != nil {
			d.Log.Warn("agents: built-ins", "workspace", ws, "err", err)
		}
	})
}
