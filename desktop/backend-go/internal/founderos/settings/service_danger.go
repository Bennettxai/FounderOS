package settings

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// teardownRetries is how many times each teardown step is tried (§6).
const teardownRetries = 3

// countedTables are the module tables whose rows the delete statement counts
// when they exist. A module that isn't built yet has no table and no line,
// never a made-up zero.
var countedTables = []struct{ table, noun string }{
	{"fos_agents", "agents"},
	{"fos_threads", "threads"},
	{"fos_studio_renders", "renders"},
	{"fos_computers", "computers (stopped and deleted)"},
}

// LeaveWorkspace is POST /settings/danger/leave (destroy). The last owner
// can't leave.
func (s *Service) LeaveWorkspace(ctx context.Context, confirm bool) error {
	sc := scope(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ms, err := listMembers(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		me, ok := findMember(ms, sc.UserID)
		if !ok {
			return platform.NotFound()
		}
		if effectiveRole(me) == platform.RoleOwner && len(owners(ms)) <= 1 {
			return platform.Conflict("last_owner", "A workspace needs an owner. Transfer ownership before you leave.")
		}
		name, _, _, err := workspaceInfo(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		if !confirm {
			return platform.ConfirmRequired(fmt.Sprintf("Leave %s? You lose access now and need a new invite to come back.", name))
		}
		if me.IsOwnerID {
			if err := moveOwnerID(ctx, tx, ms, sc.UserID); err != nil {
				return err
			}
		}
		if err := s.activity(ctx, tx, "member_left", "member", sc.UserID, displayName(me)+" left the workspace", nil); err != nil {
			return err
		}
		_, err = removeMember(ctx, tx, sc.UserID)
		return err
	})
}

// TransferOwnership is POST /settings/danger/transfer-ownership (owner,
// destroy). The target must be an admin; the old owner becomes an admin.
// confirmName must be the target's name or email.
func (s *Service) TransferOwnership(ctx context.Context, userID, confirmName string, confirm bool) error {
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
		if userID == sc.UserID {
			return platform.BadRequest("invalid_target", "Pick another member to take ownership.")
		}
		if effectiveRole(target) != platform.RoleAdmin {
			return platform.Conflict("target_not_admin", "Ownership goes to an admin. Make them an admin first.")
		}
		me, _ := findMember(ms, sc.UserID)
		if !confirm {
			return platform.ConfirmRequired(fmt.Sprintf("Make %s the owner? You become an admin and can't undo this yourself.", displayName(target)))
		}
		if c := strings.TrimSpace(confirmName); !strings.EqualFold(c, target.Name) && !strings.EqualFold(c, target.Email) {
			return platform.BadRequest("confirm_mismatch", "Type their name exactly to confirm.")
		}
		if _, err := setMemberRole(ctx, tx, userID, "owner"); err != nil {
			return err
		}
		if err := setWorkspaceOwner(ctx, tx, userID); err != nil {
			return err
		}
		if me.UserID != "" {
			if _, err := setMemberRole(ctx, tx, sc.UserID, "admin"); err != nil {
				return err
			}
		}
		return s.activity(ctx, tx, "ownership_transferred", "member", userID, displayName(target)+" is now the owner", nil)
	})
}

// deleteStatement builds what goes when the workspace is deleted.
func (s *Service) deleteStatement(ctx context.Context, slug string) (DeleteStatement, error) {
	sc := scope(ctx)
	out := DeleteStatement{Counts: []TeardownCount{}, External: []string{}, Slug: slug}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, c := range countedTables {
			n, exists, err := countRows(ctx, tx, sc.WorkspaceID, c.table)
			if err != nil {
				return err
			}
			if exists {
				out.Counts = append(out.Counts, TeardownCount{Noun: c.noun, Count: n})
			}
		}
		return nil
	})
	if err != nil {
		return out, err
	}
	if n, ok := s.storageObjectCount(sc.WorkspaceID); ok {
		out.Counts = append(out.Counts, TeardownCount{Noun: "files", Count: n})
	}
	s.mu.RLock()
	steps := append([]TeardownStep(nil), s.teardown...)
	s.mu.RUnlock()
	for _, t := range steps {
		if t.What != "" {
			out.External = append(out.External, t.What)
		}
		if t.Count != nil {
			cs, err := t.Count(ctx)
			if err != nil {
				return out, err
			}
			out.Counts = append(out.Counts, cs...)
		}
	}
	return out, nil
}

// storageObjectCount counts the workspace's stored files on the local backend.
func (s *Service) storageObjectCount(ws uuid.UUID) (int, bool) {
	st := s.store()
	if st == nil {
		return 0, false
	}
	l, ok := st.Backend().(*storage.Local)
	if !ok {
		return 0, false
	}
	n := 0
	_ = filepath.WalkDir(filepath.Join(l.Root(), ws.String()), func(_ string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			n++
		}
		return nil
	})
	return n, true
}

func statementText(st DeleteStatement, name string) string {
	parts := []string{}
	for _, c := range st.Counts {
		parts = append(parts, fmt.Sprintf("%d %s", c.Count, c.Noun))
	}
	msg := fmt.Sprintf("Delete %s for everyone? This can't be undone.", name)
	if len(parts) > 0 {
		msg += " It deletes " + strings.Join(parts, ", ") + "."
	}
	if len(st.External) > 0 {
		msg += " It also deletes " + strings.Join(st.External, ", ") + "."
	}
	return msg
}

// DeleteWorkspace is POST /settings/danger/delete-workspace (owner, destroy):
// 412 with what goes, then with confirm and the typed slug, 202 and the
// teardown job. Held spend reservations block it.
func (s *Service) DeleteWorkspace(ctx context.Context, confirmSlug string, confirm bool) (uuid.UUID, error) {
	sc := scope(ctx)
	var name, slug string
	var held int
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if name, slug, _, err = workspaceInfo(ctx, tx, sc.WorkspaceID); err != nil {
			return err
		}
		held, err = heldReservations(ctx, tx, sc.WorkspaceID)
		return err
	}); err != nil {
		return uuid.Nil, err
	}
	if held > 0 {
		noun := "jobs"
		if held == 1 {
			noun = "job"
		}
		return uuid.Nil, platform.Conflict("spend_running", fmt.Sprintf("Wait for %d running %s or cancel them.", held, noun))
	}
	st, err := s.deleteStatement(ctx, slug)
	if err != nil {
		return uuid.Nil, err
	}
	if !confirm {
		return uuid.Nil, platform.ConfirmRequired(statementText(st, name)).WithDetail(st)
	}
	if strings.TrimSpace(confirmSlug) != slug {
		return uuid.Nil, platform.BadRequest("confirm_mismatch", "Type the workspace's slug exactly to confirm.").WithDetail(map[string]string{"slug": slug})
	}
	job := uuid.New()
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return s.activity(ctx, tx, "workspace_deleting", "workspace", sc.WorkspaceID.String(), name+" is being deleted", map[string]string{"job_id": job.String()})
	}); err != nil {
		return uuid.Nil, err
	}
	jctx := platform.JobScope(context.WithoutCancel(ctx), sc.WorkspaceID, "settings.workspace_teardown")
	s.jobs.Add(1)
	go func() {
		defer s.jobs.Done()
		if err := s.Teardown(jctx); err != nil {
			s.d.Log.Error("settings: workspace teardown stopped", "workspace", sc.WorkspaceID, "err", err)
		}
	}()
	return job, nil
}

// Teardown is the fos-workspace-teardown job: each registered external step
// in order (MIOSA, CINTEL, OE), the storage prefix, then the upstream
// workspace row, which cascades every fos_* table. It is idempotent: a step
// that finds nothing left succeeds, so a rerun after a failure finishes.
func (s *Service) Teardown(ctx context.Context) error {
	ws := scope(ctx).WorkspaceID
	s.mu.RLock()
	steps := append([]TeardownStep(nil), s.teardown...)
	s.mu.RUnlock()
	steps = append(steps, TeardownStep{Name: "storage", Order: 40, Run: s.deleteStoragePrefix})
	for _, t := range steps {
		var err error
		for attempt := 1; attempt <= teardownRetries; attempt++ {
			if err = t.Run(ctx, ws); err == nil {
				break
			}
			if attempt < teardownRetries {
				time.Sleep(time.Duration(attempt) * 200 * time.Millisecond)
			}
		}
		summary := "Teardown: " + t.Name + " done"
		if err != nil {
			summary = "Teardown: " + t.Name + " failed: " + err.Error()
		}
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			return s.activity(ctx, tx, "teardown_step", "workspace", ws.String(), summary, map[string]any{"step": t.Name, "ok": err == nil})
		})
		if err != nil {
			return fmt.Errorf("teardown %s: %w", t.Name, err)
		}
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := deleteWorkspaceRow(ctx, tx)
		return err
	})
}

func (s *Service) deleteStoragePrefix(_ context.Context, ws uuid.UUID) error {
	st := s.store()
	if st == nil {
		return nil
	}
	l, ok := st.Backend().(*storage.Local)
	if !ok {
		return errors.New("this storage backend can't delete a workspace prefix yet")
	}
	dir := filepath.Join(l.Root(), ws.String())
	if filepath.Dir(dir) != filepath.Clean(l.Root()) {
		return errors.New("refusing to delete outside the storage root")
	}
	if err := os.RemoveAll(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
