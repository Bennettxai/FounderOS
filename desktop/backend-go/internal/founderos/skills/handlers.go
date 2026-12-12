package skills

import (
	"errors"
	"io"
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

func ok(c *gin.Context, status int, v any, err error) {
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(status, v)
}

func (h *handlers) list(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	f := ListFilter{Q: strings.TrimSpace(c.Query("q")), Group: strings.TrimSpace(c.Query("group")), Status: strings.TrimSpace(c.Query("status"))}
	if v := c.Query("agent_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid_agent_id", "agent_id isn't an agent id."))
			return
		}
		f.AgentID = &id
	}
	f.Unused = c.Query("unused") == "true" || c.Query("unused") == "1"
	items, next, err := h.s.List(c.Request.Context(), f, p)
	ok(c, http.StatusOK, platform.NewList(items, next), err)
}

func (h *handlers) groups(c *gin.Context) {
	items, err := h.s.Groups(c.Request.Context())
	ok(c, http.StatusOK, gin.H{"items": items}, err)
}

func (h *handlers) timeline(c *gin.Context) {
	from, err := parseTimeParam("from", c.Query("from"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	to, err := parseTimeParam("to", c.Query("to"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.Timeline(c.Request.Context(), from, to)
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) viewPrefs(c *gin.Context) {
	out, err := h.s.ViewPrefs(c.Request.Context())
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) putViewPrefs(c *gin.Context) {
	var in ViewPrefsInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.PutViewPrefs(c.Request.Context(), in)
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) get(c *gin.Context) {
	sk, err := h.s.Get(c.Request.Context(), c.Param("slug"))
	if err == nil {
		c.Header("ETag", `"`+sk.CurrentSHA+`"`)
	}
	ok(c, http.StatusOK, sk, err)
}

func (h *handlers) files(c *gin.Context) {
	fs, err := h.s.Files(c.Request.Context(), c.Param("slug"), c.Query("sha"))
	ok(c, http.StatusOK, gin.H{"files": fs}, err)
}

func (h *handlers) fileContent(c *gin.Context) {
	out, err := h.s.FileContent(c.Request.Context(), c.Param("slug"), c.Query("path"), c.Query("sha"))
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) versions(c *gin.Context) {
	items, err := h.s.Versions(c.Request.Context(), c.Param("slug"))
	ok(c, http.StatusOK, gin.H{"items": items}, err)
}

func (h *handlers) version(c *gin.Context) {
	v, err := h.s.VersionBody(c.Request.Context(), c.Param("slug"), c.Param("sha"))
	ok(c, http.StatusOK, v, err)
}

func (h *handlers) runs(c *gin.Context) {
	out, err := h.s.Runs(c.Request.Context(), c.Param("slug"), c.Query("cursor"), 20)
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) propose(c *gin.Context) {
	var in struct {
		Description string `json:"description"`
	}
	if !bind(c, &in) {
		return
	}
	out, err := h.s.Propose(c.Request.Context(), in.Description)
	ok(c, http.StatusOK, out, err)
}

func (h *handlers) create(c *gin.Context) {
	var in CreateInput
	if !bind(c, &in) {
		return
	}
	sk, err := h.s.Create(c.Request.Context(), in, SourceBuilder)
	ok(c, http.StatusCreated, sk, err)
}

func (h *handlers) patch(c *gin.Context) {
	var in PatchInput
	if !bind(c, &in) {
		return
	}
	sk, err := h.s.Patch(c.Request.Context(), c.Param("slug"), in)
	ok(c, http.StatusOK, sk, err)
}

func (h *handlers) putBody(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxImportBytes*2)
	var in BodyInput
	if err := c.ShouldBindJSON(&in); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			platform.Fail(c, &platform.Error{Status: 413, Code: "too_large", Message: "That save is too large."})
			return
		}
		platform.Fail(c, platform.BadRequest("invalid_body", "The request body isn't valid JSON for this route."))
		return
	}
	sk, err := h.s.PutBody(c.Request.Context(), c.Param("slug"), in, c.GetHeader("If-Match"))
	if err == nil {
		c.Header("ETag", `"`+sk.CurrentSHA+`"`)
	}
	ok(c, http.StatusOK, sk, err)
}

func (h *handlers) link(c *gin.Context) {
	var in LinkInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.LinkAgent(c.Request.Context(), c.Param("slug"), in)
	ok(c, http.StatusCreated, out, err)
}

func (h *handlers) unlink(c *gin.Context) {
	id, err := uuid.Parse(c.Param("agent_id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return
	}
	if err := h.s.UnlinkAgent(c.Request.Context(), c.Param("slug"), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) addDep(c *gin.Context) {
	var in DepInput
	if !bind(c, &in) {
		return
	}
	out, err := h.s.AddDep(c.Request.Context(), c.Param("slug"), in)
	ok(c, http.StatusCreated, out, err)
}

func (h *handlers) removeDep(c *gin.Context) {
	if err := h.s.RemoveDep(c.Request.Context(), c.Param("slug"), c.Param("builds_on")); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) reindex(c *gin.Context) {
	if err := h.s.Reindex(c.Request.Context(), c.Param("slug")); err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"state": OEPending})
}

// importDryRun reads multipart/form-data: repeated files with a matching
// repeated paths field (each file's path relative to the chosen folder;
// multipart file names drop directories) and, optionally, a matching
// repeated last_modified field (each file's File.lastModified, ms since the
// epoch; W07-13). It streams the parts, so a big folder isn't held to the
// standard library's 1,000-part form limit.
func (h *handlers) importDryRun(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxImportBytes+4<<20)
	if !strings.HasPrefix(c.ContentType(), "multipart/form-data") {
		platform.Fail(c, &platform.Error{Status: 415, Code: "unsupported_media_type", Message: "Send the folder as multipart/form-data (fields files and paths)."})
		return
	}
	mr, err := c.Request.MultipartReader()
	if err != nil {
		platform.Fail(c, platform.BadRequest("bad_upload", "The upload couldn't be read: "+err.Error()))
		return
	}
	tooLarge := &platform.Error{Status: 413, Code: "too_large", Message: "An import is capped at 25 MB in all."}
	var datas [][]byte
	var paths []string
	var lms []*int64
	var total int64
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				platform.Fail(c, tooLarge)
				return
			}
			platform.Fail(c, platform.BadRequest("bad_upload", "The upload couldn't be read: "+err.Error()))
			return
		}
		if len(datas)+len(paths) > MaxImportParts || len(lms) > MaxImportParts/2 {
			platform.Fail(c, platform.BadRequest("too_many_files", "An import holds at most 20,000 files."))
			return
		}
		b, err := io.ReadAll(io.LimitReader(part, MaxImportBytes+1))
		_ = part.Close()
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				platform.Fail(c, tooLarge)
				return
			}
			platform.Fail(c, platform.BadRequest("bad_upload", "A file couldn't be read."))
			return
		}
		switch part.FormName() {
		case "files":
			total += int64(len(b))
			if total > MaxImportBytes {
				platform.Fail(c, tooLarge)
				return
			}
			datas = append(datas, b)
		case "paths":
			paths = append(paths, string(b))
		case "last_modified":
			v, err := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
			if err != nil {
				platform.Fail(c, platform.BadRequest("invalid_last_modified", "Each last_modified value is a whole number of milliseconds since 1970."))
				return
			}
			if v > 0 {
				lms = append(lms, &v)
			} else {
				lms = append(lms, nil) // the browser didn't know
			}
		}
	}
	if len(datas) == 0 {
		platform.Fail(c, platform.BadRequest("nothing_to_import", "No SKILL.md was found in that folder."))
		return
	}
	if len(paths) != len(datas) {
		platform.Fail(c, platform.BadRequest("paths_required", "Send one paths value per file, in the same order."))
		return
	}
	if len(lms) != 0 && len(lms) != len(datas) {
		platform.Fail(c, platform.BadRequest("last_modified_mismatch", "Send one last_modified value per file, in the same order, or none at all."))
		return
	}
	up := make([]UploadFile, 0, len(datas))
	for i, b := range datas {
		f := UploadFile{Path: strings.TrimPrefix(paths[i], "./"), Data: b}
		if len(lms) != 0 {
			f.LastModified = lms[i]
		}
		up = append(up, f)
	}
	out, err := h.s.ImportDryRun(c.Request.Context(), up)
	ok(c, http.StatusCreated, out, err)
}

func (h *handlers) importCommit(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return
	}
	var in CommitInput
	if c.Request.ContentLength != 0 && !bind(c, &in) {
		return
	}
	out, err := h.s.ImportCommit(c.Request.Context(), id, in)
	ok(c, http.StatusOK, out, err)
}
