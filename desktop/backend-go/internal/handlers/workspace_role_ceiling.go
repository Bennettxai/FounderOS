package handlers

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/services"
	"github.com/rhl/businessos-backend/internal/utils"
)

// roleGrantAllowed answers 403 role_ceiling (and false) when callerID may
// not give role to targetUserID (empty for an invite): FounderOS 2.1
// W01-SEC-04b, research 06 F-14.
func (h *WorkspaceHandler) roleGrantAllowed(c *gin.Context, workspaceID uuid.UUID, callerID, targetUserID, role string) bool {
	err := h.workspaceService.CheckRoleGrant(c.Request.Context(), workspaceID, callerID, targetUserID, role)
	if err == nil {
		return true
	}
	if errors.Is(err, services.ErrRoleCeiling) {
		c.JSON(http.StatusForbidden, gin.H{"error": "You can only give roles below your own, and only to members below you. Ownership moves only by transfer.", "code": "role_ceiling"})
		return false
	}
	utils.RespondInternalError(c, slog.Default(), "check role", err)
	return false
}
