package burn

import (
	"context"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// RoleReporter is the machine role a reporter token carries (CR11). Studio
// worker tokens may push too (W04 §3.2), so every registered Studio Mac can
// report without a second token.
const (
	RoleReporter     = string(compute.RoleUsageReporter)
	RoleStudioWorker = string(compute.RoleStudioWorker)
)

// PushRoles are the machine roles that may push readings.
var PushRoles = []string{RoleReporter, RoleStudioWorker}

// Reporters mints, lists and revokes reporter tokens.
type Reporters interface {
	Mint(ctx context.Context, name string) (Reporter, string, error)
	List(ctx context.Context) ([]Reporter, error)
	Revoke(ctx context.Context, id uuid.UUID) error
}

// computeReporters keeps reporter tokens in M06's machine registry, so a
// push authenticates exactly like any worker (fosw_ tokens, research 06 §1.4).
type computeReporters struct{ d *platform.Deps }

func actor(ctx context.Context) compute.Actor {
	sc, _ := platform.ScopeFrom(ctx)
	kind, id := sc.ActorRef()
	return compute.Actor{Kind: kind, ID: id, Role: sc.Role, Module: Module}
}

func (c computeReporters) svc() (*compute.Service, error) {
	s := compute.From(c.d)
	if s == nil {
		return nil, platform.NotConfigured("The machine registry", "/compute")
	}
	return s, nil
}

func (c computeReporters) Mint(ctx context.Context, name string) (Reporter, string, error) {
	s, err := c.svc()
	if err != nil {
		return Reporter{}, "", err
	}
	res, err := s.RegisterReporter(ctx, actor(ctx), name)
	if err != nil {
		return Reporter{}, "", err
	}
	return Reporter{ID: res.Computer.ID, Name: res.Computer.Name, Role: string(res.Computer.Role), CreatedAt: res.Computer.CreatedAt}, res.Token, nil
}

func (c computeReporters) List(ctx context.Context) ([]Reporter, error) {
	s, err := c.svc()
	if err != nil {
		return nil, err
	}
	res, err := s.List(ctx, compute.Filter{Role: compute.RoleUsageReporter, Limit: 100})
	if err != nil {
		return nil, err
	}
	out := []Reporter{}
	for _, m := range res.Items {
		if m.Status == compute.StatusGone { // revoked: its token no longer works
			continue
		}
		out = append(out, Reporter{ID: m.ID, Name: m.Name, Role: string(m.Role), CreatedAt: m.CreatedAt})
	}
	return out, nil
}

func (c computeReporters) Revoke(ctx context.Context, id uuid.UUID) error {
	s, err := c.svc()
	if err != nil {
		return err
	}
	// Only a live reporter in this workspace can be revoked here; anything
	// else, another workspace's machine or a Studio Mac included, is not found.
	m, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if m.Role != compute.RoleUsageReporter || m.Status == compute.StatusGone {
		return platform.NotFound()
	}
	return s.RevokeToken(ctx, actor(ctx), id)
}
