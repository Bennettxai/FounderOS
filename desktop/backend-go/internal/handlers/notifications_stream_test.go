package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/middleware"
	"github.com/rhl/businessos-backend/internal/services"
)

// Stop the test on the first unexpected flush so a regression cannot fill memory
// with an unbounded number of empty SSE events.
type notificationStreamRecorder struct {
	*httptest.ResponseRecorder
	flushes int
	onFlush func(int)
}

func (r *notificationStreamRecorder) Flush() {
	r.ResponseRecorder.Flush()
	r.flushes++
	r.onFlush(r.flushes)
}

func TestNotificationStreamStopsWhenBroadcasterCloses(t *testing.T) {
	for _, tc := range []struct {
		name        string
		pending     bool
		wantFlushes int
	}{
		{name: "empty", wantFlushes: 1},
		{name: "buffered event", pending: true, wantFlushes: 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const userID = "notification-stream-test"
			b := services.NewSSEBroadcaster()
			defer b.Close()
			h := NewNotificationHandler(services.NewNotificationService(nil, b))
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			rec := &notificationStreamRecorder{ResponseRecorder: httptest.NewRecorder()}
			rec.onFlush = func(n int) {
				if n == 1 {
					if tc.pending {
						b.SendToUser(userID, services.SSEEvent{Type: "notice", Data: "queued"})
					}
					b.Close()
				}
				if n > tc.wantFlushes {
					cancel()
				}
			}
			router := gin.New()
			router.GET("/notifications/stream", func(c *gin.Context) {
				c.Set(middleware.UserContextKey, &middleware.BetterAuthUser{ID: userID})
				h.Stream(c)
			})
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/notifications/stream", nil).WithContext(ctx))
			if rec.flushes != tc.wantFlushes {
				t.Errorf("stream flushed %d times, want %d", rec.flushes, tc.wantFlushes)
			}
			if ctx.Err() != nil {
				t.Errorf("stream did not terminate without cancellation: %v", ctx.Err())
			}
			if body := rec.Body.String(); !strings.Contains(body, "event:connected") || (tc.pending && !strings.Contains(body, "event:notice")) {
				t.Errorf("missing expected stream events: %q", body)
			}
			if b.ClientCount() != 0 {
				t.Error("stream client was not removed")
			}
		})
	}
}

func TestNotificationStreamStopsOnIdleCleanup(t *testing.T) {
	const userID = "idle-notification-stream-test"
	b := services.NewSSEBroadcasterWithConfig(100*time.Millisecond, 3, 5*time.Millisecond, 20*time.Millisecond)
	defer b.Close()
	h := NewNotificationHandler(services.NewNotificationService(nil, b))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rec := &notificationStreamRecorder{ResponseRecorder: httptest.NewRecorder()}
	rec.onFlush = func(n int) {
		if n > 1 {
			cancel()
		}
	}
	router := gin.New()
	router.GET("/notifications/stream", func(c *gin.Context) {
		c.Set(middleware.UserContextKey, &middleware.BetterAuthUser{ID: userID})
		h.Stream(c)
	})
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/notifications/stream", nil).WithContext(ctx))
	if rec.flushes != 1 {
		t.Errorf("idle stream flushed %d times, want 1", rec.flushes)
	}
	if ctx.Err() != nil {
		t.Errorf("idle stream did not terminate without cancellation: %v", ctx.Err())
	}
	if b.ClientCount() != 0 {
		t.Error("idle client was not removed")
	}
}
