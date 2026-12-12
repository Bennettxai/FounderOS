package canvassync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// This file is the only code that writes fos_canvas_windows,
// fos_canvas_groups and a space's name, settings and seq (CR40, M-06).

const windowCols = `id, space_id, kind, shareable, ref_type, ref_id, x, y, w, h, z, state, group_id,
	title, locked, props, version, created_by_kind, created_by_id, origin, updated_by_kind, updated_by_id,
	created_at, updated_at, deleted_at`

const groupCols = `id, space_id, name, z, version, created_at, deleted_at`

func scanWindow(row pgx.Row) (*WindowRow, error) {
	var w WindowRow
	var refType, refID *string
	var props, origin []byte
	if err := row.Scan(&w.ID, &w.SpaceID, &w.Kind, &w.Shareable, &refType, &refID,
		&w.Rect.X, &w.Rect.Y, &w.Rect.W, &w.Rect.H, &w.Z, &w.State, &w.GroupID,
		&w.Title, &w.Locked, &props, &w.Version, &w.CreatedBy.Kind, &w.CreatedBy.ID, &origin,
		&w.UpdatedBy.Kind, &w.UpdatedBy.ID, &w.CreatedAt, &w.UpdatedAt, &w.DeletedAt); err != nil {
		return nil, err
	}
	if refType != nil && refID != nil {
		w.Ref = &Ref{Type: *refType, ID: *refID}
	}
	p, err := canonicalJSON(props)
	if err != nil {
		return nil, fmt.Errorf("window %s props: %w", w.ID, err)
	}
	w.Props = p
	if len(origin) > 0 {
		var o Origin
		if err := json.Unmarshal(origin, &o); err != nil {
			return nil, fmt.Errorf("window %s origin: %w", w.ID, err)
		}
		w.Origin = &o
	}
	return &w, nil
}

func scanGroup(row pgx.Row) (*GroupRow, error) {
	var g GroupRow
	if err := row.Scan(&g.ID, &g.SpaceID, &g.Name, &g.Z, &g.Version, &g.CreatedAt, &g.DeletedAt); err != nil {
		return nil, err
	}
	return &g, nil
}

// lockSpace locks the space row for the rest of the transaction (so
// commits on one space serialise) and returns it with the transaction's
// now(), which becomes the entry's at.
func lockSpace(ctx context.Context, tx pgx.Tx, space uuid.UUID) (SpaceRow, time.Time, error) {
	s := SpaceRow{ID: space}
	var settings []byte
	var now time.Time
	err := tx.QueryRow(ctx, `SELECT name, settings, seq, updated_at, now() FROM fos_canvas_spaces
		WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, space).
		Scan(&s.Name, &settings, &s.Seq, &s.UpdatedAt, &now)
	if err != nil {
		return s, now, err
	}
	if err := json.Unmarshal(settings, &s.Settings); err != nil {
		return s, now, fmt.Errorf("space settings: %w", err)
	}
	return s, now.UTC(), nil
}

// loadFor loads the rows a batch needs: every window and group it names
// (from any space of the workspace, so reused ids are caught), every
// window of a group it deletes, and the live count when it creates or
// restores.
func loadFor(ctx context.Context, tx pgx.Tx, space SpaceRow, ops []prepared) (*Rows, error) {
	rows := NewRows(space)
	var winIDs, groupIDs, delGroups []uuid.UUID
	needCount := false
	for _, p := range ops {
		switch p.k {
		case KWinCreate:
			winIDs = append(winIDs, p.id)
			if p.create.GroupID != nil {
				groupIDs = append(groupIDs, *p.create.GroupID)
			}
			needCount = true
		case KWinSet:
			winIDs = append(winIDs, p.id)
			if p.patch.GroupID != nil {
				groupIDs = append(groupIDs, *p.patch.GroupID)
			}
		case KWinDelete:
			winIDs = append(winIDs, p.id)
		case KWinRestore:
			winIDs = append(winIDs, p.id)
			needCount = true
		case KGroupCreate, KGroupSet:
			groupIDs = append(groupIDs, p.id)
		case KGroupDelete:
			groupIDs = append(groupIDs, p.id)
			delGroups = append(delGroups, p.id)
		}
	}
	addWindows := func(q string, args ...any) error {
		rs, err := tx.Query(ctx, q, args...)
		if err != nil {
			return err
		}
		defer rs.Close()
		for rs.Next() {
			w, err := scanWindow(rs)
			if err != nil {
				return err
			}
			if w.SpaceID == space.ID {
				rows.Windows[w.ID] = w
			} else {
				rows.TakenWindows[w.ID] = true
			}
		}
		return rs.Err()
	}
	if len(winIDs) > 0 {
		if err := addWindows(`SELECT `+windowCols+` FROM fos_canvas_windows WHERE id = ANY($1) ORDER BY id FOR UPDATE`, winIDs); err != nil {
			return nil, fmt.Errorf("load windows: %w", err)
		}
	}
	if len(delGroups) > 0 {
		if err := addWindows(`SELECT `+windowCols+` FROM fos_canvas_windows WHERE space_id = $1 AND group_id = ANY($2) ORDER BY id FOR UPDATE`, space.ID, delGroups); err != nil {
			return nil, fmt.Errorf("load group windows: %w", err)
		}
	}
	// A restored window's group may have been deleted meanwhile.
	for _, w := range rows.Windows {
		if w.GroupID != nil {
			groupIDs = append(groupIDs, *w.GroupID)
		}
	}
	if len(groupIDs) > 0 {
		rs, err := tx.Query(ctx, `SELECT `+groupCols+` FROM fos_canvas_groups WHERE id = ANY($1) ORDER BY id FOR UPDATE`, groupIDs)
		if err != nil {
			return nil, fmt.Errorf("load groups: %w", err)
		}
		for rs.Next() {
			g, err := scanGroup(rs)
			if err != nil {
				rs.Close()
				return nil, err
			}
			if g.SpaceID == space.ID {
				rows.Groups[g.ID] = g
			} else {
				rows.TakenGroups[g.ID] = true
			}
		}
		rs.Close()
		if err := rs.Err(); err != nil {
			return nil, err
		}
	}
	if needCount {
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_canvas_windows WHERE space_id = $1 AND deleted_at IS NULL`, space.ID).Scan(&rows.Live); err != nil {
			return nil, fmt.Errorf("count windows: %w", err)
		}
	}
	return rows, nil
}

// topZ is the highest z of the space's live windows ("" when none).
func topZ(ctx context.Context, tx pgx.Tx, space uuid.UUID) (string, error) {
	var z *string
	if err := tx.QueryRow(ctx, `SELECT max(z) FROM fos_canvas_windows WHERE space_id = $1 AND deleted_at IS NULL`, space).Scan(&z); err != nil {
		return "", err
	}
	if z == nil {
		return "", nil
	}
	return *z, nil
}

func nullRef(r *Ref) (any, any) {
	if r == nil {
		return nil, nil
	}
	return r.Type, r.ID
}

// writeRows writes every row Apply touched, and the space row with its new
// seq. created lists the windows and groups that are new.
func writeRows(ctx context.Context, tx pgx.Tx, ws uuid.UUID, rows *Rows, newWin, newGroup map[uuid.UUID]bool) error {
	// Groups first: a new window may join a new group.
	for id := range rows.touchedG {
		g := rows.Groups[id]
		var err error
		if newGroup[id] {
			_, err = tx.Exec(ctx, `INSERT INTO fos_canvas_groups (id, workspace_id, space_id, name, z, version, created_at, deleted_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, g.ID, ws, g.SpaceID, g.Name, g.Z, g.Version, g.CreatedAt, g.DeletedAt)
		} else {
			_, err = tx.Exec(ctx, `UPDATE fos_canvas_groups SET name = $2, z = $3, version = $4, deleted_at = $5 WHERE id = $1`,
				g.ID, g.Name, g.Z, g.Version, g.DeletedAt)
		}
		if err != nil {
			return fmt.Errorf("write group: %w", err)
		}
	}
	for id := range rows.touchedW {
		w := rows.Windows[id]
		var err error
		if newWin[id] {
			rt, ri := nullRef(w.Ref)
			var origin any
			if w.Origin != nil {
				if origin, err = json.Marshal(w.Origin); err != nil {
					return err
				}
			}
			_, err = tx.Exec(ctx, `INSERT INTO fos_canvas_windows (id, workspace_id, space_id, kind, shareable, ref_type, ref_id,
					x, y, w, h, z, state, group_id, title, locked, props, version, created_by_kind, created_by_id, origin,
					updated_by_kind, updated_by_id, created_at, updated_at, deleted_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)`,
				w.ID, ws, w.SpaceID, w.Kind, w.Shareable, rt, ri, w.Rect.X, w.Rect.Y, w.Rect.W, w.Rect.H, w.Z, w.State, w.GroupID,
				w.Title, w.Locked, []byte(w.Props), w.Version, w.CreatedBy.Kind, w.CreatedBy.ID, origin,
				w.UpdatedBy.Kind, w.UpdatedBy.ID, w.CreatedAt, w.UpdatedAt, w.DeletedAt)
		} else {
			_, err = tx.Exec(ctx, `UPDATE fos_canvas_windows SET x = $2, y = $3, w = $4, h = $5, z = $6, state = $7, group_id = $8,
					title = $9, locked = $10, props = $11, version = $12, updated_by_kind = $13, updated_by_id = $14,
					updated_at = $15, deleted_at = $16
				WHERE id = $1`,
				w.ID, w.Rect.X, w.Rect.Y, w.Rect.W, w.Rect.H, w.Z, w.State, w.GroupID, w.Title, w.Locked, []byte(w.Props),
				w.Version, w.UpdatedBy.Kind, w.UpdatedBy.ID, w.UpdatedAt, w.DeletedAt)
		}
		if err != nil {
			return fmt.Errorf("write window: %w", err)
		}
	}
	settings, err := json.Marshal(rows.Space.Settings)
	if err != nil {
		return err
	}
	var seq int64
	if err := tx.QueryRow(ctx, `UPDATE fos_canvas_spaces SET seq = seq + 1, name = $2, settings = $3 WHERE id = $1 RETURNING seq`,
		rows.Space.ID, rows.Space.Name, settings).Scan(&seq); err != nil {
		return fmt.Errorf("next seq: %w", err)
	}
	if seq != rows.Space.Seq {
		return fmt.Errorf("canvassync: seq %d, expected %d", seq, rows.Space.Seq)
	}
	return nil
}

// LoadSpace reads a space's full state (every window and group, deleted
// ones included) in one snapshot. It is what replay starts from, and M's
// resume snapshot in P4. ctx needs a workspace scope; a space outside it is
// a not_found *Reject.
func LoadSpace(ctx context.Context, db platform.Beginner, space uuid.UUID) (*Rows, error) {
	var rows *Rows
	err := platform.WithWorkspaceTx(ctx, db, func(ctx context.Context, tx pgx.Tx) error {
		// FOR SHARE holds off commits on this space (they lock its row FOR
		// UPDATE first) until this read ends, so the rows match the seq.
		s := SpaceRow{ID: space}
		var settings []byte
		err := tx.QueryRow(ctx, `SELECT name, settings, seq, updated_at FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL FOR SHARE`, space).
			Scan(&s.Name, &settings, &s.Seq, &s.UpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return reject(CodeNotFound, -1, "no such space")
		}
		if err != nil {
			return err
		}
		if err := json.Unmarshal(settings, &s.Settings); err != nil {
			return err
		}
		rows = NewRows(s)
		rs, err := tx.Query(ctx, `SELECT `+windowCols+` FROM fos_canvas_windows WHERE space_id = $1`, space)
		if err != nil {
			return err
		}
		for rs.Next() {
			w, err := scanWindow(rs)
			if err != nil {
				rs.Close()
				return err
			}
			rows.Windows[w.ID] = w
			if w.DeletedAt == nil {
				rows.Live++
			}
		}
		rs.Close()
		if err := rs.Err(); err != nil {
			return err
		}
		gs, err := tx.Query(ctx, `SELECT `+groupCols+` FROM fos_canvas_groups WHERE space_id = $1`, space)
		if err != nil {
			return err
		}
		defer gs.Close()
		for gs.Next() {
			g, err := scanGroup(gs)
			if err != nil {
				return err
			}
			rows.Groups[g.ID] = g
		}
		return gs.Err()
	})
	return rows, err
}

// Journal returns up to limit journal entries of a space after seq, in
// order (K3 GET .../ops?after=). gone is true when after is older than the
// journal keeps (the client needs a snapshot).
func Journal(ctx context.Context, db platform.Beginner, space uuid.UUID, after int64, limit int) (entries []Entry, gone bool, err error) {
	if limit <= 0 || limit > 1000 {
		limit = 1000
	}
	err = platform.WithWorkspaceTx(ctx, db, func(ctx context.Context, tx pgx.Tx) error {
		var seq int64
		var minSeq *int64
		e := tx.QueryRow(ctx, `SELECT s.seq, (SELECT min(o.seq) FROM fos_canvas_ops o WHERE o.space_id = s.id)
			FROM fos_canvas_spaces s WHERE s.id = $1 AND s.deleted_at IS NULL`, space).Scan(&seq, &minSeq)
		if errors.Is(e, pgx.ErrNoRows) {
			return reject(CodeNotFound, -1, "no such space")
		}
		if e != nil {
			return e
		}
		if after < seq && (minSeq == nil || after+1 < *minSeq) {
			gone = true
			return nil
		}
		rs, e := tx.Query(ctx, `SELECT seq, op_id, actor_kind, actor_id, at, ops FROM fos_canvas_ops
			WHERE space_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, space, after, limit)
		if e != nil {
			return e
		}
		defer rs.Close()
		for rs.Next() {
			var en Entry
			var ops []byte
			if e := rs.Scan(&en.Seq, &en.OpID, &en.Actor.Kind, &en.Actor.ID, &en.At, &ops); e != nil {
				return e
			}
			en.At = en.At.UTC()
			if e := json.Unmarshal(ops, &en.Ops); e != nil {
				return fmt.Errorf("journal seq %d: %w", en.Seq, e)
			}
			entries = append(entries, en)
		}
		return rs.Err()
	})
	return entries, gone, err
}
