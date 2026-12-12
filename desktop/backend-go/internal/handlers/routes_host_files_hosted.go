//go:build fos_hosted

package handlers

import "github.com/gin-gonic/gin"

// HostFilesBuilt reports whether this build has the host files handlers.
const HostFilesBuilt = false

// registerHostFilesRoutes mounts nothing in the hosted build (FounderOS 2.1
// W01-SEC-07d): there are no host files handlers to mount.
func (h *Handlers) registerHostFilesRoutes(*gin.RouterGroup, gin.HandlerFunc) {}
