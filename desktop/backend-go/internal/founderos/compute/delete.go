package compute

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Delete (M06-B13): DELETE /computers/:id. It states the loss (412, danger),
// takes an Idempotency-Key, runs once, and leaves the row read only with
// status gone and deleted_at set. No agent tool deletes (§7).

// DeleteResult is the 202 body.
type DeleteResult struct {
	ActionID uuid.UUID `json:"action_id"`
}

func deleteStatement(c *Computer) (string, []string, string) {
	if c.Kind == KindMac {
		return "Remove " + c.Name + "?", []string{"FounderOS forgets this Mac and its token stops working. Nothing on the Mac is deleted."}, "Remove"
	}
	return "Delete " + c.Name + "?", []string{"It's deleted with its disk. This can't be undone."}, "Delete"
}

// Delete deletes a machine after its loss statement is confirmed.
func (s *Service) Delete(ctx context.Context, a Actor, id uuid.UUID, cf Confirm, key string) (DeleteResult, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return DeleteResult{}, err
	}
	if err := s.mayOperate(a, c, ActDelete); err != nil {
		return DeleteResult{}, err
	}
	if key != "" {
		if row, ok, err := s.priorAction(ctx, ActDelete, key); err != nil {
			return DeleteResult{}, err
		} else if ok {
			if row.State == "failed" && row.ErrorMsg != nil {
				return DeleteResult{ActionID: row.ID}, platform.Conflict("state_conflict", *row.ErrorMsg)
			}
			return DeleteResult{ActionID: row.ID}, nil
		}
	}
	if r := refusal(c, ActDelete, s.configured(ctx)); r != nil {
		return DeleteResult{}, refusalError(r)
	}
	title, lines, label := deleteStatement(c)
	subj := confirmSubject{Workspace: c.WorkspaceID, Computer: c.ID.String(), Action: ActDelete, Params: struct{}{}}
	now := s.now()
	confirmed := a.Kind == platform.ActorSystem || cf.Approved ||
		(a.Kind == platform.ActorUser && cf.Token != "" && s.signer.valid(cf.Token, subj, now))
	if !confirmed {
		return DeleteResult{}, s.confirmRequired(title, lines, label, true, nil, nil, nil, subj)
	}
	if key == "" {
		return DeleteResult{}, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with every delete.")
	}
	var row actionRow
	var replayed bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		row, replayed, err = insertAction(ctx, tx, c.WorkspaceID, &c.ID, ActDelete, struct{}{}, a, lines[0], key, nil, now)
		if err == nil && !replayed {
			err = markAction(ctx, tx, row.ID, "sent", nil, "", "", "", now)
		}
		return err
	}); err != nil {
		return DeleteResult{}, err
	}
	if replayed {
		return DeleteResult{ActionID: row.ID}, nil
	}
	if c.Kind.Cloud() && c.ProviderID != nil {
		var err error
		if c.Kind == KindSandbox {
			err = s.client().DeleteSandbox(ctx, *c.ProviderID)
		} else {
			err = s.client().DeleteComputer(ctx, *c.ProviderID)
		}
		// Already gone on FounderOS Compute is what a delete wants.
		if err != nil && platform.AsError(providerError(err)).Status != 404 {
			perr := providerError(err)
			s.fail(ctx, c, row.ID, ActDelete, perr)
			return DeleteResult{}, perr
		}
	}
	s.releaseHolds(ctx, c.ID)
	err = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getComputer(ctx, tx, c.ID, true)
		if err != nil {
			return err
		}
		from := cur.Status
		why := "Deleted."
		if _, err := setStatus(ctx, tx, cur, StatusGone, cur.ProviderStatus, &why, "action", s.now()); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET deleted_at = $2, running_job_id = NULL WHERE id = $1`, c.ID, s.now()); err != nil {
			return err
		}
		if _, err := revokeTokens(ctx, tx, c.ID, "deleted", s.now()); err != nil {
			return err
		}
		if cur.AssignedKind == AssignAgent && cur.AssignedID != nil {
			var pointed *uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT computer_id FROM fos_agents WHERE id::text = $1`, *cur.AssignedID).Scan(&pointed); err == nil && pointed != nil && *pointed == c.ID {
				if err := s.linkAgent(ctx, *cur.AssignedID, nil); err != nil {
					return err
				}
			}
		}
		if from != StatusGone {
			if err := s.writeStatus(ctx, tx, cur, from, "action"); err != nil {
				return err
			}
		}
		if err := markAction(ctx, tx, row.ID, "done", nil, "", "", "", s.now()); err != nil {
			return err
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.deleted",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("Deleted %s.", c.Name),
			Data: map[string]any{"id": c.ID}}); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "action.finished",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("%s: delete done.", c.Name),
			Data: map[string]any{"action_id": row.ID, "computer_id": c.ID, "action": ActDelete, "state": "done"}})
		return err
	})
	if err != nil {
		return DeleteResult{}, err
	}
	return DeleteResult{ActionID: row.ID}, nil
}
