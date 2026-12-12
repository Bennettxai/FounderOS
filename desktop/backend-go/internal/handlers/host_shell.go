package handlers

// FounderOS W01-SEC-07a (master D8): no network client gets a shell on the
// host or the host's files. The host-shell routes (/terminal, /filesystem)
// register only where local operator mode can exist or the container
// manager is up, and hostShellGate checks every request again. Operator
// mode is security.Operator: a loopback bind, not production, the install
// operator's own account, and X-FOS-Operator equal to the per-launch
// FOS_OPERATOR_SECRET (Electron main adds it; the renderer never sees it).
// The route firewall keeps both groups 404 in 2.1 (CR3); this is the rule a
// later remount (W13) runs under.

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// hostShellGate passes a request in local operator mode. With containersOK
// (the terminal while the container manager is up) it also passes everyone
// else, because their sessions run in a container, not on the host.
func hostShellGate(containersOK bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		user := middleware.GetCurrentUser(c)
		if user != nil && security.CurrentOperator().Allows(c.Request.Context(), user.ID, c.GetHeader(security.OperatorHeader)) {
			c.Next()
			return
		}
		if containersOK {
			c.Next()
			return
		}
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
			"error": "The host shell and files are for this install's operator, in the desktop app on this machine.",
			"code":  "operator_only",
		})
	}
}
