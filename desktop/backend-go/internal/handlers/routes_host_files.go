//go:build !fos_hosted

package handlers

import (
	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// HostFilesBuilt reports whether this build has the host files handlers.
const HostFilesBuilt = true

// registerHostFilesRoutes mounts /filesystem, the server user's own files,
// for local operator mode only (W01-SEC-07a). FounderOS 2.1 W01-SEC-07d:
// this file and the filesystem handlers are dropped from the hosted build.
func (h *Handlers) registerHostFilesRoutes(api *gin.RouterGroup, auth gin.HandlerFunc) {
	fsH := NewFilesystemHandler(h.containerMgr)
	filesystem := api.Group("/filesystem")
	filesystem.Use(auth, middleware.RequireAuth(), hostShellGate(false))
	{
		filesystem.GET("/list", fsH.ListDirectory)
		filesystem.GET("/read", fsH.ReadFile)
		filesystem.GET("/download", fsH.DownloadFile)
		filesystem.GET("/info", fsH.GetFileInfo)
		filesystem.GET("/quick-access", fsH.GetQuickAccessPaths)
		filesystem.POST("/mkdir", fsH.CreateDirectory)
		filesystem.POST("/upload", fsH.UploadFile)
		filesystem.DELETE("/delete", fsH.DeleteFileOrDir)
	}
}
