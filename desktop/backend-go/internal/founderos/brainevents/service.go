package brainevents

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Env is the switch (SPEC §8): on by default; off answers 503 and emits nothing.
const Env = "FOS_BRAIN_EVENTS"

// Jobs (each declared in platform/jobs.go with its demo policy).
const (
	JobRefresh = "brainevents.refresh" // the refresh a subscriber's ticker or an own ingest asks for
	JobLog     = "brainevents.log"     // the event log writer
	JobPrune   = "brainevents.prune"   // the hourly prune
)

// Defaults (K6, B-59, B-61).
const (
	CoalesceWindow = 250 * time.Millisecond
	RefreshEvery   = 60 * time.Second // the 60 s refresh, while a client is subscribed
	TouchQuiet     = time.Second      // an own ingest's refresh waits for 1 s without another
	TouchMax       = 30 * time.Second // and never longer than this after the first
	SubBuffer      = 256              // a subscriber further behind is dropped (no replay)
	logBuffer      = 4096
)

type depKey struct{}

// Service is K6 for one install.
type Service struct {
	d   *platform.Deps
	off bool

	// Window, RefreshEvery, TouchQuiet and TouchMax are the timings above;
	// tests shorten the last three.
	Window       time.Duration
	RefreshEvery time.Duration
	TouchQuiet   time.Duration
	TouchMax     time.Duration

	mu      sync.Mutex
	subs    map[uuid.UUID]map[*Sub]struct{}
	tickers map[uuid.UUID]chan struct{}
	pend    map[ckey]*pending
	base    map[uuid.UUID]map[string]Node
	touches map[uuid.UUID]*touch
	taps    []func(uuid.UUID, Event)

	refresh func(context.Context)
	nodes   NodeSource

	logOnce sync.Once
	logq    chan logRow
	logWG   sync.WaitGroup
}

// Attach builds the service on d (off when FOS_BRAIN_EVENTS=off) and wraps
// the install's OptimalEngine client in Observe, so every OE call FounderOS
// makes goes through the decorator (B-56, TestAllOECallsDecorated). Call it
// right after oe.Attach.
func Attach(d *platform.Deps) *Service {
	if s := From(d); s != nil {
		return s
	}
	s := &Service{
		d:   d,
		off: strings.EqualFold(strings.TrimSpace(os.Getenv(Env)), "off"),

		Window: CoalesceWindow, RefreshEvery: RefreshEvery, TouchQuiet: TouchQuiet, TouchMax: TouchMax,

		subs: map[uuid.UUID]map[*Sub]struct{}{}, tickers: map[uuid.UUID]chan struct{}{}, pend: map[ckey]*pending{},
		base: map[uuid.UUID]map[string]Node{}, touches: map[uuid.UUID]*touch{},
	}
	d.Provide(depKey{}, s)
	if o := oe.From(d); o != nil && o.Install != nil {
		o.Install = Observe(o.Install, s)
	}
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// Off reports whether FOS_BRAIN_EVENTS=off.
func (s *Service) Off() bool { return s == nil || s.off }

func (s *Service) now() time.Time {
	if s.d != nil && s.d.Now != nil {
		return s.d.Now()
	}
	return time.Now()
}

func (s *Service) log() *slog.Logger {
	if s.d != nil && s.d.Log != nil {
		return s.d.Log
	}
	return slog.Default()
}

// UseRefresh is the Brain's read: the refresh a subscriber's 60 s ticker and
// an own ingest's Touch run in a job scope. brain.Attach calls it.
func (s *Service) UseRefresh(fn func(context.Context)) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.refresh = fn
	s.mu.Unlock()
}

// Tap adds an observer of every emitted event (tests).
func (s *Service) Tap(fn func(ws uuid.UUID, e Event)) {
	s.mu.Lock()
	s.taps = append(s.taps, fn)
	s.mu.Unlock()
}

// ---- actor ----

type actorKey struct{}

type actor struct{ agent, run *uuid.UUID }

// WithActor marks ctx as an agent's: OE reads made under it emit
// knowledge.read with the agent and run. A bad agent id marks nothing.
func WithActor(ctx context.Context, agentID, runID string) context.Context {
	a, err := uuid.Parse(strings.TrimSpace(agentID))
	if err != nil {
		return ctx
	}
	ac := actor{agent: &a}
	if r, err := uuid.Parse(strings.TrimSpace(runID)); err == nil {
		ac.run = &r
	}
	return context.WithValue(ctx, actorKey{}, ac)
}

func actorFrom(ctx context.Context) (actor, bool) {
	a, ok := ctx.Value(actorKey{}).(actor)
	return a, ok && a.agent != nil
}

// ---- emit, coalesce, publish ----

type ckey struct {
	ws         uuid.UUID
	typ        string
	agent, run string
	op, ingest string
}

type pending struct {
	ws uuid.UUID
	e  Event
}

// Emit sends e for ctx's workspace (a no-op when off or without a scope).
// The time defaults to now; agent and run default to ctx's actor. An event
// that fails K6 is dropped and logged, never sent.
func (s *Service) Emit(ctx context.Context, e Event) {
	if s.Off() {
		return
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	if e.At.IsZero() {
		e.At = s.now()
	}
	e.At = e.At.UTC()
	if e.AgentID == nil && e.RunID == nil {
		if a, ok := actorFrom(ctx); ok {
			e.AgentID, e.RunID = a.agent, a.run
		}
	}
	s.emit(sc.WorkspaceID, e)
}

func idStr(u *uuid.UUID) string {
	if u == nil {
		return ""
	}
	return u.String()
}

func (s *Service) emit(ws uuid.UUID, e Event) {
	if (e.Type == KnowledgeRead || e.Type == KnowledgeWrite) && e.Count < 1 {
		e.Count = 1
	}
	if err := e.Validate(); err != nil {
		s.log().Warn("fos brain events: dropped an event that isn't K6", "type", e.Type, "err", err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch e.Type {
	case KnowledgeRead, KnowledgeWrite:
		k := ckey{ws: ws, typ: e.Type, agent: idStr(e.AgentID), run: idStr(e.RunID), op: e.Op}
		if p := s.pend[k]; p != nil {
			p.e.Count += e.Count
			p.e.Target, p.e.At = e.Target, e.At
			return
		}
		s.holdLocked(k, ws, e)
	case IngestProgress:
		k := ckey{ws: ws, typ: e.Type, ingest: e.IngestID.String()}
		if p := s.pend[k]; p != nil {
			p.e.Done, p.e.Total, p.e.At = e.Done, e.Total, e.At
			return
		}
		s.holdLocked(k, ws, e)
	case IngestFinished:
		// Progress held for this ingest goes out first, so the order holds.
		k := ckey{ws: ws, typ: IngestProgress, ingest: e.IngestID.String()}
		if p := s.pend[k]; p != nil {
			delete(s.pend, k)
			s.publishLocked(ws, p.e)
		}
		s.publishLocked(ws, e)
	default:
		s.publishLocked(ws, e)
	}
}

func (s *Service) holdLocked(k ckey, ws uuid.UUID, e Event) {
	s.pend[k] = &pending{ws: ws, e: e}
	time.AfterFunc(s.Window, func() { s.flush(k) })
}

func (s *Service) flush(k ckey) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.pend[k]; p != nil {
		delete(s.pend, k)
		s.publishLocked(p.ws, p.e)
	}
}

// FlushNow sends every held event at once (tests and shutdown).
func (s *Service) FlushNow() {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, p := range s.pend {
		delete(s.pend, k)
		s.publishLocked(p.ws, p.e)
	}
}

func (s *Service) publishLocked(ws uuid.UUID, e Event) {
	for sub := range s.subs[ws] {
		select {
		case sub.c <- e:
		default:
			// Too far behind: drop it; the client reconnects and refetches
			// (K6 has no replay).
			s.dropLocked(ws, sub)
		}
	}
	for _, fn := range s.taps {
		fn(ws, e)
	}
	s.enqueueLog(ws, e)
}

// ---- subscribers ----

// Sub is one SSE client's subscription.
type Sub struct {
	s      *Service
	ws     uuid.UUID
	c      chan Event
	closed bool
}

// C is the subscription's events; it closes when the subscriber is dropped.
func (u *Sub) C() <-chan Event { return u.c }

// Subscribe adds a subscriber for ws. The first one starts the workspace's
// 60 s refresh, so node.* flows while anyone is watching.
func (s *Service) Subscribe(ws uuid.UUID) *Sub {
	u := &Sub{s: s, ws: ws, c: make(chan Event, SubBuffer)}
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.subs[ws]
	if m == nil {
		m = map[*Sub]struct{}{}
		s.subs[ws] = m
	}
	m[u] = struct{}{}
	if s.tickers[ws] == nil {
		stop := make(chan struct{})
		s.tickers[ws] = stop
		go s.tick(ws, stop)
	}
	return u
}

// Close removes the subscriber; the last one stops the refresh ticker.
func (u *Sub) Close() {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	u.s.dropLocked(u.ws, u)
}

func (s *Service) dropLocked(ws uuid.UUID, u *Sub) {
	if u.closed {
		return
	}
	u.closed = true
	close(u.c)
	delete(s.subs[ws], u)
	if len(s.subs[ws]) == 0 {
		delete(s.subs, ws)
		if stop := s.tickers[ws]; stop != nil {
			close(stop)
			delete(s.tickers, ws)
		}
	}
}

// Subscribers is how many clients watch ws (tests).
func (s *Service) Subscribers(ws uuid.UUID) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs[ws])
}

func (s *Service) tick(ws uuid.UUID, stop chan struct{}) {
	t := time.NewTicker(s.RefreshEvery)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			s.mu.Lock()
			waiting := s.touches[ws] != nil
			s.mu.Unlock()
			if !waiting { // an own ingest's refresh is due anyway
				s.runRefresh(ws)
			}
		}
	}
}

func (s *Service) runRefresh(ws uuid.UUID) {
	s.mu.Lock()
	fn := s.refresh
	s.mu.Unlock()
	if fn == nil || s.off {
		return
	}
	ctx, cancel := context.WithTimeout(platform.JobScope(context.Background(), ws, JobRefresh), 30*time.Second)
	defer cancel()
	fn(ctx)
}

// ---- own ingests ----

type touch struct {
	first time.Time
	timer *time.Timer
}

// Touch asks for a refresh of ctx's workspace soon: after an ingest OE
// indexed, so its node shows up from the real graph. Touches 1 s apart or
// closer share one refresh (at most 30 s after the first), so a burst of
// ingests is one diff.
func (s *Service) Touch(ctx context.Context) {
	if s.Off() {
		return
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	ws := sc.WorkspaceID
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if t := s.touches[ws]; t != nil {
		wait := s.TouchQuiet
		if left := s.TouchMax - now.Sub(t.first); left < wait {
			wait = max(left, 0)
		}
		t.timer.Reset(wait)
		return
	}
	t := &touch{first: now}
	t.timer = time.AfterFunc(s.TouchQuiet, func() {
		s.mu.Lock()
		delete(s.touches, ws)
		s.mu.Unlock()
		s.runRefresh(ws)
	})
	s.touches[ws] = t
}

// ---- the refresh diff ----

// Refresh diffs ctx's workspace's graph against the last refresh (B-58):
// node.added and node.removed for what changed, or one graph.changed when
// more than 50 nodes did (CP-B-3). The first refresh after a restart sets
// the baseline and emits nothing.
func (s *Service) Refresh(ctx context.Context, nodes []Node) {
	if s.Off() {
		return
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	cur := make(map[string]Node, len(nodes))
	for _, n := range nodes {
		cur[n.ID] = n
	}
	s.mu.Lock()
	prev, had := s.base[sc.WorkspaceID]
	s.base[sc.WorkspaceID] = cur
	s.mu.Unlock()
	if !had {
		return
	}
	var added, removed []Node
	for id, n := range cur {
		if _, ok := prev[id]; !ok {
			added = append(added, n)
		}
	}
	for id, n := range prev {
		if _, ok := cur[id]; !ok {
			removed = append(removed, n)
		}
	}
	if len(added)+len(removed) == 0 {
		return
	}
	at := s.now()
	if len(added)+len(removed) > GraphChangedOver {
		s.Emit(ctx, Event{Type: GraphChanged, At: at, Added: len(added), Removed: len(removed)})
		return
	}
	sortNodes(added)
	sortNodes(removed)
	for _, n := range removed {
		n := n
		s.Emit(ctx, Event{Type: NodeRemoved, At: at, Node: &n})
	}
	for _, n := range added {
		n := n
		s.Emit(ctx, Event{Type: NodeAdded, At: at, Node: &n})
	}
}

// Forget drops ws's refresh baseline (tests: a restart).
func (s *Service) Forget(ws uuid.UUID) {
	s.mu.Lock()
	delete(s.base, ws)
	s.mu.Unlock()
}
