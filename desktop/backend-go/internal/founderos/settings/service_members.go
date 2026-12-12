package settings

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// effectiveRole is the role RequireWorkspace would give m: the workspace
// owner_id is always owner, otherwise the higher of role and role_name.
func effectiveRole(m memberRow) platform.Role {
	if m.IsOwnerID {
		return platform.RoleOwner
	}
	var r, rn platform.Role
	if m.Role != nil {
		r = platform.ParseRole(*m.Role)
	}
	if m.RoleName != nil {
		rn = platform.ParseRole(*m.RoleName)
	}
	return max(r, rn)
}

func roleLabel(r platform.Role, m memberRow) string {
	if r == platform.RoleNone {
		if m.Role != nil && *m.Role != "" {
			return *m.Role
		}
		return "member"
	}
	return r.String()
}

func owners(ms []memberRow) []memberRow {
	var out []memberRow
	for _, m := range ms {
		if effectiveRole(m) == platform.RoleOwner && (m.Status == nil || *m.Status == "active") {
			out = append(out, m)
		}
	}
	return out
}

// ListMembers is GET /settings/members. Emails show to managers and up, last
// active to admins and up.
func (s *Service) ListMembers(ctx context.Context) ([]Member, error) {
	sc := scope(ctx)
	var out []Member
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ms, err := listMembers(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		var last map[string]time.Time
		if sc.Role.AtLeast(platform.RoleAdmin) {
			la, err := memberLastActive(ctx, tx)
			if err != nil {
				return err
			}
			last = la
		}
		for _, m := range ms {
			status := "active"
			if m.Status != nil && *m.Status != "" {
				status = *m.Status
			}
			name := m.Name
			if name == "" {
				name = maskEmail(m.Email)
			}
			row := Member{UserID: m.UserID, Name: name, Role: roleLabel(effectiveRole(m), m), Status: status, JoinedAt: m.JoinedAt}
			if sc.Role.AtLeast(platform.RoleManager) {
				e := m.Email
				row.Email = &e
			}
			if at, ok := last[m.UserID]; ok {
				a := at
				row.LastActiveAt = &a
			}
			out = append(out, row)
		}
		return nil
	})
	return out, err
}

// ChangeRole is PATCH /settings/members/:userId with the §5.1 rules: nobody
// grants above their own role, owner moves only by transfer, admins can't
// change owners, and the last owner can't be demoted.
func (s *Service) ChangeRole(ctx context.Context, userID, role string) (Member, error) {
	sc := scope(ctx)
	var out Member
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ms, err := listMembers(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		target, ok := findMember(ms, userID)
		if !ok {
			return platform.NotFound()
		}
		next, valid := platform.ParseMemberRole(role)
		if !valid {
			return platform.BadRequest("invalid_role", "Role must be admin, manager or member.")
		}
		cur := effectiveRole(target)
		if next == platform.RoleOwner {
			return platform.Conflict("owner_by_transfer", "Ownership moves only by transfer. Use Transfer ownership in the Danger zone.")
		}
		if next > sc.Role {
			return platform.Forbidden("role_above_own", fmt.Sprintf("You can't give a role above your own (%s).", sc.Role))
		}
		if cur == platform.RoleOwner && sc.Role != platform.RoleOwner {
			return platform.Forbidden("owner_protected", "Only an owner can change an owner's role.")
		}
		if cur > sc.Role {
			return platform.Forbidden("role_above_own", "You can't change the role of someone above you.")
		}
		if cur == platform.RoleOwner && len(owners(ms)) <= 1 {
			return platform.Conflict("last_owner", "A workspace needs an owner. Transfer ownership first.")
		}
		if cur == next {
			out = memberView(target, sc.Role)
			return nil
		}
		if _, err := setMemberRole(ctx, tx, userID, next.String()); err != nil {
			return err
		}
		if target.IsOwnerID {
			if err := moveOwnerID(ctx, tx, ms, userID); err != nil {
				return err
			}
		}
		m, err := getMember(ctx, tx, sc.WorkspaceID, userID)
		if err != nil {
			return err
		}
		out = memberView(m, sc.Role)
		// W01-SEC-16a: a role change is a security event.
		if err := platform.RecordSecurityEvent(ctx, s.d.DB, security.Event{Action: security.ActRoleChanged, TargetKind: "member", TargetID: userID,
			Detail: map[string]any{"from": cur.String(), "to": next.String()}}); err != nil {
			return err
		}
		return s.activity(ctx, tx, "role_changed", "member", userID,
			fmt.Sprintf("%s is now %s", displayName(target), next), map[string]string{"from": cur.String(), "to": next.String()})
	})
	return out, err
}

// moveOwnerID hands workspaces.owner_id to the longest-standing other owner
// when its holder stops being an owner (RequireWorkspace treats owner_id as
// owner whatever the member row says).
func moveOwnerID(ctx context.Context, tx pgx.Tx, ms []memberRow, leaving string) error {
	var cands []memberRow
	for _, m := range owners(ms) {
		if m.UserID != leaving {
			cands = append(cands, m)
		}
	}
	if len(cands) == 0 {
		return platform.Conflict("last_owner", "A workspace needs an owner. Transfer ownership first.")
	}
	sort.SliceStable(cands, func(i, j int) bool {
		a, b := cands[i].JoinedAt, cands[j].JoinedAt
		return a != nil && (b == nil || a.Before(*b))
	})
	return setWorkspaceOwner(ctx, tx, cands[0].UserID)
}

// RemoveMember is DELETE /settings/members/:userId (destroy: 412, then
// confirm). The member's work stays.
func (s *Service) RemoveMember(ctx context.Context, userID string, confirm bool) error {
	sc := scope(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ms, err := listMembers(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		target, ok := findMember(ms, userID)
		if !ok {
			return platform.NotFound()
		}
		cur := effectiveRole(target)
		if cur == platform.RoleOwner && sc.Role != platform.RoleOwner {
			return platform.Forbidden("owner_protected", "Only an owner can remove an owner.")
		}
		if cur > sc.Role {
			return platform.Forbidden("role_above_own", "You can't remove someone above you.")
		}
		if cur == platform.RoleOwner && len(owners(ms)) <= 1 {
			return platform.Conflict("last_owner", "A workspace needs an owner. Transfer ownership first.")
		}
		if !confirm {
			return platform.ConfirmRequired(fmt.Sprintf("Remove %s? They lose access to this workspace now. What they made stays.", displayName(target)))
		}
		if target.IsOwnerID {
			if err := moveOwnerID(ctx, tx, ms, userID); err != nil {
				return err
			}
		}
		if _, err := removeMember(ctx, tx, userID); err != nil {
			return err
		}
		return s.activity(ctx, tx, "member_removed", "member", userID, displayName(target)+" was removed", nil)
	})
}

// MemberActivity is GET /settings/members/:userId/activity: the member's own
// activity rows, newest first, last 100 by default.
func (s *Service) MemberActivity(ctx context.Context, userID string, p platform.Page) ([]ActivityRow, *string, error) {
	sc := scope(ctx)
	var cur activityCursor
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &cur); err != nil {
			return nil, nil, err
		}
	}
	limit := p.Limit
	if limit == platform.DefaultLimit {
		limit = 100
	}
	var out []ActivityRow
	var next *string
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getMember(ctx, tx, sc.WorkspaceID, userID); err != nil {
			if isNoRows(err) {
				return platform.NotFound()
			}
			return err
		}
		rows, err := activityByActor(ctx, tx, sc.WorkspaceID, userID, cur.ID, limit+1)
		if err != nil {
			return err
		}
		if len(rows) > limit {
			c := platform.EncodeCursor(activityCursor{ID: rows[limit-1].ID})
			next = &c
			rows = rows[:limit]
		}
		out = rows
		return nil
	})
	return out, next, err
}

func findMember(ms []memberRow, user string) (memberRow, bool) {
	for _, m := range ms {
		if m.UserID == user {
			return m, true
		}
	}
	return memberRow{}, false
}

func memberView(m memberRow, viewer platform.Role) Member {
	status := "active"
	if m.Status != nil && *m.Status != "" {
		status = *m.Status
	}
	out := Member{UserID: m.UserID, Name: displayName(m), Role: roleLabel(effectiveRole(m), m), Status: status, JoinedAt: m.JoinedAt}
	if viewer.AtLeast(platform.RoleManager) {
		e := m.Email
		out.Email = &e
	}
	return out
}

func displayName(m memberRow) string {
	if m.Name != "" {
		return m.Name
	}
	return maskEmail(m.Email)
}
