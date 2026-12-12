package brain

import (
	"context"
	"encoding/json"
	"sort"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// CoverageRead is one OE folder a department's skills read.
type CoverageRead struct {
	OENode  string `json:"oe_node"`
	Runs30d int    `json:"runs_30d"`
}

// CoverageItem is one department's row.
type CoverageItem struct {
	DepartmentID  uuid.UUID      `json:"department_id"`
	Name          string         `json:"name"`
	OENode        *string        `json:"oe_node"`
	Mapping       string         `json:"mapping"`
	FilesTotal    *int           `json:"files_total"`
	FilesRecent7d *int           `json:"files_recent_7d"`
	Agents        int            `json:"agents"`
	Skills        int            `json:"skills"`
	Reads         []CoverageRead `json:"reads"`
}

// Coverage is GET /brain/coverage.
type Coverage struct {
	Items []CoverageItem `json:"items"`
}

type coverageCounts struct {
	agents   map[uuid.UUID]int
	skills   map[uuid.UUID]int
	observed map[uuid.UUID]map[string]int // department -> folder -> runs in 30 days
	declared map[uuid.UUID][]string       // department -> frontmatter reads
}

func loadCoverageCounts(ctx context.Context, tx pgx.Tx, since any) (coverageCounts, error) {
	cc := coverageCounts{agents: map[uuid.UUID]int{}, skills: map[uuid.UUID]int{}, observed: map[uuid.UUID]map[string]int{}, declared: map[uuid.UUID][]string{}}
	rows, err := tx.Query(ctx, `SELECT department_id, count(*) FROM fos_agents WHERE state <> 'archived' AND department_id IS NOT NULL GROUP BY 1`)
	if err != nil {
		return cc, err
	}
	for rows.Next() {
		var d uuid.UUID
		var n int
		if err := rows.Scan(&d, &n); err != nil {
			rows.Close()
			return cc, err
		}
		cc.agents[d] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return cc, err
	}
	rows, err = tx.Query(ctx, `
		SELECT a.department_id, count(DISTINCT s.id) FROM fos_agent_skills l
		JOIN fos_agents a ON a.id = l.agent_id JOIN fos_skills s ON s.id = l.skill_id
		WHERE a.state <> 'archived' AND s.status <> 'archived' AND a.department_id IS NOT NULL GROUP BY 1`)
	if err != nil {
		return cc, err
	}
	for rows.Next() {
		var d uuid.UUID
		var n int
		if err := rows.Scan(&d, &n); err != nil {
			rows.Close()
			return cc, err
		}
		cc.skills[d] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return cc, err
	}
	// Observed reads: runs by the department's agents in the window that
	// read each folder (M08's fos_skill_runs.read_nodes; a run that loaded
	// several skills counts once).
	rows, err = tx.Query(ctx, `
		SELECT a.department_id, node, count(DISTINCT r.run_id) FROM fos_skill_runs r
		JOIN fos_agents a ON a.id = r.agent_id, unnest(r.read_nodes) AS node
		WHERE r.at >= $1 AND r.read_nodes IS NOT NULL AND a.department_id IS NOT NULL GROUP BY 1, 2`, since)
	if err != nil {
		return cc, err
	}
	for rows.Next() {
		var d uuid.UUID
		var node string
		var n int
		if err := rows.Scan(&d, &node, &n); err != nil {
			rows.Close()
			return cc, err
		}
		if cc.observed[d] == nil {
			cc.observed[d] = map[string]int{}
		}
		cc.observed[d][node] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return cc, err
	}
	// Declared reads: the frontmatter of each live skill's current version.
	rows, err = tx.Query(ctx, `
		SELECT DISTINCT a.department_id, s.id, v.frontmatter->'reads' FROM fos_agent_skills l
		JOIN fos_agents a ON a.id = l.agent_id JOIN fos_skills s ON s.id = l.skill_id
		JOIN fos_skill_versions v ON v.skill_id = s.id AND v.sha = s.current_sha
		WHERE a.state <> 'archived' AND s.status <> 'archived' AND a.department_id IS NOT NULL AND v.frontmatter ? 'reads'`)
	if err != nil {
		return cc, err
	}
	defer rows.Close()
	for rows.Next() {
		var d, skill uuid.UUID
		var raw []byte
		if err := rows.Scan(&d, &skill, &raw); err != nil {
			return cc, err
		}
		var list []string
		if json.Unmarshal(raw, &list) != nil {
			var one string
			if json.Unmarshal(raw, &one) == nil && one != "" {
				list = []string{one}
			}
		}
		cc.declared[d] = append(cc.declared[d], list...)
	}
	return cc, rows.Err()
}

// Coverage is GET /brain/coverage (W06-21). A count that couldn't be read
// is null, never 0: files with no OE read or an unmapped department, and
// recent files on a snapshot (which holds only 120 pages).
func (s *Service) Coverage(ctx context.Context) (Coverage, error) {
	r, err := s.read(ctx)
	if err != nil {
		return Coverage{}, err
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return Coverage{}, err
	}
	var cc coverageCounts
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		cc, err = loadCoverageCounts(ctx, tx, s.d.Now().Add(-coverageReadWindow))
		return err
	}); err != nil {
		return Coverage{}, err
	}
	c := r.corpus
	out := Coverage{Items: make([]CoverageItem, 0, len(st.depts))}
	for _, d := range st.depts {
		res := st.m.res[d.ID]
		it := CoverageItem{DepartmentID: d.ID, Name: d.Name, Mapping: res.Source, FilesTotal: filesTotal(st.m, c, st.pl, d.ID),
			Agents: cc.agents[d.ID], Skills: cc.skills[d.ID], Reads: []CoverageRead{}}
		if it.Mapping == "" {
			it.Mapping = MapNone
		}
		if res.Node != "" {
			n := res.Node
			it.OENode = &n
			if c != nil && c.complete {
				recent := st.pl.recent[d.ID]
				it.FilesRecent7d = &recent
			}
		}
		runs := map[string]int{}
		for node, n := range cc.observed[d.ID] {
			runs[node] = n
		}
		for _, node := range cc.declared[d.ID] {
			if _, ok := runs[node]; !ok && node != "" {
				runs[node] = 0
			}
		}
		for node, n := range runs {
			it.Reads = append(it.Reads, CoverageRead{OENode: node, Runs30d: n})
		}
		sort.Slice(it.Reads, func(i, j int) bool {
			if it.Reads[i].Runs30d != it.Reads[j].Runs30d {
				return it.Reads[i].Runs30d > it.Reads[j].Runs30d
			}
			return it.Reads[i].OENode < it.Reads[j].OENode
		})
		if len(it.Reads) > CoverageReadsTop {
			it.Reads = it.Reads[:CoverageReadsTop]
		}
		out.Items = append(out.Items, it)
	}
	return out, nil
}
