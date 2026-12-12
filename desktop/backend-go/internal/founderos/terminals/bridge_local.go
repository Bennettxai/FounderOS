//go:build !fos_hosted

package terminals

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// registerBridge mounts the HarnessBridge socket (CR68). It needs a session
// and no workspace (one bridge per install; each request names its
// workspace), and before the upgrade: local operator mode, which needs a
// loopback bind, a non-production server, the install operator and the
// per-launch FOS_OPERATOR_SECRET in X-FOS-Operator. A browser never has the
// secret, so no page can open it.
func registerBridge(d *platform.Deps, s *Service) {
	d.Routes.HandlePublic(http.MethodGet, "/local/harness/ws", true,
		platform.RouteOpt{Perm: "terminals.harness_bridge.connect", Module: Module, Class: platform.ClassWrite},
		func(c *gin.Context) {
			uid := ""
			if u := middleware.GetCurrentUser(c); u != nil {
				uid = u.ID
			}
			if !operatorAllows(c.Request.Context(), uid, c.GetHeader(security.OperatorHeader)) {
				// not_found, as for any public route a caller can't use: a
				// browser learns nothing about the socket.
				platform.Fail(c, platform.NotFound())
				return
			}
			if !websocket.IsWebSocketUpgrade(c.Request) {
				platform.Fail(c, platform.BadRequest("websocket_required", "This route is a WebSocket: open it with an upgrade."))
				return
			}
			// Electron main sends no Origin; a page would, and is refused.
			up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "" }}
			ws, err := up.Upgrade(c.Writer, c.Request, nil)
			if err != nil {
				return
			}
			s.bridge.attach(ws)
		})
}
