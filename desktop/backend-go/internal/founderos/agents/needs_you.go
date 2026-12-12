package agents

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Needs you (A §3.13, A-28): GET /agents/needs-you, the rows of the tray C
// frames on Work, newest first within each group:
//
//  1. approvals an agent asked for (M05's cards; can_decide says whether the
//     viewer's role decides them, else the row reads "Waiting for a manager")
//  2. Build plans waiting for Run plan (the viewer's own)
//  3. harness sessions that may be waiting for input (from T's detector,
//     through the harness runner; "may be waiting", risk 2)
//  4. deliverables waiting for review: one row with the count
//
// Deliverables' own approvals are the review row, not approval rows.

// NeedsYouItem is one row.
type NeedsYouItem struct {
	Kind      string     `json:"kind"` // approval | plan | harness_wait | review
	ID        string     `json:"id"`
	AgentID   *uuid.UUID `json:"agent_id"`
	Summary   string     `json:"summary"`
	SpaceID   *uuid.UUID `json:"space_id,omitempty"`
	WindowID  *uuid.UUID `json:"window_id,omitempty"`
	CreatedAt time.Time  `json:"created_at"`
	CanDecide bool       `json:"can_decide"`
	// Approval rows carry what the inline card needs.
	ActionClass    string   `json:"action_class,omitempty"`
	ReasonRequired bool     `json:"reason_required,omitempty"`
	MinRole        string   `json:"min_role,omitempty"`
	Statement      *string  `json:"statement,omitempty"`
	EstimateCents  *float64 `json:"estimate_cents,omitempty"`
	Count          int      `json:"count,omitempty"` // review: how many
}

// NeedsYou is the response.
type NeedsYou struct {
	Items []NeedsYouItem `json:"items"`
}

// harnessWait is a harness run whose session may be waiting for input.
type harnessWait struct {
	ws       uuid.UUID
	agent    uuid.UUID
	window   *uuid.UUID
	since    time.Time
	dispatch *uuid.UUID
}

var (
	waitsMu sync.Mutex
	waits   = map[*platform.Deps]map[uuid.UUID]harnessWait{} // deps -> run id -> wait
)

// noteHarnessWait records (or clears) a harness run's wait from its runner
// events. Called by watchRun for every harness event.
func (s *Service) noteHarnessWait(ctx context.Context, spec RunSpec, ev RunEvent) {
	sc, _ := platform.ScopeFrom(ctx)
	waitsMu.Lock()
	defer waitsMu.Unlock()
	m := waits[s.d]
	if m == nil {
		m = map[uuid.UUID]harnessWait{}
		waits[s.d] = m
	}
	if ev.Kind == RunEvWaiting {
		m[spec.RunID] = harnessWait{ws: sc.WorkspaceID, agent: spec.AgentID, window: spec.Target.WindowID, since: s.now(), dispatch: spec.DispatchID}
		return
	}
	delete(m, spec.RunID)
}

func (s *Service) harnessWaits(ws uuid.UUID) map[uuid.UUID]harnessWait {
	waitsMu.Lock()
	defer waitsMu.Unlock()
	out := map[uuid.UUID]harnessWait{}
	for id, w := range waits[s.d] {
		if w.ws == ws {
			out[id] = w
		}
	}
	return out
}

// NeedsYou builds the tray's rows for the scope's viewer.
func (s *Service) NeedsYou(ctx context.Context) (NeedsYou, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return NeedsYou{}, platform.ErrNoScope
	}
	out := NeedsYou{Items: []NeedsYouItem{}}

	// 1. Approvals agents asked for. Read here rather than through
	// Approvals.List, which hides approvals above the viewer's role: Needs
	// you shows those read-only ("Waiting for a manager").
	var approvals []NeedsYouItem
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id, kind, action_class, summary, statement, estimate_cents, requested_by_id, min_role, created_at, payload
			FROM fos_approvals
			WHERE status = 'pending' AND requested_by_kind = 'agent' AND kind <> $1 AND expires_at > $2
				AND (thread_id IS NULL OR EXISTS (SELECT 1 FROM fos_threads t WHERE t.id = fos_approvals.thread_id))
			ORDER BY created_at DESC LIMIT 200`, DeliverableKind, s.now())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id uuid.UUID
			var kind, class, minRole string
			var by *string
			var payload []byte
			it := NeedsYouItem{Kind: "approval"}
			if err := rows.Scan(&id, &kind, &class, &it.Summary, &it.Statement, &it.EstimateCents, &by, &minRole, &it.CreatedAt, &payload); err != nil {
				return err
			}
			it.ID, it.ActionClass = id.String(), class
			need := max(platform.ParseRole(minRole), platform.ClassFloor(platform.ActionClass(class)))
			it.MinRole = need.String()
			it.CanDecide = sc.Role.AtLeast(need)
			if k, ok := s.d.Approvals.Kind(kind); ok {
				it.ReasonRequired = k.ReasonRequired
			}
			if by != nil {
				if aid, err := uuid.Parse(*by); err == nil {
					it.AgentID = &aid
				}
			}
			it.WindowID = payloadUUID(payload, "window_id")
			it.SpaceID = payloadUUID(payload, "space_id")
			approvals = append(approvals, it)
		}
		return rows.Err()
	})
	if err != nil {
		return out, err
	}

	var plans, review []NeedsYouItem
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		// 2. Build plans waiting for Run plan (fos_conductor_plans, A-12).
		var has bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('fos_conductor_plans') IS NOT NULL`).Scan(&has); err != nil {
			return err
		}
		if has {
			rows, err := tx.Query(ctx, `SELECT p.id, p.step_count, p.created_at, t.agent_id, t.context_key
				FROM fos_conductor_plans p JOIN fos_threads t ON t.id = p.thread_id
				WHERE p.status = 'proposed' AND p.mode = 'build' AND p.created_by = $1 AND p.expires_at > $2
				ORDER BY p.created_at DESC LIMIT 50`, sc.UserID, s.now())
			if err != nil {
				return err
			}
			for rows.Next() {
				var id uuid.UUID
				var n int
				var at time.Time
				var agent *uuid.UUID
				var key *string
				if err := rows.Scan(&id, &n, &at, &agent, &key); err != nil {
					rows.Close()
					return err
				}
				it := NeedsYouItem{Kind: "plan", ID: id.String(), AgentID: agent, CreatedAt: at, CanDecide: true,
					Summary: fmt.Sprintf("A plan of %d %s is waiting for Run plan", n, plural(n, "step", "steps"))}
				if key != nil && strings.HasPrefix(*key, "space:") {
					if sp, err := uuid.Parse(strings.TrimPrefix(*key, "space:")); err == nil {
						it.SpaceID = &sp
					}
				}
				plans = append(plans, it)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
		}
		// 4. Deliverables waiting for review.
		var n int
		var newest *time.Time
		if err := tx.QueryRow(ctx, `SELECT count(*), max(created_at) FROM fos_deliverables WHERE status = 'pending'`).Scan(&n, &newest); err != nil {
			return err
		}
		if n > 0 {
			at := s.now()
			if newest != nil {
				at = *newest
			}
			review = append(review, NeedsYouItem{Kind: "review", ID: "review", Count: n, CreatedAt: at, CanDecide: sc.Role.AtLeast(platform.RoleMember),
				Summary: fmt.Sprintf("%d %s waiting for review", n, plural(n, "deliverable", "deliverables"))})
		}
		return nil
	})
	if err != nil {
		return out, err
	}

	// 3. Harness sessions that may be waiting.
	var harness []NeedsYouItem
	names := map[uuid.UUID]string{}
	for run, w := range s.harnessWaits(sc.WorkspaceID) {
		name, ok := names[w.agent]
		if !ok {
			_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				return tx.QueryRow(ctx, `SELECT name FROM fos_agents WHERE id = $1`, w.agent).Scan(&name)
			})
			names[w.agent] = name
		}
		if name == "" {
			continue // not visible in this scope
		}
		agent := w.agent
		harness = append(harness, NeedsYouItem{Kind: "harness_wait", ID: run.String(), AgentID: &agent, WindowID: w.window, CreatedAt: w.since,
			CanDecide: true, Summary: name + " may be waiting in its terminal"})
	}

	for _, g := range [][]NeedsYouItem{approvals, plans, harness, review} {
		sort.SliceStable(g, func(i, j int) bool { return g[i].CreatedAt.After(g[j].CreatedAt) })
		out.Items = append(out.Items, g...)
	}
	return out, nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func payloadUUID(raw []byte, key string) *uuid.UUID {
	if len(raw) == 0 {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil
	}
	if v, ok := m[key].(string); ok {
		if id, err := uuid.Parse(v); err == nil {
			return &id
		}
	}
	return nil
}
