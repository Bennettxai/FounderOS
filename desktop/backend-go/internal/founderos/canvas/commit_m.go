package canvas

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The one commit path (CR40): every window, group and space.set change C
// makes goes through M's canvassync.Commit. This file adapts it to C's
// Committer and maps its *Reject to C's CommitError (K3's reject shape).

// mCommitter is canvassync.Commit on d's pool.
func mCommitter(d *platform.Deps) Committer {
	return func(ctx context.Context, space uuid.UUID, actor Actor, b Batch) (int64, error) {
		ops, err := canvassync.ParseOps(b.Ops)
		if err != nil {
			return 0, asCommitError(err)
		}
		a := canvassync.Actor{Kind: actor.Kind, ID: actor.ID}
		ack, err := canvassync.Commit(ctx, d.DB, space, a, b.OpID, b.BaseSeq, ops)
		if err != nil {
			return 0, asCommitError(err)
		}
		return ack.Seq, nil
	}
}

func asCommitError(err error) error {
	var r *canvassync.Reject
	if errors.As(err, &r) {
		return &CommitError{Code: r.Code, Reason: r.Reason, Message: r.Message}
	}
	return err
}

// mJournal reads K3's journal after a seq through canvassync.Journal.
func mJournal(ctx context.Context, d *platform.Deps, space uuid.UUID, after int64, limit int) ([]JournalEntry, bool, error) {
	entries, gone, err := canvassync.Journal(ctx, d.DB, space, after, limit)
	if err != nil {
		return nil, false, asCommitError(err)
	}
	out := make([]JournalEntry, 0, len(entries))
	for _, e := range entries {
		ops, err := json.Marshal(e.Ops)
		if err != nil {
			return nil, false, err
		}
		out = append(out, JournalEntry{Seq: e.Seq, OpID: e.OpID, Actor: Actor{Kind: e.Actor.Kind, ID: e.Actor.ID}, Ops: ops, At: e.At})
	}
	return out, gone, nil
}

// publishOnCommit sends the canvas event for every committed batch, whoever
// committed it (C's REST, A's dispatch, M's room), once it is durable.
func publishOnCommit(d *platform.Deps) func() {
	return canvassync.OnCommitted(func(ctx context.Context, c canvassync.Committed) {
		if d.Events == nil {
			return
		}
		data, _ := json.Marshal(map[string]any{"space_id": c.SpaceID, "seq": c.Seq})
		id := c.SpaceID.String()
		d.Events.Publish(context.WithoutCancel(ctx), platform.Event{
			Topic: "canvas", Type: "canvas.ops", SubjectID: &id, At: c.At, Data: data, WorkspaceID: c.WorkspaceID,
		})
	})
}
