package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ---- the in-process stream bus (job and queue streams, §5.5) ----

type busEvent struct {
	ID    int64
	Event string
	Data  any
}

type bus struct {
	mu   sync.Mutex
	seq  int64
	subs map[string]map[chan busEvent]struct{}
}

func newBus() *bus { return &bus{subs: map[string]map[chan busEvent]struct{}{}} }

func jobKey(id uuid.UUID) string   { return "job:" + id.String() }
func queueKey(ws uuid.UUID) string { return "queue:" + ws.String() }
func (b *bus) subscribe(key string) chan busEvent {
	ch := make(chan busEvent, 64)
	b.mu.Lock()
	if b.subs[key] == nil {
		b.subs[key] = map[chan busEvent]struct{}{}
	}
	b.subs[key][ch] = struct{}{}
	b.mu.Unlock()
	return ch
}

func (b *bus) unsubscribe(key string, ch chan busEvent) {
	b.mu.Lock()
	delete(b.subs[key], ch)
	if len(b.subs[key]) == 0 {
		delete(b.subs, key)
	}
	b.mu.Unlock()
}

func (b *bus) publish(key, event string, data any) {
	b.mu.Lock()
	b.seq++
	ev := busEvent{ID: b.seq, Event: event, Data: data}
	for ch := range b.subs[key] {
		select {
		case ch <- ev:
		default: // a slow client drops events; it refetches on reconnect
		}
	}
	b.mu.Unlock()
}

func (s *Service) queueChanged(ctx context.Context, jobs ...uuid.UUID) {
	if sc, ok := platform.ScopeFrom(ctx); ok {
		s.bus.publish(queueKey(sc.WorkspaceID), "queue", map[string]any{"changed": jobs})
		s.kickDemoWork(ctx) // a demo workspace's own machines take it (demo_worker.go)
	}
}

// ---- runs ----

// decorateRun adds pct (only with a unit and a total), eta_s (only after
// 10 s of samples) and signed segment posters (§6.5).
func (s *Service) decorateRun(r *Run) {
	if r.Steps == nil {
		r.Steps = []RunStep{}
	}
	if r.Samples == nil {
		r.Samples = []Sample{}
	}
	if r.Segments == nil {
		r.Segments = []Segment{}
	}
	r.Pct, r.EtaS = nil, nil
	if r.Unit != nil && r.Total != nil && *r.Total > 0 && r.Done != nil {
		p := math.Min(100, math.Round(*r.Done / *r.Total * 1000)/10)
		r.Pct = &p
	}
	if n := len(r.Samples); n >= 2 && r.Total != nil && r.Done != nil {
		first, last := r.Samples[0], r.Samples[n-1]
		span := last.At.Sub(first.At).Seconds()
		if span >= 10 && last.Done > first.Done {
			rate := (last.Done - first.Done) / span
			eta := math.Round(math.Max(0, *r.Total-*r.Done) / rate)
			r.EtaS = &eta
		}
	}
	for i := range r.Segments {
		r.Segments[i].PosterURL = s.sign(r.Segments[i].PosterKey)
		r.Segments[i].PosterKey = nil
	}
}

var units = map[string]bool{"frames": true, "seconds": true, "bytes": true, "percent": true, "steps": true}

var errThrottled = &platform.Error{Status: http.StatusTooManyRequests, Code: "progress_throttled", Message: "Progress is limited to 2 a second per run; this one was dropped."}

// Progress is POST /fos-worker/studio/progress.
func (s *Service) Progress(ctx context.Context, w Worker, in ProgressInput) (ProgressReply, error) {
	if in.Phase == "" || len([]rune(in.Phase)) > 60 {
		return ProgressReply{}, platform.BadRequest("invalid_phase", "phase is 1 to 60 characters.")
	}
	if in.PhaseCount == 0 {
		in.PhaseCount = 1
	}
	if in.PhaseIndex == 0 {
		in.PhaseIndex = 1
	}
	if in.PhaseIndex < 1 || in.PhaseIndex > 100 || in.PhaseCount < 1 || in.PhaseCount > 100 || in.PhaseIndex > in.PhaseCount {
		return ProgressReply{}, platform.BadRequest("invalid_phase_index", "phase_index and phase_count are 1 to 100, index at most count.")
	}
	if in.Unit != nil && !units[*in.Unit] {
		return ProgressReply{}, platform.BadRequest("invalid_unit", "unit is frames, seconds, bytes, percent or steps.")
	}
	if len([]rune(in.Message)) > 200 || len(in.Segments) > 400 || (in.Ask != nil && len([]rune(*in.Ask)) > 300) {
		return ProgressReply{}, platform.BadRequest("too_long", "message is at most 200 characters, segments 400, ask 300.")
	}
	now := s.now()
	var r Run
	var stepChanged, asked bool
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		switch {
		case in.RunID != nil:
			if r, err = lockRun(ctx, tx, *in.RunID); err != nil {
				return err
			}
			if r.JobID != nil {
				j, err := getJob(ctx, tx, *r.JobID)
				if err != nil {
					return err
				}
				if j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
					return platform.NotFound()
				}
			} else if r.WorkerID == nil || *r.WorkerID != w.ID {
				return platform.NotFound()
			}
		case in.JobID != nil:
			j, err := getJob(ctx, tx, *in.JobID)
			if err != nil {
				return err
			}
			if j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
				return platform.NotFound()
			}
			open, ok, err := openRunForJob(ctx, tx, j.ID)
			if err != nil {
				return err
			}
			if !ok {
				return platform.Conflict("run_finished", "That run has finished.")
			}
			if r, err = lockRun(ctx, tx, open.ID); err != nil {
				return err
			}
		default:
			return platform.BadRequest("run_required", "Send run_id or job_id.")
		}
		if r.Outcome != nil {
			return platform.Conflict("run_finished", "That run has finished.")
		}
		stepChanged = r.Phase != in.Phase || r.PhaseIndex != in.PhaseIndex || len(r.Steps) == 0
		// A step change or a question always gets through; plain progress is
		// held to 2 a second per run.
		if !stepChanged && (in.Ask == nil || *in.Ask == "") {
			s.mu.Lock()
			last, seen := s.lastProgress[r.ID]
			s.mu.Unlock()
			if seen && now.Sub(last) < 500*time.Millisecond {
				return errThrottled
			}
		}
		if stepChanged {
			if n := len(r.Steps); n > 0 && r.Steps[n-1].FinishedAt == nil {
				r.Steps[n-1].FinishedAt = &now
			}
			r.Steps = append(r.Steps, RunStep{Phase: in.Phase, Index: in.PhaseIndex, StartedAt: now})
			r.Samples = nil
		}
		r.Phase, r.PhaseIndex, r.PhaseCount, r.Unit, r.Total, r.Done = in.Phase, in.PhaseIndex, in.PhaseCount, in.Unit, in.Total, in.Done
		r.Message = in.Message
		if in.Done != nil {
			r.Samples = append(r.Samples, Sample{At: now, Done: *in.Done})
			if len(r.Samples) > 60 {
				r.Samples = r.Samples[len(r.Samples)-60:]
			}
		}
		if len(in.Segments) > 0 {
			segs := make([]Segment, 0, len(in.Segments))
			for _, sg := range in.Segments {
				var key *string
				if sg.PosterUploadID != nil {
					u, err := getUpload(ctx, tx, *sg.PosterUploadID)
					if err == nil && u.State == "complete" {
						key = &u.Key
					}
				}
				segs = append(segs, Segment{PosterKey: key, Frames: sg.Frames})
			}
			r.Segments = segs
		}
		if in.Ask != nil && *in.Ask != "" {
			r.Question, r.Answer = in.Ask, nil
			asked = true
		}
		if err := saveRunProgress(ctx, tx, r, now); err != nil {
			return err
		}
		if asked {
			return s.event(ctx, tx, "run.question", "run", r.ID.String(), "A run asks: "+*in.Ask, map[string]any{"run_id": r.ID, "job_id": r.JobID, "question": *in.Ask})
		}
		return nil
	})
	if err != nil {
		return ProgressReply{}, err
	}
	s.mu.Lock()
	s.lastProgress[r.ID] = now
	s.mu.Unlock()
	s.decorateRun(&r)
	if r.JobID != nil {
		key := jobKey(*r.JobID)
		if stepChanged {
			s.bus.publish(key, "step", map[string]any{"phase": r.Phase, "phase_index": r.PhaseIndex, "phase_count": r.PhaseCount, "at": now})
		}
		s.bus.publish(key, "progress", map[string]any{"phase": r.Phase, "unit": r.Unit, "done": r.Done, "total": r.Total, "pct": r.Pct, "eta_s": r.EtaS, "message": r.Message})
		if len(in.Segments) > 0 {
			posters := []map[string]any{}
			for _, sg := range r.Segments {
				posters = append(posters, map[string]any{"url": sg.PosterURL, "frames": sg.Frames})
			}
			s.bus.publish(key, "segments", map[string]any{"posters": posters})
		}
		if asked {
			s.bus.publish(key, "question", map[string]any{"text": *in.Ask})
			s.questionNotice(ctx, r)
		}
	}
	if sc, ok := platform.ScopeFrom(ctx); ok {
		s.bus.publish(queueKey(sc.WorkspaceID), "run", map[string]any{"run_id": r.ID, "job_id": r.JobID, "worker_id": w.ID,
			"phase": r.Phase, "unit": r.Unit, "done": r.Done, "total": r.Total, "eta_s": r.EtaS})
	}
	return ProgressReply{RunID: r.ID, Accepted: true}, nil
}

// AnswerRun is POST /runs/:id/answer (Queue, the question card,
// studio_answer_run).
func (s *Service) AnswerRun(ctx context.Context, id uuid.UUID, answer string) (Run, error) {
	if answer != "approved" && answer != "declined" {
		return Run{}, platform.BadRequest("invalid_answer", "answer is approved or declined.")
	}
	a := actorFrom(ctx)
	var r Run
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if r, err = lockRun(ctx, tx, id); err != nil {
			return err
		}
		if r.Question == nil {
			return platform.Conflict("no_question", "This run has no question.")
		}
		if r.Outcome != nil {
			return platform.Conflict("run_finished", "This run has finished.")
		}
		if err := answerRunRow(ctx, tx, id, answer, a.UserID, s.now()); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "run.answered", "run", id.String(), "The run's question was "+answer+".", map[string]any{"run_id": id, "answer": answer}); err != nil {
			return err
		}
		r, err = getRun(ctx, tx, id)
		return err
	})
	if err == nil {
		s.decorateRun(&r)
		if r.JobID != nil {
			s.bus.publish(jobKey(*r.JobID), "answer", map[string]any{"answer": answer, "by": a.UserID})
		}
	}
	return r, err
}

// ---- streams ----

func writeEvent(w gin.ResponseWriter, id int64, event string, data any) {
	b, _ := json.Marshal(data)
	if id > 0 {
		fmt.Fprintf(w, "id: %d\n", id)
	}
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
	w.Flush()
}

func (s *Service) heartbeat() time.Duration {
	if s.d.Config.SSEHeartbeat > 0 {
		return s.d.Config.SSEHeartbeat
	}
	return 15 * time.Second
}

func sseHeaders(c *gin.Context) {
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)
}

// hJobStream is GET /studio/jobs/:id/stream. It starts with a snapshot (the
// current run), so a reconnect (Last-Event-ID) resumes from fos_studio_runs.
func (s *Service) hJobStream(c *gin.Context) {
	id, _ := pid(c, "id")
	j, err := s.GetJob(ctxOf(c), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	ch := s.bus.subscribe(jobKey(id))
	defer s.bus.unsubscribe(jobKey(id), ch)
	var snap *Run
	_ = s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		r, ok, err := latestRunForJob(ctx, tx, id)
		if err == nil && ok {
			s.decorateRun(&r)
			snap = &r
		}
		return nil
	})
	sseHeaders(c)
	writeEvent(c.Writer, 0, "snapshot", map[string]any{"run": snap, "job": j})
	writeEvent(c.Writer, 0, "status", map[string]any{"status": j.Status, "hold": j.Hold, "waiting_reason": j.WaitingReason})
	s.pump(c, ch)
}

// hQueueStream is GET /studio/queue/stream.
func (s *Service) hQueueStream(c *gin.Context) {
	sc := platform.MustScope(c)
	key := queueKey(sc.WorkspaceID)
	ch := s.bus.subscribe(key)
	defer s.bus.unsubscribe(key, ch)
	sseHeaders(c)
	writeEvent(c.Writer, 0, "queue", map[string]any{"changed": []uuid.UUID{}})
	s.pump(c, ch)
}

func (s *Service) pump(c *gin.Context, ch chan busEvent) {
	t := time.NewTicker(s.heartbeat())
	defer t.Stop()
	for {
		select {
		case <-c.Request.Context().Done():
			return
		case ev := <-ch:
			writeEvent(c.Writer, ev.ID, ev.Event, ev.Data)
		case <-t.C:
			fmt.Fprint(c.Writer, ": ping\n\n")
			c.Writer.Flush()
		}
	}
}

// ---- handlers ----

func (s *Service) wProgress(c *gin.Context) {
	in, ok := body[ProgressInput](c)
	if !ok {
		return
	}
	v, err := s.Progress(ctxOf(c), workerOf(c), in)
	out(c, 200, v, err)
}

func (s *Service) wRun(c *gin.Context) {
	id, _ := pid(c, "id")
	var v RunAnswerView
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRun(ctx, tx, id)
		v = RunAnswerView{Question: r.Question, Answer: r.Answer, AnsweredAt: r.AnsweredAt, Outcome: r.Outcome}
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) wRunJoin(c *gin.Context) {
	in, ok := body[RunJoin](c)
	if !ok {
		return
	}
	w := workerOf(c)
	sc := platform.MustScope(c)
	var r Run
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if in.RunID != nil {
			if got, ok, err := maybe[Run](ctx, tx, runSelect+` WHERE id = $1`, *in.RunID); err != nil {
				return err
			} else if ok {
				r = got
				return nil
			}
		}
		if in.EditID != nil {
			if _, err := getEdit(ctx, tx, *in.EditID); err != nil {
				return err
			}
		}
		id, err := insertRun(ctx, tx, sc.WorkspaceID, nil, in.EditID, &w.ID, "terminal", in.Kind, in.Label, in.Format, s.now())
		if err != nil {
			return err
		}
		r, err = getRun(ctx, tx, id)
		return err
	})
	s.decorateRun(&r)
	out(c, 200, r, err)
}

func (s *Service) hRunAnswer(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[AnswerBody](c)
	if !ok {
		return
	}
	v, err := s.AnswerRun(ctxOf(c), id, in.Answer)
	out(c, 200, v, err)
}

func (s *Service) hRunDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRun(ctx, tx, id)
		if err != nil {
			return err
		}
		if r.Outcome == nil {
			return platform.Conflict("run_open", "A run that is still going can't be deleted.")
		}
		return deleteRunRow(ctx, tx, id)
	})
	out(c, http.StatusNoContent, nil, err)
}

// parseIntParam reads an integer path param (404 otherwise).
func parseIntParam(c *gin.Context, name string) (int, bool) {
	n, err := strconv.Atoi(c.Param(name))
	if err != nil || n < 1 {
		platform.Fail(c, platform.NotFound())
		return 0, false
	}
	return n, true
}
