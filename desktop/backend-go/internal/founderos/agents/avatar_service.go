package agents

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// AvatarChangedType is the activity type (and agents-topic event) a choice or
// a reset writes, so every open screen redraws the agent.
const AvatarChangedType = "agents.avatar_changed"

// AvatarCatalog is GET /agents/avatars/catalog: the characters, the
// accessories each fits, and the palettes.
func (s *Service) AvatarCatalog() AvatarCatalog { return avatarCat.Catalog() }

// PutAvatar is PUT /agents/:id/avatar: store a choice for an agent in the
// scope's workspace. The agent is looked up first (another workspace's id is
// a 404), then the choice is checked against the catalog.
func (s *Service) PutAvatar(ctx context.Context, agentID uuid.UUID, in AvatarInput) (AgentAvatar, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return AgentAvatar{}, platform.ErrNoScope
	}
	var out AgentAvatar
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, agentID)
		if err != nil {
			return notFound(err)
		}
		choice, err := avatarCat.check(in)
		if err != nil {
			return err
		}
		row, err := upsertAvatarRow(ctx, tx, sc.WorkspaceID, a.ID, choice, avatarCat.file.Version, clip(actorName(sc), 128))
		if err != nil {
			return err
		}
		out = row.avatar()
		return s.avatarChanged(ctx, tx, a, out, "Agent "+a.Name+" has a new avatar.")
	})
	return out, err
}

// ResetAvatar is DELETE /agents/:id/avatar: forget the choice, so the agent
// is drawn with its default again.
func (s *Service) ResetAvatar(ctx context.Context, agentID uuid.UUID) (AgentAvatar, error) {
	if _, ok := platform.ScopeFrom(ctx); !ok {
		return AgentAvatar{}, platform.ErrNoScope
	}
	var out AgentAvatar
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, agentID)
		if err != nil {
			return notFound(err)
		}
		if err := deleteAvatarRow(ctx, tx, a.ID); err != nil {
			return err
		}
		out = avatarFor(a, nil)
		return s.avatarChanged(ctx, tx, a, out, "Agent "+a.Name+"'s avatar is back to its default.")
	})
	return out, err
}

// SetAvatar is the Go entry point for jobs (W05-18: the demo generator).
// Call it inside a scope for workspaceID, e.g.
// platform.JobScope(ctx, ws, "demo.generate"); the write runs under RLS like
// any request, and chosen_by records the job. A scope for another workspace
// (or none) is refused rather than widened.
func (s *Service) SetAvatar(ctx context.Context, workspaceID, agentID uuid.UUID, in AvatarInput) (AgentAvatar, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return AgentAvatar{}, platform.ErrNoScope
	}
	if sc.WorkspaceID != workspaceID {
		return AgentAvatar{}, platform.NotFound()
	}
	return s.PutAvatar(ctx, agentID, in)
}

// avatarChanged writes the activity row; its event goes out on the agents
// topic after the transaction commits.
func (s *Service) avatarChanged(ctx context.Context, tx pgx.Tx, a Agent, av AgentAvatar, summary string) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
		Topic: platform.TopicAgents, Type: AvatarChangedType, SubjectKind: "agent", SubjectID: a.ID.String(),
		Summary: summary,
		Data:    map[string]any{"agent_id": a.ID, "avatar": av},
	})
	return err
}
