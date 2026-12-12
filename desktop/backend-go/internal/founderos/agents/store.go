package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// All SQL lives here (SPEC §6.1). Every function takes the tx that
// platform.WithWorkspaceTx opened, so RLS (and the private-row policies)
// apply as fos_app.

// ---- agents ----

const agentCols = `a.id, a.slug, a.name, a.role, a.department_id, a.tier, a.reports_to, a.charter, a.instructions,
	a.model_role, a.model_override, a.computer_id, a.owner_user_id, a.state, a.builtin_key, a.max_steps,
	a.last_run_at, a.last_run_ok, a.created_by, a.created_at, a.updated_at, a.runner, a.harness_preset, a.fallback_runner`

func scanAgent(row pgx.Row) (Agent, error) {
	var a Agent
	err := row.Scan(&a.ID, &a.Slug, &a.Name, &a.Role, &a.DepartmentID, &a.Tier, &a.ReportsTo, &a.Charter, &a.Instructions,
		&a.ModelRole, &a.ModelOverride, &a.ComputerID, &a.OwnerUserID, &a.State, &a.BuiltinKey, &a.MaxSteps,
		&a.LastRunAt, &a.LastRunOK, &a.CreatedBy, &a.CreatedAt, &a.UpdatedAt, &a.Runner, &a.HarnessPreset, &a.FallbackRunner)
	a.Builtin = a.BuiltinKey != nil
	a.Tools, a.Skills = []Grant{}, []any{}
	return a, err
}

func getAgent(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Agent, error) {
	return scanAgent(tx.QueryRow(ctx, `SELECT `+agentCols+` FROM fos_agents a WHERE a.id = $1`, id))
}

func getAgentByBuiltin(ctx context.Context, tx pgx.Tx, key string) (Agent, error) {
	return scanAgent(tx.QueryRow(ctx, `SELECT `+agentCols+` FROM fos_agents a WHERE a.builtin_key = $1`, key))
}

func listAgents(ctx context.Context, tx pgx.Tx, f AgentFilter, after string, limit int) ([]Agent, error) {
	q := `SELECT ` + agentCols + ` FROM fos_agents a WHERE true`
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		q += fmt.Sprintf(" AND "+cond, len(args))
	}
	if f.DepartmentID != nil {
		add("a.department_id = $%d", *f.DepartmentID)
	}
	if f.Q != "" {
		add("(a.name ILIKE '%%' || $%[1]d || '%%' OR a.role ILIKE '%%' || $%[1]d || '%%' OR a.slug ILIKE '%%' || $%[1]d || '%%')", f.Q)
	}
	if after != "" {
		add("a.slug > $%d", after)
	}
	q += " ORDER BY a.slug"
	if limit > 0 {
		args = append(args, limit)
		q += fmt.Sprintf(" LIMIT $%d", len(args))
	}
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Agent
	for rows.Next() {
		a, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func activeAgents(ctx context.Context, tx pgx.Tx) ([]Agent, error) {
	rows, err := tx.Query(ctx, `SELECT `+agentCols+` FROM fos_agents a WHERE a.state = 'active' ORDER BY a.slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Agent
	for rows.Next() {
		a, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

type newAgent struct {
	slug, name, role, tier, charter, instructions, modelRole, state string
	departmentID, reportsTo, computerID                             *uuid.UUID
	modelOverride, ownerUserID, builtinKey, createdBy               *string
	maxSteps                                                        int
	runner, fallbackRunner                                          string  // 2.2 A §3.7
	harnessPreset                                                   *string // 2.2 A §3.8
}

func insertAgent(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newAgent) (Agent, error) {
	return scanAgent(tx.QueryRow(ctx, `
		INSERT INTO fos_agents AS a (workspace_id, slug, name, role, department_id, tier, reports_to, charter, instructions,
			model_role, model_override, computer_id, owner_user_id, state, builtin_key, max_steps, created_by,
			runner, harness_preset, fallback_runner)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
			coalesce(nullif($18, ''), 'native'), $19, coalesce(nullif($20, ''), 'native'))
		RETURNING `+agentCols,
		ws, n.slug, n.name, n.role, n.departmentID, n.tier, n.reportsTo, n.charter, n.instructions,
		n.modelRole, n.modelOverride, n.computerID, n.ownerUserID, n.state, n.builtinKey, n.maxSteps, n.createdBy,
		n.runner, n.harnessPreset, n.fallbackRunner))
}

// insertBuiltin creates a built-in agent unless any unique key is taken
// (a concurrent request made it first): created is false then.
func insertBuiltin(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newAgent) (Agent, bool, error) {
	a, err := scanAgent(tx.QueryRow(ctx, `
		INSERT INTO fos_agents AS a (workspace_id, slug, name, role, tier, charter, instructions, model_role, state, builtin_key, max_steps, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
		ON CONFLICT DO NOTHING
		RETURNING `+agentCols,
		ws, n.slug, n.name, n.role, n.tier, n.charter, n.instructions, n.modelRole, n.state, n.builtinKey, n.maxSteps, n.createdBy))
	if errors.Is(err, pgx.ErrNoRows) {
		return Agent{}, false, nil
	}
	return a, err == nil, err
}

func updateAgent(ctx context.Context, tx pgx.Tx, a Agent) (Agent, error) {
	return scanAgent(tx.QueryRow(ctx, `
		UPDATE fos_agents a SET slug = $2, name = $3, role = $4, department_id = $5, tier = $6, reports_to = $7,
			charter = $8, instructions = $9, model_role = $10, model_override = $11, computer_id = $12,
			owner_user_id = $13, state = $14, max_steps = $15,
			runner = coalesce(nullif($16, ''), runner), harness_preset = $17, fallback_runner = coalesce(nullif($18, ''), fallback_runner)
		WHERE a.id = $1 RETURNING `+agentCols,
		a.ID, a.Slug, a.Name, a.Role, a.DepartmentID, a.Tier, a.ReportsTo, a.Charter, a.Instructions, a.ModelRole,
		a.ModelOverride, a.ComputerID, a.OwnerUserID, a.State, a.MaxSteps, a.Runner, a.HarnessPreset, a.FallbackRunner))
}

func slugTaken(ctx context.Context, tx pgx.Tx, slug string, except uuid.UUID) (bool, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_agents WHERE slug = $1 AND id <> $2`, slug, except).Scan(&n)
	return n > 0, err
}

func departmentVisible(ctx context.Context, tx pgx.Tx, id uuid.UUID) (bool, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_departments WHERE id = $1`, id).Scan(&n)
	return n > 0, err
}

// reportsChain walks reports_to upward from id (at most 64 hops).
func reportsChain(ctx context.Context, tx pgx.Tx, id uuid.UUID) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `
		WITH RECURSIVE up(id, reports_to, depth) AS (
			SELECT id, reports_to, 0 FROM fos_agents WHERE id = $1
			UNION ALL
			SELECT a.id, a.reports_to, up.depth + 1 FROM fos_agents a JOIN up ON a.id = up.reports_to WHERE up.depth < 64
		) SELECT id FROM up ORDER BY depth`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var x uuid.UUID
		if err := rows.Scan(&x); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func setAgentComputer(ctx context.Context, tx pgx.Tx, agent uuid.UUID, computer *uuid.UUID) error {
	tag, err := tx.Exec(ctx, `UPDATE fos_agents SET computer_id = $2 WHERE id = $1`, agent, computer)
	if err == nil && tag.RowsAffected() == 0 {
		return platform.NotFound()
	}
	return err
}

func touchAgentRun(ctx context.Context, tx pgx.Tx, agent uuid.UUID, at time.Time, ok bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_agents SET last_run_at = $2, last_run_ok = $3 WHERE id = $1`, agent, at, ok)
	return err
}

// ---- grants ----

func listGrants(ctx context.Context, tx pgx.Tx, agent uuid.UUID) ([]Grant, error) {
	rows, err := tx.Query(ctx, `SELECT tool_name, auto_approve, locked FROM fos_agent_tools WHERE agent_id = $1 ORDER BY tool_name`, agent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Grant{}
	for rows.Next() {
		var g Grant
		if err := rows.Scan(&g.ToolName, &g.AutoApprove, &g.Locked); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func grantsByAgent(ctx context.Context, tx pgx.Tx) (map[uuid.UUID][]Grant, error) {
	rows, err := tx.Query(ctx, `SELECT agent_id, tool_name, auto_approve, locked FROM fos_agent_tools ORDER BY tool_name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]Grant{}
	for rows.Next() {
		var id uuid.UUID
		var g Grant
		if err := rows.Scan(&id, &g.ToolName, &g.AutoApprove, &g.Locked); err != nil {
			return nil, err
		}
		out[id] = append(out[id], g)
	}
	return out, rows.Err()
}

func replaceGrants(ctx context.Context, tx pgx.Tx, ws, agent uuid.UUID, grants []Grant, by string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM fos_agent_tools WHERE agent_id = $1`, agent); err != nil {
		return err
	}
	for _, g := range grants {
		if _, err := tx.Exec(ctx, `
			INSERT INTO fos_agent_tools (workspace_id, agent_id, tool_name, auto_approve, locked, granted_by)
			VALUES ($1, $2, $3, $4, $5, $6)`, ws, agent, g.ToolName, g.AutoApprove, g.Locked, nullable(by)); err != nil {
			return err
		}
	}
	return nil
}

func addGrant(ctx context.Context, tx pgx.Tx, ws, agent uuid.UUID, g Grant, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_agent_tools (workspace_id, agent_id, tool_name, auto_approve, locked, granted_by)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (agent_id, tool_name) DO UPDATE SET locked = EXCLUDED.locked OR fos_agent_tools.locked,
			auto_approve = CASE WHEN EXCLUDED.locked THEN EXCLUDED.auto_approve ELSE fos_agent_tools.auto_approve END`,
		ws, agent, g.ToolName, g.AutoApprove, g.Locked, nullable(by))
	return err
}

// liveRunAgents are the agents with a run queued or running.
func liveRunAgents(ctx context.Context, tx pgx.Tx) (map[uuid.UUID]bool, error) {
	rows, err := tx.Query(ctx, `SELECT DISTINCT agent_id FROM fos_agent_runs WHERE status IN ('queued', 'running')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID]bool{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

func lastRun(ctx context.Context, tx pgx.Tx, agent uuid.UUID) (*RunSummary, error) {
	var r RunSummary
	err := tx.QueryRow(ctx, `
		SELECT id, status, trigger, ok, summary, started_at, finished_at FROM fos_agent_runs
		WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 1`, agent).
		Scan(&r.ID, &r.Status, &r.Trigger, &r.OK, &r.Summary, &r.StartedAt, &r.FinishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &r, err
}

func agentHasBudget(ctx context.Context, tx pgx.Tx, agent uuid.UUID) (bool, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_budgets WHERE scope_kind = 'agent' AND scope_id = $1`, agent.String()).Scan(&n)
	return n > 0, err
}

// ---- threads ----

const threadCols = `t.id, t.kind, t.agent_id, t.owner_user_id, t.context_key, t.title, t.memory_enabled, t.message_count,
	t.last_message_at, t.last_committed_seq, t.archived_at, t.created_at, t.next_seq,
	ag.id, ag.slug, ag.name, ag.state, ag.builtin_key`

const threadFrom = ` FROM fos_threads t LEFT JOIN fos_agents ag ON ag.id = t.agent_id`

func scanThread(row pgx.Row) (Thread, error) {
	var t Thread
	var aid *uuid.UUID
	var slug, name, state *string
	var key *string
	err := row.Scan(&t.ID, &t.Kind, &t.agentID, &t.OwnerUserID, &t.ContextKey, &t.Title, &t.MemoryEnabled, &t.MessageCount,
		&t.LastMessageAt, &t.LastCommittedSeq, &t.ArchivedAt, &t.CreatedAt, &t.nextSeq,
		&aid, &slug, &name, &state, &key)
	if aid != nil {
		t.Agent = &AgentRef{ID: *aid, Slug: deref(slug), Name: deref(name), State: deref(state), BuiltinKey: key}
	}
	return t, err
}

func getThread(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Thread, error) {
	return scanThread(tx.QueryRow(ctx, `SELECT `+threadCols+threadFrom+` WHERE t.id = $1 AND t.deleted_at IS NULL`, id))
}

func lockThread(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Thread, error) {
	return scanThread(tx.QueryRow(ctx, `SELECT `+threadCols+threadFrom+` WHERE t.id = $1 AND t.deleted_at IS NULL FOR UPDATE OF t`, id))
}

func teamThread(ctx context.Context, tx pgx.Tx, ws uuid.UUID, by string) (Thread, error) {
	if _, err := tx.Exec(ctx, `INSERT INTO fos_threads (workspace_id, kind, title, created_by) VALUES ($1, 'team', 'Team', $2)
		ON CONFLICT (workspace_id) WHERE kind = 'team' DO NOTHING`, ws, nullable(by)); err != nil {
		return Thread{}, err
	}
	return scanThread(tx.QueryRow(ctx, `SELECT `+threadCols+threadFrom+` WHERE t.kind = 'team'`))
}

func findDirect(ctx context.Context, tx pgx.Tx, owner string, agent uuid.UUID, contextKey *string) (Thread, error) {
	return scanThread(tx.QueryRow(ctx, `SELECT `+threadCols+threadFrom+`
		WHERE t.kind = 'direct' AND t.deleted_at IS NULL AND t.owner_user_id = $1 AND t.agent_id = $2
		AND coalesce(t.context_key, '') = coalesce($3, '')`, owner, agent, contextKey))
}

func insertDirect(ctx context.Context, tx pgx.Tx, ws uuid.UUID, owner string, agent uuid.UUID, contextKey *string, title string) (Thread, bool, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key, title, created_by)
		VALUES ($1, 'direct', $2, $3, $4, $5, $3)
		ON CONFLICT (workspace_id, owner_user_id, agent_id, coalesce(context_key, '')) WHERE kind = 'direct' AND deleted_at IS NULL
		DO NOTHING RETURNING id`, ws, agent, owner, contextKey, title).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		t, err := findDirect(ctx, tx, owner, agent, contextKey)
		return t, false, err
	}
	if err != nil {
		return Thread{}, false, err
	}
	t, err := getThread(ctx, tx, id)
	return t, true, err
}

type threadFilter struct {
	kind       string
	agentID    *uuid.UUID
	contextKey *string
}

func listThreads(ctx context.Context, tx pgx.Tx, f threadFilter) ([]Thread, error) {
	q := `SELECT ` + threadCols + `,
		(SELECT left(m.content, 120) FROM fos_messages m WHERE m.thread_id = t.id AND m.hidden_at IS NULL AND m.role IN ('user', 'assistant', 'system', 'receipt') ORDER BY m.seq DESC LIMIT 1),
		(SELECT m.role FROM fos_messages m WHERE m.thread_id = t.id AND m.hidden_at IS NULL ORDER BY m.seq DESC LIMIT 1)` +
		threadFrom + ` WHERE t.deleted_at IS NULL AND t.archived_at IS NULL`
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		q += fmt.Sprintf(" AND "+cond, len(args))
	}
	if f.kind != "" {
		add("t.kind = $%d", f.kind)
	}
	if f.agentID != nil {
		add("t.agent_id = $%d", *f.agentID)
	}
	if f.contextKey != nil {
		add("t.context_key = $%d", *f.contextKey)
	}
	q += ` ORDER BY (t.kind = 'team') DESC, t.last_message_at DESC NULLS LAST, t.created_at DESC LIMIT 200`
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Thread
	for rows.Next() {
		var t Thread
		var aid *uuid.UUID
		var slug, name, state, key, preview *string
		if err := rows.Scan(&t.ID, &t.Kind, &t.agentID, &t.OwnerUserID, &t.ContextKey, &t.Title, &t.MemoryEnabled, &t.MessageCount,
			&t.LastMessageAt, &t.LastCommittedSeq, &t.ArchivedAt, &t.CreatedAt, &t.nextSeq,
			&aid, &slug, &name, &state, &key, &preview, &t.LastRole); err != nil {
			return nil, err
		}
		if aid != nil {
			t.Agent = &AgentRef{ID: *aid, Slug: deref(slug), Name: deref(name), State: deref(state), BuiltinKey: key}
		}
		t.Preview = deref(preview)
		out = append(out, t)
	}
	return out, rows.Err()
}

func updateThread(ctx context.Context, tx pgx.Tx, id uuid.UUID, title *string, memory *bool, archived *bool) error {
	_, err := tx.Exec(ctx, `UPDATE fos_threads SET
		title = coalesce($2, title), memory_enabled = coalesce($3, memory_enabled),
		archived_at = CASE WHEN $4::boolean IS NULL THEN archived_at WHEN $4 THEN coalesce(archived_at, now()) ELSE NULL END
		WHERE id = $1`, id, title, memory, archived)
	return err
}

func softDeleteThread(ctx context.Context, tx pgx.Tx, id uuid.UUID, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_threads SET deleted_at = $2 WHERE id = $1 AND kind = 'direct'`, id, at)
	return err
}

func setCommitted(ctx context.Context, tx pgx.Tx, id uuid.UUID, seq int64) error {
	_, err := tx.Exec(ctx, `UPDATE fos_threads SET last_committed_seq = greatest(last_committed_seq, $2) WHERE id = $1`, id, seq)
	return err
}

// ---- messages ----

const msgCols = `id, thread_id, seq, role, author_user_id, agent_id, run_id, content, parts, routed_agent_id, route_reason,
	route_note, screen_context, status, error_code, error_message, edited_at, created_at`

func scanMessage(row pgx.Row) (Message, error) {
	var m Message
	var sc []byte
	var parts []byte
	err := row.Scan(&m.ID, &m.ThreadID, &m.Seq, &m.Role, &m.AuthorUserID, &m.AgentID, &m.RunID, &m.Content, &parts,
		&m.RoutedAgentID, &m.RouteReason, &m.RouteNote, &sc, &m.Status, &m.ErrorCode, &m.ErrorMessage, &m.EditedAt, &m.CreatedAt)
	if err != nil {
		return m, err
	}
	m.Parts = json.RawMessage(parts)
	if len(m.Parts) == 0 {
		m.Parts = json.RawMessage("[]")
	}
	if len(sc) > 0 && string(sc) != "null" {
		var c ScreenContext
		if json.Unmarshal(sc, &c) == nil {
			if c.SelectedIDs == nil {
				c.SelectedIDs = []string{}
			}
			m.ScreenContext = &c
		}
	}
	return m, nil
}

type newMessage struct {
	id                          uuid.UUID
	role, content, status       string
	author                      *string
	agentID, runID, routedAgent *uuid.UUID
	routeReason, routeNote      *string
	parts                       any
	screen                      *ScreenContext
	errorCode, errorMessage     *string
}

// insertMessage takes the next seq from the (locked) thread.
func insertMessage(ctx context.Context, tx pgx.Tx, ws, thread uuid.UUID, n newMessage) (Message, error) {
	var seq int64
	if err := tx.QueryRow(ctx, `UPDATE fos_threads SET next_seq = next_seq + 1, message_count = message_count + 1, last_message_at = now()
		WHERE id = $1 RETURNING next_seq - 1`, thread).Scan(&seq); err != nil {
		return Message{}, fmt.Errorf("thread seq: %w", err)
	}
	if n.id == uuid.Nil {
		n.id = uuid.New()
	}
	parts := []byte("[]")
	if n.parts != nil {
		b, err := json.Marshal(n.parts)
		if err != nil {
			return Message{}, err
		}
		if string(b) != "null" {
			parts = b
		}
	}
	var screen []byte
	if n.screen != nil {
		screen, _ = json.Marshal(n.screen)
	}
	if n.status == "" {
		n.status = MsgDone
	}
	return scanMessage(tx.QueryRow(ctx, `
		INSERT INTO fos_messages (id, workspace_id, thread_id, seq, role, author_user_id, agent_id, run_id, content, parts,
			routed_agent_id, route_reason, route_note, screen_context, status, error_code, error_message)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
		RETURNING `+msgCols,
		n.id, ws, thread, seq, n.role, n.author, n.agentID, n.runID, n.content, parts, n.routedAgent, n.routeReason, n.routeNote,
		screen, n.status, n.errorCode, n.errorMessage))
}

func getMessage(ctx context.Context, tx pgx.Tx, thread, id uuid.UUID) (Message, error) {
	return scanMessage(tx.QueryRow(ctx, `SELECT `+msgCols+` FROM fos_messages WHERE thread_id = $1 AND id = $2 AND hidden_at IS NULL`, thread, id))
}

func listMessages(ctx context.Context, tx pgx.Tx, thread uuid.UUID, beforeSeq int64, limit int) ([]Message, error) {
	q := `SELECT ` + msgCols + ` FROM fos_messages WHERE thread_id = $1 AND hidden_at IS NULL`
	args := []any{thread}
	if beforeSeq > 0 {
		args = append(args, beforeSeq)
		q += ` AND seq < $2`
	}
	args = append(args, limit)
	q += fmt.Sprintf(` ORDER BY seq DESC LIMIT $%d`, len(args))
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Message
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

func messagesAfter(ctx context.Context, tx pgx.Tx, thread uuid.UUID, afterSeq int64, limit int) ([]Message, error) {
	rows, err := tx.Query(ctx, `SELECT `+msgCols+` FROM fos_messages WHERE thread_id = $1 AND seq > $2 AND hidden_at IS NULL
		ORDER BY seq LIMIT $3`, thread, afterSeq, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Message
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func finishMessage(ctx context.Context, tx pgx.Tx, id uuid.UUID, content, status string, parts any, errCode, errMsg *string) (Message, error) {
	var p []byte
	if parts != nil {
		p, _ = json.Marshal(parts)
	}
	return scanMessage(tx.QueryRow(ctx, `UPDATE fos_messages SET content = $2, status = $3, parts = coalesce($4, parts),
		error_code = $5, error_message = $6 WHERE id = $1 RETURNING `+msgCols, id, content, status, p, errCode, errMsg))
}

func setMessageParts(ctx context.Context, tx pgx.Tx, id uuid.UUID, parts any) (Message, error) {
	p, err := json.Marshal(parts)
	if err != nil {
		return Message{}, err
	}
	return scanMessage(tx.QueryRow(ctx, `UPDATE fos_messages SET parts = $2 WHERE id = $1 RETURNING `+msgCols, id, p))
}

func editMessage(ctx context.Context, tx pgx.Tx, id uuid.UUID, content string, at time.Time) (Message, error) {
	return scanMessage(tx.QueryRow(ctx, `UPDATE fos_messages SET content = $2, edited_at = $3, status = 'sent'
		WHERE id = $1 RETURNING `+msgCols, id, content, at))
}

// hideRepliesAfter hides the assistant and tool rows after seq (an edit
// superseded them). System messages and receipts stay: they record changes.
func hideRepliesAfter(ctx context.Context, tx pgx.Tx, thread uuid.UUID, seq int64, at time.Time) (int64, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_messages SET hidden_at = $3 WHERE thread_id = $1 AND seq > $2
		AND role IN ('assistant', 'tool') AND hidden_at IS NULL`, thread, seq, at)
	return tag.RowsAffected(), err
}

// lastUserMessage is the latest visible user message in the thread.
func lastUserMessage(ctx context.Context, tx pgx.Tx, thread uuid.UUID) (Message, error) {
	return scanMessage(tx.QueryRow(ctx, `SELECT `+msgCols+` FROM fos_messages WHERE thread_id = $1 AND role = 'user' AND hidden_at IS NULL
		ORDER BY seq DESC LIMIT 1`, thread))
}

// ---- runs ----

const runCols = `id, agent_id, thread_id, trigger_message_id, reply_message_id, parent_run_id, trigger, status, model, steps,
	ok, summary, error_code, error_message, tokens_in, tokens_out, cost_cents, created_at, started_at, finished_at,
	routed_reason, created_by, visibility_user_id`

func scanRun(row pgx.Row) (Run, error) {
	var r Run
	var in, out *int64
	var cost *float64
	err := row.Scan(&r.ID, &r.AgentID, &r.ThreadID, &r.TriggerMessageID, &r.ReplyMessageID, &r.ParentRunID, &r.Trigger, &r.Status,
		&r.Model, &r.Steps, &r.OK, &r.Summary, &r.ErrorCode, &r.ErrorMessage, &in, &out, &cost, &r.CreatedAt, &r.StartedAt,
		&r.FinishedAt, &r.routedReason, &r.createdBy, &r.visibility)
	if in != nil || out != nil {
		r.Usage = &Usage{TokensIn: deref(in), TokensOut: deref(out), CostCents: cost}
	}
	return r, err
}

type newRun struct {
	agent                        uuid.UUID
	thread, trigger, parent      *uuid.UUID
	kind, status                 string
	routedReason, by, visibility *string
}

func insertRun(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newRun) (Run, error) {
	return scanRun(tx.QueryRow(ctx, `
		INSERT INTO fos_agent_runs (workspace_id, agent_id, thread_id, trigger_message_id, parent_run_id, trigger, status,
			routed_reason, created_by, visibility_user_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING `+runCols,
		ws, n.agent, n.thread, n.trigger, n.parent, n.kind, n.status, n.routedReason, n.by, n.visibility))
}

func getRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Run, error) {
	return scanRun(tx.QueryRow(ctx, `SELECT `+runCols+` FROM fos_agent_runs WHERE id = $1`, id))
}

// startRun moves a queued run to running (false when it was cancelled meanwhile).
func startRun(ctx context.Context, tx pgx.Tx, id uuid.UUID, at time.Time, model string) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_agent_runs SET status = 'running', started_at = $2, model = $3
		WHERE id = $1 AND status = 'queued'`, id, at, model)
	return tag.RowsAffected() == 1, err
}

type runEnd struct {
	status              string
	ok                  *bool
	steps               int
	summary             string
	errCode, errMsg     *string
	tokensIn, tokensOut *int64
	cost                *float64
	reply               *uuid.UUID
	model               string
}

func finishRun(ctx context.Context, tx pgx.Tx, id uuid.UUID, at time.Time, e runEnd) (Run, error) {
	return scanRun(tx.QueryRow(ctx, `
		UPDATE fos_agent_runs SET status = $2, ok = $3, steps = $4, summary = $5, error_code = $6, error_message = $7,
			tokens_in = $8, tokens_out = $9, cost_cents = $10, reply_message_id = coalesce($11, reply_message_id),
			model = coalesce(nullif($12, ''), model), finished_at = $13
		WHERE id = $1 RETURNING `+runCols,
		id, e.status, e.ok, e.steps, clip(e.summary, 500), e.errCode, e.errMsg, e.tokensIn, e.tokensOut, e.cost, e.reply, e.model, at))
}

func cancelQueuedRun(ctx context.Context, tx pgx.Tx, id uuid.UUID, at time.Time) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_agent_runs SET status = 'cancelled', finished_at = $2, ok = false
		WHERE id = $1 AND status = 'queued'`, id, at)
	return tag.RowsAffected() == 1, err
}

// settleWaitingRun marks a waiting_approval run done once none of its
// steps is still pending.
func settleWaitingRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_agent_runs r SET status = 'done' WHERE r.id = $1 AND r.status = 'waiting_approval'
		AND NOT EXISTS (SELECT 1 FROM fos_run_steps s WHERE s.run_id = r.id AND s.status = 'pending_approval')`, id)
	return err
}

func runsForMessage(ctx context.Context, tx pgx.Tx, msg uuid.UUID) ([]Run, error) {
	rows, err := tx.Query(ctx, `SELECT `+runCols+` FROM fos_agent_runs WHERE trigger_message_id = $1 ORDER BY created_at`, msg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Run
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ---- steps ----

const stepCols = `id, run_id, seq, kind, tool_name, tool_use_id, action_class, args, result_summary, status, approval_id,
	message_id, usage_event_id, reservation_id, started_at, finished_at`

func scanStep(row pgx.Row) (Step, error) {
	var s Step
	var args []byte
	err := row.Scan(&s.ID, &s.RunID, &s.Seq, &s.Kind, &s.ToolName, &s.ToolUseID, &s.ActionClass, &args, &s.ResultSummary,
		&s.Status, &s.ApprovalID, &s.MessageID, &s.UsageEventID, &s.reservationID, &s.StartedAt, &s.FinishedAt)
	s.Args = json.RawMessage(args)
	return s, err
}

type newStep struct {
	id, run                  uuid.UUID
	kind, status, summary    string
	tool, toolUseID, class   *string
	args                     json.RawMessage
	result                   json.RawMessage
	truncated                bool
	approval, message, usage *uuid.UUID
	reservation              *uuid.UUID
	started                  time.Time
	finished                 *time.Time
}

func insertStep(ctx context.Context, tx pgx.Tx, ws uuid.UUID, n newStep) (Step, error) {
	args := n.args
	if len(args) == 0 {
		args = json.RawMessage("{}")
	}
	var result []byte
	if len(n.result) > 0 {
		result = n.result
	}
	if n.id == uuid.Nil {
		n.id = uuid.New()
	}
	return scanStep(tx.QueryRow(ctx, `
		INSERT INTO fos_run_steps (id, workspace_id, run_id, seq, kind, tool_name, tool_use_id, action_class, args, result_summary,
			result, result_truncated, status, approval_id, message_id, usage_event_id, reservation_id, started_at, finished_at)
		VALUES ($18, $1, $2, (SELECT coalesce(max(seq), 0) + 1 FROM fos_run_steps WHERE run_id = $2), $3, $4, $5, $6, $7, $8,
			$9, $10, $11, $12, $13, $14, $15, $16, $17)
		RETURNING `+stepCols,
		ws, n.run, n.kind, n.tool, n.toolUseID, n.class, args, clip(n.summary, 500), result, n.truncated, n.status,
		n.approval, n.message, n.usage, n.reservation, n.started, n.finished, n.id))
}

func setStepUsage(ctx context.Context, tx pgx.Tx, run uuid.UUID, seq int, usage uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_run_steps SET usage_event_id = $3 WHERE run_id = $1 AND seq = $2`, run, seq, usage)
	return err
}

func stepByApproval(ctx context.Context, tx pgx.Tx, approval uuid.UUID) (Step, error) {
	return scanStep(tx.QueryRow(ctx, `SELECT `+stepCols+` FROM fos_run_steps WHERE approval_id = $1`, approval))
}

// moveStep changes a step's status only from `from` (false when it already moved).
func moveStep(ctx context.Context, tx pgx.Tx, id uuid.UUID, from, to, summary string, result json.RawMessage, truncated bool, at time.Time) (bool, error) {
	var res []byte
	if len(result) > 0 {
		res = result
	}
	tag, err := tx.Exec(ctx, `UPDATE fos_run_steps SET status = $3, result_summary = CASE WHEN $4 = '' THEN result_summary ELSE $4 END,
		result = coalesce($5, result), result_truncated = result_truncated OR $6, finished_at = $7
		WHERE id = $1 AND status = $2`, id, from, to, clip(summary, 500), res, truncated, at)
	return tag.RowsAffected() == 1, err
}

func listSteps(ctx context.Context, tx pgx.Tx, run uuid.UUID) ([]Step, error) {
	rows, err := tx.Query(ctx, `SELECT `+stepCols+` FROM fos_run_steps WHERE run_id = $1 ORDER BY seq`, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Step
	for rows.Next() {
		s, err := scanStep(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// pendingStepsInThread are the steps of this thread still waiting on an approval.
func pendingStepsInThread(ctx context.Context, tx pgx.Tx, thread uuid.UUID) ([]Step, error) {
	rows, err := tx.Query(ctx, `SELECT s.id, s.run_id, s.seq, s.kind, s.tool_name, s.tool_use_id, s.action_class, s.args, s.result_summary,
		s.status, s.approval_id, s.message_id, s.usage_event_id, s.reservation_id, s.started_at, s.finished_at
		FROM fos_run_steps s JOIN fos_agent_runs r ON r.id = s.run_id
		WHERE r.thread_id = $1 AND s.status = 'pending_approval' AND s.approval_id IS NOT NULL`, thread)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Step
	for rows.Next() {
		s, err := scanStep(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// ---- restart recovery ----

// cutOffRuns are the visible runs a stopped process left queued or running.
func cutOffRuns(ctx context.Context, tx pgx.Tx, before time.Time) ([]Run, error) {
	rows, err := tx.Query(ctx, `SELECT `+runCols+` FROM fos_agent_runs
		WHERE status IN ('queued', 'running') AND created_at < $1 ORDER BY created_at FOR UPDATE SKIP LOCKED`, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Run
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// interruptRun marks a queued or running run interrupted (false when it
// already moved on).
func interruptRun(ctx context.Context, tx pgx.Tx, id uuid.UUID, at time.Time, msg string) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_agent_runs SET status = 'interrupted', ok = false, finished_at = $2,
		error_code = 'interrupted', error_message = $3 WHERE id = $1 AND status IN ('queued', 'running')`, id, at, msg)
	return tag.RowsAffected() == 1, err
}

func pendingStepsOfRun(ctx context.Context, tx pgx.Tx, run uuid.UUID) ([]Step, error) {
	rows, err := tx.Query(ctx, `SELECT `+stepCols+` FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval' AND approval_id IS NOT NULL ORDER BY seq`, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Step
	for rows.Next() {
		st, err := scanStep(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

// workspaceUsers are everyone whose private runs a workspace can hold: its
// members (any status) and its owner. Upstream tables, read for the boot
// sweep only: each user's runs are then read in their own workspace scope.
//
// It reads in that workspace's job scope: fos_app sees only the current
// workspace's member rows (migration 220, W01-SEC-03d).
func workspaceUsers(ctx context.Context, db *pgxpool.Pool, ws uuid.UUID) ([]string, error) {
	var out []string
	err := platform.WithWorkspaceTx(platform.JobScope(ctx, ws, "agents.workspace_users"), db, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT user_id::text FROM workspace_members WHERE workspace_id = $1
			UNION SELECT owner_id::text FROM workspaces WHERE id = $1 AND owner_id IS NOT NULL`, ws)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var u string
			if err := rows.Scan(&u); err != nil {
				return err
			}
			out = append(out, u)
		}
		return rows.Err()
	})
	return out, err
}

// ---- helpers ----

func nullable(s string) *string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return &s
}

func deref[T any](p *T) T {
	var z T
	if p == nil {
		return z
	}
	return *p
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return platform.NotFound()
	}
	return err
}
