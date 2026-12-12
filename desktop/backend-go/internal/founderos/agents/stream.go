package agents

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"github.com/google/uuid"
)

// Thread stream events (§5.4).
const (
	EvMessageCreated   = "message.created"
	EvRunStarted       = "run.started"
	EvToken            = "token"
	EvToolCall         = "tool.call"
	EvToolResult       = "tool.result"
	EvApprovalRequired = "approval.required"
	EvApprovalDecided  = "approval.decided"
	EvReceipt          = "receipt"
	EvMessageDone      = "message.done"
	EvRunDone          = "run.done"
	EvRunError         = "run.error"
	EvSnapshot         = "snapshot"
)

// streamEvent is one SSE event on a thread stream. ID is <seq>.<n>: seq is
// the thread's latest message seq when it was sent, n counts events since;
// both only grow, so ids are monotonic per thread.
type streamEvent struct {
	ID    string
	Event string
	Data  any
}

// liveRun is the in-memory buffer of a run in flight (§6.3): tokens are not
// persisted, the final message is; a reconnect gets a snapshot of it.
type liveRun struct {
	RunID     uuid.UUID
	MessageID uuid.UUID
	AgentID   uuid.UUID
	text      strings.Builder
	steps     []map[string]any
}

// snapshot is the §5.4 snapshot event.
func (r *liveRun) snapshot() map[string]any {
	steps := make([]map[string]any, len(r.steps))
	copy(steps, r.steps)
	return map[string]any{"run_id": r.RunID, "message_id": r.MessageID, "agent_id": r.AgentID, "text_so_far": r.text.String(), "steps": steps}
}

// threadStream fans one thread's events out to its SSE subscribers.
type threadStream struct {
	mu   sync.Mutex
	seq  int64
	n    int64
	init bool
	subs map[chan streamEvent]struct{}
	live map[uuid.UUID]*liveRun
}

// streams holds every thread's stream in this process. (A second Go
// process can't serve a live run's stream yet: the buffer is in memory.)
type streams struct {
	mu sync.Mutex
	m  map[uuid.UUID]*threadStream
}

func newStreams() *streams { return &streams{m: map[uuid.UUID]*threadStream{}} }

func (ss *streams) get(thread uuid.UUID) *threadStream {
	ss.mu.Lock()
	defer ss.mu.Unlock()
	t := ss.m[thread]
	if t == nil {
		t = &threadStream{subs: map[chan streamEvent]struct{}{}, live: map[uuid.UUID]*liveRun{}}
		ss.m[thread] = t
	}
	return t
}

// seed sets the starting seq from the database the first time.
func (t *threadStream) seed(seq int64) {
	t.mu.Lock()
	if !t.init || seq > t.seq {
		if seq > t.seq {
			t.seq, t.n = seq, 0
		}
		t.init = true
	}
	t.mu.Unlock()
}

const subBuffer = 1024

// subscribe adds a subscriber and returns the live runs' snapshots taken
// atomically with it, so no token is lost or doubled.
func (t *threadStream) subscribe() (chan streamEvent, []map[string]any, func()) {
	c := make(chan streamEvent, subBuffer)
	t.mu.Lock()
	t.subs[c] = struct{}{}
	var snaps []map[string]any
	for _, r := range t.live {
		snaps = append(snaps, r.snapshot())
	}
	t.mu.Unlock()
	return c, snaps, func() {
		t.mu.Lock()
		if _, ok := t.subs[c]; ok {
			delete(t.subs, c)
			close(c)
		}
		t.mu.Unlock()
	}
}

// emit sends one event. seq > 0 marks a newly persisted message.
func (t *threadStream) emit(event string, data any, seq int64) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if seq > t.seq {
		t.seq, t.n = seq, 0
	}
	t.n++
	id := fmt.Sprintf("%d.%d", t.seq, t.n)
	ev := streamEvent{ID: id, Event: event, Data: data}
	t.fold(event, data)
	for c := range t.subs {
		select {
		case c <- ev:
		default:
			// Too slow: drop it; the client reconnects with Last-Event-ID.
			delete(t.subs, c)
			close(c)
		}
	}
	return id
}

// fold keeps the live buffers current (under t.mu).
func (t *threadStream) fold(event string, data any) {
	m, _ := data.(map[string]any)
	runID, _ := m["run_id"].(uuid.UUID)
	switch event {
	case EvRunStarted:
		r := &liveRun{RunID: runID}
		r.MessageID, _ = m["message_id"].(uuid.UUID)
		r.AgentID, _ = m["agent_id"].(uuid.UUID)
		t.live[runID] = r
	case EvToken:
		if r := t.live[runID]; r != nil {
			s, _ := m["text"].(string)
			r.text.WriteString(s)
		}
	case EvToolCall, EvToolResult, EvApprovalRequired:
		if r := t.live[runID]; r != nil {
			step := map[string]any{"event": event}
			for k, v := range m {
				step[k] = v
			}
			r.steps = append(r.steps, step)
		}
	case EvRunDone, EvRunError:
		delete(t.live, runID)
	}
}

// parseEventID reads "<seq>.<n>" (or a bare seq).
func parseEventID(s string) (seq, n int64, ok bool) {
	a, b, has := strings.Cut(strings.TrimSpace(s), ".")
	seq, err := strconv.ParseInt(a, 10, 64)
	if err != nil || seq < 0 {
		return 0, 0, false
	}
	if has {
		if n, err = strconv.ParseInt(b, 10, 64); err != nil || n < 0 {
			return 0, 0, false
		}
	}
	return seq, n, true
}

func sseData(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte("{}")
	}
	return b
}

// ---- lanes: one active run per (thread, agent) ----

type lanes struct {
	mu sync.Mutex
	m  map[string]*lane
}

type lane struct {
	queue   []uuid.UUID
	running bool
}

func newLanes() *lanes { return &lanes{m: map[string]*lane{}} }

func laneKey(thread *uuid.UUID, agent uuid.UUID) string {
	t := "none"
	if thread != nil {
		t = thread.String()
	}
	return t + "/" + agent.String()
}

// push queues run on key and reports whether a worker must start.
func (l *lanes) push(key string, run uuid.UUID) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	ln := l.m[key]
	if ln == nil {
		ln = &lane{}
		l.m[key] = ln
	}
	ln.queue = append(ln.queue, run)
	if ln.running {
		return false
	}
	ln.running = true
	return true
}

// next pops the lane's next run (ok false: the lane is idle and the worker stops).
func (l *lanes) next(key string) (uuid.UUID, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	ln := l.m[key]
	if ln == nil || len(ln.queue) == 0 {
		if ln != nil {
			ln.running = false
			delete(l.m, key)
		}
		return uuid.Nil, false
	}
	id := ln.queue[0]
	ln.queue = ln.queue[1:]
	return id, true
}

// busy reports whether key has a run in flight or waiting.
func (l *lanes) busy(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	ln := l.m[key]
	return ln != nil && (ln.running || len(ln.queue) > 0)
}

// drop removes a queued run (cancel before it starts).
func (l *lanes) drop(key string, run uuid.UUID) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	ln := l.m[key]
	if ln == nil {
		return false
	}
	for i, id := range ln.queue {
		if id == run {
			ln.queue = append(ln.queue[:i], ln.queue[i+1:]...)
			return true
		}
	}
	return false
}
