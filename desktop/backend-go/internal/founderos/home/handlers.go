package home

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type handlers struct{ s *Service }

// get is GET /home: ?sections=a,b (default all), ?sample=1, ?tz=<IANA zone> (Q7).
func (h *handlers) get(c *gin.Context) {
	secs, err := ParseSections(c.Query("sections"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	opts := Options{Sections: secs, Sample: c.Query("sample") == "1", ClientTZ: c.Query("tz"), Ref: platform.RequestRef(c)}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, h.s.Get(c.Request.Context(), opts))
}

func (h *handlers) getPrefs(c *gin.Context) {
	p, err := h.s.GetPrefs(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}

func (h *handlers) putPrefs(c *gin.Context) {
	var in PrefsInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON: {hidden_cards?, tour_done?}."))
		return
	}
	p, err := h.s.PutPrefs(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}
