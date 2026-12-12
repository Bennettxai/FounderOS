package studio

import (
	"context"
	"math"

	"github.com/jackc/pgx/v5"
)

// queueSummary is the Queue page's summary row (W09-19, as GladOS's queue
// strip): in queue counts running and queued jobs; waiting is the queued
// ones; pct is the combined progress of everything in the queue now (a
// queued job counts 0, a running job its own progress, else its phase).
func queueSummary(v QueueView) QueueSummary {
	running := len(v.Running) + len(v.Held)
	queued := len(v.Next) + len(v.Waiting)
	sm := QueueSummary{InQueue: running + queued, Running: running, Waiting: queued}
	if sm.InQueue == 0 {
		return sm
	}
	sum := 0.0
	var eta *float64
	known := true
	for _, r := range v.Running {
		sum += runFraction(r.Run)
		if r.Run == nil || r.Run.EtaS == nil {
			known = false
			continue
		}
		if eta == nil || *r.Run.EtaS > *eta {
			eta = ptr(*r.Run.EtaS)
		}
	}
	for _, j := range v.Held {
		_ = j // held on a question: no progress is made until it's answered
		known = false
	}
	sm.Pct = math.Round(sum/float64(sm.InQueue)*1000) / 10
	if known && queued == 0 && eta != nil {
		sm.EtaS = eta
	}
	return sm
}

func runFraction(r *Run) float64 {
	if r == nil {
		return 0
	}
	if r.Pct != nil {
		return math.Min(1, *r.Pct/100)
	}
	if r.PhaseCount > 0 {
		return math.Max(0, float64(r.PhaseIndex-1)) / float64(r.PhaseCount)
	}
	return 0
}

// reviewRows is "Waiting for your review" (W09-25): videos at review, not
// set aside, oldest stage change first, with their latest version. A member
// sees the videos that are theirs or handed to them.
func (s *Service) reviewRows(ctx context.Context, tx pgx.Tx, a actor) ([]ReviewRow, error) {
	rows, err := all[ReviewRow](ctx, tx, `SELECT e.id AS edit_id, e.name, v.poster_key, v.number AS version, v.created_at, (v.seen_at IS NULL) AS unseen
		FROM fos_studio_edits e
		JOIN LATERAL (SELECT number, poster_key, created_at, seen_at FROM fos_studio_versions WHERE edit_id = e.id ORDER BY number DESC LIMIT 1) v ON true
		WHERE e.kind = 'video' AND e.stage = 'review' AND NOT e.set_aside
		AND (NOT $1 OR e.owner_user_id = $2 OR e.handoff_user_id = $2)
		ORDER BY e.stage_changed_at, e.created_at LIMIT 100`, a.member(), a.UserID)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		rows[i].PosterURL = s.sign(rows[i].PosterKey)
		rows[i].PosterKey = nil
	}
	return rows, nil
}
