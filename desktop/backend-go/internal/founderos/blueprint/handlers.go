package blueprint

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type handlers struct{ s *Service }

func bind(c *gin.Context, v any) bool {
	if err := c.ShouldBindJSON(v); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The request body isn't valid JSON for this route."))
		return false
	}
	return true
}

func (h *handlers) summary(c *gin.Context) {
	out, err := h.s.Summary(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// node takes a node, group or container id; ids hold colons and may hold
// slashes (a model id, a skills group), so the route is a wildcard.
func (h *handlers) node(c *gin.Context) {
	id := strings.TrimPrefix(c.Param("id"), "/")
	if id == "" || len(id) > 300 {
		platform.Fail(c, platform.NotFound())
		return
	}
	out, err := h.s.Node(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) recompile(c *gin.Context) {
	if err := h.s.Recompile(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"recompiling": true})
}

func (h *handlers) ask(c *gin.Context) {
	var in AskInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.Ask(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) asks(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	items, next, err := h.s.Asks(c.Request.Context(), p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items, "next_cursor": next})
}

func (h *handlers) getPrefs(c *gin.Context) {
	out, err := h.s.GetPrefs(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) putPrefs(c *gin.Context) {
	var in PrefsInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.PutPrefs(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
