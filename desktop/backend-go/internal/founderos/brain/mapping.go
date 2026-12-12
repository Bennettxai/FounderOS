package brain

import (
	"context"
	"errors"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Mapping modes (W06 §10).
const (
	ModeAuto = "auto"
	ModeNode = "node"
	ModeNone = "none"
)

// MappingItem is one department's mapping setting and what it resolves to.
type MappingItem struct {
	DepartmentID uuid.UUID `json:"department_id"`
	Mode         string    `json:"mode"`     // auto | node | none
	OENode       *string   `json:"oe_node"`  // the owner's node with mode node
	Resolved     *string   `json:"resolved"` // what it maps to now
	Source       string    `json:"source"`   // owner | name | slug | none
}

// MappingNode is a node the owner can pick.
type MappingNode struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// Mapping is GET /brain/mapping.
type Mapping struct {
	Items []MappingItem `json:"items"`
	Nodes []MappingNode `json:"nodes"`
}

// MappingInput is PUT /brain/mapping/:department_id's body.
type MappingInput struct {
	Mode   string  `json:"mode"`
	OENode *string `json:"oe_node"`
}

// ---- store ----

func loadDeptMap(ctx context.Context, tx pgx.Tx) (map[uuid.UUID]mapRow, error) {
	rows, err := tx.Query(ctx, `SELECT department_id, mode, oe_node_slug, set_by, updated_at FROM fos_brain_dept_map`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID]mapRow{}
	for rows.Next() {
		var id uuid.UUID
		var r mapRow
		if err := rows.Scan(&id, &r.Mode, &r.Node, &r.SetBy, &r.UpdatedAt); err != nil {
			return nil, err
		}
		out[id] = r
	}
	return out, rows.Err()
}

func loadDepts(ctx context.Context, tx pgx.Tx) ([]orgDept, error) {
	rows, err := tx.Query(ctx, `SELECT id, name, slug, tagline, colour_token, position FROM fos_departments ORDER BY position, name, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []orgDept
	for rows.Next() {
		var d orgDept
		if err := rows.Scan(&d.ID, &d.Name, &d.Slug, &d.Tagline, &d.Colour, &d.Position); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// deptName is the department's name in the scope's workspace; 404 when it
// isn't one (another workspace's department is invisible under RLS).
func deptName(ctx context.Context, tx pgx.Tx, id uuid.UUID) (string, error) {
	var name string
	err := tx.QueryRow(ctx, `SELECT name FROM fos_departments WHERE id = $1`, id).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", platform.NotFound()
	}
	return name, err
}

// ---- resolution on the cached read ----

// mapState is everything the brain routes resolve the mapping with.
type mapState struct {
	depts []orgDept
	rows  map[uuid.UUID]mapRow
	r     *reading
	m     *deptMap
	pl    *placement
}

func (r *reading) folders() []KFolder {
	if r == nil || r.corpus == nil {
		return nil
	}
	return r.corpus.folders
}

func (r *reading) pages() *corpus {
	if r == nil {
		return nil
	}
	return r.corpus
}

// mapStateFor resolves the mapping for r's read (r may be nil: no read).
func (s *Service) mapStateFor(ctx context.Context, r *reading) (*mapState, error) {
	st := &mapState{r: r}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if st.depts, err = loadDepts(ctx, tx); err != nil {
			return err
		}
		st.rows, err = loadDeptMap(ctx, tx)
		return err
	}); err != nil {
		return nil, err
	}
	st.m = resolveMap(st.depts, st.rows, r.folders())
	st.pl = place(st.m, r.pages(), s.d.Now())
	return st, nil
}

func (st *mapState) item(d uuid.UUID) MappingItem {
	it := MappingItem{DepartmentID: d, Mode: ModeAuto, Source: MapNone}
	if row, ok := st.rows[d]; ok {
		it.Mode = row.Mode
		it.OENode = row.Node
	}
	if res, ok := st.m.res[d]; ok {
		it.Source = res.Source
		if res.Node != "" {
			n := res.Node
			it.Resolved = &n
		}
	}
	return it
}

// Mapping is GET /brain/mapping.
func (s *Service) Mapping(ctx context.Context) (Mapping, error) {
	r, err := s.read(ctx)
	if err != nil {
		return Mapping{}, err
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return Mapping{}, err
	}
	out := Mapping{Items: make([]MappingItem, 0, len(st.depts)), Nodes: []MappingNode{}}
	for _, d := range st.depts {
		out.Items = append(out.Items, st.item(d.ID))
	}
	for _, f := range r.folders() {
		out.Nodes = append(out.Nodes, MappingNode{Slug: f.Slug, Name: orStr(f.Name, f.Slug)})
	}
	sort.Slice(out.Nodes, func(i, j int) bool { return out.Nodes[i].Slug < out.Nodes[j].Slug })
	return out, nil
}

// SetMapping is PUT /brain/mapping/:department_id (owner only, by the route).
func (s *Service) SetMapping(ctx context.Context, dept uuid.UUID, in MappingInput) (MappingItem, error) {
	var name string
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		name, err = deptName(ctx, tx, dept)
		return err
	}); err != nil {
		return MappingItem{}, err
	}
	var node *string
	switch in.Mode {
	case ModeNone:
	case ModeNode:
		if in.OENode == nil || strings.TrimSpace(*in.OENode) == "" || len(*in.OENode) > 200 {
			return MappingItem{}, platform.BadRequest("oe_node_required", "Name the OptimalEngine node (oe_node, at most 200 characters).")
		}
		n := strings.TrimSpace(*in.OENode)
		node = &n
		// The node must be one the engine holds: check it on the read.
		r, err := s.read(ctx)
		if err != nil {
			return MappingItem{}, err
		}
		switch {
		case r.state.State == StateNone:
			return MappingItem{}, platform.NotConfigured("The brain (OptimalEngine)", SetupOE)
		case r.corpus == nil:
			msg := "The brain is down, so the node can't be checked."
			if r.state.Error != nil && *r.state.Error != "" {
				msg = "The brain is down, so the node can't be checked: " + *r.state.Error
			}
			return MappingItem{}, &platform.Error{Status: 502, Code: "oe_failed", Message: msg, Detail: map[string]any{"state": r.state.State}}
		}
		found := false
		for _, f := range r.corpus.folders {
			if f.Slug == n {
				found = true
				break
			}
		}
		if !found {
			return MappingItem{}, &platform.Error{Status: 400, Code: "unknown_node", Message: "OptimalEngine has no node " + clip(n, 80) + ".", Detail: map[string]any{"oe_node": n}}
		}
	default:
		return MappingItem{}, platform.BadRequest("invalid_mode", "mode is node or none.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	_, setBy := sc.ActorRef()
	if sc.UserID != "" {
		setBy = sc.UserID
	}
	if setBy == "" {
		setBy = "unknown"
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if node != nil {
			var holder uuid.UUID
			var holderName string
			err := tx.QueryRow(ctx, `SELECT m.department_id, d.name FROM fos_brain_dept_map m JOIN fos_departments d ON d.id = m.department_id
				WHERE m.oe_node_slug = $1 AND m.department_id <> $2`, *node, dept).Scan(&holder, &holderName)
			if err == nil {
				return nodeTaken(*node, holder, holderName)
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (workspace_id, department_id) DO UPDATE SET mode = EXCLUDED.mode, oe_node_slug = EXCLUDED.oe_node_slug,
				set_by = EXCLUDED.set_by, updated_at = EXCLUDED.updated_at`,
			sc.WorkspaceID, dept, in.Mode, node, clip(setBy, 128), s.d.Now().UTC())
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return &platform.Error{Status: 409, Code: "node_taken", Message: "Another department already holds that node."}
		}
		if err != nil {
			return err
		}
		summary := name + " now maps to " + clip(deref(node), 120) + " in the brain."
		if node == nil {
			summary = name + " is no longer mapped to a brain folder."
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicBrain, Type: "brain.mapping_changed", SubjectKind: "department",
			SubjectID: dept.String(), Summary: summary, Data: map[string]any{"mode": in.Mode, "oe_node": node}})
		return err
	})
	if err != nil {
		return MappingItem{}, err
	}
	return s.mappingItem(ctx, dept)
}

func nodeTaken(node string, holder uuid.UUID, name string) error {
	return &platform.Error{Status: 409, Code: "node_taken", Message: name + " already maps to " + clip(node, 80) + ".",
		Detail: map[string]any{"department_id": holder.String(), "name": name, "oe_node": node}}
}

// ClearMapping is DELETE /brain/mapping/:department_id: back to automatic
// matching.
func (s *Service) ClearMapping(ctx context.Context, dept uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		name, err := deptName(ctx, tx, dept)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM fos_brain_dept_map WHERE department_id = $1`, dept)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicBrain, Type: "brain.mapping_changed", SubjectKind: "department",
			SubjectID: dept.String(), Summary: name + " is matched to a brain folder automatically again.", Data: map[string]any{"mode": ModeAuto}})
		return err
	})
}

// mappingItem is one department's item on the current read.
func (s *Service) mappingItem(ctx context.Context, dept uuid.UUID) (MappingItem, error) {
	r, err := s.read(ctx)
	if err != nil {
		return MappingItem{}, err
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return MappingItem{}, err
	}
	return st.item(dept), nil
}
