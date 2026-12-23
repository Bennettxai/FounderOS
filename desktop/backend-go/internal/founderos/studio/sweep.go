package studio

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SweepOnce is fos-studio-sweep (§6.11), every 60 s over every workspace:
// stale and orphan claims (after the restart grace), idle pause and
// keepalive, grade timeouts, upload expiry, stale member claims, stale
// Studio proposals, post-run follow-up, auto-wake and OE retries.
func (s *Service) SweepOnce(ctx context.Context) {
	s.eachWorkspace(ctx, "fos-studio-sweep", func(ctx context.Context) error {
		var errs []string
		try := func(name string, err error) {
			if err != nil {
				errs = append(errs, name+": "+err.Error())
			}
		}
		if s.now().Sub(s.bootAt) >= RestartGrace {
			try("stale", s.requeueStale(ctx))
		}
		s.IdleOnce(ctx)
		try("grade", s.gradeTimeouts(ctx))
		_, err := s.expireUploads(ctx)
		try("uploads", err)
		try("claims", s.publishesOnce(ctx))
		_, err = s.cancelStaleProposals(ctx)
		try("proposals", err)
		try("post_runs", s.postRunsOnce(ctx))
		s.WakeOnce(ctx)
		try("oe", s.retryOE(ctx))
		_, err = s.SyncIdeasOE(ctx)
		try("ideas_oe", err)
		if len(errs) > 0 {
			return fmt.Errorf("%s", strings.Join(errs, "; "))
		}
		return nil
	})
}

// requeueStale puts a running job back in the queue when its machine has
// been silent over 120 s (an asleep worker is quiet on purpose), or when the
// heartbeat's running_job_id doesn't name it after the 120 s grace (orphan).
func (s *Service) requeueStale(ctx context.Context) error {
	now := s.now()
	var moved []Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ws, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		byID := map[uuid.UUID]workerRow{}
		for _, w := range ws {
			byID[w.ID] = w
		}
		running, err := jobsWhere(ctx, tx, `j.status = 'running' AND j.hold IS NULL`)
		if err != nil {
			return err
		}
		for _, j := range running {
			if j.TakenByWorkerID == nil {
				continue
			}
			w, ok := byID[*j.TakenByWorkerID]
			if !ok || w.State == "asleep" {
				continue
			}
			stale := w.LastSeenAt == nil || now.Sub(*w.LastSeenAt) > StaleAfter
			orphan := !stale && j.ClaimedAt != nil && now.Sub(*j.ClaimedAt) > OrphanGrace && (w.RunningJobID == nil || *w.RunningJobID != j.ID)
			if !stale && !orphan {
				continue
			}
			why := fmt.Sprintf("requeued: %s went quiet", w.Name)
			if orphan {
				why = fmt.Sprintf("requeued: %s isn't running it", w.Name)
			}
			if r, ok, err := openRunForJob(ctx, tx, j.ID); err != nil {
				return err
			} else if ok {
				if err := finishRunRow(ctx, tx, r.ID, "cancelled", &why, now); err != nil {
					return err
				}
			}
			if err := requeueJobRow(ctx, tx, j.ID); err != nil {
				return err
			}
			if err := setWorkerJob(ctx, tx, w.ID, nil, now); err != nil {
				return err
			}
			if err := s.event(ctx, tx, "job.queued", "job", j.ID.String(), jobLabel(j)+" is back in the queue: "+why+".", map[string]any{"job_id": j.ID, "reason": why}); err != nil {
				return err
			}
			moved = append(moved, j)
		}
		return nil
	})
	for _, j := range moved {
		s.bus.publish(jobKey(j.ID), "status", map[string]any{"status": "queued", "waiting_reason": "Back in the queue"})
		s.queueChanged(ctx, j.ID)
	}
	return err
}

// cancelStaleProposals cancels pending Studio proposals older than 30 min
// (reason "stale", §7.3); the platform's 72 h stays the outer limit.
func (s *Service) cancelStaleProposals(ctx context.Context) (int, error) {
	var ids []uuid.UUID
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM fos_approvals WHERE status = 'pending' AND kind LIKE 'studio.%'
			AND kind NOT IN ('studio.post', 'studio.wake', 'studio.source_delete', 'studio.worker_delete') AND created_at <= $1`, s.now().Add(-ProposalFresh))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id uuid.UUID
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return rows.Err()
	}); err != nil {
		return 0, err
	}
	// A proposal in a direct thread is visible only to the thread's owner, so
	// it is withdrawn in each member's scope until one sees it.
	var members []string
	if len(ids) > 0 {
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			sc, _ := platform.ScopeFrom(ctx)
			rows, err := tx.Query(ctx, `SELECT user_id FROM workspace_members WHERE workspace_id = $1 UNION SELECT owner_id FROM workspaces WHERE id = $1`, sc.WorkspaceID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var u string
				if rows.Scan(&u) == nil {
					members = append(members, u)
				}
			}
			return rows.Err()
		})
	}
	n := 0
	for _, id := range ids {
		_, err := s.d.Approvals.Withdraw(ctx, id, "stale")
		for _, u := range members {
			if err == nil {
				break
			}
			sc, _ := platform.ScopeFrom(ctx)
			sc.UserID = u
			_, err = s.d.Approvals.Withdraw(platform.WithScope(ctx, sc), id, "stale")
		}
		if err == nil {
			n++
		}
	}
	return n, nil
}

// retryOE re-sends clips whose OE ingest is pending for 15 min or more.
func (s *Service) retryOE(ctx context.Context) error {
	var ids []uuid.UUID
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT d.clip_id FROM fos_studio_oe_docs d JOIN fos_studio_clips c ON c.id = d.clip_id
			WHERE d.state = 'pending' AND d.error IS NOT NULL AND c.updated_at <= $1 LIMIT 20`, s.now().Add(-15*time.Minute))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id uuid.UUID
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	for _, id := range ids {
		_, _ = s.IngestOE(ctx, id)
	}
	return nil
}

// exportFinal is fos-studio-export-final: the approved final goes to the
// export Drive folder through M10.
func (s *Service) exportFinal(ctx context.Context, edit uuid.UUID) error {
	var e Edit
	var v Version
	var folder string
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := s.SettingsNow(ctx, tx)
		if err != nil || st.ExportDriveFolderID == nil {
			return err
		}
		folder = *st.ExportDriveFolderID
		if e, err = getEdit(ctx, tx, edit); err != nil {
			return err
		}
		v, err = one[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, edit, deref(e.ApprovedVersion))
		return err
	}); err != nil || folder == "" {
		return err
	}
	rc, _, err := s.store().Get(ctx, v.VideoKey, nil)
	if err != nil {
		return storageErr(err)
	}
	defer rc.Close()
	ws, _ := ScopeWS(ctx)
	name := safeName(fmt.Sprintf("%s v%d.mp4", e.Name, v.Number))
	fileID, err := s.driveFor(ctx).Upload(ctx, ws, folder, name, rc)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err != nil {
			return s.event(ctx, tx, "edit.export_failed", "edit", edit.String(), "The export to Drive failed: "+platform.AsError(err).Message, map[string]any{"edit_id": edit})
		}
		return s.event(ctx, tx, "edit.exported", "edit", edit.String(), e.Name+" was exported to Drive.", map[string]any{"edit_id": edit, "drive_file_id": fileID})
	})
}
