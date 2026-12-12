package brainevents

import (
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Module is the module whose switch gates these routes (the Brain's).
const Module = "brain"

// Register mounts B's routes (instrument.yaml): K6's event stream and
// Replay, and the caller's Instrument prefs; member and up, workspace-scoped
// like every session route.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	type rt = platform.R
	g := r.Group("/brain")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/events", Perm: "brain.events.stream", Min: platform.RoleMember, Class: platform.ClassRead}, s.stream},
		{rt{Method: http.MethodGet, Path: "/replay", Perm: "brain.replay.read", Min: platform.RoleMember, Class: platform.ClassRead}, s.replay},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	registerPrefs(r, d, s) // B-73: /instrument/prefs
}

// ErrOff is the stream's answer when FOS_BRAIN_EVENTS=off (B-62).
func ErrOff() *platform.Error {
	return &platform.Error{Status: http.StatusServiceUnavailable, Code: "unavailable", Reason: "brain_events_off",
		Message: "Live Brain events are off on this server (FOS_BRAIN_EVENTS=off)."}
}

// stream is GET /brain/events (B-55): K6 as SSE for the caller's workspace.
// Each event's SSE name is its type and its data the K6 JSON. A comment
// line every 15 s keeps the connection open (it is not an event). There is
// no replay: no event ids are sent and Last-Event-ID is ignored, so a
// client that reconnects refetches the graph.
func (s *Service) stream(c *gin.Context) {
	if s.Off() {
		platform.Fail(c, ErrOff())
		return
	}
	sc := platform.MustScope(c)
	ctx := c.Request.Context()
	sub := s.Subscribe(sc.WorkspaceID)
	defer sub.Close()

	w := c.Writer
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "retry: 3000\n\n")
	w.Flush()

	beat := s.d.Config.SSEHeartbeat
	if beat <= 0 {
		beat = 15 * time.Second
	}
	t := time.NewTicker(beat)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case e, ok := <-sub.C():
			if !ok {
				return // fell behind: the client reconnects and refetches
			}
			b, err := e.MarshalJSON()
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e.Type, b)
			w.Flush()
		case now := <-t.C:
			fmt.Fprintf(w, ": heartbeat %s\n\n", now.UTC().Format(time.RFC3339))
			w.Flush()
		}
	}
}

// replay is GET /brain/replay?from=&to= (B-61): RFC 3339 times within the
// last 7 days; both optional.
func (s *Service) replay(c *gin.Context) {
	var from, to *time.Time
	for _, p := range []struct {
		name string
		dst  **time.Time
	}{{"from", &from}, {"to", &to}} {
		v := c.Query(p.name)
		if v == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			platform.Fail(c, platform.BadRequest("invalid", p.name+" must be an RFC 3339 time.").WithReason("replay_window"))
			return
		}
		*p.dst = &t
	}
	r, err := s.Replay(c.Request.Context(), from, to)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, r)
}
