package brain

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ---- snapshots (migration 195) ----

type snapshot struct {
	at       time.Time
	status   string
	degraded []string
	warnings []string
	release  json.RawMessage
	stats    Stats
	know     *Knowledge
	signals  *int64
}

// saveSnapshot replaces the workspace's snapshot with a good live read.
func (s *Service) saveSnapshot(ctx context.Context, oeStatus string, r *reading) error {
	if s.d.DB == nil {
		return nil
	}
	if oeStatus != "degraded" {
		oeStatus = "up"
	}
	stats, _ := json.Marshal(r.stats)
	know, err := json.Marshal(r.know)
	if err != nil {
		return err
	}
	if len(know) > 2<<20 {
		know = []byte(`{}`)
	}
	rel := r.state.Release
	if len(rel) == 0 || string(rel) == "null" {
		rel = json.RawMessage(`{}`)
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := platform.ScopeFrom(ctx)
		_, err := tx.Exec(ctx, `
			INSERT INTO fos_oe_snapshots (workspace_id, captured_at, oe_status, degraded, warnings, release, stats, graph, signals, content_key)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (workspace_id) DO UPDATE SET captured_at = EXCLUDED.captured_at, oe_status = EXCLUDED.oe_status,
				degraded = EXCLUDED.degraded, warnings = EXCLUDED.warnings, release = EXCLUDED.release, stats = EXCLUDED.stats,
				graph = EXCLUDED.graph, signals = EXCLUDED.signals, content_key = EXCLUDED.content_key`,
			sc.WorkspaceID, r.at.UTC(), oeStatus, nonNil(r.state.Degraded), nonNil(r.state.Warnings), rel, stats, know, r.stats.Signals,
			r.know.LatestModified)
		return err
	})
}

// loadSnapshot reads the workspace's snapshot (nil when there is none).
func (s *Service) loadSnapshot(ctx context.Context) (*snapshot, error) {
	if s.d.DB == nil {
		return nil, nil
	}
	var sn snapshot
	var stats, know []byte
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT captured_at, oe_status, degraded, warnings, release, stats, graph, signals FROM fos_oe_snapshots`).
			Scan(&sn.at, &sn.status, &sn.degraded, &sn.warnings, &sn.release, &stats, &know, &sn.signals)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(stats, &sn.stats)
	var k Knowledge
	if json.Unmarshal(know, &k) == nil && k.Pages != nil {
		sn.know = &k
	}
	sn.degraded, sn.warnings = nonNil(sn.degraded), nonNil(sn.warnings)
	return &sn, nil
}

func nonNil(xs []string) []string {
	if xs == nil {
		return []string{}
	}
	return xs
}

// ---- ingests (migration 196) ----

const ingestCols = `id, kind, title, source_url, filename, mime, bytes, storage_key, oe_node, oe_signal_id, status,
	error_code, error_message, created_by, created_at, finished_at`

func scanIngest(row pgx.Row) (Ingest, error) {
	var in Ingest
	err := row.Scan(&in.ID, &in.Kind, &in.Title, &in.SourceURL, &in.Filename, &in.Mime, &in.Bytes, &in.storageKey, &in.OENode,
		&in.OESignalID, &in.Status, &in.ErrorCode, &in.ErrorMessage, &in.CreatedBy, &in.CreatedAt, &in.FinishedAt)
	return in, err
}

func insertIngest(ctx context.Context, tx pgx.Tx, ws uuid.UUID, in Ingest) (Ingest, error) {
	return scanIngest(tx.QueryRow(ctx, `
		INSERT INTO fos_brain_ingests (id, workspace_id, kind, title, source_url, filename, mime, bytes, storage_key, oe_node, status, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'sending', $11)
		RETURNING `+ingestCols,
		in.ID, ws, in.Kind, in.Title, in.SourceURL, in.Filename, in.Mime, in.Bytes, in.storageKey, in.OENode, in.CreatedBy))
}

func getIngest(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Ingest, error) {
	in, err := scanIngest(tx.QueryRow(ctx, `SELECT `+ingestCols+` FROM fos_brain_ingests WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return in, platform.NotFound()
	}
	return in, err
}

// finishIngest records the outcome.
func finishIngest(ctx context.Context, tx pgx.Tx, id uuid.UUID, status string, signal, code, msg *string, at time.Time) (Ingest, error) {
	return scanIngest(tx.QueryRow(ctx, `
		UPDATE fos_brain_ingests SET status = $2, oe_signal_id = coalesce($3, oe_signal_id), error_code = $4, error_message = $5,
			finished_at = CASE WHEN $2 = 'sending' THEN NULL ELSE $6::timestamptz END
		WHERE id = $1 RETURNING `+ingestCols, id, status, signal, code, msg, at))
}

func listIngests(ctx context.Context, tx pgx.Tx, status string, before *time.Time, beforeID *uuid.UUID, limit int) ([]Ingest, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+ingestCols+` FROM fos_brain_ingests
		WHERE ($1 = '' OR status = $1)
		  AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
		ORDER BY created_at DESC, id DESC LIMIT $4`, status, before, beforeID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Ingest
	for rows.Next() {
		in, err := scanIngest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, in)
	}
	return out, rows.Err()
}

// ---- asks (migration 197; private to the asker by RLS) ----

const askCols = `id, question, answer, rag_source, sources, used, model, status, error_code, error_message, usage_event_id, elapsed_ms, created_at`

func scanAsk(row pgx.Row) (Ask, error) {
	var a Ask
	var sources, used []byte
	err := row.Scan(&a.ID, &a.Question, &a.Answer, &a.RagSource, &sources, &used, &a.Model, &a.Status, &a.ErrorCode, &a.ErrorMessage,
		&a.UsageEventID, &a.ElapsedMS, &a.CreatedAt)
	if err != nil {
		return a, err
	}
	_ = json.Unmarshal(sources, &a.Sources)
	_ = json.Unmarshal(used, &a.Used)
	if a.Sources == nil {
		a.Sources = []Source{}
	}
	if a.Used.Used == nil {
		a.Used.Used = []int{}
	}
	if a.Used.Dropped == nil {
		a.Used.Dropped = []int{}
	}
	a.Stream = streamPath(a.ID)
	return a, nil
}

func streamPath(id uuid.UUID) string { return "/api/v1/fos/brain/asks/" + id.String() + "/stream" }

func insertAsk(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user, question string) (Ask, error) {
	return scanAsk(tx.QueryRow(ctx, `
		INSERT INTO fos_brain_asks (workspace_id, user_id, question) VALUES ($1, $2, $3) RETURNING `+askCols, ws, user, question))
}

func getAsk(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Ask, error) {
	a, err := scanAsk(tx.QueryRow(ctx, `SELECT `+askCols+` FROM fos_brain_asks WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, platform.NotFound()
	}
	return a, err
}

// askUpdate is the final state of an ask.
type askUpdate struct {
	status    string
	answer    string
	ragSource *string
	sources   []Source
	used      Used
	model     *string
	code, msg *string
	usageID   *uuid.UUID
	elapsedMS int
}

func finishAsk(ctx context.Context, tx pgx.Tx, id uuid.UUID, u askUpdate) (Ask, error) {
	if u.sources == nil {
		u.sources = []Source{}
	}
	src, _ := json.Marshal(u.sources)
	used, _ := json.Marshal(u.used)
	a, err := scanAsk(tx.QueryRow(ctx, `
		UPDATE fos_brain_asks SET status = $2, answer = $3, rag_source = $4, sources = $5, used = $6, model = $7,
			error_code = $8, error_message = $9, usage_event_id = $10, elapsed_ms = $11
		WHERE id = $1 AND status = 'streaming' RETURNING `+askCols,
		id, u.status, u.answer, u.ragSource, src, used, u.model, u.code, u.msg, u.usageID, u.elapsedMS))
	if errors.Is(err, pgx.ErrNoRows) {
		return getAsk(ctx, tx, id)
	}
	return a, err
}

func listAsks(ctx context.Context, tx pgx.Tx, before *time.Time, beforeID *uuid.UUID, limit int) ([]Ask, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+askCols+` FROM fos_brain_asks
		WHERE user_id = current_setting('app.user_id', true)
		  AND ($1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid))
		ORDER BY created_at DESC, id DESC LIMIT $3`, before, beforeID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Ask
	for rows.Next() {
		a, err := scanAsk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ---- the org part of the knowledge view (§6.3) ----

type orgDept struct {
	ID       uuid.UUID
	Name     string
	Slug     string
	Tagline  *string
	Colour   *string
	Position int
}

type orgAgent struct {
	ID         uuid.UUID
	Slug       string
	Name       string
	Role       string
	DeptID     *uuid.UUID
	Tier       string
	ReportsTo  *uuid.UUID
	Charter    string
	Instr      string
	ModelRole  string
	ModelOver  *string
	ComputerID *uuid.UUID
	OwnerID    *string
	State      string
	Builtin    *string
	LastRunAt  *time.Time
	LastRunOK  *bool
	Tools      []string
	Running    bool
}

type orgPerson struct {
	DeptID uuid.UUID
	UserID string
	Title  string
	Name   *string
	Email  *string
}

type org struct {
	depts  []orgDept
	agents []orgAgent
	people []orgPerson
}

func loadOrg(ctx context.Context, tx pgx.Tx) (org, error) {
	var o org
	rows, err := tx.Query(ctx, `SELECT id, name, slug, tagline, colour_token, position FROM fos_departments ORDER BY position, name, id`)
	if err != nil {
		return o, err
	}
	for rows.Next() {
		var d orgDept
		if err := rows.Scan(&d.ID, &d.Name, &d.Slug, &d.Tagline, &d.Colour, &d.Position); err != nil {
			rows.Close()
			return o, err
		}
		o.depts = append(o.depts, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return o, err
	}

	rows, err = tx.Query(ctx, `
		SELECT a.id, a.slug, a.name, a.role, a.department_id, a.tier, a.reports_to, a.charter, a.instructions, a.model_role,
			a.model_override, a.computer_id, a.owner_user_id, a.state, a.builtin_key, a.last_run_at, a.last_run_ok,
			coalesce((SELECT array_agg(t.tool_name ORDER BY t.tool_name) FROM fos_agent_tools t WHERE t.agent_id = a.id), '{}'),
			EXISTS (SELECT 1 FROM fos_agent_runs r WHERE r.agent_id = a.id AND r.status IN ('queued', 'running', 'waiting_approval'))
		FROM fos_agents a WHERE a.state <> 'archived' ORDER BY a.name, a.id`)
	if err != nil {
		return o, err
	}
	for rows.Next() {
		var a orgAgent
		if err := rows.Scan(&a.ID, &a.Slug, &a.Name, &a.Role, &a.DeptID, &a.Tier, &a.ReportsTo, &a.Charter, &a.Instr, &a.ModelRole,
			&a.ModelOver, &a.ComputerID, &a.OwnerID, &a.State, &a.Builtin, &a.LastRunAt, &a.LastRunOK, &a.Tools, &a.Running); err != nil {
			rows.Close()
			return o, err
		}
		o.agents = append(o.agents, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return o, err
	}

	rows, err = tx.Query(ctx, `
		SELECT p.department_id, p.user_id, p.title, u.name, u.email
		FROM fos_department_people p LEFT JOIN "user" u ON u.id = p.user_id
		ORDER BY coalesce(u.name, u.email, p.user_id), p.user_id`)
	if err != nil {
		return o, err
	}
	defer rows.Close()
	for rows.Next() {
		var p orgPerson
		if err := rows.Scan(&p.DeptID, &p.UserID, &p.Title, &p.Name, &p.Email); err != nil {
			return o, err
		}
		o.people = append(o.people, p)
	}
	return o, rows.Err()
}
