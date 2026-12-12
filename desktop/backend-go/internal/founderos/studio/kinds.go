package studio

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Studio's own approval kinds (M05 registers studio.<tool> for proposals).
const (
	kindWake         = "studio.wake"
	kindSourceDelete = "studio.source_delete"
	kindWorkerDelete = "studio.worker_delete"
	kindPost         = "studio.post"
)

// kindDirect records a user's own gated action, already decided by them.
var kindDirect = map[platform.ActionClass]string{
	platform.ClassWrite:   "studio.action_write",
	platform.ClassSpend:   "studio.action_spend",
	platform.ClassDestroy: "studio.action_destroy",
	platform.ClassSend:    "studio.action_send",
}

func (s *Service) registerKinds() {
	reg := func(k platform.ApprovalKind) {
		if _, ok := s.d.Approvals.Kind(k.Name); ok {
			return
		}
		if err := s.d.Approvals.RegisterKind(k); err != nil {
			panic("studio: " + err.Error())
		}
	}
	for class, name := range kindDirect {
		reg(platform.ApprovalKind{Name: name, Class: class, Execute: func(ctx context.Context, ap platform.Approval) (any, error) {
			return map[string]any{"recorded": true}, nil
		}})
	}
	reg(platform.ApprovalKind{Name: kindWake, Class: platform.ClassSpend, DecideRole: platform.RoleManager, Execute: s.execWake})
	reg(platform.ApprovalKind{Name: kindSourceDelete, Class: platform.ClassDestroy, DecideRole: platform.RoleAdmin, Execute: s.execSourceDelete})
	reg(platform.ApprovalKind{Name: kindWorkerDelete, Class: platform.ClassDestroy, DecideRole: platform.RoleAdmin, Execute: s.execWorkerDelete})
	reg(platform.ApprovalKind{Name: kindPost, Class: platform.ClassSend, DecideRole: platform.RoleManager, ReasonRequired: true, Execute: s.execPost})
}

func payloadID(ap platform.Approval, key string) (uuid.UUID, error) {
	var m map[string]any
	if err := json.Unmarshal(ap.Payload, &m); err != nil {
		return uuid.Nil, err
	}
	return uuid.Parse(fmt.Sprint(m[key]))
}

func (s *Service) execWake(ctx context.Context, ap platform.Approval) (any, error) {
	wid, err := payloadID(ap, "worker_id")
	if err != nil {
		return nil, err
	}
	var w workerRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = s.loadWorker(ctx, tx, wid)
		if err != nil {
			return err
		}
		jid, err := payloadID(ap, "job_id")
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE fos_studio_jobs SET approval_id = NULL WHERE id = $1`, jid)
		}
		return err
	}); err != nil {
		return nil, err
	}
	s.wakeWorker(ctx, w)
	return map[string]any{"woken": w.ID}, nil
}

func (s *Service) execSourceDelete(ctx context.Context, ap platform.Approval) (any, error) {
	id, err := payloadID(ap, "source_id")
	if err != nil {
		return nil, err
	}
	return map[string]any{"deleted": id}, s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_sources WHERE id = $1`, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "source.deleted", "source", id.String(), "A footage source was removed.", map[string]any{"source_id": id})
	})
}

func (s *Service) execWorkerDelete(ctx context.Context, ap platform.Approval) (any, error) {
	id, err := payloadID(ap, "worker_id")
	if err != nil {
		return nil, err
	}
	var w workerRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = s.loadWorker(ctx, tx, id)
		return err
	}); err != nil {
		return nil, err
	}
	if w.Kind == "cloud" {
		c := compute.From(s.d)
		if c == nil {
			return nil, platform.NotConfigured("FounderOS Compute", compute.SetupHref)
		}
		key := "fos-studio-delete-" + w.ComputerID.String()
		if _, err := c.Delete(ctx, compute.Actor{Kind: platform.ActorSystem, ID: "fos-studio-delete", Module: Module}, w.ComputerID, compute.Confirm{Approved: true}, key); err != nil {
			return nil, err
		}
	}
	return map[string]any{"deleted": id}, s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := deleteWorkerProfile(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "worker.state", "worker", id.String(), w.Name+" was removed from Studio.", map[string]any{"worker_id": id, "state": "deleted"})
	})
}
