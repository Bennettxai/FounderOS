//go:build fos_hosted

package terminals

import (
	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// registerHarnessLocal mounts nothing in the hosted build: there is no
// Electron main to pin a binary or report a launch (harness_local.go).
func registerHarnessLocal(*gin.RouterGroup, *platform.Deps, *handlers) {}
