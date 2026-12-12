package brain

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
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

func pathID(c *gin.Context) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

func (h *handlers) state(c *gin.Context) {
	st, err := h.s.StateDetail(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

func (h *handlers) stats(c *gin.Context) {
	st, _, err := h.s.StatsFor(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

func (h *handlers) nodes(c *gin.Context) {
	items, err := h.s.Nodes(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) nodeFiles(c *gin.Context) {
	files, err := h.s.NodeFiles(c.Request.Context(), c.Param("slug"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"files": files})
}

func (h *handlers) search(c *gin.Context) {
	limit := 8
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 25 {
			platform.Fail(c, platform.BadRequest("invalid_limit", "limit must be a whole number from 1 to 25."))
			return
		}
		limit = n
	}
	if len(c.Query("q")) > 500 {
		platform.Fail(c, platform.BadRequest("query_too_long", "Search for at most 500 characters."))
		return
	}
	res, err := h.s.Search(c.Request.Context(), c.Query("q"), limit)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *handlers) read(c *gin.Context) {
	res, err := h.s.Read(c.Request.Context(), c.Query("uri"), c.Query("tier"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *handlers) createAsk(c *gin.Context) {
	var in AskInput
	if !bind(c, &in) {
		return
	}
	res, err := h.s.CreateAsk(c.Request.Context(), in, platform.RequestRef(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *handlers) listAsks(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	items, next, err := h.s.ListAsks(c.Request.Context(), p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) getAsk(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	a, err := h.s.GetAsk(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

func (h *handlers) streamAsk(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	h.s.StreamAsk(c, id)
}

func (h *handlers) cancelAsk(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	a, err := h.s.CancelAsk(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

func (h *handlers) ingestText(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, TextMaxBytes+64<<10)
	var in TextInput
	if err := c.ShouldBindJSON(&in); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			platform.Fail(c, &platform.Error{Status: 413, Code: "too_large", Message: "Text is capped at 1 MB; split it into parts."})
			return
		}
		platform.Fail(c, platform.BadRequest("invalid_body", "The request body isn't valid JSON for this route."))
		return
	}
	out, err := h.s.IngestText(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) ingestURL(c *gin.Context) {
	var in URLInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.IngestURL(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) ingestFile(c *gin.Context) {
	max := int64(MaxFiles)*h.s.cfg.UploadMaxBytes + 1<<20
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, max)
	if !strings.HasPrefix(c.ContentType(), "multipart/form-data") {
		platform.Fail(c, &platform.Error{Status: 415, Code: "unsupported_media_type", Message: "Send the files as multipart/form-data (field files)."})
		return
	}
	form, err := c.MultipartForm()
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			platform.Fail(c, &platform.Error{Status: 413, Code: "too_large", Message: "The upload is too large: at most 10 files of 20 MB each."})
			return
		}
		platform.Fail(c, platform.BadRequest("bad_upload", "The upload couldn't be read: "+err.Error()))
		return
	}
	files := form.File["files"]
	if len(files) == 0 {
		files = form.File["file"]
	}
	var node *string
	if v := form.Value["node"]; len(v) > 0 {
		node = &v[0]
	}
	items, err := h.s.IngestFiles(c.Request.Context(), files, node)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"items": items})
}

func (h *handlers) listIngests(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	items, next, err := h.s.ListIngests(c.Request.Context(), c.Query("status"), p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) retryIngest(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	out, err := h.s.RetryIngest(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

// ---- W06 ----

func deptParam(c *gin.Context) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param("department_id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

func (h *handlers) focus(c *gin.Context) {
	id, ok := deptParam(c)
	if !ok {
		return
	}
	out, err := h.s.Focus(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) learned(c *gin.Context) {
	limit := 20
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 50 {
			platform.Fail(c, platform.BadRequest("invalid_limit", "limit must be a whole number from 1 to 50."))
			return
		}
		limit = n
	}
	var dept *uuid.UUID
	if v := c.Query("department_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid_department_id", "department_id must be a department's id."))
			return
		}
		dept = &id
	}
	cursor := c.Query("cursor")
	if len(cursor) > 512 {
		platform.Fail(c, platform.BadRequest("invalid_cursor", "That cursor isn't valid."))
		return
	}
	items, next, err := h.s.Learned(c.Request.Context(), dept, cursor, limit)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) coverage(c *gin.Context) {
	out, err := h.s.Coverage(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) mapping(c *gin.Context) {
	out, err := h.s.Mapping(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) setMapping(c *gin.Context) {
	id, ok := deptParam(c)
	if !ok {
		return
	}
	var in MappingInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.SetMapping(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) clearMapping(c *gin.Context) {
	id, ok := deptParam(c)
	if !ok {
		return
	}
	if err := h.s.ClearMapping(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
