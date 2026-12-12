package brain

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// Focus is GET /brain/focus/:department_id (W06-19).
type Focus struct {
	DepartmentID uuid.UUID    `json:"department_id"`
	Agents       []graph.Node `json:"agents"`
	Skills       []graph.Node `json:"skills"`
	Files        []graph.Node `json:"files"`
	FilesTotal   *int         `json:"files_total"`
	Edges        []graph.Edge `json:"edges"`
}

type focusSkill struct {
	agent       uuid.UUID
	id          uuid.UUID
	slug, name  string
	description string
	status      string
}

func loadFocusSkills(ctx context.Context, tx pgx.Tx, agents []uuid.UUID) ([]focusSkill, error) {
	if len(agents) == 0 {
		return nil, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT l.agent_id, s.id, s.slug, s.name, s.description, s.status FROM fos_agent_skills l
		JOIN fos_skills s ON s.id = l.skill_id
		WHERE s.status <> 'archived' AND l.agent_id = ANY($1) ORDER BY s.slug, l.agent_id`, agents)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []focusSkill
	for rows.Next() {
		var f focusSkill
		if err := rows.Scan(&f.agent, &f.id, &f.slug, &f.name, &f.description, &f.status); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// Focus is the focused department beyond the rest caps: up to 12 agents in
// draw order (the first 6 are view=brain's), every skill they use, up to 60
// files most-linked first, and the true file count. It is built from the
// cached OE read (peek: no OE call when the page has read already) and
// Postgres.
func (s *Service) Focus(ctx context.Context, dept uuid.UUID) (Focus, error) {
	var o org
	var rows map[uuid.UUID]mapRow
	var skills []focusSkill
	var shown []orgAgent
	var lead *orgAgent
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := deptName(ctx, tx, dept); err != nil {
			return err
		}
		var err error
		if o, err = loadOrg(ctx, tx); err != nil {
			return err
		}
		if rows, err = loadDeptMap(ctx, tx); err != nil {
			return err
		}
		var in []orgAgent
		for _, a := range o.agents {
			if a.DeptID != nil && *a.DeptID == dept {
				in = append(in, a)
			}
		}
		var ordered []orgAgent
		lead, ordered = agentsInOrder(in)
		shown = ordered[:min(CapFocusAgents, len(ordered))]
		ids := make([]uuid.UUID, len(shown))
		for i, a := range shown {
			ids[i] = a.ID
		}
		skills, err = loadFocusSkills(ctx, tx, ids)
		return err
	}); err != nil {
		return Focus{}, err
	}
	r, err := s.peek(ctx)
	if err != nil {
		return Focus{}, err
	}
	m := resolveMap(o.depts, rows, r.folders())
	pl := place(m, r.corpus, s.d.Now())

	did := deptNodeID(dept)
	out := Focus{DepartmentID: dept, Agents: []graph.Node{}, Skills: []graph.Node{}, Files: []graph.Node{}, Edges: []graph.Edge{},
		FilesTotal: filesTotal(m, r.corpus, pl, dept)}
	kit := s.newOrgKit(ctx)
	for _, a := range shown {
		n := kit.agentNode(a, &did, 2, false, lead != nil && lead.ID == a.ID)
		out.Agents = append(out.Agents, n)
		out.Edges = append(out.Edges, graph.Edge{Source: n.ID, Target: did, Kind: graph.EdgeMemberOf})
	}
	usedBy := map[uuid.UUID][]string{}
	var order []focusSkill
	for _, f := range skills {
		if _, seen := usedBy[f.id]; !seen {
			order = append(order, f)
		}
		usedBy[f.id] = append(usedBy[f.id], agentNodeID(f.agent))
	}
	for _, f := range order {
		sid := "skill:" + f.slug + "@" + dept.String()
		out.Skills = append(out.Skills, graph.Node{ID: sid, Kind: graph.KindSkill, Label: f.name, ParentID: &did, Ring: ring(3), Status: f.status,
			Data: map[string]any{"skill_id": f.id.String(), "slug": f.slug, "name": f.name, "description": f.description, "status": f.status,
				"department_id": dept.String(), "used_by": usedBy[f.id]}})
		for _, a := range usedBy[f.id] {
			out.Edges = append(out.Edges, graph.Edge{Source: a, Target: sid, Kind: graph.EdgeUsesSkill})
		}
	}
	files := pl.files[dept]
	for i := 0; i < len(files) && i < CapFocusFiles; i++ {
		out.Files = append(out.Files, pageNode(files[i], pl))
	}
	return out, nil
}
