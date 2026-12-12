package brain_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"time"

	"github.com/google/uuid"
)

// w06Routes are W06's routes (W06-54); TestM07RoleMatrix leaves them to
// TestW06RoleMatrix.
var w06Routes = map[string]bool{
	"GET " + api + "/brain/focus/:department_id":      true,
	"GET " + api + "/brain/learned":                   true,
	"GET " + api + "/brain/coverage":                  true,
	"GET " + api + "/brain/mapping":                   true,
	"PUT " + api + "/brain/mapping/:department_id":    true,
	"DELETE " + api + "/brain/mapping/:department_id": true,
}

// deptSlug makes a department with an exact slug.
func (e *env) deptSlug(tn tenant, name, slug string, pos int) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_departments (workspace_id, name, slug, tagline, colour_token, position)
		VALUES ($1, $2, $3, $2 || ' team', 'chart-2', $4) RETURNING id`, tn.ws, name, slug, pos).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

// skill makes a live skill; reads go in its current version's frontmatter.
func (e *env) skill(tn tenant, slug string, reads ...string) uuid.UUID {
	e.t.Helper()
	h := sha256.Sum256([]byte(tn.ws.String() + slug))
	sha := hex.EncodeToString(h[:])
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, status, current_sha, source)
		VALUES ($1, $2, $3, 'A test skill.', 'General', 'Uncategorised', 'live', $4, 'api') RETURNING id`, tn.ws, slug, "Skill "+slug, sha).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	if len(reads) > 0 {
		e.exec(`INSERT INTO fos_skill_versions (workspace_id, skill_id, sha, body, frontmatter) VALUES ($1, $2, $3, 'body', jsonb_build_object('reads', $4::text[]))`,
			tn.ws, id, sha, reads)
	}
	return id
}

func (e *env) link(tn tenant, agent, skill uuid.UUID) {
	e.t.Helper()
	e.exec(`INSERT INTO fos_agent_skills (workspace_id, agent_id, skill_id) VALUES ($1, $2, $3)`, tn.ws, agent, skill)
}

// skillRun records one finished run of skill by agent that read nodes, at.
func (e *env) skillRun(tn tenant, agent, skill uuid.UUID, at time.Time, nodes ...string) {
	e.t.Helper()
	var run uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) VALUES ($1, $2, 'manual', 'done') RETURNING id`,
		tn.ws, agent).Scan(&run); err != nil {
		e.t.Fatal(err)
	}
	var sha string
	if err := e.pool.QueryRow(context.Background(), `SELECT current_sha FROM fos_skills WHERE id = $1`, skill).Scan(&sha); err != nil {
		e.t.Fatal(err)
	}
	e.exec(`INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id, read_nodes, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		tn.ws, skill, sha, agent, run, nodes, at)
}

// brainMeta is the W06 part of a brain view's meta.
type brainMeta struct {
	View        string `json:"view"`
	Departments []struct {
		ID         string  `json:"id"`
		OENode     *string `json:"oe_node"`
		Mapping    string  `json:"mapping"`
		FilesTotal *int    `json:"files_total"`
		FilesShown int     `json:"files_shown"`
	} `json:"departments"`
	Caps map[string]int `json:"caps"`
	Core *struct {
		PagesTotal  *int `json:"pages_total"`
		PagesInCore *int `json:"pages_in_core"`
	} `json:"core"`
	PagesTotal *int `json:"pages_total"`
	PagesDrawn *int `json:"pages_drawn"`
	OE         struct {
		State string `json:"state"`
	} `json:"oe"`
}

func (m brainMeta) dept(id uuid.UUID) (d struct {
	ID         string  `json:"id"`
	OENode     *string `json:"oe_node"`
	Mapping    string  `json:"mapping"`
	FilesTotal *int    `json:"files_total"`
	FilesShown int     `json:"files_shown"`
}, ok bool) {
	for _, x := range m.Departments {
		if x.ID == id.String() {
			return x, true
		}
	}
	return d, false
}

// view fetches GET /graph?view= as the tenant's member.
func (e *env) view(tn tenant, view string) (payload, brainMeta) {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/graph?view="+view, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var p payload
	r.json(e.t, &p)
	var m struct {
		Meta brainMeta `json:"meta"`
	}
	r.json(e.t, &m)
	return p, m.Meta
}

// pagesOf is the knowledge_page nodes with the given data field value.
func (p payload) pagesWhere(field, value string) []string {
	var out []string
	for _, n := range p.Nodes {
		if n.Kind == "knowledge_page" {
			if v, _ := n.Data[field].(string); v == value {
				out = append(out, n.ID)
			}
		}
	}
	return out
}

func (p payload) childrenOf(parent, kind string) []string {
	var out []string
	for _, n := range p.Nodes {
		if n.Kind == kind && n.ParentID != nil && *n.ParentID == parent {
			out = append(out, n.ID)
		}
	}
	return out
}

// activities is the workspace's activity rows of type typ, oldest first.
func (e *env) activities(tn tenant, typ string) []map[string]any {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT data FROM fos_activity WHERE workspace_id = $1 AND type = $2 ORDER BY id`, tn.ws, typ)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var d map[string]any
		if err := rows.Scan(&d); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, d)
	}
	return out
}
