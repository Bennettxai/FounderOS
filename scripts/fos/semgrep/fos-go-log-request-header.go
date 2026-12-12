package fixtures

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"
)

func connect(c *gin.Context) {
	// ruleid: fos-go-log-request-header
	slog.Info("terminal connect", "headers", c.Request.Header)
	// ruleid: fos-go-log-request-header
	slog.Debug("auth", "cookie", c.GetHeader("Cookie"))
	// ok: fos-go-log-request-header
	slog.Info("terminal connect", "path", c.FullPath(), "user", "u_***")
}

func plain(w http.ResponseWriter, r *http.Request) {
	// ruleid: fos-go-log-request-header
	slog.Warn("request", slog.Any("h", r.Header))
	// ok: fos-go-log-request-header
	slog.Warn("request", "content_type", r.Header.Get("Content-Type"))
	w.Header().Set("Cache-Control", "no-store")
}
