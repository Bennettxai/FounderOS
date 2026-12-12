package brainevents

import (
	"context"
	"sort"
	"sync"

	"github.com/google/uuid"
)

// Ingest is one ingest job's ingest.* events (B-57): started when the job
// begins (done 0), progress as each item ends (indexed or failed, both
// count as done), finished when the last one does. A nil *Ingest (events
// off) does nothing.
type Ingest struct {
	s      *Service
	ctx    context.Context
	id     uuid.UUID
	source string
	total  int

	mu       sync.Mutex
	done     int
	finished bool
}

// StartIngest emits ingest.started for a job of total items from source (a
// short label: "upload:<name>", "uploads", "text", "web:<host>").
func (s *Service) StartIngest(ctx context.Context, source string, total int) *Ingest {
	if s.Off() || total < 1 {
		return nil
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil
	}
	if r := []rune(source); len(r) > 512 {
		source = string(r[:512])
	}
	if source == "" {
		source = "brain"
	}
	j := &Ingest{s: s, ctx: context.WithoutCancel(ctx), id: id, source: source, total: total}
	s.Emit(j.ctx, j.event(IngestStarted, 0, total))
	return j
}

// ID is the job's ingest_id (zero for a nil job).
func (j *Ingest) ID() uuid.UUID {
	if j == nil {
		return uuid.Nil
	}
	return j.id
}

func (j *Ingest) event(typ string, done, total int) Event {
	return Event{Type: typ, IngestID: j.id, Source: j.source, Done: done, Total: total}
}

// ItemDone records one item's end: ingest.progress, then ingest.finished
// after the last one.
func (j *Ingest) ItemDone() {
	if j == nil {
		return
	}
	j.mu.Lock()
	if j.finished {
		j.mu.Unlock()
		return
	}
	j.done++
	done, total, last := j.done, j.total, j.done >= j.total
	j.finished = last
	j.mu.Unlock()
	j.s.Emit(j.ctx, j.event(IngestProgress, done, total))
	if last {
		j.s.Emit(j.ctx, j.event(IngestFinished, done, total))
	}
}

// Settle sets the job's total to the items actually sent (a batch that
// failed part way sends fewer than it started with): finished goes out once
// they are all done, at once when they already are. Settle with the full
// count changes nothing.
func (j *Ingest) Settle(sent int) {
	if j == nil {
		return
	}
	j.mu.Lock()
	if j.finished || sent >= j.total {
		j.mu.Unlock()
		return
	}
	j.total = max(sent, j.done)
	last := j.done >= j.total
	j.finished = last
	done, total := j.done, j.total
	j.mu.Unlock()
	if last {
		j.s.Emit(j.ctx, j.event(IngestFinished, done, total))
	}
}

func sortNodes(ns []Node) {
	sort.Slice(ns, func(i, k int) bool { return ns[i].ID < ns[k].ID })
}
