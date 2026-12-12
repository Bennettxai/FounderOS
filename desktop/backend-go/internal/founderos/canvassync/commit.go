package canvassync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Commit validates and commits one K3 op batch on a space, as actor, and
// returns its ack. It is the only writer of window and group rows and of a
// space's name and settings (CR40).
//
//   - ctx must carry a workspace scope (platform.RequireWorkspace,
//     JobScope or AgentScope); the space must be in that workspace.
//   - db is FounderOS's pool (platform.Deps.DB). Commit opens its own
//     platform.WithWorkspaceTx, or joins the caller's when ctx is already
//     inside one.
//   - opID is the batch's client-generated UUID v7; a repeat returns the
//     original Ack with Duplicate set, and writes nothing.
//   - baseSeq is the seq the client last saw (K3); it is informational.
//   - ops is 1 to 100 K3 ops. One bad op rejects the whole batch.
//
// The error is a *Reject (invalid, forbidden, not_found, conflict with
// reason space_full) when the batch was refused, or another error when the
// database failed. Either way nothing was written.
//
// The Ack means durable only once the transaction has committed: when
// Commit opened the transaction that is on return; inside a caller's
// transaction it is when that transaction commits. Subscribers registered
// with OnCommitted run after the commit, never before.
func Commit(ctx context.Context, db platform.Beginner, space uuid.UUID, actor Actor, opID uuid.UUID, baseSeq int64, ops []Op) (Ack, error) {
	scope, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Ack{}, platform.ErrNoScope
	}
	mods := currentModules()
	prep, rej := prepare(DefaultKinds(), mods, space, actor, opID, baseSeq, ops)
	if rej != nil {
		rej.Message = trimMsg(rej.Message)
		return Ack{}, rej
	}
	var ack Ack
	err := platform.WithWorkspaceTx(ctx, db, func(ctx context.Context, tx pgx.Tx) error {
		// A savepoint, so a lost op_id race inside a caller's transaction
		// can be undone without aborting that transaction.
		sp, err := tx.Begin(ctx)
		if err != nil {
			return err
		}
		defer func() { _ = sp.Rollback(context.WithoutCancel(ctx)) }()
		var committed *Committed
		ack, committed, err = commitTx(ctx, sp, scope.WorkspaceID, space, actor, opID, prep, mods)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "fos_canvas_ops_op_id" {
			// A concurrent duplicate won (M-04): undo ours, return its ack.
			if rbErr := sp.Rollback(ctx); rbErr != nil {
				return rbErr
			}
			seq, found, e := findOp(ctx, tx, space, opID)
			if e != nil {
				return e
			}
			if !found {
				return err
			}
			ack = Ack{OpID: opID, Seq: seq, Duplicate: true}
			return nil
		}
		if err != nil {
			return err
		}
		if err := sp.Commit(ctx); err != nil {
			return err
		}
		if committed != nil {
			c := *committed
			platform.AfterCommit(ctx, func() { notify(context.WithoutCancel(ctx), c) })
		}
		return nil
	})
	if err != nil {
		var r *Reject
		if errors.As(err, &r) {
			return Ack{}, r
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && (pgErr.Code == "23514" || pgErr.Code == "22001" || pgErr.Code == "22P02") {
			// A database check refused a value the validator let through.
			return Ack{}, reject(CodeInvalid, -1, "a value is out of range")
		}
		return Ack{}, fmt.Errorf("canvassync: commit: %w", err)
	}
	return ack, nil
}

func findOp(ctx context.Context, tx pgx.Tx, space, opID uuid.UUID) (int64, bool, error) {
	var seq int64
	err := tx.QueryRow(ctx, `SELECT seq FROM fos_canvas_ops WHERE space_id = $1 AND op_id = $2`, space, opID).Scan(&seq)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	return seq, err == nil, err
}

func commitTx(ctx context.Context, tx pgx.Tx, ws, space uuid.UUID, actor Actor, opID uuid.UUID, prep []prepared, mods Modules) (Ack, *Committed, error) {
	sp, at, err := lockSpace(ctx, tx, space)
	if errors.Is(err, pgx.ErrNoRows) {
		return Ack{}, nil, reject(CodeNotFound, -1, "no such space")
	}
	if err != nil {
		return Ack{}, nil, fmt.Errorf("lock space: %w", err)
	}
	// After the lock, so a duplicate committed while we waited is seen.
	if seq, found, err := findOp(ctx, tx, space, opID); err != nil {
		return Ack{}, nil, err
	} else if found {
		return Ack{OpID: opID, Seq: seq, Duplicate: true}, nil, nil
	}
	rows, err := loadFor(ctx, tx, sp, prep)
	if err != nil {
		return Ack{}, nil, err
	}
	top := ""
	for _, p := range prep {
		if p.k == KWinCreate && p.create.Z == "" {
			if top, err = topZ(ctx, tx, space); err != nil {
				return Ack{}, nil, err
			}
			break
		}
	}
	entry, newWin, newGroup, err := plan(rows, actor, opID, prep, mods, top, sp.Seq+1, at)
	if err != nil {
		return Ack{}, nil, err
	}
	if err := writeRows(ctx, tx, ws, rows, newWin, newGroup); err != nil {
		return Ack{}, nil, err
	}
	opsJSON, err := json.Marshal(entry.Ops)
	if err != nil {
		return Ack{}, nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO fos_canvas_ops (workspace_id, space_id, seq, op_id, actor_kind, actor_id, ops, at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, ws, space, entry.Seq, opID, actor.Kind, actor.ID, opsJSON, at); err != nil {
		return Ack{}, nil, err
	}
	return Ack{OpID: opID, Seq: entry.Seq}, &Committed{
		WorkspaceID: ws, SpaceID: space, Seq: entry.Seq, OpID: opID, Actor: entry.Actor, Ops: entry.Ops, At: at,
	}, nil
}

// plan is everything between loading the rows and writing them, with no
// database: the guest scope check, the state-dependent module check, the
// default z, the normalised journal entry, and Apply. TestValidateOpMatrix
// runs it directly; Commit runs it on the rows it loaded. top is the
// space's highest live z ("" when none or not needed).
func plan(rows *Rows, actor Actor, opID uuid.UUID, prep []prepared, mods Modules, top string, seq int64, at time.Time) (Entry, map[uuid.UUID]bool, map[uuid.UUID]bool, error) {
	if r := authorize(rows, actor, prep); r != nil {
		return Entry{}, nil, nil, r
	}
	// A module window's new path goes through P's hook.
	for i, p := range prep {
		if p.k == KWinSet && len(p.patch.Props) > 0 {
			if w, ok := rows.Windows[p.id]; ok && w.Kind == "module" {
				if err := mods.ValidateWindow(w.Ref, p.patch.Props); err != nil {
					return Entry{}, nil, nil, reject(CodeInvalid, i, "%v", err)
				}
			}
		}
	}
	// Default z: above the space's current top, in batch order.
	newWin, newGroup := map[uuid.UUID]bool{}, map[uuid.UUID]bool{}
	for _, p := range prep {
		switch p.k {
		case KWinCreate:
			newWin[p.id] = true
			if p.create.Z == "" {
				top = keyAfter(top)
				p.create.Z = top
			} else if p.create.Z > top {
				top = p.create.Z
			}
		case KGroupCreate:
			newGroup[p.id] = true
		}
	}
	norm, err := encodeOps(prep)
	if err != nil {
		return Entry{}, nil, nil, err
	}
	entry := Entry{Seq: seq, OpID: opID, Actor: actor.Ref(), At: at, Ops: norm}
	if err := Apply(rows, entry); err != nil {
		var r *Reject
		if errors.As(err, &r) {
			return Entry{}, nil, nil, r
		}
		return Entry{}, nil, nil, err
	}
	return entry, newWin, newGroup, nil
}

// encodeOps turns prepared ops into the normalised K3 ops the journal
// stores and Apply reads.
func encodeOps(prep []prepared) ([]Op, error) {
	out := make([]Op, len(prep))
	for i, p := range prep {
		op := Op{K: p.k}
		var err error
		switch p.k {
		case KWinCreate:
			op.Window, err = json.Marshal(p.create)
		case KWinSet:
			op.ID = p.id.String()
			op.P, err = json.Marshal(p.patch)
		case KWinDelete, KWinRestore, KGroupDelete:
			op.ID = p.id.String()
		case KGroupCreate:
			op.Group, err = json.Marshal(p.gcreate)
		case KGroupSet:
			op.ID = p.id.String()
			op.P, err = json.Marshal(p.gpatch)
		case KSpaceSet:
			op.P, err = json.Marshal(p.spatch)
		}
		if err != nil {
			return nil, err
		}
		out[i] = op
	}
	return out, nil
}

func trimMsg(s string) string {
	if len(s) > 300 {
		return s[:300]
	}
	return s
}
