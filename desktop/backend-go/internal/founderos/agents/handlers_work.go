package agents

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// P5 handlers (§5.2, §5.5): parse, call the service, write.

func optUUID(c *gin.Context, name string) (*uuid.UUID, bool) {
	v := strings.TrimSpace(c.Query(name))
	if v == "" {
		return nil, true
	}
	id, err := uuid.Parse(v)
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_"+name, name+" must be an id."))
		return nil, false
	}
	return &id, true
}

// ---- runs ----

func (h *handlers) agentRuns(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	items, next, err := h.s.AgentRuns(c.Request.Context(), id, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) runDetail(c *gin.Context) {
	id, ok := idParam(c, "run_id")
	if !ok {
		return
	}
	out, err := h.s.RunDetail(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) runAgent(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	if _, err := h.s.GetAgent(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	var in RunInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.RunAgent(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

// ---- reads for the roster and the sheet ----

func (h *handlers) worksWith(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	depth := 1
	if v := c.Query("depth"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid_depth", "depth is 1 to 10."))
			return
		}
		depth = n
	}
	if _, err := h.s.GetAgent(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	items, err := h.s.WorksWith(c.Request.Context(), id, depth)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) connected(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	out, err := h.s.Connected(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) stats(c *gin.Context) {
	out, err := h.s.Stats(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) models(c *gin.Context) {
	out, err := h.s.Models(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) activity(c *gin.Context) {
	agent, ok := optUUID(c, "agent_id")
	if !ok {
		return
	}
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	items, next, err := h.s.Activity(c.Request.Context(), agent, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

// ---- people ----

func (h *handlers) people(c *gin.Context) {
	dept, ok := optUUID(c, "department_id")
	if !ok {
		return
	}
	items, err := h.s.People(c.Request.Context(), dept)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) seatPerson(c *gin.Context) {
	var in PersonInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.SeatPerson(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) unseatPerson(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	if err := h.s.UnseatPerson(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- tasks ----

func taskInput(c *gin.Context) (TaskInput, error) {
	var in TaskInput
	raw, err := readJSON(c, &in)
	if err != nil {
		return in, err
	}
	var keys map[string]json.RawMessage
	if len(raw) > 0 && json.Unmarshal(raw, &keys) == nil {
		in.clear = map[string]bool{}
		for k, v := range keys {
			if string(v) == "null" {
				in.clear[k] = true
			}
		}
	}
	return in, nil
}

func (h *handlers) listTasks(c *gin.Context) {
	agent, ok := optUUID(c, "agent_id")
	if !ok {
		return
	}
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	f := TaskFilter{AgentID: agent, Status: c.Query("status"), OwnerKind: c.Query("owner_kind")}
	if f.Status != "" && f.Status != "active" && !taskStatuses[f.Status] {
		platform.Fail(c, platform.BadRequest("invalid_status", "status must be open, doing, blocked, done or active."))
		return
	}
	if f.OwnerKind != "" && f.OwnerKind != OwnerAgent && f.OwnerKind != OwnerMe {
		platform.Fail(c, platform.BadRequest("invalid_owner", "owner_kind must be agent or me."))
		return
	}
	items, next, err := h.s.ListTasks(c.Request.Context(), f, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) createTask(c *gin.Context) {
	in, err := taskInput(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.CreateTask(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) updateTask(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	in, err := taskInput(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.UpdateTask(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) runTask(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var in struct {
		Confirm bool `json:"confirm"`
	}
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.RunTask(c.Request.Context(), id, in.Confirm, nil)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

// ---- schedules ----

func (h *handlers) listSchedules(c *gin.Context) {
	agent, ok := optUUID(c, "agent_id")
	if !ok {
		return
	}
	out, err := h.s.ListSchedules(c.Request.Context(), agent)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) previewSchedule(c *gin.Context) {
	c.JSON(http.StatusOK, h.s.PreviewCron(c.Query("cron"), c.Query("timezone")))
}

func (h *handlers) createSchedule(c *gin.Context) {
	var in ScheduleInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.CreateSchedule(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) updateSchedule(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var in ScheduleInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.UpdateSchedule(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// ---- review, broadcast, dispatch ----

func (h *handlers) deliverables(c *gin.Context) {
	limit := 60
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 200 {
			platform.Fail(c, platform.BadRequest("invalid_limit", "limit is 1 to 200."))
			return
		}
		limit = n
	}
	items, err := h.s.Deliverables(c.Request.Context(), c.Query("status"), limit)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) broadcast(c *gin.Context) {
	var in BroadcastInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.Broadcast(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

func (h *handlers) broadcasts(c *gin.Context) {
	items, err := h.s.Broadcasts(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) dispatch(c *gin.Context) {
	var in DispatchInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.Dispatch(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"receipt": out})
}

// ---- threads: attachments and the dock width ----

func (h *handlers) upload(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, int64(MaxAttachments)*(MaxAttachmentBytes+(1<<20)))
	form, err := c.MultipartForm()
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_upload", "Send the files as multipart form data (field files), at most 5 of 10 MB."))
		return
	}
	files := form.File["files"]
	if len(files) == 0 {
		files = form.File["file"]
	}
	items, err := h.s.Upload(c.Request.Context(), files)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"items": items})
}

// DockCookie mirrors the width for the first paint (the store is M12 user settings).
const DockCookie = "fos-dock-width"

func (h *handlers) getDock(c *gin.Context) {
	out, err := h.s.Dock(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) putDock(c *gin.Context) {
	var in struct {
		Width int `json:"width"`
	}
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.SetDock(c.Request.Context(), in.Width)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	http.SetCookie(c.Writer, &http.Cookie{Name: DockCookie, Value: strconv.Itoa(out.Width), Path: "/", MaxAge: 365 * 24 * 3600, SameSite: http.SameSiteLaxMode})
	c.JSON(http.StatusOK, out)
}
