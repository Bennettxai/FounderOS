package platform

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

// Event is one §6.5 workspace event. ID is the fos_activity row id, so a
// client's Last-Event-ID resumes from the activity table.
type Event struct {
	ID          string          `json:"id"`
	Topic       Topic           `json:"topic"`
	Type        string          `json:"type"`
	SubjectID   *string         `json:"subject_id"`
	At          time.Time       `json:"at"`
	Data        json.RawMessage `json:"data"`
	WorkspaceID uuid.UUID       `json:"-"`
}

// Subscription receives one workspace's events. C closes when the hub drops
// a subscriber that fell behind; the client reconnects and resumes.
type Subscription struct {
	C     <-chan Event
	c     chan Event
	ws    uuid.UUID
	hub   *Hub
	alive bool
}

// Close unsubscribes.
func (s *Subscription) Close() { s.hub.remove(s) }

const subBuffer = 256

// Hub fans events out to SSE subscribers. Without Redis it is in-process.
// With Redis, Publish goes through the channel fos:events:<workspace> so every
// API instance's subscribers see it; Run must be running to receive. Resume
// always reads fos_activity, the durable record.
type Hub struct {
	mu    sync.Mutex
	subs  map[uuid.UUID]map[*Subscription]struct{}
	rdb   *redis.Client
	ready chan struct{}
	log   *slog.Logger
	taps  []func(context.Context, Event)
}

const redisEventPrefix = "fos:events:"

// NewHub builds a hub. rdb may be nil.
func NewHub(rdb *redis.Client, log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	return &Hub{subs: map[uuid.UUID]map[*Subscription]struct{}{}, rdb: rdb, ready: make(chan struct{}), log: log}
}

// UsesRedis reports whether events go through Redis.
func (h *Hub) UsesRedis() bool { return h.rdb != nil }

// Subscribe registers a subscriber for workspace ws.
func (h *Hub) Subscribe(ws uuid.UUID) *Subscription {
	c := make(chan Event, subBuffer)
	s := &Subscription{C: c, c: c, ws: ws, hub: h, alive: true}
	h.mu.Lock()
	if h.subs[ws] == nil {
		h.subs[ws] = map[*Subscription]struct{}{}
	}
	h.subs[ws][s] = struct{}{}
	h.mu.Unlock()
	return s
}

func (h *Hub) remove(s *Subscription) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if m := h.subs[s.ws]; m != nil {
		delete(m, s)
		if len(m) == 0 {
			delete(h.subs, s.ws)
		}
	}
	if s.alive {
		s.alive = false
		close(s.c)
	}
}

// Subscribers counts live subscribers for ws (tests, health).
func (h *Hub) Subscribers(ws uuid.UUID) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs[ws])
}

// Tap adds fn, which hears every event this process publishes, once, as it
// is published (W14's notifier). fn must not block: it runs on the
// publisher's goroutine.
func (h *Hub) Tap(fn func(ctx context.Context, ev Event)) {
	h.mu.Lock()
	h.taps = append(h.taps, fn)
	h.mu.Unlock()
}

// Publish sends ev to every subscriber of its workspace.
func (h *Hub) Publish(ctx context.Context, ev Event) {
	h.mu.Lock()
	taps := append([]func(context.Context, Event){}, h.taps...)
	h.mu.Unlock()
	for _, fn := range taps {
		fn(ctx, ev)
	}
	if h.rdb != nil {
		b, err := json.Marshal(wireEvent{Event: ev, WS: ev.WorkspaceID})
		if err == nil {
			if err = h.rdb.Publish(ctx, redisEventPrefix+ev.WorkspaceID.String(), b).Err(); err == nil {
				return
			}
		}
		h.log.Warn("fos events: redis publish failed, delivering locally", "err", err)
	}
	h.deliver(ev)
}

type wireEvent struct {
	Event
	WS uuid.UUID `json:"ws"`
}

func (h *Hub) deliver(ev Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs[ev.WorkspaceID] {
		select {
		case s.c <- ev:
		default:
			// Too slow: drop it; the client resumes from Last-Event-ID.
			delete(h.subs[ev.WorkspaceID], s)
			if s.alive {
				s.alive = false
				close(s.c)
			}
		}
	}
}

// Ready closes once the Redis subscription is live (at once without Redis).
func (h *Hub) Ready() <-chan struct{} { return h.ready }

// Run relays Redis events to local subscribers until ctx ends. Without Redis
// it only marks the hub ready.
func (h *Hub) Run(ctx context.Context) {
	if h.rdb == nil {
		close(h.ready)
		return
	}
	ps := h.rdb.PSubscribe(ctx, redisEventPrefix+"*")
	defer ps.Close()
	if _, err := ps.Receive(ctx); err != nil {
		h.log.Warn("fos events: redis subscribe failed; events stay in-process", "err", err)
		h.rdb = nil
		close(h.ready)
		return
	}
	close(h.ready)
	ch := ps.Channel()
	for {
		select {
		case <-ctx.Done():
			return
		case m, ok := <-ch:
			if !ok {
				return
			}
			var w wireEvent
			if err := json.Unmarshal([]byte(m.Payload), &w); err != nil {
				continue
			}
			w.Event.WorkspaceID = w.WS
			if w.WS.String() != strings.TrimPrefix(m.Channel, redisEventPrefix) {
				continue
			}
			h.deliver(w.Event)
		}
	}
}
