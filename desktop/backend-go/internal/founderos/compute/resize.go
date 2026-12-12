package compute

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Resize (M06-B12). A sandbox that can't change size live is recreated only
// with allow_recreate: MIOSA makes a new copy from its disk with a new id,
// the registry row follows the new id (keeping the old in provider_prev_ids),
// and a new row keeps the old copy, asleep and billing storage, until it is
// deleted (§3.7). SSE computer.id_changed says so.

// resizeSubject is what a resize's confirm token binds to.
type resizeSubject struct {
	Size          string `json:"size"`
	AllowRecreate bool   `json:"allow_recreate"`
}

const recreateLine = "If it can't change size live, FounderOS makes a new copy from its disk with a new id. The old copy stays paused and bills storage until you delete it."

func (s *Service) resize(ctx context.Context, a Actor, c *Computer, p ActionParams, cf Confirm, key string) (ActionResult, error) {
	if err := s.mayOperate(a, c, ActResize); err != nil {
		return ActionResult{}, err
	}
	if key != "" {
		if row, ok, err := s.priorAction(ctx, ActResize, key); err != nil {
			return ActionResult{}, err
		} else if ok {
			return s.replay(ctx, row, c.ID)
		}
	}
	if r := refusal(c, ActResize, s.configured(ctx)); r != nil {
		return ActionResult{}, refusalError(r)
	}
	size := strings.TrimSpace(p.Size)
	if size == "xlarge" {
		size = "xl"
	}
	if _, ok := Sizes[size]; !ok {
		return ActionResult{}, platform.BadRequest("invalid_size", "The size is xs, small, medium, large or xl.")
	}
	if c.Size != nil && *c.Size == size {
		return ActionResult{}, platform.Conflict("state_conflict", fmt.Sprintf("It's already %s.", size))
	}
	if s.live(ctx) && !s.d.Config.LiveSpendOK {
		return ActionResult{}, liveSpendOff
	}
	rate := s.accountRate(ctx, c.Kind, size)
	est := estimateFor(ActResize, ActionParams{}, rate)
	sc := s.spendScope(c, a)
	lines := []string{"Rate not given."}
	if rate != nil {
		lines[0] = "New rate: " + RateText(rate) + "."
	}
	if p.AllowRecreate {
		lines = append(lines, recreateLine)
	}
	title := fmt.Sprintf("Resize %s to %s?", c.Name, size)
	stmt := strings.Join(lines, " ")
	subj := confirmSubject{Workspace: c.WorkspaceID, Computer: c.ID.String(), Action: ActResize,
		Params: resizeSubject{Size: size, AllowRecreate: p.AllowRecreate}, Estimate: est, Rate: rate}
	now := s.now()
	confirmed := a.Kind == platform.ActorSystem || cf.Approved ||
		(a.Kind == platform.ActorUser && cf.Token != "" && s.signer.valid(cf.Token, subj, now))
	if !confirmed {
		extra, err := s.gate(ctx, sc, est, stmt)
		if err != nil {
			return ActionResult{}, err
		}
		return ActionResult{}, s.confirmRequired(title, append(lines, extra...), "Resize", false, est, rate, s.budgetLine(ctx, sc), subj)
	}
	if key == "" {
		return ActionResult{}, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with every action.")
	}
	params := ActionParams{Size: size, AllowRecreate: p.AllowRecreate}
	var row actionRow
	var replayed bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		row, replayed, err = insertAction(ctx, tx, c.WorkspaceID, &c.ID, ActResize, params, a, stmt, key, est, now)
		return err
	}); err != nil {
		return ActionResult{}, err
	}
	if replayed {
		return s.replay(ctx, row, c.ID)
	}
	res, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: sc, EstimateCents: est, Statement: stmt, Confirmed: true, Live: s.live(ctx), TTL: meterHold})
	if err != nil {
		s.fail(ctx, c, row.ID, ActResize, err)
		return ActionResult{}, err
	}
	var resID *uuid.UUID
	if res != nil {
		resID = &res.ID
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return markAction(ctx, tx, row.ID, "sent", resID, "", "", "", s.now())
	}); err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		return ActionResult{}, err
	}
	newID, err := s.resizeOnProvider(ctx, c, size, p.AllowRecreate, key)
	if err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		s.fail(ctx, c, row.ID, ActResize, err)
		return ActionResult{}, err
	}
	// The old rate's holds end with the old size; the new hold is res.
	s.releaseHoldsExcept(ctx, c.ID, resID)
	err = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getComputer(ctx, tx, c.ID, true)
		if err != nil {
			return err
		}
		res := Sizes[size]
		var cpu, mem, disk *int
		if cur.Kind == KindSandbox {
			cpu, mem, disk = &res.CPUCount, &res.MemoryMB, &res.DiskGB
		}
		// The old size's rate no longer applies; the rates job (and a
		// sandbox's own /usage) give the new one.
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET size = $2, cpu_count = $3, memory_mb = $4, disk_gb = $5,
			cost_cents_per_hour = NULL, paused_cents_per_hour = NULL, rate_source = NULL, rate_at = NULL WHERE id = $1`,
			cur.ID, size, cpu, mem, disk); err != nil {
			return err
		}
		if newID != "" && cur.ProviderID != nil && newID != *cur.ProviderID {
			if err := s.followNewID(ctx, tx, cur, newID); err != nil {
				return err
			}
		}
		if err := markAction(ctx, tx, row.ID, "done", nil, "", "", "", s.now()); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "action.finished",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("%s: resized to %s.", c.Name, size),
			Data: map[string]any{"action_id": row.ID, "computer_id": c.ID, "action": ActResize, "state": "done"}})
		return err
	})
	if err != nil {
		return ActionResult{}, err
	}
	cur, err := s.load(ctx, c.ID)
	if err != nil {
		return ActionResult{}, err
	}
	if _, err := s.trackOne(ctx, c.ID, "action"); err == nil {
		if again, err := s.load(ctx, c.ID); err == nil {
			cur = again
		}
	}
	s.rateOne(ctx, cur)
	if again, err := s.load(ctx, c.ID); err == nil {
		cur = again
	}
	return ActionResult{ActionID: row.ID, Computer: *cur}, nil
}

// resizeOnProvider changes the size, returning the provider id to follow
// when MIOSA made a new copy. Without allow_recreate a size that can't
// change live is refused (409).
func (s *Service) resizeOnProvider(ctx context.Context, c *Computer, size string, allow bool, key string) (string, error) {
	pid := ""
	if c.ProviderID != nil {
		pid = *c.ProviderID
	}
	if c.Kind == KindComputer {
		cm, err := s.client().ResizeComputer(ctx, pid, size, key)
		if err != nil {
			if miosa.NeedsRestart(err) && !allow {
				return "", platform.Conflict("state_conflict", "It can't change size while it runs. Allow a new copy to resize it.")
			}
			return "", providerError(err)
		}
		return cm.ID, nil
	}
	r := Sizes[size]
	in := miosa.ResizeSandboxInput{CPUCount: r.CPUCount, MemoryMB: r.MemoryMB}
	out, err := s.client().ResizeSandboxWith(ctx, pid, in, key)
	if err != nil && miosa.NeedsRestart(err) {
		if !allow {
			return "", platform.Conflict("state_conflict", "It can't change size while it runs. Allow a new copy to resize it.")
		}
		in.Restart = true
		out, err = s.client().ResizeSandboxWith(ctx, pid, in, key+":restart")
	}
	if err != nil {
		return "", providerError(err)
	}
	if out.Restarted && out.NewID != "" {
		return out.NewID, nil
	}
	return "", nil
}

// followNewID moves c to the copy MIOSA made and registers the copy it left
// behind: asleep, superseded by c, keeping the old id and the assignment so
// its storage stays attributed.
func (s *Service) followNewID(ctx context.Context, tx pgx.Tx, c *Computer, newID string) error {
	old := *c.ProviderID
	now := s.now()
	if _, err := tx.Exec(ctx, `UPDATE fos_computers SET provider_id = $2, provider_prev_ids = array_append(provider_prev_ids, $3) WHERE id = $1`,
		c.ID, newID, old); err != nil {
		return err
	}
	name := c.Name + " (old copy)"
	if r := []rune(name); len(r) > 60 {
		name = string(r[:60])
	}
	paused := "paused"
	why := "Left behind when " + c.Name + " was resized."
	left, err := insertComputer(ctx, tx, c.WorkspaceID, newComputer{Kind: c.Kind, Role: c.Role, Name: name, ProviderID: &old,
		ProviderName: c.ProviderName, Template: c.Template, Size: c.Size, Status: StatusAsleep, ProviderStat: &paused,
		AssignedKind: c.AssignedKind, AssignedID: c.AssignedID, IdleStopMin: c.IdleStopMin, CreatedKind: "system", CreatedBy: "compute.resize"}, now)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE fos_computers SET superseded_by = $2, status_reason = $3, ttl_expires_at = $4 WHERE id = $1`,
		left.ID, c.ID, why, c.TTLExpiresAt); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, from_status, to_status, provider_status, reason, source)
		VALUES ($1, $2, $3, NULL, 'asleep', 'paused', $4, 'action')`, c.WorkspaceID, left.ID, now, why); err != nil {
		return err
	}
	s.decorate(ctx, left)
	if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.created",
		SubjectKind: "computer", SubjectID: left.ID.String(), Summary: "Kept the old copy of " + c.Name + " after a resize; it bills storage until it's deleted.",
		Data: map[string]any{"computer": left}}); err != nil {
		return err
	}
	_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.id_changed",
		SubjectKind: "computer", SubjectID: c.ID.String(), Summary: c.Name + " moved to a new copy when it was resized.",
		Data: map[string]any{"id": c.ID, "old_provider_id": old, "new_provider_id": newID, "left_behind_id": left.ID}})
	return err
}

// releaseHoldsExcept releases a computer's open holds other than keep.
func (s *Service) releaseHoldsExcept(ctx context.Context, id uuid.UUID, keep *uuid.UUID) {
	var ids []uuid.UUID
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ids, err = heldFor(ctx, tx, id)
		return err
	})
	for _, rid := range ids {
		if keep != nil && rid == *keep {
			continue
		}
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), &platform.Reservation{ID: rid})
	}
}
