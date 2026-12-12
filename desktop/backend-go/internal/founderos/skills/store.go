package skills

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// All SQL lives here (SPEC §6.1). Every function takes the tx that
// platform.WithWorkspaceTx opened, so RLS applies as fos_app.

// row is one fos_skills row.
type row struct {
	ID           uuid.UUID
	Slug         string
	Name         string
	Description  string
	Domain       string
	Group        string
	Status       string
	CurrentSHA   string
	Source       string
	OEState      string
	OESignalID   *string
	OEIndexedSHA *string
	OEError      *string
	OEAttempts   int
	OERetryAt    *time.Time
	CreatedBy    *string
	CreatedAt    time.Time
	UpdatedAt    time.Time
	// W07-12 (migration 243): when the skill first existed, from an
	// import's file times (OriginApprox), and when it was archived.
	OriginCreatedAt *time.Time
	OriginApprox    bool
	ArchivedAt      *time.Time
}

// appearedAt is coalesce(origin_created_at, created_at), as the timeline
// and view=skills read it.
func (x row) appearedAt() time.Time {
	if x.OriginCreatedAt != nil {
		return *x.OriginCreatedAt
	}
	return x.CreatedAt
}

const skillCols = `s.id, s.slug, s.name, s.description, s.domain, s.group_name, s.status, s.current_sha, s.source,
	s.oe_state, s.oe_signal_id, s.oe_indexed_sha, s.oe_error, s.oe_attempts, s.oe_retry_at, s.created_by, s.created_at, s.updated_at,
	s.origin_created_at, s.origin_approx, s.archived_at`

// dest is the scan targets for skillCols, in order; a query selecting
// more columns appends its own.
func (x *row) dest(more ...any) []any {
	return append([]any{&x.ID, &x.Slug, &x.Name, &x.Description, &x.Domain, &x.Group, &x.Status, &x.CurrentSHA, &x.Source,
		&x.OEState, &x.OESignalID, &x.OEIndexedSHA, &x.OEError, &x.OEAttempts, &x.OERetryAt, &x.CreatedBy, &x.CreatedAt, &x.UpdatedAt,
		&x.OriginCreatedAt, &x.OriginApprox, &x.ArchivedAt}, more...)
}

func scanRow(r pgx.Row) (row, error) {
	var x row
	err := r.Scan(x.dest()...)
	return x, err
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return platform.NotFound()
	}
	return err
}

func getBySlug(ctx context.Context, tx pgx.Tx, slug string, lock bool) (row, error) {
	q := `SELECT ` + skillCols + ` FROM fos_skills s WHERE s.slug = $1`
	if lock {
		q += ` FOR UPDATE`
	}
	x, err := scanRow(tx.QueryRow(ctx, q, slug))
	return x, notFound(err)
}

func getByID(ctx context.Context, tx pgx.Tx, id uuid.UUID) (row, error) {
	x, err := scanRow(tx.QueryRow(ctx, `SELECT `+skillCols+` FROM fos_skills s WHERE s.id = $1`, id))
	return x, notFound(err)
}

func slugTaken(ctx context.Context, tx pgx.Tx, slug string) (bool, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_skills WHERE slug = $1`, slug).Scan(&n)
	return n > 0, err
}

func insertSkill(ctx context.Context, tx pgx.Tx, ws uuid.UUID, x row) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_skills (id, workspace_id, slug, name, description, domain, group_name, status, current_sha, source, oe_state, created_by, created_at, updated_at,
		origin_created_at, origin_approx)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15)`,
		x.ID, ws, x.Slug, x.Name, x.Description, x.Domain, x.Group, x.Status, x.CurrentSHA, x.Source, x.OEState, x.CreatedBy, x.CreatedAt,
		x.OriginCreatedAt, x.OriginApprox)
	return err
}

// insertVersion adds a version unless (skill, sha) exists; it reports
// whether a row was written.
func insertVersion(ctx context.Context, tx pgx.Tx, ws, skill uuid.UUID, sha, body string, fm map[string]any, files []File, by *string, at time.Time) (bool, error) {
	fmj, err := json.Marshal(fm)
	if err != nil {
		return false, err
	}
	fj, err := json.Marshal(files)
	if err != nil {
		return false, err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO fos_skill_versions (workspace_id, skill_id, sha, body, frontmatter, files, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (skill_id, sha) DO NOTHING`, ws, skill, sha, body, fmj, fj, by, at)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// setCurrent points a skill at a version and queues it for indexing.
func setCurrent(ctx context.Context, tx pgx.Tx, id uuid.UUID, sha, name, description string, p Placement, oeState string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skills SET current_sha = $2, name = $3, description = $4, domain = $5, group_name = $6,
		oe_state = $7, oe_error = NULL, oe_attempts = 0, oe_retry_at = NULL WHERE id = $1`, id, sha, name, description, p.Domain, p.Group, oeState)
	return err
}

// setStatus changes a skill's status. Archiving stamps archived_at and any
// other status clears it, in the same statement (W07-12).
func setStatus(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skills SET status = $2,
		archived_at = CASE WHEN $2 = 'archived' THEN $3::timestamptz ELSE NULL END WHERE id = $1`, id, status, at)
	return err
}

type versionRow struct {
	SHA         string
	Body        string
	Frontmatter map[string]any
	Files       []File
	CreatedBy   *string
	CreatedAt   time.Time
}

func scanVersion(r pgx.Row) (versionRow, error) {
	var v versionRow
	var fm, files []byte
	if err := r.Scan(&v.SHA, &v.Body, &fm, &files, &v.CreatedBy, &v.CreatedAt); err != nil {
		return v, err
	}
	v.Frontmatter = map[string]any{}
	_ = json.Unmarshal(fm, &v.Frontmatter)
	_ = json.Unmarshal(files, &v.Files)
	if v.Files == nil {
		v.Files = []File{}
	}
	return v, nil
}

// getVersion finds a version by its full sha or a prefix of at least 12.
func getVersion(ctx context.Context, tx pgx.Tx, skill uuid.UUID, sha string) (versionRow, error) {
	sha = strings.ToLower(strings.TrimSpace(sha))
	if len(sha) < 12 || len(sha) > 64 || strings.Trim(sha, "0123456789abcdef") != "" {
		return versionRow{}, platform.NotFound()
	}
	v, err := scanVersion(tx.QueryRow(ctx, `SELECT sha, body, frontmatter, files, created_by, created_at FROM fos_skill_versions
		WHERE skill_id = $1 AND sha LIKE $2 || '%' ORDER BY created_at DESC LIMIT 1`, skill, sha))
	return v, notFound(err)
}

func listVersions(ctx context.Context, tx pgx.Tx, skill uuid.UUID) ([]versionRow, error) {
	rows, err := tx.Query(ctx, `SELECT sha, '' AS body, frontmatter, files, created_by, created_at FROM fos_skill_versions
		WHERE skill_id = $1 ORDER BY created_at DESC, sha`, skill)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []versionRow
	for rows.Next() {
		v, err := scanVersion(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// ListFilter is GET /skills's query.
type ListFilter struct {
	Q       string
	Group   string // Domain/Group
	Status  string // draft | live | archived | all; empty: not archived
	AgentID *uuid.UUID
	Unused  bool
}

type summaryRow struct {
	row
	agents  int
	runs30  int
	lastRun *time.Time
}

func listSkills(ctx context.Context, tx pgx.Tx, f ListFilter, since time.Time, after string, limit int) ([]summaryRow, error) {
	q := `SELECT ` + skillCols + `,
		(SELECT count(*) FROM fos_agent_skills l JOIN fos_agents a ON a.id = l.agent_id AND a.state <> 'archived' WHERE l.skill_id = s.id),
		(SELECT count(*) FROM fos_skill_runs r WHERE r.skill_id = s.id AND r.at >= $1),
		(SELECT max(r.at) FROM fos_skill_runs r WHERE r.skill_id = s.id)
		FROM fos_skills s WHERE true`
	args := []any{since}
	add := func(cond string, v any) {
		args = append(args, v)
		q += fmt.Sprintf(" AND "+cond, len(args))
	}
	switch f.Status {
	case "", "active":
		q += ` AND s.status <> 'archived'`
	case "all":
	default:
		add("s.status = $%d", f.Status)
	}
	if f.Q != "" {
		add("(s.slug ILIKE '%%' || $%[1]d || '%%' OR s.name ILIKE '%%' || $%[1]d || '%%' OR s.description ILIKE '%%' || $%[1]d || '%%')", f.Q)
	}
	if f.Group != "" {
		if p, err := ParsePlacement(f.Group); err == nil {
			add("s.domain = $%d", p.Domain)
			add("s.group_name = $%d", p.Group)
		} else {
			q += ` AND false`
		}
	}
	if f.AgentID != nil {
		add("EXISTS (SELECT 1 FROM fos_agent_skills l WHERE l.skill_id = s.id AND l.agent_id = $%d)", *f.AgentID)
	}
	if f.Unused {
		q += ` AND NOT EXISTS (SELECT 1 FROM fos_agent_skills l JOIN fos_agents a ON a.id = l.agent_id AND a.state <> 'archived' WHERE l.skill_id = s.id)`
	}
	if after != "" {
		add("s.slug > $%d", after)
	}
	q += " ORDER BY s.slug"
	if limit > 0 {
		args = append(args, limit)
		q += fmt.Sprintf(" LIMIT $%d", len(args))
	}
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []summaryRow
	for rows.Next() {
		var x summaryRow
		if err := rows.Scan(x.dest(&x.agents, &x.runs30, &x.lastRun)...); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func listGroups(ctx context.Context, tx pgx.Tx) ([]Group, error) {
	rows, err := tx.Query(ctx, `SELECT domain, group_name, count(*) FROM fos_skills WHERE status <> 'archived'
		GROUP BY domain, group_name ORDER BY domain, group_name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Group{}
	for rows.Next() {
		var g Group
		if err := rows.Scan(&g.Domain, &g.Group, &g.Count); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func catalog(ctx context.Context, tx pgx.Tx) ([]CatalogSkill, error) {
	rows, err := tx.Query(ctx, `SELECT slug, name, description, domain, group_name FROM fos_skills WHERE status <> 'archived' ORDER BY slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CatalogSkill
	for rows.Next() {
		var c CatalogSkill
		if err := rows.Scan(&c.Slug, &c.Name, &c.Description, &c.Domain, &c.Group); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// ---- links ----

func agentExists(ctx context.Context, tx pgx.Tx, id uuid.UUID) (string, string, error) {
	var name, slug string
	err := tx.QueryRow(ctx, `SELECT name, slug FROM fos_agents WHERE id = $1 AND state <> 'archived'`, id).Scan(&name, &slug)
	return name, slug, notFound(err)
}

// findAgent resolves an agent by id, slug or exact name (case folded).
func findAgent(ctx context.Context, tx pgx.Tx, ref string) (uuid.UUID, error) {
	ref = strings.TrimSpace(ref)
	if id, err := uuid.Parse(ref); err == nil {
		_, _, err := agentExists(ctx, tx, id)
		return id, err
	}
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT id FROM fos_agents WHERE state <> 'archived' AND (slug = $1 OR lower(name) = lower($1)) ORDER BY slug = $1 DESC LIMIT 1`, ref).Scan(&id)
	return id, notFound(err)
}

func insertLink(ctx context.Context, tx pgx.Tx, ws, agent, skill uuid.UUID, pinned *string, by *string) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO fos_agent_skills (workspace_id, agent_id, skill_id, pinned_sha, added_by) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (agent_id, skill_id) DO NOTHING`, ws, agent, skill, pinned, by)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func deleteLink(ctx context.Context, tx pgx.Tx, agent, skill uuid.UUID) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_agent_skills WHERE agent_id = $1 AND skill_id = $2`, agent, skill)
	return tag.RowsAffected() == 1, err
}

func usedBy(ctx context.Context, tx pgx.Tx, skill uuid.UUID) ([]UsedBy, error) {
	rows, err := tx.Query(ctx, `SELECT a.id, a.name, a.slug, l.pinned_sha FROM fos_agent_skills l JOIN fos_agents a ON a.id = l.agent_id
		WHERE l.skill_id = $1 AND a.state <> 'archived' ORDER BY a.name, a.id`, skill)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UsedBy{}
	for rows.Next() {
		var u UsedBy
		if err := rows.Scan(&u.AgentID, &u.Name, &u.Slug, &u.PinnedSHA); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// agentSkillRow is one linked skill of an agent, with its 30-day runs.
type agentSkillRow struct {
	row
	pinned *string
	runs   int
}

func skillsOfAgent(ctx context.Context, tx pgx.Tx, agent uuid.UUID, since time.Time) ([]agentSkillRow, error) {
	rows, err := tx.Query(ctx, `SELECT `+skillCols+`, l.pinned_sha,
		(SELECT count(*) FROM fos_skill_runs r WHERE r.skill_id = s.id AND r.at >= $2)
		FROM fos_agent_skills l JOIN fos_skills s ON s.id = l.skill_id
		WHERE l.agent_id = $1 AND s.status <> 'archived' ORDER BY 2`, agent, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []agentSkillRow
	for rows.Next() {
		var x agentSkillRow
		if err := rows.Scan(x.dest(&x.pinned, &x.runs)...); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// linkFor is the (agent, skill) link with the skill row, for skills_load.
func linkFor(ctx context.Context, tx pgx.Tx, agent uuid.UUID, slug string) (row, *string, error) {
	r := tx.QueryRow(ctx, `SELECT `+skillCols+`, l.pinned_sha FROM fos_agent_skills l JOIN fos_skills s ON s.id = l.skill_id
		WHERE l.agent_id = $1 AND s.slug = $2`, agent, slug)
	var x row
	var pinned *string
	err := r.Scan(x.dest(&pinned)...)
	return x, pinned, notFound(err)
}

func linkCounts(ctx context.Context, tx pgx.Tx) (map[uuid.UUID]int, error) {
	rows, err := tx.Query(ctx, `SELECT l.agent_id, count(*) FROM fos_agent_skills l JOIN fos_skills s ON s.id = l.skill_id
		WHERE s.status <> 'archived' GROUP BY l.agent_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID]int{}
	for rows.Next() {
		var id uuid.UUID
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		out[id] = n
	}
	return out, rows.Err()
}

// ---- dependencies ----

type depRow struct {
	Skill, BuildsOn uuid.UUID
	Source          string
}

func allDeps(ctx context.Context, tx pgx.Tx) ([]depRow, error) {
	rows, err := tx.Query(ctx, `SELECT skill_id, builds_on_id, source FROM fos_skill_deps ORDER BY skill_id, builds_on_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []depRow
	for rows.Next() {
		var d depRow
		if err := rows.Scan(&d.Skill, &d.BuildsOn, &d.Source); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func insertDep(ctx context.Context, tx pgx.Tx, ws, skill, buildsOn uuid.UUID, source string) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO fos_skill_deps (workspace_id, skill_id, builds_on_id, source) VALUES ($1, $2, $3, $4)
		ON CONFLICT (skill_id, builds_on_id) DO NOTHING`, ws, skill, buildsOn, source)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func deleteDep(ctx context.Context, tx pgx.Tx, skill, buildsOn uuid.UUID) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_skill_deps WHERE skill_id = $1 AND builds_on_id = $2`, skill, buildsOn)
	return tag.RowsAffected() == 1, err
}

func deleteFrontmatterDeps(ctx context.Context, tx pgx.Tx, skill uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_skill_deps WHERE skill_id = $1 AND source = 'frontmatter'`, skill)
	return err
}

func depSlugs(ctx context.Context, tx pgx.Tx, skill uuid.UUID) (buildsOn, usedIn []string, err error) {
	buildsOn, usedIn = []string{}, []string{}
	rows, err := tx.Query(ctx, `SELECT 'b', s.slug FROM fos_skill_deps d JOIN fos_skills s ON s.id = d.builds_on_id WHERE d.skill_id = $1
		UNION ALL SELECT 'u', s.slug FROM fos_skill_deps d JOIN fos_skills s ON s.id = d.skill_id WHERE d.builds_on_id = $1 ORDER BY 1, 2`, skill)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, slug string
		if err := rows.Scan(&k, &slug); err != nil {
			return nil, nil, err
		}
		if k == "b" {
			buildsOn = append(buildsOn, slug)
		} else {
			usedIn = append(usedIn, slug)
		}
	}
	return buildsOn, usedIn, rows.Err()
}

// slugIDs maps every skill slug to its id and status.
func slugIDs(ctx context.Context, tx pgx.Tx) (map[string]uuid.UUID, map[uuid.UUID]string, error) {
	rows, err := tx.Query(ctx, `SELECT id, slug FROM fos_skills`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	ids, slugs := map[string]uuid.UUID{}, map[uuid.UUID]string{}
	for rows.Next() {
		var id uuid.UUID
		var s string
		if err := rows.Scan(&id, &s); err != nil {
			return nil, nil, err
		}
		ids[s], slugs[id] = id, s
	}
	return ids, slugs, rows.Err()
}

// ---- runs ----

func insertRun(ctx context.Context, tx pgx.Tx, ws, skill uuid.UUID, sha string, agent, run uuid.UUID, user string, at time.Time) (bool, error) {
	var u *string
	if user != "" {
		u = &user
	}
	tag, err := tx.Exec(ctx, `INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id, user_id, at)
		VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (run_id, skill_id) DO NOTHING`, ws, skill, sha, agent, run, u, at)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func runStats(ctx context.Context, tx pgx.Tx, skill uuid.UUID, now time.Time) (RunStats, error) {
	var st RunStats
	day0 := now.UTC().Truncate(24*time.Hour).AddDate(0, 0, -29)
	err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE at >= $2), count(*) FILTER (WHERE at >= $3), count(*), max(at)
		FROM fos_skill_runs WHERE skill_id = $1`, skill, now.Add(-7*24*time.Hour), now.Add(-30*24*time.Hour)).Scan(&st.D7, &st.D30, &st.Total, &st.LastAt)
	if err != nil {
		return st, err
	}
	st.Daily = make([]int, 30)
	rows, err := tx.Query(ctx, `SELECT floor(extract(epoch FROM (at - $2)) / 86400)::int, count(*) FROM fos_skill_runs
		WHERE skill_id = $1 AND at >= $2 AND at <= $3 GROUP BY 1`, skill, day0, now)
	if err != nil {
		return st, err
	}
	defer rows.Close()
	for rows.Next() {
		var d, n int
		if err := rows.Scan(&d, &n); err != nil {
			return st, err
		}
		if d >= 0 && d < 30 {
			st.Daily[d] = n
		}
	}
	return st, rows.Err()
}

// dailyRuns is every skill's last-30-day series (the graph cards).
func dailyRuns(ctx context.Context, tx pgx.Tx, now time.Time) (map[uuid.UUID][]int, error) {
	day0 := now.UTC().Truncate(24*time.Hour).AddDate(0, 0, -29)
	rows, err := tx.Query(ctx, `SELECT skill_id, floor(extract(epoch FROM (at - $1)) / 86400)::int, count(*) FROM fos_skill_runs
		WHERE at >= $1 AND at <= $2 GROUP BY 1, 2`, day0, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]int{}
	for rows.Next() {
		var id uuid.UUID
		var d, n int
		if err := rows.Scan(&id, &d, &n); err != nil {
			return nil, err
		}
		if out[id] == nil {
			out[id] = make([]int, 30)
		}
		if d >= 0 && d < 30 {
			out[id][d] = n
		}
	}
	return out, rows.Err()
}

// listRuns is the runs of a skill the caller can see (M05 keeps private
// runs private, so the join drops them), newest first.
func listRuns(ctx context.Context, tx pgx.Tx, skill uuid.UUID, before *time.Time, beforeID *uuid.UUID, limit int) ([]RunItem, error) {
	q := `SELECT sr.run_id, a.id, a.name, sr.at, r.ok, sr.version_sha FROM fos_skill_runs sr
		JOIN fos_agent_runs r ON r.id = sr.run_id JOIN fos_agents a ON a.id = sr.agent_id WHERE sr.skill_id = $1`
	args := []any{skill}
	if before != nil && beforeID != nil {
		args = append(args, *before, *beforeID)
		q += ` AND (sr.at, sr.run_id) < ($2, $3)`
	}
	args = append(args, limit)
	q += fmt.Sprintf(` ORDER BY sr.at DESC, sr.run_id DESC LIMIT $%d`, len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RunItem{}
	for rows.Next() {
		var it RunItem
		var sha string
		if err := rows.Scan(&it.RunID, &it.Agent.ID, &it.Agent.Name, &it.At, &it.OK, &sha); err != nil {
			return nil, err
		}
		it.Version = Short(sha)
		it.Href = "/agents?agent=" + it.Agent.ID.String() + "&tab=runs&run=" + it.RunID.String()
		out = append(out, it)
	}
	return out, rows.Err()
}

// ---- OE index state ----

func setIndexed(ctx context.Context, tx pgx.Tx, id uuid.UUID, sha, signal string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skills SET oe_state = 'indexed', oe_signal_id = $3, oe_indexed_sha = $2, oe_error = NULL, oe_retry_at = NULL
		WHERE id = $1 AND current_sha = $2`, id, sha, signal)
	return err
}

func setIndexFailed(ctx context.Context, tx pgx.Tx, id uuid.UUID, sha, msg string, attempts int, retry *time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skills SET oe_state = 'failed', oe_error = $3, oe_attempts = $4, oe_retry_at = $5
		WHERE id = $1 AND current_sha = $2`, id, sha, clip(msg, 2000), attempts, retry)
	return err
}

func setIndexState(ctx context.Context, tx pgx.Tx, id uuid.UUID, state string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skills SET oe_state = $2, oe_error = NULL, oe_attempts = 0, oe_retry_at = NULL WHERE id = $1`, id, state)
	return err
}

func dueForIndex(ctx context.Context, tx pgx.Tx, now time.Time) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM fos_skills WHERE status <> 'archived' AND
		((oe_state = 'failed' AND oe_retry_at IS NOT NULL AND oe_retry_at <= $1) OR (oe_state = 'pending' AND updated_at <= $2))
		ORDER BY updated_at LIMIT 50`, now, now.Add(-2*time.Minute))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ---- imports ----

type importRow struct {
	ID        uuid.UUID
	CreatedBy *string
	Prefix    string
	Report    []byte
	Status    string
	Result    []byte
	ExpiresAt time.Time
	CreatedAt time.Time
}

func insertImport(ctx context.Context, tx pgx.Tx, ws uuid.UUID, im importRow) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_skill_imports (id, workspace_id, created_by, storage_prefix, report, status, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5, 'dry_run', $6, $7)`, im.ID, ws, im.CreatedBy, im.Prefix, im.Report, im.ExpiresAt, im.CreatedAt)
	return err
}

func getImport(ctx context.Context, tx pgx.Tx, id uuid.UUID) (importRow, error) {
	var im importRow
	err := tx.QueryRow(ctx, `SELECT id, created_by, storage_prefix, report, status, result, expires_at, created_at FROM fos_skill_imports
		WHERE id = $1 FOR UPDATE`, id).Scan(&im.ID, &im.CreatedBy, &im.Prefix, &im.Report, &im.Status, &im.Result, &im.ExpiresAt, &im.CreatedAt)
	return im, notFound(err)
}

func finishImport(ctx context.Context, tx pgx.Tx, id uuid.UUID, result []byte) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skill_imports SET status = 'committed', result = $2 WHERE id = $1`, id, result)
	return err
}

func expireImport(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_skill_imports SET status = 'expired' WHERE id = $1 AND status = 'dry_run'`, id)
	return err
}

// ---- the graph ----

type graphAgent struct {
	ID       uuid.UUID
	Slug     string
	Name     string
	Role     string
	Tier     string
	DeptID   *uuid.UUID
	State    string
	LastOK   *bool
	LastRun  *time.Time
	Running  bool
	Builtin  *string
	Position int
}

func graphAgents(ctx context.Context, tx pgx.Tx) ([]graphAgent, error) {
	rows, err := tx.Query(ctx, `SELECT a.id, a.slug, a.name, a.role, a.tier, a.department_id, a.state, a.last_run_ok, a.last_run_at, a.builtin_key,
		EXISTS (SELECT 1 FROM fos_agent_runs r WHERE r.agent_id = a.id AND r.status IN ('queued', 'running', 'waiting_approval'))
		FROM fos_agents a WHERE a.state <> 'archived' ORDER BY a.slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []graphAgent
	for rows.Next() {
		var a graphAgent
		if err := rows.Scan(&a.ID, &a.Slug, &a.Name, &a.Role, &a.Tier, &a.DeptID, &a.State, &a.LastOK, &a.LastRun, &a.Builtin, &a.Running); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

type graphDept struct {
	ID       uuid.UUID
	Name     string
	Slug     string
	Tagline  *string
	Colour   *string
	Position int
}

func graphDepts(ctx context.Context, tx pgx.Tx) ([]graphDept, error) {
	rows, err := tx.Query(ctx, `SELECT id, name, slug, tagline, colour_token, position FROM fos_departments ORDER BY position, name, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []graphDept
	for rows.Next() {
		var d graphDept
		if err := rows.Scan(&d.ID, &d.Name, &d.Slug, &d.Tagline, &d.Colour, &d.Position); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

type graphLink struct {
	Agent, Skill uuid.UUID
	Pinned       *string
}

func graphLinks(ctx context.Context, tx pgx.Tx) ([]graphLink, error) {
	rows, err := tx.Query(ctx, `SELECT agent_id, skill_id, pinned_sha FROM fos_agent_skills ORDER BY agent_id, skill_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []graphLink
	for rows.Next() {
		var l graphLink
		if err := rows.Scan(&l.Agent, &l.Skill, &l.Pinned); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// graphSkills is every skill with its 30-day runs (archived included; the
// builders skip them).
func graphSkills(ctx context.Context, tx pgx.Tx, since time.Time) ([]summaryRow, error) {
	return listSkills(ctx, tx, ListFilter{Status: "all"}, since, "", 0)
}

// readsBySkill is the top observed folders per skill over the window.
func readsBySkill(ctx context.Context, tx pgx.Tx, since time.Time, top int) (map[uuid.UUID][]string, error) {
	rows, err := tx.Query(ctx, `SELECT skill_id, node FROM (
			SELECT skill_id, node, count(*) AS n, row_number() OVER (PARTITION BY skill_id ORDER BY count(*) DESC, node) AS k
			FROM fos_skill_runs, unnest(read_nodes) AS node
			WHERE at >= $1 AND read_nodes IS NOT NULL GROUP BY skill_id, node
		) x WHERE k <= $2 ORDER BY skill_id, k`, since, top)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]string{}
	for rows.Next() {
		var id uuid.UUID
		var node string
		if err := rows.Scan(&id, &node); err != nil {
			return nil, err
		}
		out[id] = append(out[id], node)
	}
	return out, rows.Err()
}

// declaredReads is each current version's frontmatter reads.
func declaredReads(ctx context.Context, tx pgx.Tx) (map[uuid.UUID][]string, error) {
	rows, err := tx.Query(ctx, `SELECT s.id, v.frontmatter->'reads' FROM fos_skills s JOIN fos_skill_versions v ON v.skill_id = s.id AND v.sha = s.current_sha
		WHERE s.status <> 'archived' AND v.frontmatter ? 'reads'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]string{}
	for rows.Next() {
		var id uuid.UUID
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		var list []string
		if json.Unmarshal(raw, &list) != nil {
			var one string
			if json.Unmarshal(raw, &one) == nil && one != "" {
				list = []string{one}
			}
		}
		out[id] = list
	}
	return out, rows.Err()
}

// ---- observed reads ----

type unreadRun struct {
	RunID uuid.UUID
	User  *string
}

func unreadRuns(ctx context.Context, tx pgx.Tx, since time.Time) ([]unreadRun, error) {
	rows, err := tx.Query(ctx, `SELECT run_id, max(user_id) FROM fos_skill_runs WHERE read_nodes IS NULL AND at >= $1 GROUP BY run_id LIMIT 200`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []unreadRun
	for rows.Next() {
		var u unreadRun
		if err := rows.Scan(&u.RunID, &u.User); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// runFinished reports whether the run is over (and visible to the scope).
func runFinished(ctx context.Context, tx pgx.Tx, run uuid.UUID) (bool, bool, error) {
	var status string
	err := tx.QueryRow(ctx, `SELECT status FROM fos_agent_runs WHERE id = $1`, run).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	return true, status == "done" || status == "failed" || status == "cancelled", nil
}

// runReadURIs is every brain item uri the run's brain_search and brain_read
// steps returned or read.
func runReadURIs(ctx context.Context, tx pgx.Tx, run uuid.UUID) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT x.uri FROM fos_run_steps s,
		LATERAL (
			SELECT jsonb_array_elements(CASE WHEN jsonb_typeof(s.result->'results') = 'array' THEN s.result->'results' ELSE '[]'::jsonb END)->>'uri' AS uri
			WHERE s.tool_name = 'brain_search'
			UNION ALL SELECT s.args->>'uri' WHERE s.tool_name = 'brain_read'
		) x
		WHERE s.run_id = $1 AND s.kind = 'tool' AND s.status IN ('ok', 'approved') AND s.tool_name IN ('brain_search', 'brain_read') AND x.uri IS NOT NULL`, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func setReadNodes(ctx context.Context, tx pgx.Tx, run uuid.UUID, nodes []string) error {
	if nodes == nil {
		nodes = []string{}
	}
	_, err := tx.Exec(ctx, `UPDATE fos_skill_runs SET read_nodes = $2 WHERE run_id = $1 AND read_nodes IS NULL`, run, nodes)
	return err
}

// workspacesWithSkills lists workspaces that hold skills (a system sweep
// loops over workspaces; fos_skills is RLS-bound, so it asks the upstream
// workspaces table and checks each one inside its own scope).
func workspaceIDs(ctx context.Context, db platform.Beginner) ([]uuid.UUID, error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	rows, err := tx.Query(ctx, `SELECT id FROM workspaces ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ---- the timeline and view prefs (W07-12, W07-14) ----

// timelineRows is every skill (archived included) that appeared inside
// [from, to], ordered by appeared_at then slug, at most limit rows.
func timelineRows(ctx context.Context, tx pgx.Tx, from, to *time.Time, limit int) ([]TimelineItem, error) {
	rows, err := tx.Query(ctx, `SELECT slug, name, domain, group_name, coalesce(origin_created_at, created_at) AS appeared_at, origin_approx, archived_at
		FROM fos_skills
		WHERE ($1::timestamptz IS NULL OR coalesce(origin_created_at, created_at) >= $1::timestamptz)
		  AND ($2::timestamptz IS NULL OR coalesce(origin_created_at, created_at) <= $2::timestamptz)
		ORDER BY appeared_at, slug
		LIMIT $3`, from, to, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TimelineItem{}
	for rows.Next() {
		var it TimelineItem
		if err := rows.Scan(&it.Slug, &it.Name, &it.Domain, &it.Group, &it.AppearedAt, &it.Approx, &it.ArchivedAt); err != nil {
			return nil, err
		}
		it.AppearedAt = it.AppearedAt.UTC()
		if it.ArchivedAt != nil {
			a := it.ArchivedAt.UTC()
			it.ArchivedAt = &a
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// getViewPrefs is the caller's own row (RLS shows no other); found is false
// when the caller has none.
func getViewPrefs(ctx context.Context, tx pgx.Tx, user string) (ViewPrefs, bool, error) {
	var p ViewPrefs
	err := tx.QueryRow(ctx, `SELECT layout, group_by FROM fos_skills_view_prefs WHERE user_id = $1`, user).Scan(&p.Layout, &p.GroupBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return ViewPrefs{}, false, nil
	}
	return p, err == nil, err
}

// putViewPrefs upserts the caller's own row; a nil field keeps the stored
// value (or the default on a first save).
func putViewPrefs(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string, layout, groupBy *string, at time.Time) (ViewPrefs, error) {
	var p ViewPrefs
	err := tx.QueryRow(ctx, `INSERT INTO fos_skills_view_prefs AS v (workspace_id, user_id, layout, group_by, updated_at)
		VALUES ($1, $2, coalesce($3::text, 'auto'), coalesce($4::text, 'domain'), $5)
		ON CONFLICT (workspace_id, user_id) DO UPDATE
			SET layout = coalesce($3::text, v.layout), group_by = coalesce($4::text, v.group_by), updated_at = $5
		RETURNING layout, group_by`, ws, user, layout, groupBy, at).Scan(&p.Layout, &p.GroupBy)
	return p, err
}
