package notify

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Approvals create notifications (W14 §4.5, W14-26).
//
// On request, everyone in the workspace at or above the approval's min_role
// gets one notice, up to MaxDeciders people, highest role first, never the
// person who asked. Each notice is recorded in fos_approval_notices
// (migration 275). On settle (approved, rejected, cancelled, withdrawn or
// expired) every notice of the approval is marked read and cleared, so the
// bell and the phone stop asking. A push already on a lock screen can't be
// recalled on iOS; tapping it opens the approval, which says who settled it.

// MaxDeciders caps the notices per approval.
const MaxDeciders = 25

// ApprovalTitle is the notice's title.
const ApprovalTitle = "Approval needed"

type decider struct {
	user string
	role platform.Role
	at   time.Time
}

// deciders lists the active members who may decide ap, highest role first
// (then earliest member), capped, without the human requester.
func (s *Service) deciders(ctx context.Context, ap platform.Approval) ([]string, error) {
	floor := platform.ParseRole(ap.MinRole)
	if floor == platform.RoleNone {
		floor = platform.RoleMember
	}
	requester := ""
	if ap.RequestedBy.Kind == platform.ActorUser && ap.RequestedBy.ID != nil {
		requester = *ap.RequestedBy.ID
	}
	var all []decider
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT user_id, coalesce(nullif(role, ''), role_name, ''), coalesce(joined_at, created_at, now())
			FROM workspace_members WHERE workspace_id = $1 AND status = 'active'`, ap.WorkspaceID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d decider
			var role string
			if err := rows.Scan(&d.user, &role, &d.at); err != nil {
				return err
			}
			d.role = platform.ParseRole(role)
			if d.user == "" || d.user == requester || !d.role.AtLeast(floor) {
				continue
			}
			all = append(all, d)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].role != all[j].role {
			return all[i].role > all[j].role
		}
		if !all[i].at.Equal(all[j].at) {
			return all[i].at.Before(all[j].at)
		}
		return all[i].user < all[j].user
	})
	if len(all) > MaxDeciders {
		all = all[:MaxDeciders]
	}
	out := make([]string, len(all))
	for i, d := range all {
		out[i] = d.user
	}
	return out, nil
}

// ApprovalBody is the notice's body: the summary and the cost line.
func ApprovalBody(ap platform.Approval) string {
	sum := strings.TrimSpace(ap.Summary)
	if sum != "" && !strings.HasSuffix(sum, ".") && !strings.HasSuffix(sum, "?") && !strings.HasSuffix(sum, "!") {
		sum += "."
	}
	line := CostLine(ap.EstimateCents) + "."
	if sum == "" {
		return line
	}
	return sum + " " + line
}

// ApprovalHref is where the notice opens.
func ApprovalHref(id uuid.UUID) string { return "/approvals/" + id.String() }

// approvalRequested is the Requested hook.
func (s *Service) approvalRequested(ctx context.Context, ap platform.Approval) {
	if ap.ID == uuid.Nil || ap.Status != platform.ApprovalPending {
		return
	}
	if ap.WorkspaceID == uuid.Nil {
		if sc, ok := platform.ScopeFrom(ctx); ok {
			ap.WorkspaceID = sc.WorkspaceID
		}
	}
	jctx := platform.JobScope(ctx, ap.WorkspaceID, "notify.approval")
	to, err := s.deciders(jctx, ap)
	if err != nil {
		s.d.Log.Warn("notify: approval deciders", "approval", ap.ID, "err", err)
		return
	}
	if len(to) == 0 {
		return
	}
	ids, err := s.Notify(ctx, ap.WorkspaceID, to, TypeApprovalRequested, ApprovalTitle, ApprovalBody(ap), ApprovalHref(ap.ID))
	if err != nil {
		s.d.Log.Warn("notify: approval notices", "approval", ap.ID, "err", err)
	}
	if len(ids) == 0 {
		return
	}
	err = s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		for i, id := range ids {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_approval_notices (workspace_id, approval_id, user_id, notification_id)
				VALUES ($1, $2, $3, $4) ON CONFLICT (approval_id, user_id) DO NOTHING`, ap.WorkspaceID, ap.ID, to[i], id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		s.d.Log.Warn("notify: record approval notices", "approval", ap.ID, "err", err)
	}
}

// approvalSettled is the Settled hook.
func (s *Service) approvalSettled(ctx context.Context, ap platform.Approval, how string) {
	switch how {
	case "approved", "rejected", "cancelled", "withdrawn", "expired":
	default:
		return
	}
	ws := ap.WorkspaceID
	if ws == uuid.Nil {
		if sc, ok := platform.ScopeFrom(ctx); ok {
			ws = sc.WorkspaceID
		}
	}
	jctx := platform.JobScope(ctx, ws, "notify.approval")
	var ids []uuid.UUID
	err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE fos_approval_notices SET cleared_at = $3, cleared_reason = $2
			WHERE approval_id = $1 AND cleared_at IS NULL RETURNING notification_id`, ap.ID, how, s.d.Now().UTC())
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
	})
	if err != nil {
		s.d.Log.Warn("notify: clear approval notices", "approval", ap.ID, "err", err)
		return
	}
	if err := s.MarkRead(ctx, ids); err != nil {
		s.d.Log.Warn("notify: mark approval notices read", "approval", ap.ID, "err", err)
	}
}
