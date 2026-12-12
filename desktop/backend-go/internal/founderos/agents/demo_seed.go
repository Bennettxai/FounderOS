package agents

// The demo workspace's agents (W12-12, §3.8): the world's 14 agents with
// their W05 avatars and tool grants, 6 schedules, 40 tasks, about 2,500
// past runs with steps, 60 deliverables (3 waiting for review), the team
// thread and 8 direct threads, and the 3 approvals waiting today. It writes
// only Agents' own tables (and its avatars and approvals through its own
// service paths), with the world's timestamps, in the demo workspace's job
// scope. Nothing here starts a run or enqueues a schedule.

import (
	"context"
	"crypto/sha1"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// demoTools are real tool names per department (the world names roles, the
// registry names tools).
var demoTools = map[string][]string{
	"leadership": {"home_summary", "brain_search", "usage_summary", "blueprint_find"},
	"sales":      {"brain_search", "funnel_overview", "funnel_journeys", "settings_get_profile"},
	"marketing":  {"funnel_attribution", "funnel_overview", "usage_summary", "brain_search"},
	"content":    {"studio_search_ideas", "studio_capture_idea", "studio_get_edit", "studio_add_note", "brain_search"},
	"delivery":   {"compute_list", "brain_search", "connections_list", "skills_list"},
	"operations": {"usage_summary", "usage_budget_status", "brain_search"},
}

// demoID is a stable id for one demo row, so a rerun or an advance of the
// same day writes the same rows once.
func demoID(ws uuid.UUID, parts ...any) uuid.UUID {
	return uuid.NewHash(sha1.New(), ws, []byte(fmt.Sprint(parts...)), 5)
}

func tierOf(t string) string {
	if t == "lead" {
		return "lead"
	}
	return "specialist"
}

func modelRoleOf(r string) string {
	switch r {
	case "deep", "cheap":
		return r
	}
	return "agent"
}

func taskStatusOf(s string) string {
	switch s {
	case "running":
		return "doing"
	case "open", "blocked", "done":
		return s
	}
	return "open"
}

// DemoSeed writes the agents' share of the world.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Demo rows are written only into the demo workspace.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	ws := sc.WorkspaceID
	var owner string
	ids := map[string]uuid.UUID{}
	err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT owner_id FROM workspaces WHERE id = $1`, ws).Scan(&owner); err != nil {
			return err
		}
		depts := map[string]uuid.UUID{}
		rows, err := tx.Query(ctx, `SELECT slug, id FROM fos_departments`)
		if err != nil {
			return err
		}
		for rows.Next() {
			var slug string
			var id uuid.UUID
			if err := rows.Scan(&slug, &id); err != nil {
				rows.Close()
				return err
			}
			depts[slug] = id
		}
		rows.Close()
		created := w.Business.Founded.Add(48 * time.Hour)
		for _, a := range w.Agents {
			ids[a.Key] = demoID(ws, "agent", a.Key)
		}
		for _, a := range w.Agents {
			var dep *uuid.UUID
			if id, ok := depts[a.Department]; ok {
				dep = &id
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_agents (id, workspace_id, slug, name, role, department_id, tier, charter, instructions,
				model_role, state, max_steps, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', 8, 'demo.generate', $11, $11) ON CONFLICT (id) DO NOTHING`,
				ids[a.Key], ws, a.Slug, a.Name, a.Role, dep, tierOf(a.Tier), a.Charter, a.Instructions, modelRoleOf(a.ModelRole), created); err != nil {
				return fmt.Errorf("agent %s: %w", a.Key, err)
			}
		}
		for _, a := range w.Agents {
			if a.ReportsTo != "" {
				if _, err := tx.Exec(ctx, `UPDATE fos_agents SET reports_to = $2 WHERE id = $1`, ids[a.Key], ids[a.ReportsTo]); err != nil {
					return err
				}
			}
			for _, tool := range demoTools[a.Department] {
				if _, err := tx.Exec(ctx, `INSERT INTO fos_agent_tools (workspace_id, agent_id, tool_name, auto_approve, granted_by, granted_at)
					VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, ws, ids[a.Key], tool, true, owner, created); err != nil {
					return fmt.Errorf("tool %s: %w", tool, err)
				}
			}
		}
		for i, s := range w.Schedules {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_agent_schedules (id, workspace_id, agent_id, prompt, cron, timezone, enabled, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, $8) ON CONFLICT (id) DO NOTHING`,
				demoID(ws, "schedule", i), ws, ids[s.Agent], s.Prompt, s.Cron, w.Business.Timezone, owner, created); err != nil {
				return fmt.Errorf("schedule %d: %w", i, err)
			}
		}
		for _, t := range w.Tasks {
			var due *time.Time
			if t.Due != nil {
				x := t.Due.Add(17 * time.Hour)
				due = &x
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_agent_tasks (id, workspace_id, agent_id, owner_kind, title, status, priority, due_at, status_at,
				source, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, 'agent', $4, $5, $6, $7, $8, 'manual', $9, $8, $8) ON CONFLICT (id) DO NOTHING`,
				demoID(ws, "task", t.Key), ws, ids[t.Agent], t.Title, taskStatusOf(t.State), map[bool]string{true: "high", false: "normal"}[t.State == "blocked"],
				due, t.Created, owner); err != nil {
				return fmt.Errorf("task %s: %w", t.Key, err)
			}
		}
		if err := insertDemoRuns(ctx, tx, ws, ids, w.Runs, "demo.generate", d.Now()); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Threads are private to their owner (RLS), so they're written as the
	// owner's own rows.
	octx := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "demo.generate", UserID: owner, Demo: true})
	if err := d.Tx(octx, func(ctx context.Context, tx pgx.Tx) error {
		return insertDemoThreads(ctx, tx, ws, owner, ids, w)
	}); err != nil {
		return err
	}
	if err := seedDemoAvatars(ctx, d, ws, ids, w); err != nil {
		return err
	}
	return seedDemoReview(ctx, d, ws, ids, w)
}

// seedDemoAvatars sets each agent's W05 avatar through the avatar service
// (W05-18), dropping an accessory the catalog doesn't offer that character.
func seedDemoAvatars(ctx context.Context, d *platform.Deps, ws uuid.UUID, ids map[string]uuid.UUID, w *world.World) error {
	s := From(d)
	if s == nil {
		return nil
	}
	for _, a := range w.Agents {
		in := AvatarInput{Character: a.Character, Palette: a.Palette}
		if a.Accessory != "" {
			acc := a.Accessory
			in.Accessory = &acc
			if _, err := avatarCat.check(in); err != nil {
				in.Accessory = nil
			}
		}
		if _, err := s.SetAvatar(ctx, ws, ids[a.Key], in); err != nil {
			return fmt.Errorf("avatar %s: %w", a.Key, err)
		}
	}
	return nil
}

// insertDemoRuns writes runs, their steps and their deliverables in a few
// statements (unnest arrays; COPY isn't allowed under RLS).
func insertDemoRuns(ctx context.Context, tx pgx.Tx, ws uuid.UUID, ids map[string]uuid.UUID, runs []world.Run, by string, now time.Time) error {
	n := len(runs)
	// A run's id comes from the world's time for it; a run the world places
	// later today than now is written as finished that long ago instead, so
	// history never sits in the future.
	keys := make([]int64, n)
	runs = append([]world.Run(nil), runs...)
	for i := range runs {
		keys[i] = runs[i].Started.UnixNano()
		if end := runs[i].Started.Add(runs[i].Duration); end.After(now) {
			runs[i].Started = now.Add(-end.Sub(now)).Add(-runs[i].Duration)
		}
	}
	var (
		rid, aid                       = make([]uuid.UUID, n), make([]uuid.UUID, n)
		status, model, summary, errMsg = make([]string, n), make([]string, n), make([]string, n), make([]*string, n)
		steps                          = make([]int32, n)
		ok                             = make([]bool, n)
		tin, tout                      = make([]int64, n), make([]int64, n)
		cost                           = make([]float64, n)
		started, finished              = make([]time.Time, n), make([]time.Time, n)
		trig                           = make([]string, n)
	)
	var sRun []uuid.UUID
	var sSeq []int32
	var sKind, sTool, sSum []string
	var sAt []time.Time
	last := map[uuid.UUID]world.Run{}
	for i, r := range runs {
		rid[i], aid[i] = demoID(ws, "run", r.Agent, keys[i], i), ids[r.Agent]
		status[i], ok[i] = "done", true
		if r.Status == "failed" {
			status[i], ok[i] = "failed", false
			m := "A source didn't answer in time. The next run picked it up."
			errMsg[i] = &m
		}
		model[i], summary[i], steps[i] = r.Model, strings.TrimSpace(r.Title+" done."), int32(len(r.Steps))
		tin[i], tout[i], cost[i] = r.TokensIn, r.TokensOut, r.CostCents
		started[i], finished[i] = r.Started, r.Started.Add(r.Duration)
		trig[i] = []string{"schedule", "task", "chat", "manual"}[i%4]
		for j, st := range r.Steps {
			kind, tool := "llm", ""
			if st.Kind == "tool" {
				kind, tool = "tool", st.Tool
			}
			sRun, sSeq, sKind, sTool, sSum = append(sRun, rid[i]), append(sSeq, int32(j+1)), append(sKind, kind), append(sTool, tool), append(sSum, st.Summary)
			sAt = append(sAt, r.Started.Add(time.Duration(j+1)*r.Duration/time.Duration(len(r.Steps)+1)))
		}
		if p, seen := last[aid[i]]; !seen || r.Started.After(p.Started) {
			last[aid[i]] = r
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO fos_agent_runs (id, workspace_id, agent_id, trigger, status, model, steps, ok, summary, error_message,
		tokens_in, tokens_out, cost_cents, created_by, created_at, started_at, finished_at)
		SELECT r.id, $1, r.agent, r.trig, r.status, r.model, r.steps, r.ok, r.summary, r.err, r.tin, r.tout, r.cost, $2, r.started, r.started, r.finished
		FROM unnest($3::uuid[], $4::uuid[], $5::text[], $6::text[], $7::text[], $8::int[], $9::bool[], $10::text[], $11::text[],
			$12::bigint[], $13::bigint[], $14::float8[], $15::timestamptz[], $16::timestamptz[])
			AS r(id, agent, trig, status, model, steps, ok, summary, err, tin, tout, cost, started, finished)
		ON CONFLICT (id) DO NOTHING`,
		ws, by, rid, aid, trig, status, model, steps, ok, summary, errMsg, tin, tout, cost, started, finished); err != nil {
		return fmt.Errorf("runs: %w", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO fos_run_steps (workspace_id, run_id, seq, kind, tool_name, action_class, result_summary, status, started_at, finished_at)
		SELECT $1, s.run, s.seq, s.kind, nullif(s.tool, ''), CASE WHEN s.kind = 'tool' THEN 'read' END, s.sum, 'ok', s.at, s.at + interval '2 seconds'
		FROM unnest($2::uuid[], $3::int[], $4::text[], $5::text[], $6::text[], $7::timestamptz[]) AS s(run, seq, kind, tool, sum, at)
		ON CONFLICT (run_id, seq) DO NOTHING`, ws, sRun, sSeq, sKind, sTool, sSum, sAt); err != nil {
		return fmt.Errorf("run steps: %w", err)
	}
	for agent, r := range last {
		if _, err := tx.Exec(ctx, `UPDATE fos_agents SET last_run_at = greatest(coalesce(last_run_at, $2::timestamptz), $2::timestamptz), last_run_ok = $3 WHERE id = $1`,
			agent, r.Started.Add(r.Duration), r.Status != "failed"); err != nil {
			return err
		}
	}
	// Deliverables already reviewed (the pending ones go through review below).
	for i, r := range runs {
		if r.Deliverable == "" || r.Pending {
			continue
		}
		decided := r.Started.Add(r.Duration + 3*time.Hour)
		if decided.After(now) {
			decided = now
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_deliverables (workspace_id, run_id, agent_id, title, summary, links, status, decided_by, decided_at, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, 'approved', 'owner', $7, $8) ON CONFLICT (run_id) DO NOTHING`,
			ws, rid[i], aid[i], clip(r.Deliverable, 200), clip(r.Title+" for the client, checked against the brief.", 2000),
			fmt.Sprintf(`[{"label":"Run","href":%q}]`, runHref(aid[i], rid[i])), decided, r.Started.Add(r.Duration)); err != nil {
			return fmt.Errorf("deliverable: %w", err)
		}
	}
	return nil
}

func insertDemoThreads(ctx context.Context, tx pgx.Tx, ws uuid.UUID, owner string, ids map[string]uuid.UUID, w *world.World) error {
	for _, th := range w.Threads {
		var tid uuid.UUID
		if th.Team {
			// The team thread may already exist (the built-ins make it).
			err := tx.QueryRow(ctx, `SELECT id FROM fos_threads WHERE kind = 'team'`).Scan(&tid)
			if err == pgx.ErrNoRows {
				tid = demoID(ws, "thread", th.Key)
				_, err = tx.Exec(ctx, `INSERT INTO fos_threads (id, workspace_id, kind, title, created_at) VALUES ($1, $2, 'team', $3, $4)`, tid, ws, "Team", th.Messages[0].At)
			}
			if err != nil {
				return fmt.Errorf("team thread: %w", err)
			}
		} else {
			tid = demoID(ws, "thread", th.Key)
			if _, err := tx.Exec(ctx, `INSERT INTO fos_threads (id, workspace_id, kind, agent_id, owner_user_id, title, created_by, created_at)
				VALUES ($1, $2, 'direct', $3, $4, $5, $4, $6) ON CONFLICT DO NOTHING`, tid, ws, ids[th.Agent], owner, th.Title, th.Messages[0].At); err != nil {
				return fmt.Errorf("thread %s: %w", th.Key, err)
			}
		}
		var next int64
		if err := tx.QueryRow(ctx, `SELECT next_seq FROM fos_threads WHERE id = $1`, tid).Scan(&next); err != nil {
			return err
		}
		var lastAt time.Time
		for i, m := range th.Messages {
			mid := demoID(ws, "message", th.Key, i)
			var author *string
			var agent *uuid.UUID
			route := (*string)(nil)
			if m.Role == "user" {
				author = &owner
			} else if id, ok := ids[m.Agent]; ok {
				agent = &id
				r := "direct"
				if th.Team {
					r = "conductor"
				}
				route = &r
			}
			tag, err := tx.Exec(ctx, `INSERT INTO fos_messages (id, workspace_id, thread_id, seq, role, author_user_id, agent_id, content, routed_agent_id, route_reason, status, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7, $9, 'done', $10, $10) ON CONFLICT (id) DO NOTHING`,
				mid, ws, tid, next, m.Role, author, agent, m.Text, route, m.At)
			if err != nil {
				return fmt.Errorf("message %s/%d: %w", th.Key, i, err)
			}
			if tag.RowsAffected() == 1 {
				next++
			}
			lastAt = m.At
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_threads SET next_seq = $2::bigint, message_count = ($2::bigint - 1)::int, last_message_at = greatest(coalesce(last_message_at, $3::timestamptz), $3::timestamptz) WHERE id = $1`,
			tid, next, lastAt); err != nil {
			return err
		}
	}
	return nil
}

// seedDemoReview puts the 3 pending deliverables and today's 3 approvals in
// the queue the way a run would (platform's approvals store; nothing runs
// until someone approves, and an approval then runs against the fakes).
func seedDemoReview(ctx context.Context, d *platform.Deps, ws uuid.UUID, ids map[string]uuid.UUID, w *world.World) error {
	s := From(d)
	if s == nil {
		return nil
	}
	var pending int
	_ = d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_approvals WHERE status = 'pending'`).Scan(&pending)
	})
	if pending > 0 {
		return nil // already queued (a rerun)
	}
	for i, r := range w.Runs {
		if !r.Pending {
			continue
		}
		run := Run{ID: demoID(ws, "run", r.Agent, r.Started.UnixNano(), i), AgentID: ids[r.Agent], Summary: r.Title + " for the client, ready for a look."}
		if err := s.deliver(ctx, run, nil, r.Deliverable); err != nil {
			return fmt.Errorf("pending deliverable: %w", err)
		}
	}
	kindFor := map[string]string{"render": "studio.action_spend", "send": "studio.action_send", "computer": "studio.action_spend"}
	for _, a := range w.Today.Approvals {
		kind := kindFor[a.Kind]
		if _, ok := d.Approvals.Kind(kind); !ok {
			continue // Studio isn't in this build
		}
		est := float64(a.EstimateCents)
		agent := ids[a.Agent]
		if _, err := d.Approvals.Request(platform.AgentScope(ctx, agent.String()), platform.ApprovalRequest{
			Kind: kind, SubjectKind: "agent", SubjectID: agent.String(), Summary: a.Title, Statement: a.Detail,
			Payload: map[string]any{"title": a.Title, "detail": a.Detail}, EstimateCents: &est, Href: "/home",
		}); err != nil {
			return fmt.Errorf("approval %s: %w", a.Kind, err)
		}
	}
	return nil
}

// DemoAdvance adds one day's runs for the demo workspace (W12 §3.12): a
// handful of each agent's usual work, once per day.
func DemoAdvance(ctx context.Context, d *platform.Deps, w *world.World, day time.Time) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Demo rows are written only into the demo workspace.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	ws := sc.WorkspaceID
	if day.Weekday() == time.Saturday || day.Weekday() == time.Sunday {
		return nil
	}
	ids := map[string]uuid.UUID{}
	for _, a := range w.Agents {
		ids[a.Key] = demoID(ws, "agent", a.Key)
	}
	// The same day's runs as the world's most recent runs by each agent,
	// moved to day; their ids depend on day, so a second advance is a no-op.
	var runs []world.Run
	seen := map[string]bool{}
	for i := len(w.Runs) - 1; i >= 0 && len(runs) < 6; i-- {
		r := w.Runs[i]
		if seen[r.Agent] || r.Status != "ok" {
			continue
		}
		seen[r.Agent] = true
		off := time.Duration(9+len(runs)) * time.Hour
		r.Started, r.Deliverable, r.Pending = day.Add(off), "", false
		runs = append(runs, r)
	}
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return insertDemoRuns(ctx, tx, ws, ids, runs, "demo.advance", d.Now())
	})
}
