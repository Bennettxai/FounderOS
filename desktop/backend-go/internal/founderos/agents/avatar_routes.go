package agents

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The W05 avatar routes (§6), mounted in Register: GET /agents/avatars/catalog
// (member), PUT and DELETE /agents/:id/avatar (manager and up).

func (h *handlers) avatarCatalog(c *gin.Context) {
	c.JSON(http.StatusOK, h.s.AvatarCatalog())
}

func (h *handlers) putAvatar(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var in AvatarInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.PutAvatar(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) deleteAvatar(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	out, err := h.s.ResetAvatar(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
