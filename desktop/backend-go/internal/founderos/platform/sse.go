package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// replayLimit caps a resume. A client further behind gets a "reset" event
// and refetches everything.
const replayLimit = 1000

// streamEvents is GET /api/v1/fos/events (§6.5): one SSE stream per tab.
// Each event's SSE name is its topic; "heartbeat" every 15 s; "reset" when a
// resume isn't possible. Last-Event-ID (header, or ?last_event_id= for the
// first connect) resumes from fos_activity.
func streamEvents(d *Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		s := MustScope(c)
		ctx := c.Request.Context()
		sub := d.Events.Subscribe(s.WorkspaceID)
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

		var lastSent int64
		if raw := LastEventID(c); raw != "" {
			after, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || after < 0 {
				writeSSE(w, "", "reset", map[string]any{"reason": "unknown_event_id"})
			} else {
				var rows []ActivityRow
				err := WithWorkspaceTx(ctx, d.DB, func(ctx context.Context, tx pgx.Tx) error {
					var err error
					rows, err = activitySince(ctx, tx, s.WorkspaceID, after, replayLimit+1)
					return err
				})
				switch {
				case err != nil:
					writeSSE(w, "", "reset", map[string]any{"reason": "resume_failed"})
				case len(rows) > replayLimit:
					writeSSE(w, "", "reset", map[string]any{"reason": "too_far_behind"})
					lastSent = rows[len(rows)-1].ID
				default:
					for _, r := range rows {
						ev := r.event()
						writeSSE(w, ev.ID, string(ev.Topic), ev)
						lastSent = r.ID
					}
				}
			}
			w.Flush()
		}

		beat := d.Config.SSEHeartbeat
		if beat <= 0 {
			beat = 15 * time.Second
		}
		t := time.NewTicker(beat)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-sub.C:
				if !ok {
					return // fell behind; the client reconnects and resumes
				}
				if id, err := strconv.ParseInt(ev.ID, 10, 64); err == nil {
					if id <= lastSent {
						continue
					}
					lastSent = id
				}
				writeSSE(w, ev.ID, string(ev.Topic), ev)
				w.Flush()
			case now := <-t.C:
				writeSSE(w, "", "heartbeat", map[string]any{"at": now.UTC()})
				w.Flush()
			}
		}
	}
}

// LastEventID is the SSE resume point: the Last-Event-ID header (sent by
// EventSource on reconnect), else ?last_event_id= (first connect). Every
// FounderOS SSE route reads it this way.
func LastEventID(c *gin.Context) string {
	if v := strings.TrimSpace(c.GetHeader("Last-Event-ID")); v != "" {
		return v
	}
	return strings.TrimSpace(c.Query("last_event_id"))
}

func writeSSE(w gin.ResponseWriter, id, event string, data any) {
	b, err := json.Marshal(data)
	if err != nil {
		return
	}
	if id != "" {
		fmt.Fprintf(w, "id: %s\n", id)
	}
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
}
