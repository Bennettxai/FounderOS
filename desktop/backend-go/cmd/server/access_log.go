package main

// FounderOS 2.1 W01-SEC-11c (research 06 F-27): gin's access log with media
// link capabilities redacted. bootstrap used gin.Default(), whose logger
// writes every request path, and a /api/v1/fos/media/<token> path is a
// bearer capability for its lifetime. newRouter is gin.Default()'s logger
// and recovery with the path passed through storage.RedactLogPath first.

import (
	"fmt"
	"io"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// newRouter is the server's engine: gin.Default() with a redacting logger.
func newRouter() *gin.Engine { return newRouterTo(gin.DefaultWriter) }

// newRouterTo is newRouter logging to w (tests).
func newRouterTo(w io.Writer) *gin.Engine {
	r := gin.New()
	r.Use(gin.LoggerWithConfig(gin.LoggerConfig{Output: w, Formatter: redactedLogFormatter}), gin.Recovery())
	return r
}

// redactedLogFormatter is gin's default access-log line with the path
// redacted.
func redactedLogFormatter(p gin.LogFormatterParams) string {
	var statusColor, methodColor, resetColor string
	if p.IsOutputColor() {
		statusColor, methodColor, resetColor = p.StatusCodeColor(), p.MethodColor(), p.ResetColor()
	}
	if p.Latency > time.Minute {
		p.Latency = p.Latency.Truncate(time.Second)
	}
	return fmt.Sprintf("[GIN] %v |%s %3d %s| %13v | %15s |%s %-7s %s %#v\n%s",
		p.TimeStamp.Format("2006/01/02 - 15:04:05"),
		statusColor, p.StatusCode, resetColor,
		p.Latency, p.ClientIP,
		methodColor, p.Method, resetColor,
		storage.RedactLogPath(p.Path),
		p.ErrorMessage,
	)
}
