package studio

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/threads"
)

// jobNotice is a job that finished, failed or asked, for its thread.
type jobNotice struct {
	job    Job
	status string
	reason string
}

// post appends a system message with one card part into the job's thread
// (fos-studio-thread-notice, R4). The part is a tool part named after the
// card's source tool, so one renderer draws both.
func (s *Service) post(ctx context.Context, thread uuid.UUID, owner, text, tool string, card map[string]any) {
	sc, _ := platform.ScopeFrom(ctx)
	jctx := platform.JobScope(context.WithoutCancel(ctx), sc.WorkspaceID, "fos-studio-thread-notice")
	_, err := threads.From(s.d).AppendSystemMessage(jctx, thread, threads.SystemMessage{Role: "system", Content: text, ForUserID: owner,
		Parts: []map[string]any{{"type": "tool", "tool": tool, "status": "ok", "summary": text, "card": card}}})
	if err != nil {
		s.d.Log.Warn("studio: thread notice", "thread", thread, "err", err)
	}
}

func noticeOwner(j Job) string { return firstNonEmpty(deref(j.RequestedByID), j.Payload.OwnerUserID) }

// threadNotice posts a failure (with a run card) into the job's thread.
func (s *Service) threadNotice(ctx context.Context, n jobNotice) {
	if n.job.ThreadID == nil {
		return
	}
	var run *Run
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if r, ok, err := latestRunForJob(ctx, tx, n.job.ID); err == nil && ok {
			s.decorateRun(&r)
			run = &r
		}
		return nil
	})
	text := fmt.Sprintf("%s %s", jobLabel(n.job), map[string]string{"failed": "failed: " + n.reason, "cancelled": "was cancelled."}[n.status])
	ref := Ref{Kind: "request", ID: n.job.ID.String()}
	if run != nil {
		ref = Ref{Kind: "run", ID: run.ID.String()}
	}
	s.post(ctx, *n.job.ThreadID, noticeOwner(n.job), text, "studio_list_runs", card("run", "ref", ref, "snapshot", run, "job", n.job))
}

// versionNotice posts "{video} v{n} is ready to review" with an edit card.
func (s *Service) versionNotice(ctx context.Context, j Job, e Edit, n int) {
	if j.ThreadID == nil {
		return
	}
	var c map[string]any
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getEdit(ctx, tx, e.ID)
		if err == nil {
			c = s.editCard(ctx, tx, cur)
		}
		return nil
	})
	s.post(ctx, *j.ThreadID, noticeOwner(j), fmt.Sprintf("%s v%d is ready to review", e.Name, n), "studio_get_edit", c)
}

// questionNotice posts a run's question card into the thread that started it.
func (s *Service) questionNotice(ctx context.Context, r Run) {
	if r.JobID == nil {
		return
	}
	var j Job
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		j, err = getJob(ctx, tx, *r.JobID)
		return err
	}); err != nil || j.ThreadID == nil {
		return
	}
	s.post(ctx, *j.ThreadID, noticeOwner(j), fmt.Sprintf("%s asks: %s", jobLabel(j), deref(r.Question)), "studio_answer_run",
		card("question", "ref", Ref{Kind: "run", ID: r.ID.String()}, "question", r.Question))
}
