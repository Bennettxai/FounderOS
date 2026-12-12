// Package connections is M10 Connections (spec/modules/M10-connections.md):
// the one catalogue of what FounderOS can reach, an honest state for each
// entry from a live health check, workspace keys sealed and never echoed,
// the connect flows, and the Status / Require / Credential / OAuthToken API
// every other module uses.
package connections

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// Register mounts the §5.3 routes on the session group, the signed OAuth
// hand-off, the agent tools, and Settings' connection status. It refuses to
// boot with FOS_TEST_FORCE_CONNECTIONS set outside ENVIRONMENT=test.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if _, err := ForceFlag(s.getenv); err != nil {
		panic("founderos connections: " + err.Error())
	}
	h := &handlers{s: s}
	g := r.Group("/connections")
	type rt = platform.R
	mem, mgr, adm := platform.RoleMember, platform.RoleManager, platform.RoleAdmin
	read, write, destroy := platform.ClassRead, platform.ClassWrite, platform.ClassDestroy
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "", Perm: "connections.entries.list", Min: mem, Class: read}, h.list},
		{rt{Method: http.MethodGet, Path: "/summary", Perm: "connections.summary.read", Min: mem, Class: read}, h.summary},
		{rt{Method: http.MethodGet, Path: "/:slug", Perm: "connections.entry.get", Min: mem, Class: read}, h.get},
		// The secrets routes are sensitive: never idempotent, so no response
		// body is captured in fos_idempotency, and no body is logged.
		{rt{Method: http.MethodPut, Path: "/:slug/secrets", Perm: "connections.secrets.update", Min: adm, Class: write, FreshAuth: true}, h.putSecrets},
		{rt{Method: http.MethodDelete, Path: "/:slug/secrets/:field", Perm: "connections.secrets.delete", Min: adm, Class: destroy, FreshAuth: true}, h.deleteSecret},
		{rt{Method: http.MethodPut, Path: "/:slug/config", Perm: "connections.config.update", Min: adm, Class: write}, h.putConfig},
		{rt{Method: http.MethodPost, Path: "/:slug/test", Perm: "connections.entry.test", Min: mgr, Class: read}, h.test},
		{rt{Method: http.MethodPost, Path: "/:slug/oauth/start", Perm: "connections.oauth.start", Min: mem, Class: write}, h.oauthStart},
		{rt{Method: http.MethodDelete, Path: "/:slug/oauth", Perm: "connections.oauth.disconnect", Min: mem, Class: destroy}, h.oauthDisconnect},
		{rt{Method: http.MethodPost, Path: "/optimalengine/repair", Perm: "connections.optimalengine.repair", Min: mgr, Class: write}, h.repair},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	d.Routes.HandleSigned(http.MethodGet, "/connections/oauth/done/:token", h.done)

	s.registerTools()
	settings.UseConnections(d, settingsAdapter{s})
}

// settingsAdapter gives Settings (M12) the honest status of a slug.
type settingsAdapter struct{ s *Service }

func (a settingsAdapter) Status(ctx context.Context, slug string) (settings.ConnectionStatus, error) {
	st, err := a.s.Status(ctx, slug)
	if err != nil {
		return settings.ConnectionStatus{}, err
	}
	return settings.ConnectionStatus{State: string(st.State), Usable: st.Usable, Fake: st.Fake, Detail: st.Detail}, nil
}
