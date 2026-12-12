//go:build fos_hosted

package founderos

// The hosted build (-tags fos_hosted, W13-34): no BusinessOS desktop routes,
// no local operator answer and no Canopy. See local.go.

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
)

// attachLocal registers the host terminal's slug with no real client: a
// hosted install has no host shell, so every scope gets the scripted fake.
func attachLocal(d *platform.Deps)                   { terminal.Attach(d, true) }
func startLocal(context.Context, *platform.Deps)     {}
func registerLocal(*gin.RouterGroup, *platform.Deps) {}
func csrfLocal(string) bool                          { return false }

// RegisterRoot mounts nothing in the hosted build.
func RegisterRoot(*gin.Engine, gin.HandlerFunc, *platform.Deps) {}
