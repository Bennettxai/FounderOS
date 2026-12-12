package settings

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// publicRateLimit is upstream's strict limiter, one per public route (tests
// swap it).
var publicRateLimit = middleware.StrictRateLimitMiddleware

// Register mounts every Settings route (§5.2) on the session group and the two
// public invite routes (§5.3), declares the agent tools, and wires the
// session cache when Redis is up.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	h := &handlers{s: s}
	g := r.Group("/settings")
	type rt = platform.R
	min, mgr, adm, own := platform.RoleMember, platform.RoleManager, platform.RoleAdmin, platform.RoleOwner
	read, write, destroy, spend := platform.ClassRead, platform.ClassWrite, platform.ClassDestroy, platform.ClassSpend
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/profile", Perm: "settings.profile.read", Min: min, Class: read}, h.getProfile},
		{rt{Method: http.MethodPut, Path: "/profile", Perm: "settings.profile.update", Min: adm, Class: write}, h.putProfile},
		{rt{Method: http.MethodPost, Path: "/profile/logo", Perm: "settings.profile_logo.upload", Min: adm, Class: write}, h.uploadLogo},

		{rt{Method: http.MethodGet, Path: "/members", Perm: "settings.members.list", Min: min, Class: read}, h.listMembers},
		{rt{Method: http.MethodPatch, Path: "/members/:userId", Perm: "settings.members.update", Min: adm, Class: write, FreshAuth: true}, h.changeRole},
		{rt{Method: http.MethodDelete, Path: "/members/:userId", Perm: "settings.members.remove", Min: adm, Class: destroy}, h.removeMember},
		{rt{Method: http.MethodGet, Path: "/members/:userId/activity", Perm: "settings.member_activity.list", Min: adm, Class: read}, h.memberActivity},
		{rt{Method: http.MethodGet, Path: "/roles/matrix", Perm: "settings.roles_matrix.read", Min: min, Class: read}, h.matrix},

		{rt{Method: http.MethodPost, Path: "/invites", Perm: "settings.invites.create", Min: mgr, Class: write}, h.createInvite},
		{rt{Method: http.MethodGet, Path: "/invites", Perm: "settings.invites.list", Min: mgr, Class: read}, h.listInvites},
		{rt{Method: http.MethodDelete, Path: "/invites/:id", Perm: "settings.invites.revoke", Min: mgr, Class: write}, h.revokeInvite},

		{rt{Method: http.MethodGet, Path: "/security/sessions", Perm: "settings.sessions.list", Min: min, Class: read}, h.listSessions},
		{rt{Method: http.MethodDelete, Path: "/security/sessions/:id", Perm: "settings.sessions.revoke", Min: min, Class: write}, h.revokeSession},
		{rt{Method: http.MethodPost, Path: "/security/sessions/revoke-others", Perm: "settings.sessions.revoke_others", Min: min, Class: write}, h.revokeOthers},
		{rt{Method: http.MethodPost, Path: "/security/sign-out-everywhere", Perm: "settings.sessions.sign_out_everywhere", Min: min, Class: write}, h.signOutEverywhere},
		{rt{Method: http.MethodPost, Path: "/security/password", Perm: "settings.password.change", Min: min, Class: write}, h.changePassword},

		{rt{Method: http.MethodGet, Path: "/appearance", Perm: "settings.appearance.read", Min: min, Class: read}, h.getAppearance},
		{rt{Method: http.MethodPut, Path: "/appearance", Perm: "settings.appearance.update", Min: min, Class: write}, h.putAppearance},

		{rt{Method: http.MethodGet, Path: "/modules", Perm: "settings.modules.list", Min: min, Class: read}, h.listModules},
		{rt{Method: http.MethodPut, Path: "/modules/:module", Perm: "settings.modules.update", Min: adm, Class: write}, h.setModule},

		{rt{Method: http.MethodGet, Path: "/departments", Perm: "settings.departments.list", Min: min, Class: read}, h.listDepartments},
		{rt{Method: http.MethodPost, Path: "/departments", Perm: "settings.departments.create", Min: adm, Class: write, Idempotent: true}, h.createDepartment},
		{rt{Method: http.MethodPost, Path: "/departments/reorder", Perm: "settings.departments.reorder", Min: adm, Class: write}, h.reorderDepartments},
		{rt{Method: http.MethodPatch, Path: "/departments/:id", Perm: "settings.departments.update", Min: adm, Class: write}, h.updateDepartment},
		{rt{Method: http.MethodDelete, Path: "/departments/:id", Perm: "settings.departments.delete", Min: adm, Class: destroy}, h.deleteDepartment},

		{rt{Method: http.MethodGet, Path: "/models", Perm: "settings.models.read", Min: min, Class: read}, h.getModels},
		{rt{Method: http.MethodPut, Path: "/models", Perm: "settings.models.update", Min: adm, Class: write}, h.putModels},

		{rt{Method: http.MethodGet, Path: "/onboarding", Perm: "settings.onboarding.read", Min: min, Class: read}, h.getOnboarding},
		{rt{Method: http.MethodPost, Path: "/onboarding/step", Perm: "settings.onboarding.step", Min: own, Class: write}, h.onboardingStep},
		{rt{Method: http.MethodPost, Path: "/onboarding/scan", Perm: "settings.onboarding.scan", Min: own, Class: spend, Idempotent: true}, h.startScan},
		{rt{Method: http.MethodGet, Path: "/onboarding/scan/stream", Perm: "settings.onboarding.scan_stream", Min: own, Class: read}, h.scanStream},
		{rt{Method: http.MethodPut, Path: "/onboarding/profile", Perm: "settings.onboarding.confirm_profile", Min: own, Class: write}, h.confirmProfile},
		{rt{Method: http.MethodPost, Path: "/onboarding/complete", Perm: "settings.onboarding.complete", Min: own, Class: write}, h.completeOnboarding},

		{rt{Method: http.MethodGet, Path: "/setup", Perm: "settings.setup.read", Min: min, Class: read}, h.getSetup},
		{rt{Method: http.MethodPost, Path: "/setup/steps/:id/mark", Perm: "settings.setup.mark", Min: adm, Class: write}, h.markStep},
		{rt{Method: http.MethodDelete, Path: "/setup/steps/:id/mark", Perm: "settings.setup.unmark", Min: adm, Class: write}, h.unmarkStep},

		{rt{Method: http.MethodPost, Path: "/danger/leave", Perm: "settings.danger.leave", Min: min, Class: destroy}, h.leave},
		{rt{Method: http.MethodPost, Path: "/danger/transfer-ownership", Perm: "settings.danger.transfer_ownership", Min: own, Class: destroy, FreshAuth: true}, h.transferOwnership},
		{rt{Method: http.MethodPost, Path: "/danger/delete-workspace", Perm: "settings.danger.delete_workspace", Min: own, Class: destroy, FreshAuth: true}, h.deleteWorkspace},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}

	d.Routes.HandlePublic(http.MethodPost, "/invites/peek", false,
		platform.RouteOpt{Perm: "settings.invites.peek", Module: Module, Class: read}, publicRateLimit(), h.peekInvite)
	d.Routes.HandlePublic(http.MethodPost, "/invites/redeem", true,
		platform.RouteOpt{Perm: "settings.invites.redeem", Module: Module, Class: write}, publicRateLimit(), h.redeemInvite)

	s.registerTools()
	s.wireLLM()
	if d.Redis != nil {
		if secret := s.env("REDIS_KEY_HMAC_SECRET"); secret != "" {
			if c, err := middleware.NewSessionCache(d.Redis, &middleware.SessionCacheConfig{KeyPrefix: "auth_session:", HMACSecret: secret}); err == nil {
				UseSessionCache(d, c)
			}
		} else {
			d.Log.Warn("settings: REDIS_KEY_HMAC_SECRET is not set, so a revoked session stays in upstream's session cache until it expires (15 min)")
		}
	}
}
