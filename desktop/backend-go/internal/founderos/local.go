//go:build !fos_hosted

package founderos

// W13 (spec/v2/workstreams/W13-desktop-canopy.md): the local-only parts of
// FounderOS. The BusinessOS desktop's routes, local operator mode's answer
// and Canopy exist only in the local build; the hosted build (-tags
// fos_hosted, hosted.go) compiles none of them (W13-34).

import (
	"context"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/canopy"
	"github.com/rhl/businessos-backend/internal/founderos/desktophost"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
)

// attachLocal: Canopy, and the host terminal's slug (W12-29): the real
// client is Electron's PTY, the fake a scripted terminal.
func attachLocal(d *platform.Deps) {
	canopy.Attach(d)
	terminal.Attach(d, false)
}

func startLocal(ctx context.Context, d *platform.Deps) {
	if s := canopy.From(d); s != nil {
		s.Start(ctx) // W13-31: probe Canopy and keep the runtime keys pushed
	}
}

func registerLocal(session *gin.RouterGroup, d *platform.Deps) {
	desktophost.Register(d)     // GET /fos/local/operator, GET /fos/desktop/apps
	canopy.Register(session, d) // GET /fos/canopy/status, POST and DELETE /fos/canopy/instance
}

// csrfLocal: /canopy/ checks Origin and Sec-Fetch-Site itself (W13 §4.4 step
// 4), because Canopy's SPA doesn't send FounderOS's double-submit token.
func csrfLocal(p string) bool { return strings.HasPrefix(p, "/canopy/") }

// RegisterRoot mounts the routes that live outside /api/v1 (W13 §3.2):
// /canopy and /canopy/*path. cmd/server/routes.go calls it after every other
// route, then it records the finished route table for the desktop's app list
// (W13-06).
func RegisterRoot(router *gin.Engine, auth gin.HandlerFunc, d *platform.Deps) {
	if d != nil {
		canopy.RegisterRoot(router, auth, d)
	}
	desktophost.SetRouteTable(router.Routes(), firewall.Default())
}
