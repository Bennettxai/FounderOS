package funnel

import (
	"net/http"
	"slices"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Handlers parse, call the service and write the response; nothing more.
type handlers struct{ s *Service }

func sampleOf(c *gin.Context) bool { return c.Query("sample") == "1" }

// writeGuard refuses writes on the sample world (409).
func writeGuard(c *gin.Context) bool {
	if sampleOf(c) {
		platform.Fail(c, ErrSampleReadOnly)
		return false
	}
	return true
}

func oneOf(c *gin.Context, name, def string, allowed ...string) (string, bool) {
	v := c.Query(name)
	if v == "" {
		return def, true
	}
	if !slices.Contains(allowed, v) {
		platform.Fail(c, platform.BadRequest("invalid_"+name, name+" must be one of the documented values."))
		return "", false
	}
	return v, true
}

func (h *handlers) status(c *gin.Context) {
	out, err := h.s.Status(c.Request.Context(), sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) overview(c *gin.Context) {
	var p OverviewParams
	var ok bool
	if p.Period, ok = oneOf(c, "period", "90d", "30d", "90d", "365d", "all"); !ok {
		return
	}
	if p.Grain, ok = oneOf(c, "grain", "weekly", "weekly", "monthly"); !ok {
		return
	}
	if p.Compare, ok = oneOf(c, "compare", "previous", "previous", "year", "none"); !ok {
		return
	}
	if p.Lane, ok = oneOf(c, "lane", "all", "organic", "ads", "crm", "all"); !ok {
		return
	}
	out, err := h.s.Overview(c.Request.Context(), p, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) journeys(c *gin.Context) {
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	f := JourneyFilter{Q: c.Query("q"), Limit: pg.Limit, Cursor: pg.Cursor}
	var ok bool
	if f.Stage, ok = oneOf(c, "stage", "", "first_touch", "engaged", "nurtured", "opted_in", "converted"); !ok {
		return
	}
	if f.State, ok = oneOf(c, "state", "", "active", "stalled", "converted"); !ok {
		return
	}
	if f.Lane, ok = oneOf(c, "lane", "", "organic", "ads", "crm", "all"); !ok {
		return
	}
	if f.Source, ok = oneOf(c, "source", "", SourceAttio, SourceGHL); !ok {
		return
	}
	if f.Period, ok = oneOf(c, "period", "", "30d", "90d", "365d", "all"); !ok {
		return
	}
	if f.Quiet, ok = oneOf(c, "quiet", "", QuietBuckets...); !ok {
		return
	}
	if len(f.Q) > 200 {
		platform.Fail(c, platform.BadRequest("invalid_q", "Search with up to 200 characters."))
		return
	}
	out, err := h.s.Journeys(c.Request.Context(), f, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) attention(c *gin.Context) {
	kind, ok := oneOf(c, "kind", "push", "push", "save")
	if !ok {
		return
	}
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.AttentionList(c.Request.Context(), kind, pg.Limit, pg.Cursor, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) journey(c *gin.Context) {
	out, err := h.s.Journey(c.Request.Context(), c.Param("id"), sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) archive(c *gin.Context) {
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.ArchiveList(c.Request.Context(), pg.Limit, pg.Cursor, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) attribution(c *gin.Context) {
	period, ok := oneOf(c, "period", "30d", AttributionPeriods...)
	if !ok {
		return
	}
	touch, ok := oneOf(c, "touch", "first", "first", "last")
	if !ok {
		return
	}
	out, err := h.s.Attribution(c.Request.Context(), period, touch, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) attributionLeads(c *gin.Context) {
	if _, ok := oneOf(c, "sort", "warmth", "warmth"); !ok {
		return
	}
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.AttributionLeads(c.Request.Context(), pg.Limit, pg.Cursor, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) leadEvents(c *gin.Context) {
	evs, err := h.s.LeadEvents(c.Request.Context(), c.Param("id"), sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"events": evs, "sample": sampleOf(c)})
}

func (h *handlers) refresh(c *gin.Context) {
	if err := h.s.Refresh(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"refreshed": true})
}

func (h *handlers) settings(c *gin.Context) {
	out, err := h.s.Settings(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) putSettings(c *gin.Context) {
	if !writeGuard(c) {
		return
	}
	var in SettingsInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The settings aren't valid JSON of the documented shape."))
		return
	}
	out, err := h.s.PutSettings(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) listMagnets(c *gin.Context) {
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.ListMagnets(c.Request.Context(), MagnetFilter{Status: c.Query("status"), Limit: pg.Limit, Cursor: pg.Cursor}, sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) charts(c *gin.Context) {
	out, err := h.s.Charts(c.Request.Context(), sampleOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) createMagnet(c *gin.Context) {
	if !writeGuard(c) {
		return
	}
	var in LeadMagnetInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The lead magnet isn't valid JSON of the documented shape."))
		return
	}
	out, err := h.s.CreateMagnet(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) patchMagnet(c *gin.Context) {
	id, err := ParseMagnetID(c.Param("id"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !writeGuard(c) {
		return
	}
	if _, err := h.s.GetMagnet(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	var p LeadMagnetPatch
	if err := c.ShouldBindJSON(&p); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The change isn't valid JSON of the documented shape."))
		return
	}
	out, err := h.s.UpdateMagnet(c.Request.Context(), id, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) deleteMagnet(c *gin.Context) {
	id, err := ParseMagnetID(c.Param("id"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !writeGuard(c) {
		return
	}
	if err := h.s.DeleteMagnet(c.Request.Context(), id, c.Query("confirm") == "1"); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
