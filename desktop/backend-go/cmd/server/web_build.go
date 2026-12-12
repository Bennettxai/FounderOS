package main

// FounderOS W15-04: the Go server serves the web build (web/dist) when
// FOS_WEB_DIR names it, so the packaged app, a browser and a hosted install
// load the page from the server they talk to (D9). The package is
// internal/founderos/webserve; this file only decides whether to mount it.

import (
	"log/slog"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/webserve"
)

// mountWebBuild mounts the web build as gin's NoRoute handler and reports
// whether it did. An unset FOS_WEB_DIR serves no web build (make fos-dev keeps
// Vite). A set one that can't be served is logged as an error and the API
// carries on without it: the packaged app's start-up check then says the
// server has no web app (W02-19's no_web), with this log line as the reason.
func mountWebBuild(router *gin.Engine) bool {
	web, err := webserve.FromEnv(os.Getenv)
	if err != nil {
		slog.Error("FOS_WEB_DIR is set but the web build can't be served; serving the API only", "error", err)
		return false
	}
	if web == nil {
		return false
	}
	web.Mount(router)
	slog.Info("Serving the web build (W15-04)", "dir", web.Dir())
	return true
}
