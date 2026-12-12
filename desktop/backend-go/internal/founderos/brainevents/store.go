package brainevents

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The event log (migration 332, B-61): every emitted K6 event, kept 7 days
// and at most 50,000 rows per workspace, pruned hourly. Replay reads it. It
// holds targets as node ids and uris, never document content.
const (
	Retention   = 7 * 24 * time.Hour
	MaxRows     = 50000
	PruneEvery  = time.Hour
	maxBodySize = 1900 // under the table's 2,048-byte CHECK, with room for jsonb's own bytes
)

type logRow struct {
	ws uuid.UUID
	e  Event
}

// enqueueLog hands an event to the log writer (never blocks the caller; a
// full queue drops the row with a warning, the live event still went out).
func (s *Service) enqueueLog(ws uuid.UUID, e Event) {
	if s.d == nil || s.d.DB == nil {
		return
	}
	s.logOnce.Do(func() {
		s.logq = make(chan logRow, logBuffer)
		go s.writeLog()
	})
	s.logWG.Add(1)
	select {
	case s.logq <- logRow{ws: ws, e: e}:
	default:
		s.logWG.Done()
		s.log().Warn("fos brain events: the event log is behind; an event was not logged", "type", e.Type)
	}
}

func (s *Service) writeLog() {
	for r := range s.logq {
		if err := s.insert(r.ws, r.e); err != nil {
			s.log().Warn("fos brain events: log write", "type", r.e.Type, "err", err)
		}
		s.logWG.Done()
	}
}

// WaitLog blocks until every event handed to the log so far is written
// (tests, and Replay's read-your-writes in them).
func (s *Service) WaitLog() {
	if s != nil {
		s.logWG.Wait()
	}
}

func (s *Service) insert(ws uuid.UUID, e Event) error {
	body, err := e.MarshalJSON()
	if err != nil {
		return err
	}
	if len(body) > maxBodySize {
		s.log().Info("fos brain events: an event too large for the log was not logged", "type", e.Type, "bytes", len(body))
		return nil
	}
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	ctx := platform.JobScope(context.Background(), ws, JobLog)
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_brain_events (workspace_id, id, type, at, agent_id, run_id, body) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			ws, id, e.Type, e.At, e.AgentID, e.RunID, body)
		return err
	})
}

// Start runs the hourly prune until ctx ends.
func (s *Service) Start(ctx context.Context) {
	if s == nil || s.d == nil || s.d.DB == nil {
		return
	}
	go func() {
		t := time.NewTicker(PruneEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.PruneAll(ctx)
			}
		}
	}()
}

// PruneAll prunes every workspace's log.
func (s *Service) PruneAll(ctx context.Context) {
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.log().Warn("fos brain events: prune: list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if _, err := s.Prune(platform.JobScope(ctx, ws, JobPrune)); err != nil {
			s.log().Warn("fos brain events: prune", "workspace", ws, "err", err)
		}
	}
}

// Prune deletes ctx's workspace's events older than 7 days and every row past
// the newest 50,000. It returns how many it deleted.
func (s *Service) Prune(ctx context.Context) (int64, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return 0, platform.ErrNoScope
	}
	var n int64
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM fos_brain_events WHERE workspace_id = $1 AND at < $2`, sc.WorkspaceID, s.now().Add(-Retention))
		if err != nil {
			return err
		}
		n += tag.RowsAffected()
		tag, err = tx.Exec(ctx, `
			DELETE FROM fos_brain_events e
			USING (SELECT at, id FROM fos_brain_events WHERE workspace_id = $1 ORDER BY at DESC, id DESC OFFSET $2 LIMIT 1) cut
			WHERE e.workspace_id = $1 AND (e.at, e.id) <= (cut.at, cut.id)`, sc.WorkspaceID, MaxRows)
		if err != nil {
			return err
		}
		n += tag.RowsAffected()
		return nil
	})
	return n, err
}

// ---- Replay (GET /brain/replay) ----

// ReplayNode is a document for Replay: it appears at its age radius by
// modified_at.
type ReplayNode struct {
	ID           string     `json:"id"`
	Kind         string     `json:"kind"`
	DepartmentID *string    `json:"department_id"`
	ModifiedAt   *time.Time `json:"modified_at"`
}

// ReplayAgent is an agent for Replay: it appears at its hire date.
type ReplayAgent struct {
	ID           uuid.UUID  `json:"id"`
	DepartmentID *uuid.UUID `json:"department_id"`
	HiredAt      time.Time  `json:"hired_at"`
}

// Replay is GET /brain/replay's answer.
type Replay struct {
	From      time.Time         `json:"from"`
	To        time.Time         `json:"to"`
	Events    []json.RawMessage `json:"events"`
	Nodes     []ReplayNode      `json:"nodes"`
	Agents    []ReplayAgent     `json:"agents"`
	Truncated bool              `json:"truncated"`
}

// NodeSource lists the workspace's documents modified in [from, to] from the
// Brain's current read (never a new OE call when one is cached). brain
// registers it; without it Replay has no nodes.
type NodeSource func(ctx context.Context, from, to time.Time, limit int) ([]ReplayNode, bool, error)

// UseNodes registers the Brain's node source.
func (s *Service) UseNodes(fn NodeSource) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.nodes = fn
	s.mu.Unlock()
}

// ReplayCap bounds each list Replay returns; truncated says one was cut.
const ReplayCap = 20000

// Replay reads the last 7 days of ctx's workspace (or [from, to] within
// them): the logged events in order, the documents and the agents. It reads
// only stored history.
func (s *Service) Replay(ctx context.Context, from, to *time.Time) (Replay, error) {
	now := s.now().UTC()
	floor := now.Add(-Retention)
	out := Replay{From: floor, To: now, Events: []json.RawMessage{}, Nodes: []ReplayNode{}, Agents: []ReplayAgent{}}
	if from != nil {
		out.From = from.UTC()
	}
	if to != nil {
		out.To = to.UTC()
	}
	if out.From.Before(floor) {
		out.From = floor
	}
	if out.To.After(now) {
		out.To = now
	}
	if !out.To.After(out.From) {
		return Replay{}, platform.BadRequest("invalid", "from must be before to, within the last 7 days.").WithReason("replay_window")
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Replay{}, platform.ErrNoScope
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT body FROM fos_brain_events WHERE workspace_id = $1 AND at >= $2 AND at <= $3 ORDER BY at, id LIMIT $4`, sc.WorkspaceID, out.From, out.To, ReplayCap+1)
		if err != nil {
			return err
		}
		for rows.Next() {
			var b []byte
			if err := rows.Scan(&b); err != nil {
				rows.Close()
				return err
			}
			out.Events = append(out.Events, json.RawMessage(b))
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(out.Events) > ReplayCap {
			out.Events, out.Truncated = out.Events[:ReplayCap], true
		}
		ar, err := tx.Query(ctx, `SELECT id, department_id, created_at FROM fos_agents WHERE state <> 'archived' AND created_at <= $1 ORDER BY created_at, id LIMIT $2`, out.To, ReplayCap+1)
		if err != nil {
			return err
		}
		for ar.Next() {
			var a ReplayAgent
			if err := ar.Scan(&a.ID, &a.DepartmentID, &a.HiredAt); err != nil {
				ar.Close()
				return err
			}
			a.HiredAt = a.HiredAt.UTC()
			out.Agents = append(out.Agents, a)
		}
		ar.Close()
		if err := ar.Err(); err != nil {
			return err
		}
		if len(out.Agents) > ReplayCap {
			out.Agents, out.Truncated = out.Agents[:ReplayCap], true
		}
		return nil
	})
	if err != nil {
		return Replay{}, err
	}
	s.mu.Lock()
	src := s.nodes
	s.mu.Unlock()
	if src != nil {
		nodes, cut, err := src(ctx, out.From, out.To, ReplayCap)
		if err != nil {
			s.log().Info("fos brain events: replay nodes", "err", err)
		} else if nodes != nil {
			out.Nodes = nodes
			out.Truncated = out.Truncated || cut
		}
	}
	return out, nil
}
