package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Chat memory to OE (§6.4, R13). A thread's messages after
// last_committed_seq go to POST /api/sessions/commit in consecutive
// segments of at most 1,000 messages and 1 MB. Each segment's
// correlation_id is fos-thread:<thread_id>:<from_seq>-<to_seq>, so a retry
// reuses it and OE replays instead of storing twice.

// Segment limits (OE's commit contract, research/05 §1.3).
var (
	CommitMaxMessages = 1000
	CommitMaxBytes    = 1 << 20
)

// CorrelationID is a segment's retry-safe id.
func CorrelationID(thread uuid.UUID, from, to int64) string {
	return fmt.Sprintf("fos-thread:%s:%d-%d", thread, from, to)
}

// Commit is POST /threads/:id/commit ("Save to brain now").
func (s *Service) Commit(ctx context.Context, threadID uuid.UUID) (CommitResult, error) {
	t, err := s.GetThread(ctx, threadID)
	if err != nil {
		return CommitResult{}, err
	}
	if !t.MemoryEnabled {
		return CommitResult{}, platform.Conflict("memory_off", "Memory is off for this thread, so nothing goes to the brain.")
	}
	return s.commit(ctx, t, 1)
}

// commitBestEffort commits before an archive or delete; errors are logged.
func (s *Service) commitBestEffort(ctx context.Context, threadID uuid.UUID) {
	t, err := s.GetThread(ctx, threadID)
	if err != nil || !t.MemoryEnabled {
		return
	}
	if _, err := s.commit(ctx, t, 1); err != nil {
		var pe *platform.Error
		if !(errors.As(err, &pe) && pe.Code == "not_configured") {
			s.d.Log.Warn("agents: commit before archive", "thread", threadID, "err", err)
		}
	}
}

// commit sends every new message after last_committed_seq (at least min).
func (s *Service) commit(ctx context.Context, t Thread, min int) (CommitResult, error) {
	l := links.From(s.d)
	if l == nil {
		return CommitResult{}, platform.NotConfigured("OptimalEngine", "/connections#oe")
	}
	var msgs []Message
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		msgs, err = messagesAfter(ctx, tx, t.ID, t.LastCommittedSeq, 100000)
		return err
	}); err != nil {
		return CommitResult{}, err
	}
	var lines []Message
	for _, m := range msgs {
		if m.Status == MsgStreaming || (m.Role == RoleAssistant && m.Content == "") {
			continue
		}
		lines = append(lines, m)
	}
	if len(lines) < min {
		return CommitResult{Skipped: true, Segments: []string{}}, nil
	}
	api, oeWS, err := l.OE(ctx)
	if err != nil {
		return CommitResult{}, err
	}
	out := CommitResult{Segments: []string{}}
	for _, seg := range segments(lines) {
		from, to := seg[0].Seq, seg[len(seg)-1].Seq
		corr := CorrelationID(t.ID, from, to)
		body := oe.SessionCommit{SessionID: "fos-thread:" + t.ID.String(), Title: commitTitle(t), CorrelationID: corr, Messages: sessionLines(seg)}
		if _, err := api.CommitSession(ctx, oeWS, body); err != nil {
			var oeErr *oe.Error
			if errors.As(err, &oeErr) && oeErr.Code == "idempotency_key_conflict" {
				s.d.Log.Warn("agents: commit segment skipped (idempotency_key_conflict)", "thread", t.ID, "correlation_id", corr)
			} else {
				return out, platform.UpstreamFailed("OptimalEngine", err)
			}
		}
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return setCommitted(ctx, tx, t.ID, to) }); err != nil {
			return out, err
		}
		out.CorrelationID = corr
		out.Segments = append(out.Segments, corr)
		out.Committed += len(seg)
	}
	return out, nil
}

func commitTitle(t Thread) string {
	switch {
	case t.Title != "":
		return t.Title
	case t.Kind == KindTeam:
		return "Team thread"
	case t.Agent != nil:
		return "Chat with " + t.Agent.Name
	}
	return "Chat"
}

// sessionLines maps rows to OE roles: receipts go as system, tool rows as
// tool with the summary only.
func sessionLines(seg []Message) []oe.SessionMessage {
	out := make([]oe.SessionMessage, 0, len(seg))
	for _, m := range seg {
		role := m.Role
		content := m.Content
		switch m.Role {
		case RoleReceipt:
			role = RoleSystem
		case RoleTool:
			content = toolLine(m)
		}
		out = append(out, oe.SessionMessage{Role: role, Content: content, At: m.CreatedAt.UTC().Format(time.RFC3339)})
	}
	return out
}

// segments splits consecutive messages at 1,000 messages or 1 MB.
func segments(lines []Message) [][]Message {
	var out [][]Message
	var cur []Message
	size := 0
	for _, m := range lines {
		b, _ := json.Marshal(oe.SessionMessage{Role: m.Role, Content: m.Content, At: m.CreatedAt.Format(time.RFC3339)})
		n := len(b) + 1
		if len(cur) > 0 && (len(cur) >= CommitMaxMessages || size+n > CommitMaxBytes-4096) {
			out = append(out, cur)
			cur, size = nil, 0
		}
		cur = append(cur, m)
		size += n
	}
	if len(cur) > 0 {
		out = append(out, cur)
	}
	return out
}
