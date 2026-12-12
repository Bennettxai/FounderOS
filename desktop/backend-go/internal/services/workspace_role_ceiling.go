package services

// FounderOS 2.1 W01-SEC-04b (research 06 F-14): upstream let an admin set any
// role that exists on any member but the owner, including owner and admin,
// so an admin could make themselves (or a friend) owner. Every upstream path
// that hands out a role asks CheckRoleGrant first.

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrRoleCeiling means the caller tried to grant, or change, a role at or
// above their own.
var ErrRoleCeiling = errors.New("you can only give roles below your own")

// builtinRoleLevels are upstream's default hierarchy levels (migration 150's
// seed_default_workspace_roles): lower is more senior. A workspace without
// seeded workspace_roles rows falls back to them.
var builtinRoleLevels = map[string]int{"owner": 1, "admin": 2, "manager": 3, "member": 4, "viewer": 5, "guest": 6}

// adminLevel is the most senior level a member row can confer: owner comes
// only from workspaces.owner_id, so a row naming owner counts as admin.
const adminLevel = 2

// roleLevel is a role's hierarchy level in a workspace (custom roles carry
// their own level). ok is false for a role the workspace doesn't have.
func (s *WorkspaceService) roleLevel(ctx context.Context, workspaceID uuid.UUID, role string) (int, bool, error) {
	role = strings.ToLower(strings.TrimSpace(role))
	var level int
	err := s.pool.QueryRow(ctx, `SELECT hierarchy_level FROM workspace_roles WHERE workspace_id = $1 AND name = $2`, workspaceID, role).Scan(&level)
	if errors.Is(err, pgx.ErrNoRows) {
		l, ok := builtinRoleLevels[role]
		return l, ok, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("role level: %w", err)
	}
	return level, true, nil
}

// callerLevel is how senior userID is in the workspace: 0 for the owner
// (workspaces.owner_id), above every role; otherwise their member row's
// level, never more senior than admin. A non-member has no level.
func (s *WorkspaceService) callerLevel(ctx context.Context, workspaceID uuid.UUID, userID string) (int, bool, error) {
	var ownerID string
	if err := s.pool.QueryRow(ctx, `SELECT owner_id FROM workspaces WHERE id = $1`, workspaceID).Scan(&ownerID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, false, nil
		}
		return 0, false, fmt.Errorf("workspace owner: %w", err)
	}
	if ownerID == userID {
		return 0, true, nil
	}
	var role string
	err := s.pool.QueryRow(ctx, `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`, workspaceID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("member role: %w", err)
	}
	level, ok, err := s.roleLevel(ctx, workspaceID, role)
	if err != nil || !ok {
		return 0, false, err
	}
	return max(level, adminLevel), true, nil
}

// CheckRoleGrant decides whether callerID may give newRole in the workspace:
// to targetUserID (a role change), or to whoever accepts an invite
// (targetUserID empty). Owner is never granted (ownership moves only by
// transfer, which sets owner_id). The new role, and the target's current
// role, must both be strictly below the caller's own. ErrRoleCeiling when
// they aren't; nil for a role the workspace doesn't have, so the caller's
// own "role does not exist" answer stands.
func (s *WorkspaceService) CheckRoleGrant(ctx context.Context, workspaceID uuid.UUID, callerID, targetUserID, newRole string) error {
	if strings.EqualFold(strings.TrimSpace(newRole), "owner") {
		return ErrRoleCeiling
	}
	caller, ok, err := s.callerLevel(ctx, workspaceID, callerID)
	if err != nil {
		return err
	}
	if !ok {
		return ErrRoleCeiling
	}
	next, known, err := s.roleLevel(ctx, workspaceID, newRole)
	if err != nil {
		return err
	}
	if known && next <= caller {
		return ErrRoleCeiling
	}
	if targetUserID != "" {
		target, isMember, err := s.callerLevel(ctx, workspaceID, targetUserID)
		if err != nil {
			return err
		}
		if isMember && target <= caller {
			return ErrRoleCeiling
		}
	}
	return nil
}
