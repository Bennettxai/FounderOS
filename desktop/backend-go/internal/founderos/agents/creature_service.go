package agents

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// GetCreature is GET /agents/{id}/creature: what the agent draws with.
func (s *Service) GetCreature(ctx context.Context, agentID uuid.UUID) (Creature, error) {
	if _, ok := platform.ScopeFrom(ctx); !ok {
		return Creature{}, platform.ErrNoScope
	}
	var out Creature
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, _, err := readCreature(ctx, tx, agentID)
		out = c
		return err
	})
	return out, err
}

func readCreature(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) (Creature, creatureSubject, error) {
	sub, err := getCreatureSubject(ctx, tx, agentID)
	if err != nil {
		return Creature{}, sub, notFound(err)
	}
	row, err := getCreatureRow(ctx, tx, agentID)
	if err != nil {
		return Creature{}, sub, err
	}
	return creatureFor(sub.id.String(), sub.builtinKey, sub.slot, sub.colourToken, row), sub, nil
}

// PutCreature is PUT /agents/{id}/creature (manager and up, as 2.1 W05's
// picker; SPEC CR73): a swatch 0..5 picks one of the family's six, null
// goes back to the default. The Conductor is always pearl, so it takes no
// swatch. The agent is looked up first (another workspace's id is a 404).
func (s *Service) PutCreature(ctx context.Context, agentID uuid.UUID, in CreatureInput) (Creature, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Creature{}, platform.ErrNoScope
	}
	var out Creature
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sub, err := getCreatureSubject(ctx, tx, agentID)
		if err != nil {
			return notFound(err)
		}
		summary := "Agent " + sub.name + "'s creature is back to its default."
		if in.Swatch != nil {
			if *in.Swatch < 0 || *in.Swatch >= SwatchCount {
				return platform.BadRequest("swatch_out_of_range", fmt.Sprintf("Pick a swatch from 0 to %d, or none.", SwatchCount-1))
			}
			if CreatureFamily(sub.builtinKey, sub.slot, sub.colourToken) == "conductor" {
				return platform.BadRequest("conductor_is_pearl", "The Conductor is always pearl, so it has no swatch to pick.")
			}
			if err := upsertCreatureRow(ctx, tx, sc.WorkspaceID, sub.id, CreatureSeed(sub.id.String()), *in.Swatch, clip(actorName(sc), 128)); err != nil {
				return err
			}
			summary = "Agent " + sub.name + " has a new creature colour."
		} else if err := deleteCreatureRow(ctx, tx, sub.id); err != nil {
			return err
		}
		c, _, err := readCreature(ctx, tx, sub.id)
		if err != nil {
			return err
		}
		out = c
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicAgents, Type: CreatureChangedType, SubjectKind: "agent", SubjectID: sub.id.String(),
			Summary: summary,
			Data:    map[string]any{"agent_id": sub.id, "creature": c},
		})
		return err
	})
	return out, err
}

// BackfillCreatureSeeds sets the seed of every carried-over row (migration
// 330 copies 2.1 choices with seed 0) to the shared default rule, once and
// idempotently: a row whose seed is already set is never touched. It loops
// over workspaces with a system scope each, so RLS applies. It returns how many
// rows it set.
func (s *Service) BackfillCreatureSeeds(ctx context.Context) (int, error) {
	if s.d.DB == nil {
		return 0, nil
	}
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		return 0, err
	}
	total := 0
	for _, ws := range ids {
		sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "agents.creature_backfill"})
		err := s.d.Tx(sc, func(ctx context.Context, tx pgx.Tx) error {
			list, err := unseededCarryOvers(ctx, tx)
			if err != nil {
				return err
			}
			for _, id := range list {
				ok, err := setCarryOverSeed(ctx, tx, id, CreatureSeed(id.String()))
				if err != nil {
					return err
				}
				if ok {
					total++
				}
			}
			return nil
		})
		if err != nil {
			return total, fmt.Errorf("workspace %s: %w", ws, err)
		}
	}
	return total, nil
}

// StartCreatures runs the seed backfill once at boot (B-52), in the background.
func (s *Service) StartCreatures(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	go func() {
		n, err := s.BackfillCreatureSeeds(ctx)
		if err != nil {
			s.d.Log.Warn("agents: creature seed backfill", "err", err)
		}
		if n > 0 {
			s.d.Log.Info("agents: creature seeds carried over from 2.1 avatars", "rows", n)
		}
	}()
}
