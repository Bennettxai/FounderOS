package agents

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Handlers parse, call the service and write (SPEC §6.1). Every handler
// that takes an id looks the row up before it validates the body, so another
// workspace's id is always a 404 first.
type handlers struct{ s *Service }

const maxBody = 1 << 20

func readJSON(c *gin.Context, v any) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBody))
	if err != nil {
		return nil, platform.BadRequest("unreadable_body", "The request body couldn't be read.")
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return raw, nil
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return nil, platform.BadRequest("invalid_body", "The body must be JSON with the documented fields.")
	}
	return raw, nil
}

func idParam(c *gin.Context, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param(name))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

// ---- agents ----

func (h *handlers) listAgents(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	f := AgentFilter{Status: c.Query("status"), Q: strings.TrimSpace(c.Query("q"))}
	if v := c.Query("department"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid_department", "department must be a department id."))
			return
		}
		f.DepartmentID = &id
	}
	switch f.Status {
	case "", StatusRunning, StatusPaused, StatusArchived, StatusNeedsSetup, StatusError, StatusIdle:
	default:
		platform.Fail(c, platform.BadRequest("invalid_status", "status must be running, paused, archived, needs_setup, error or idle."))
		return
	}
	items, next, err := h.s.ListAgents(c.Request.Context(), f, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

// agentInput decodes an agent body and notes explicit nulls.
func agentInput(c *gin.Context) (AgentInput, error) {
	var in AgentInput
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

func (h *handlers) createAgent(c *gin.Context) {
	in, err := agentInput(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	a, err := h.s.CreateAgent(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, a)
}

func (h *handlers) getAgent(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	a, err := h.s.GetAgent(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

func (h *handlers) updateAgent(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	in, err := agentInput(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	a, err := h.s.UpdateAgent(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

func (h *handlers) listTools(c *gin.Context) {
	items, err := h.s.ListTools(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) setTools(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var body struct {
		Grants []GrantInput `json:"grants"`
	}
	if _, err := readJSON(c, &body); err != nil {
		platform.Fail(c, err)
		return
	}
	if body.Grants == nil {
		if _, err := h.s.GetAgent(c.Request.Context(), id); err != nil {
			platform.Fail(c, err)
			return
		}
		platform.Fail(c, platform.BadRequest("grants_required", "Send {grants: [{tool_name, auto_approve}]}."))
		return
	}
	grants, err := h.s.SetTools(c.Request.Context(), id, body.Grants)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"grants": grants})
}

// ---- threads ----

func (h *handlers) listThreads(c *gin.Context) {
	kind := c.Query("kind")
	if kind != "" && kind != KindTeam && kind != KindDirect {
		platform.Fail(c, platform.BadRequest("invalid_kind", "kind must be team or direct."))
		return
	}
	var agentID *uuid.UUID
	if v := c.Query("agent_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid_agent_id", "agent_id must be an agent id."))
			return
		}
		agentID = &id
	}
	var ck *string
	if v, ok := c.GetQuery("context_key"); ok && v != "" {
		ck = &v
	}
	items, err := h.s.ListThreads(c.Request.Context(), kind, agentID, ck)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, nil))
}

func (h *handlers) openThread(c *gin.Context) {
	var body struct {
		Kind       string    `json:"kind"`
		AgentID    uuid.UUID `json:"agent_id"`
		ContextKey *string   `json:"context_key"`
	}
	if _, err := readJSON(c, &body); err != nil {
		platform.Fail(c, err)
		return
	}
	if body.Kind != KindDirect {
		platform.Fail(c, platform.BadRequest("invalid_kind", "Only direct threads are created here; the team thread exists already."))
		return
	}
	if body.AgentID == uuid.Nil {
		platform.Fail(c, platform.BadRequest("agent_required", "agent_id is required."))
		return
	}
	t, created, err := h.s.OpenDirect(c.Request.Context(), body.AgentID, body.ContextKey)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, t)
}

func (h *handlers) teamThread(c *gin.Context) {
	t, err := h.s.TeamThread(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, t)
}

func (h *handlers) threadContext(c *gin.Context) {
	out, err := h.s.Context(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) updateThread(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	if _, err := h.s.GetThread(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	var p ThreadPatch
	if _, err := readJSON(c, &p); err != nil {
		platform.Fail(c, err)
		return
	}
	t, err := h.s.UpdateThread(c.Request.Context(), id, p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, t)
}

func (h *handlers) deleteThread(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	if err := h.s.DeleteThread(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) listMessages(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	var before int64
	if v := c.Query("before_seq"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 1 {
			platform.Fail(c, platform.BadRequest("invalid_before_seq", "before_seq must be a positive whole number."))
			return
		}
		before = n
	}
	limit := MessagesPage
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 200 {
			platform.Fail(c, platform.BadRequest("invalid_limit", "limit must be a whole number from 1 to 200."))
			return
		}
		limit = n
	}
	items, next, err := h.s.Messages(c.Request.Context(), id, before, limit)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, platform.NewList(items, next))
}

func (h *handlers) postMessage(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	if _, err := h.s.GetThread(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	var in PostInput
	if _, err := readJSON(c, &in); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.PostMessage(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

func (h *handlers) editMessage(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	mid, ok := idParam(c, "mid")
	if !ok {
		return
	}
	if _, err := h.s.GetThread(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	var body struct {
		Content string `json:"content"`
	}
	if _, err := readJSON(c, &body); err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.EditLast(c.Request.Context(), id, mid, body.Content)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

func (h *handlers) retry(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	mid, ok := idParam(c, "mid")
	if !ok {
		return
	}
	run, err := h.s.Retry(c.Request.Context(), id, mid)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"run_id": run})
}

func (h *handlers) cancelRun(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	rid, ok := idParam(c, "run_id")
	if !ok {
		return
	}
	if _, err := h.s.GetThread(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	r, err := h.s.Cancel(c.Request.Context(), id, rid, false)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, r)
}

func (h *handlers) commit(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	out, err := h.s.Commit(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

// stream is GET /threads/:id/stream (§5.4): SSE with <seq>.<n> ids, a
// snapshot of each live run first, the persisted messages after
// Last-Event-ID on a reconnect, then live events and a heartbeat comment.
func (h *handlers) stream(c *gin.Context) {
	id, ok := idParam(c, "id")
	if !ok {
		return
	}
	ctx := c.Request.Context()
	t, err := h.s.GetThread(ctx, id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	st := h.s.streams.get(id)
	st.seed(t.nextSeq - 1)
	ch, snaps, unsub := st.subscribe()
	defer unsub()
	defer platform.ViewThread(ctx, id)() // W14-27: no chat reply notice while the stream is open

	w := c.Writer
	hd := w.Header()
	hd.Set("Content-Type", "text/event-stream")
	hd.Set("Cache-Control", "no-cache, no-transform")
	hd.Set("Connection", "keep-alive")
	hd.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "retry: 3000\n\n")
	write := func(id, event string, data any) {
		if id != "" {
			fmt.Fprintf(w, "id: %s\n", id)
		}
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, sseData(data))
	}
	for _, s := range snaps {
		write("", EvSnapshot, s)
	}
	if raw := platform.LastEventID(c); raw != "" {
		if seq, _, ok := parseEventID(raw); ok {
			msgs, err := h.s.messagesSince(ctx, id, seq)
			if err == nil {
				for _, m := range msgs {
					ev := EvMessageCreated
					if m.Role == RoleAssistant {
						ev = EvMessageDone
					}
					write(fmt.Sprintf("%d.0", m.Seq), ev, m)
				}
			}
		}
	}
	w.Flush()
	beat := h.s.d.Config.SSEHeartbeat
	if beat <= 0 {
		beat = 15 * time.Second
	}
	tick := time.NewTicker(beat)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-ch:
			if !ok {
				return // fell behind: the client reconnects with Last-Event-ID
			}
			write(ev.ID, ev.Event, ev.Data)
			w.Flush()
		case <-tick.C:
			fmt.Fprint(w, ": heartbeat\n\n")
			w.Flush()
		}
	}
}
