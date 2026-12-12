package connections

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// handlers are thin: parse, call the service, write.
type handlers struct{ s *Service }

func (h *handlers) list(c *gin.Context) {
	f := Filter{Q: c.Query("q"), Category: c.Query("category")}
	if v := c.Query("state"); v != "" {
		if !State(v).Valid() {
			platform.Fail(c, platform.BadRequest("invalid_state", "state must be live, key_saved, error or not_set_up."))
			return
		}
		f.State = State(v)
	}
	if v := c.Query("kind"); v != "" {
		switch Kind(v) {
		case KindOAuth, KindService, KindCatalogue:
			f.Kind = Kind(v)
		default:
			platform.Fail(c, platform.BadRequest("invalid_kind", "kind must be oauth, service or catalogue."))
			return
		}
	}
	if f.Category != "" && categoryIndex(f.Category) == len(Categories) {
		platform.Fail(c, platform.BadRequest("invalid_category", "Unknown category."))
		return
	}
	out, err := h.s.List(c.Request.Context(), f)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) summary(c *gin.Context) {
	out, err := h.s.SummaryOf(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func role(c *gin.Context) platform.Role {
	sc, _ := platform.ScopeFrom(c.Request.Context())
	return sc.Role
}

func (h *handlers) get(c *gin.Context) {
	out, err := h.s.Get(c.Request.Context(), c.Param("slug"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, RedactFor(out, role(c)))
}

// valuesBody is {values: {FIELD: value}}.
type valuesBody struct {
	Values map[string]string `json:"values"`
}

// bind decodes an optional JSON body (an empty body is the zero value).
func bind(c *gin.Context, v any) bool {
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, 1<<16))
	if err != nil {
		platform.Fail(c, platform.BadRequest("unreadable_body", "The request body couldn't be read."))
		return false
	}
	if len(raw) == 0 {
		return true
	}
	if err := json.Unmarshal(raw, v); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON of the documented shape."))
		return false
	}
	return true
}

func (h *handlers) putSecrets(c *gin.Context) {
	var b valuesBody
	if !bind(c, &b) {
		return
	}
	out, err := h.s.PutSecrets(c.Request.Context(), c.Param("slug"), b.Values)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, RedactFor(out, role(c)))
}

type confirmBody struct {
	Confirm bool `json:"confirm"`
}

func (h *handlers) deleteSecret(c *gin.Context) {
	var b confirmBody
	if !bind(c, &b) {
		return
	}
	if err := h.s.RemoveSecret(c.Request.Context(), c.Param("slug"), c.Param("field"), b.Confirm); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) putConfig(c *gin.Context) {
	var b valuesBody
	if !bind(c, &b) {
		return
	}
	out, err := h.s.PutConfig(c.Request.Context(), c.Param("slug"), b.Values)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, RedactFor(out, role(c)))
}

func (h *handlers) test(c *gin.Context) {
	out, err := h.s.Test(c.Request.Context(), c.Param("slug"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type startBody struct {
	ReturnTo string `json:"return_to"`
}

func (h *handlers) oauthStart(c *gin.Context) {
	var b startBody
	if !bind(c, &b) {
		return
	}
	u, err := h.s.OAuthStart(c.Request.Context(), c.Param("slug"), b.ReturnTo, c.GetHeader("Origin"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"auth_url": u})
}

func (h *handlers) oauthDisconnect(c *gin.Context) {
	var b confirmBody
	if !bind(c, &b) {
		return
	}
	if err := h.s.OAuthDisconnect(c.Request.Context(), c.Param("slug"), b.Confirm); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) repair(c *gin.Context) {
	if err := h.s.Repair(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"queued": true})
}

// done hands the system browser back to the packaged app (§11 Q5:
// upstream's callback refuses founderos://, so it lands here first).
func (h *handlers) done(c *gin.Context) {
	target, ok := h.s.DoneTarget(c.Param("token"))
	if !ok {
		platform.Fail(c, platform.Forbidden("invalid_link", "This link isn't valid."))
		return
	}
	c.Redirect(http.StatusFound, target)
}
