package compute

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Assignment (M06-B14): who a machine works for. Assigning to an agent also
// sets that agent's computer_id (M05) in the same transaction, through M05's
// store interface (SetAgentLink); unassigning clears it when it pointed here.

// AgentLink sets an agent's latest computer (agents.Service.SetComputer).
// The founderos package wires it: compute can't import agents (agents
// reaches compute through llm and usage).
type AgentLink func(ctx context.Context, agentID uuid.UUID, computerID *uuid.UUID) error

// SetAgentLink plugs in M05's agent computer setter.
func (s *Service) SetAgentLink(f AgentLink) {
	s.mu.Lock()
	s.agentLink = f
	s.mu.Unlock()
}

func (s *Service) linkAgent(ctx context.Context, agentID string, computerID *uuid.UUID) error {
	s.mu.Lock()
	f := s.agentLink
	s.mu.Unlock()
	id, err := uuid.Parse(agentID)
	if err != nil || f == nil {
		return nil
	}
	if err := f(ctx, id, computerID); err != nil && platform.AsError(err).Status != 404 {
		return err
	}
	return nil
}

// validateAssign checks an assignment's target and returns its id: an agent
// in this workspace, a member of it, or no id for none and Studio.
func (s *Service) validateAssign(ctx context.Context, tx pgx.Tx, kind Kind, in AssignInput) (*string, error) {
	id := ""
	if in.ID != nil {
		id = *in.ID
	}
	switch in.Kind {
	case AssignNone, AssignStudio, "":
		if id != "" {
			return nil, platform.BadRequest("invalid_assign", "Only an agent or a person assignment takes an id.")
		}
		return nil, nil
	case AssignAgent:
		if kind == KindMac {
			return nil, platform.BadRequest("invalid_assign", "Macs take work by pulling it, so an agent can't be given one.")
		}
		if _, err := uuid.Parse(id); err != nil {
			return nil, platform.BadRequest("invalid_assign", "An agent assignment needs the agent's id.")
		}
		var has bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); err != nil {
			return nil, err
		}
		n := 0
		if has {
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_agents WHERE id::text = $1`, id).Scan(&n); err != nil {
				return nil, err
			}
		}
		if n == 0 {
			return nil, platform.BadRequest("invalid_assign", "There's no such agent in this workspace.")
		}
		return &id, nil
	case AssignPerson:
		if id == "" {
			return nil, platform.BadRequest("invalid_assign", "A person assignment needs the person's id.")
		}
		var ok bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
				SELECT 1 FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1
				WHERE w.id = nullif(current_setting('app.workspace_id', true), '')::uuid
				  AND (w.owner_id = $1 OR (wm.id IS NOT NULL AND coalesce(wm.status, 'active') = 'active')))`, id).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, platform.BadRequest("invalid_assign", "That person isn't a member of this workspace.")
		}
		return &id, nil
	}
	return nil, platform.BadRequest("invalid_assign", "kind is none, agent, studio or person.")
}

// Assign is PUT /computers/:id/assignment.
func (s *Service) Assign(ctx context.Context, a Actor, id uuid.UUID, in AssignInput) (*Computer, error) {
	var out *Computer
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := s.mayOperate(a, c, actAssign); err != nil {
			return err
		}
		if c.Status == StatusGone || c.DeletedAt != nil {
			return platform.Conflict("state_conflict", "It was deleted, so it can't change.")
		}
		target, err := s.validateAssign(ctx, tx, c.Kind, in)
		if err != nil {
			return err
		}
		kind := in.Kind
		if kind == "" {
			kind = AssignNone
		}
		if c.AssignedKind == AssignAgent && c.AssignedID != nil && !(kind == AssignAgent && target != nil && *target == *c.AssignedID) {
			var cur *uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT computer_id FROM fos_agents WHERE id::text = $1`, *c.AssignedID).Scan(&cur); err == nil && cur != nil && *cur == c.ID {
				if err := s.linkAgent(ctx, *c.AssignedID, nil); err != nil {
					return err
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET assigned_kind = $2, assigned_id = $3 WHERE id = $1`, c.ID, kind, target); err != nil {
			return err
		}
		if kind == AssignAgent && target != nil {
			if err := s.linkAgent(ctx, *target, &c.ID); err != nil {
				return err
			}
		}
		if out, err = getComputer(ctx, tx, id, false); err != nil {
			return err
		}
		if err := s.labelAll(ctx, tx, []*Computer{out}); err != nil {
			return err
		}
		summary := out.Name + " is no longer assigned."
		if out.Assigned != nil {
			summary = out.Name + " is assigned to " + out.Assigned.Label + "."
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.updated",
			SubjectKind: "computer", SubjectID: id.String(), Summary: summary,
			Data: map[string]any{"id": id, "fields": []string{"assigned"}}})
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// labelAll decorates rows and names their assignees at read: agents from
// M05, people from upstream users. A deleted agent reads "Deleted agent".
func (s *Service) labelAll(ctx context.Context, tx pgx.Tx, cs []*Computer) error {
	var agents, people []string
	for _, c := range cs {
		s.decorate(ctx, c)
		if c.AssignedID == nil {
			continue
		}
		switch c.AssignedKind {
		case AssignAgent:
			agents = append(agents, *c.AssignedID)
		case AssignPerson:
			people = append(people, *c.AssignedID)
		}
	}
	names := map[string]string{}
	if len(agents) > 0 {
		var has bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); err != nil {
			return err
		}
		if has {
			rows, err := tx.Query(ctx, `SELECT id::text, name FROM fos_agents WHERE id::text = ANY($1)`, agents)
			if err != nil {
				return err
			}
			for rows.Next() {
				var id, n string
				if err := rows.Scan(&id, &n); err != nil {
					rows.Close()
					return err
				}
				names["a:"+id] = n
			}
			rows.Close()
		}
	}
	if len(people) > 0 {
		rows, err := tx.Query(ctx, `SELECT id, coalesce(nullif(name, ''), email) FROM "user" WHERE id = ANY($1)`, people)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			var n *string
			if err := rows.Scan(&id, &n); err != nil {
				rows.Close()
				return err
			}
			if n != nil {
				names["p:"+id] = *n
			}
		}
		rows.Close()
	}
	for _, c := range cs {
		if c.Assigned == nil || c.AssignedID == nil {
			continue
		}
		switch c.AssignedKind {
		case AssignAgent:
			if n, ok := names["a:"+*c.AssignedID]; ok {
				c.Assigned.Label = n
			} else {
				c.Assigned.Label = "Deleted agent"
			}
		case AssignPerson:
			if n, ok := names["p:"+*c.AssignedID]; ok {
				c.Assigned.Label = n
			}
		}
	}
	return nil
}
