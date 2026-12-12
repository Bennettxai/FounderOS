package agents_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05-B08 to B12: the P5 tables, tasks and schedules on upstream
// scheduled_jobs, deliverables, broadcast and dispatch.

func TestM05WorkMigrations(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_agent_tasks", "fos_agent_schedules", "fos_deliverables", "fos_broadcasts", "fos_dispatches"} {
		var rls, forced bool
		if err := e.pool.QueryRow(t.Context(), `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &forced); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !forced {
			t.Fatalf("%s: RLS enabled %v forced %v", tbl, rls, forced)
		}
		if n := e.count(`SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'fos_app' AND table_name = $1`, tbl); n < 4 {
			t.Fatalf("%s: fos_app has %d grants", tbl, n)
		}
		if n := e.count(`SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
			WHERE c.relname = $1 AND a.attname = 'workspace_id'`, tbl); n == 0 {
			t.Fatalf("%s: no index led by workspace_id", tbl)
		}
	}
	for tbl, pol := range map[string]string{"fos_deliverables": "fos_deliverables_parent", "fos_dispatches": "fos_dispatches_private"} {
		if n := e.count(`SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relname = $1 AND p.polname = $2 AND NOT p.polpermissive`, tbl, pol); n != 1 {
			t.Fatalf("%s: restrictive policy %s missing", tbl, pol)
		}
	}
	for _, fk := range []string{"fos_agent_runs_task_fk", "fos_agent_runs_schedule_fk", "fos_agent_runs_broadcast_fk", "fos_agent_runs_dispatch_fk"} {
		if n := e.count(`SELECT count(*) FROM pg_constraint WHERE conname = $1`, fk); n != 1 {
			t.Fatalf("constraint %s missing", fk)
		}
	}
	// fos_app reaches scheduled_jobs only through the SECURITY DEFINER mirror.
	if n := e.count(`SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'fos_app' AND table_name = 'scheduled_jobs'`); n != 0 {
		t.Fatalf("fos_app has %d grants on scheduled_jobs", n)
	}
	for _, f := range []string{"fos_agent_schedule_mirror", "fos_agent_schedule_unmirror", "fos_job_scheduler_lag", "fos_agent_runs_7d"} {
		if n := e.count(`SELECT count(*) FROM pg_proc WHERE proname = $1 AND prosecdef AND has_function_privilege('fos_app', oid, 'EXECUTE')`, f); n != 1 {
			t.Fatalf("function %s: not a SECURITY DEFINER fos_app can run", f)
		}
	}
	tn := e.tenant("work-mig")
	a := e.agent(tn, "Mig", "Checks", "")
	bad := []string{
		`INSERT INTO fos_agent_tasks (workspace_id, owner_kind, title, created_by) VALUES ($1, 'agent', 'no agent', 'u')`,
		`INSERT INTO fos_agent_tasks (workspace_id, owner_kind, title, created_by) VALUES ($1, 'me', 'no person', 'u')`,
		`INSERT INTO fos_agent_tasks (workspace_id, owner_kind, assignee_user_id, title, created_by, status) VALUES ($1, 'me', 'u', 't', 'u', 'late')`,
		`INSERT INTO fos_agent_schedules (workspace_id, agent_id, prompt, cron, created_by) VALUES ($1, '` + a.ID.String() + `', 'p', '* * * *', 'u')`,
		`INSERT INTO fos_agent_schedules (workspace_id, agent_id, cron, created_by) VALUES ($1, '` + a.ID.String() + `', '* * * * *', 'u')`,
		`INSERT INTO fos_dispatches (workspace_id, target_kind, target_id, request, receipt_text, receipt_href, created_by) VALUES ($1, 'agent', gen_random_uuid(), 'x', '', '/x', 'u')`,
		`INSERT INTO fos_dispatches (workspace_id, target_kind, target_id, request, receipt_text, receipt_href, created_by) VALUES ($1, 'printer', gen_random_uuid(), 'x', 'Sent', '/x', 'u')`,
	}
	for _, q := range bad {
		if _, err := e.pool.Exec(t.Context(), q, tn.ws); err == nil {
			t.Fatalf("accepted: %s", q)
		}
	}
	// A deliverable of a private run is visible only to that run's owner.
	e.exec(`WITH r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status, visibility_user_id, ok, summary)
		VALUES ($1, $2, 'task', 'done', $3, true, 'did it') RETURNING id)
		INSERT INTO fos_deliverables (workspace_id, run_id, agent_id, title, summary) SELECT $1, id, $2, 'Private', 'did it' FROM r`,
		tn.ws, a.ID, tn.member.ID)
	if n := e.asApp(tn.ws, tn.member.ID, `SELECT count(*) FROM fos_deliverables`); n != 1 {
		t.Fatalf("owner sees %d deliverables", n)
	}
	if n := e.asApp(tn.ws, tn.owner.ID, `SELECT count(*) FROM fos_deliverables`); n != 0 {
		t.Fatalf("another member sees %d private deliverables", n)
	}
}

// ---- tasks and schedules ----

func (e *env) task(tn tenant, agent uuid.UUID, title string) agents.Task {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/agents/tasks", &tn.manager, tn.ws, map[string]any{"owner_kind": "agent", "agent_id": agent, "title": title, "detail": "Do it well."})
	want(e.t, r, http.StatusCreated)
	var out agents.Task
	r.json(e.t, &out)
	return out
}

func (e *env) schedule(tn tenant, body map[string]any) agents.Schedule {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/agents/schedules", &tn.manager, tn.ws, body)
	want(e.t, r, http.StatusCreated)
	var out agents.Schedule
	r.json(e.t, &out)
	return out
}

type mirror struct {
	id       uuid.UUID
	cron, tz string
	payload  map[string]any
}

func (e *env) mirrorOf(schedule uuid.UUID) (mirror, bool) {
	e.t.Helper()
	var m mirror
	var raw []byte
	err := e.pool.QueryRow(context.Background(), `SELECT id, cron_expression, timezone, payload FROM scheduled_jobs
		WHERE job_type = $1 AND payload->>'schedule_id' = $2`, agents.ScheduleJobType, schedule.String()).Scan(&m.id, &m.cron, &m.tz, &raw)
	if err != nil {
		return m, false
	}
	_ = json.Unmarshal(raw, &m.payload)
	return m, true
}

func TestScheduleMirrorsScheduledJob(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("sched-mirror")
	a := e.agent(tn, "Planner", "Plans the week", "")
	s := e.schedule(tn, map[string]any{"agent_id": a.ID, "prompt": "Plan the week", "cron": "0 9 * * 1", "timezone": "Europe/London"})
	if !s.Enabled || !s.Mirrored || len(s.NextRuns) != 3 || s.CronText != "Every Monday at 09:00 (Europe/London)" {
		t.Fatalf("schedule %+v", s)
	}
	for i := 1; i < 3; i++ {
		if s.NextRuns[i].Sub(s.NextRuns[i-1]) != 7*24*time.Hour {
			t.Fatalf("next runs not a week apart: %v", s.NextRuns)
		}
	}
	m, ok := e.mirrorOf(s.ID)
	if !ok || m.cron != "0 9 * * 1" || m.tz != "Europe/London" || m.payload["workspace_id"] != tn.ws.String() || m.payload["revision"] != float64(1) {
		t.Fatalf("mirror %+v %v", m, ok)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_schedules WHERE id = $1 AND scheduled_job_id = $2 AND next_run_at IS NOT NULL`, s.ID, m.id); n != 1 {
		t.Fatal("the schedule doesn't point at its mirror")
	}
	// Disabling deletes the mirror.
	r := e.do(http.MethodPatch, api+"/agents/schedules/"+s.ID.String(), &tn.manager, tn.ws, map[string]any{"enabled": false})
	want(t, r, http.StatusOK)
	if _, ok := e.mirrorOf(s.ID); ok {
		t.Fatal("a disabled schedule kept its upstream row")
	}
	if n := e.count(`SELECT count(*) FROM scheduled_jobs WHERE id = $1`, m.id); n != 0 {
		t.Fatal("the old scheduled_jobs row is still there")
	}
	// Enabling mirrors it again; a cron change updates the same row with a new revision.
	want(t, e.do(http.MethodPatch, api+"/agents/schedules/"+s.ID.String(), &tn.manager, tn.ws, map[string]any{"enabled": true}), http.StatusOK)
	m2, ok := e.mirrorOf(s.ID)
	if !ok || m2.payload["revision"] != float64(3) {
		t.Fatalf("re-enabled mirror %+v", m2)
	}
	r = e.do(http.MethodPatch, api+"/agents/schedules/"+s.ID.String(), &tn.manager, tn.ws, map[string]any{"cron": "30 8 * * 1-5"})
	want(t, r, http.StatusOK)
	var s2 agents.Schedule
	r.json(t, &s2)
	m3, _ := e.mirrorOf(s.ID)
	if m3.id != m2.id || m3.cron != "30 8 * * 1-5" || m3.payload["revision"] != float64(4) || s2.CronText != "Every weekday at 08:30 (Europe/London)" {
		t.Fatalf("after cron change %+v %+v", m3, s2)
	}
	// Archiving the agent stops its schedules.
	want(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.admin, tn.ws, map[string]any{"state": "archived"}), http.StatusOK)
	if _, ok := e.mirrorOf(s.ID); ok {
		t.Fatal("an archived agent's schedule kept its upstream row")
	}
	// Another workspace can't mirror or unmirror this schedule.
	other := e.tenant("sched-other")
	ctx := platform.JobScope(context.Background(), other.ws, "test")
	err := e.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `SELECT fos_agent_schedule_mirror($1, now())`, s.ID)
		return err
	})
	if err == nil || !strings.Contains(err.Error(), "no such schedule") {
		t.Fatalf("cross-workspace mirror: %v", err)
	}
}

func TestStaleScheduledJobRefused(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("sched-stale")
	a := e.agent(tn, "Reporter", "Reports", "")
	s := e.schedule(tn, map[string]any{"agent_id": a.ID, "prompt": "Report", "cron": "0 * * * *", "timezone": "UTC"})
	old, _ := e.mirrorOf(s.ID)
	h := e.s.ScheduleHandler()
	runs := func() int { return e.count(`SELECT count(*) FROM fos_agent_runs WHERE schedule_id = $1`, s.ID) }
	// The schedule changed after the job was queued: the old payload runs nothing.
	want(t, e.do(http.MethodPatch, api+"/agents/schedules/"+s.ID.String(), &tn.manager, tn.ws, map[string]any{"prompt": "Report twice"}), http.StatusOK)
	if _, err := h(context.Background(), old.payload); !errors.Is(err, agents.ErrStaleSchedule) {
		t.Fatalf("changed schedule ran: %v", err)
	}
	// Disabled: refused.
	cur, _ := e.mirrorOf(s.ID)
	want(t, e.do(http.MethodPatch, api+"/agents/schedules/"+s.ID.String(), &tn.manager, tn.ws, map[string]any{"enabled": false}), http.StatusOK)
	if _, err := h(context.Background(), cur.payload); !errors.Is(err, agents.ErrStaleSchedule) {
		t.Fatalf("disabled schedule ran: %v", err)
	}
	// Gone: refused.
	e.exec(`DELETE FROM fos_agent_schedules WHERE id = $1`, s.ID)
	if _, err := h(context.Background(), cur.payload); !errors.Is(err, agents.ErrStaleSchedule) {
		t.Fatalf("deleted schedule ran: %v", err)
	}
	// Another workspace's id in the payload: the row isn't visible there.
	other := e.tenant("sched-stale-b")
	bad := map[string]any{"workspace_id": other.ws.String(), "schedule_id": s.ID.String(), "revision": float64(1)}
	if _, err := h(context.Background(), bad); !errors.Is(err, agents.ErrStaleSchedule) {
		t.Fatalf("cross-workspace payload ran: %v", err)
	}
	if n := runs(); n != 0 {
		t.Fatalf("%d runs from stale jobs", n)
	}
}

func TestScheduleRunCreatesRun(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("sched-run")
	a := e.agent(tn, "Digest", "Writes the digest", "")
	s := e.schedule(tn, map[string]any{"agent_id": a.ID, "prompt": "Write the morning digest", "cron": "0 7 * * *", "timezone": "UTC"})
	m, _ := e.mirrorOf(s.ID)
	out, err := e.s.ScheduleHandler()(context.Background(), m.payload)
	if err != nil {
		t.Fatalf("handler: %v", err)
	}
	runID := out.(map[string]any)["run_id"].(uuid.UUID)
	if st := e.waitRun(runID); st != agents.RunDone {
		t.Fatalf("scheduled run %s", st)
	}
	e.s.Wait()
	var trigger string
	var sched *uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT trigger, schedule_id FROM fos_agent_runs WHERE id = $1`, runID).Scan(&trigger, &sched); err != nil {
		t.Fatal(err)
	}
	if trigger != agents.TriggerSchedule || sched == nil || *sched != s.ID {
		t.Fatalf("run trigger %s schedule %v", trigger, sched)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_schedules WHERE id = $1 AND last_run_id = $2 AND last_run_at IS NOT NULL`, s.ID, runID); n != 1 {
		t.Fatal("the schedule doesn't record its last run")
	}
	// A scheduled run that ends ok with a summary is a deliverable to review.
	if n := e.count(`SELECT count(*) FROM fos_deliverables WHERE run_id = $1 AND status = 'pending'`, runID); n != 1 {
		t.Fatal("no deliverable from the scheduled run")
	}
}

func TestBadCron400(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("bad-cron")
	a := e.agent(tn, "Cron", "Tests cron", "")
	for _, c := range []struct {
		cron, tz, code string
	}{
		{"every day", "UTC", "bad_cron"},
		{"0 9 * * * *", "UTC", "bad_cron"},
		{"61 9 * * *", "UTC", "bad_cron"},
		{"@daily", "UTC", "bad_cron"},
		{"0 9 * * *", "Mars/Olympus", "bad_timezone"},
	} {
		r := e.do(http.MethodPost, api+"/agents/schedules", &tn.manager, tn.ws, map[string]any{"agent_id": a.ID, "prompt": "x", "cron": c.cron, "timezone": c.tz})
		wantErr(t, r, http.StatusBadRequest, c.code)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_schedules WHERE agent_id = $1`, a.ID); n != 0 {
		t.Fatalf("%d bad schedules stored", n)
	}
	// The form's preview says why, and shows three times for a good one.
	r := e.do(http.MethodGet, api+"/agents/schedules/preview?cron=every+day&timezone=UTC", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var p agents.CronPreview
	r.json(t, &p)
	if p.Valid || p.Error == nil {
		t.Fatalf("bad preview %+v", p)
	}
	r = e.do(http.MethodGet, api+"/agents/schedules/preview?cron=*/15+*+*+*+*&timezone=UTC", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &p)
	if !p.Valid || len(p.NextRuns) != 3 || p.Text != "Every 15 minutes" {
		t.Fatalf("good preview %+v", p)
	}
}

func TestTaskRunAndRoles(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("task-run")
	a := e.agent(tn, "Doer", "Does tasks", "")
	// A member can make their own task, not an agent's.
	wantErr(t, e.do(http.MethodPost, api+"/agents/tasks", &tn.member, tn.ws, map[string]any{"owner_kind": "agent", "agent_id": a.ID, "title": "x"}), http.StatusForbidden, "role_required")
	r := e.do(http.MethodPost, api+"/agents/tasks", &tn.member, tn.ws, map[string]any{"owner_kind": "me", "title": "Call the bank", "horizon": "week"})
	want(t, r, http.StatusCreated)
	var mine agents.Task
	r.json(t, &mine)
	if mine.OwnerKind != "me" || mine.AssigneeUserID == nil || *mine.AssigneeUserID != tn.member.ID {
		t.Fatalf("my task %+v", mine)
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents/tasks/"+mine.ID.String()+"/run", &tn.member, tn.ws, nil), http.StatusConflict, "no_agent")
	// Someone else's task: creator or manager only.
	other := fostest.NewUser(t, e.pool, "task-run-other")
	fostest.AddMember(t, e.pool, tn.ws, other, "member")
	wantErr(t, e.do(http.MethodPatch, api+"/agents/tasks/"+mine.ID.String(), &other, tn.ws, map[string]any{"status": "done"}), http.StatusForbidden, "role_required")
	want(t, e.do(http.MethodPatch, api+"/agents/tasks/"+mine.ID.String(), &tn.manager, tn.ws, map[string]any{"status": "doing", "horizon": nil}), http.StatusOK)

	tk := e.task(tn, a.ID, "Draft the brief")
	r = e.do(http.MethodPost, api+"/agents/tasks/"+tk.ID.String()+"/run", &tn.member, tn.ws, nil)
	want(t, r, http.StatusAccepted)
	var rr agents.RunReceipt
	r.json(t, &rr)
	if rr.Receipt.Text != "Sent to Doer" || !strings.Contains(rr.Receipt.Href, rr.RunID.String()) {
		t.Fatalf("receipt %+v", rr)
	}
	if st := e.waitRun(rr.RunID); st != agents.RunDone {
		t.Fatalf("task run %s", st)
	}
	e.s.Wait()
	r = e.do(http.MethodGet, api+"/agents/tasks?agent_id="+a.ID.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items []agents.Task `json:"items"`
	}
	r.json(t, &list)
	if len(list.Items) != 1 || list.Items[0].Status != agents.TaskDone || list.Items[0].LastRun == nil || list.Items[0].LastRun.ID != rr.RunID {
		t.Fatalf("task after its run %+v", list.Items)
	}
	// A manual run with a prompt, and one with no prompt.
	wantErr(t, e.do(http.MethodPost, api+"/agents/"+a.ID.String()+"/run", &tn.member, tn.ws, map[string]any{}), http.StatusBadRequest, "empty_prompt")
	r = e.do(http.MethodPost, api+"/agents/"+a.ID.String()+"/run", &tn.member, tn.ws, map[string]any{"prompt": "Say hi"})
	want(t, r, http.StatusAccepted)
	r.json(t, &rr)
	e.waitRun(rr.RunID)
	e.s.Wait()
	// A manual run is not a deliverable.
	if n := e.count(`SELECT count(*) FROM fos_deliverables WHERE run_id = $1`, rr.RunID); n != 0 {
		t.Fatal("a manual run made a deliverable")
	}
	r = e.do(http.MethodGet, api+"/agents/runs/"+rr.RunID.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var det agents.RunDetail
	r.json(t, &det)
	if det.Trigger != agents.TriggerManual || len(det.Steps) == 0 || det.DurationMS == nil {
		t.Fatalf("run detail %+v", det)
	}
}

// ---- deliverables ----

func (e *env) deliverables(tn tenant, status string) []agents.Deliverable {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/agents/deliverables?status="+status, &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var out struct {
		Items []agents.Deliverable `json:"items"`
	}
	r.json(e.t, &out)
	return out.Items
}

func (e *env) runTask(tn tenant, agent uuid.UUID, title string) uuid.UUID {
	e.t.Helper()
	tk := e.task(tn, agent, title)
	r := e.do(http.MethodPost, api+"/agents/tasks/"+tk.ID.String()+"/run", &tn.manager, tn.ws, nil)
	want(e.t, r, http.StatusAccepted)
	var rr agents.RunReceipt
	r.json(e.t, &rr)
	e.waitRun(rr.RunID)
	e.s.Wait()
	return rr.RunID
}

func TestDeliverableFromOkRun(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("deliver")
	a := e.agent(tn, "Writer", "Writes copy", "")
	run := e.runTask(tn, a.ID, "Write the launch email")
	list := e.deliverables(tn, "pending")
	if len(list) != 1 || list[0].RunID != run || list[0].Title != "Write the launch email" || list[0].ApprovalID == nil || list[0].Agent.ID != a.ID {
		t.Fatalf("deliverables %+v", list)
	}
	var kind, class string
	if err := e.pool.QueryRow(t.Context(), `SELECT kind, action_class FROM fos_approvals WHERE id = $1`, *list[0].ApprovalID).Scan(&kind, &class); err != nil {
		t.Fatal(err)
	}
	if kind != agents.DeliverableKind || class != "write" {
		t.Fatalf("approval %s %s", kind, class)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+list[0].ApprovalID.String()+"/approve", &tn.member, tn.ws, map[string]any{}), http.StatusOK)
	if got := e.deliverables(tn, "approved"); len(got) != 1 || got[0].DecidedAt == nil {
		t.Fatalf("approved %+v", got)
	}
	if got := e.deliverables(tn, "pending"); len(got) != 0 {
		t.Fatalf("still pending %+v", got)
	}
	// The decision is in the activity feed.
	r := e.do(http.MethodGet, api+"/agents/activity?agent_id="+a.ID.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var act struct {
		Items []agents.ActivityItem `json:"items"`
	}
	r.json(t, &act)
	found := false
	for _, it := range act.Items {
		if it.Kind == "decision" && strings.HasPrefix(it.Summary, "Approved: Write the launch email") && it.OK != nil && *it.OK {
			found = true
		}
	}
	if !found {
		t.Fatalf("no decision in activity %+v", act.Items)
	}
}

func TestNoDeliverableForChatRun(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("no-deliver")
	a := e.agent(tn, "Chatty", "Chats", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "hello there")
	e.waitRun(*out.RunID)
	e.s.Wait()
	// A failed task run isn't one either.
	tk := e.task(tn, a.ID, "Fail [[error]]")
	r := e.do(http.MethodPost, api+"/agents/tasks/"+tk.ID.String()+"/run", &tn.manager, tn.ws, nil)
	want(t, r, http.StatusAccepted)
	var rr agents.RunReceipt
	r.json(t, &rr)
	if st := e.waitRun(rr.RunID); st != agents.RunFailed {
		t.Fatalf("error run %s", st)
	}
	e.s.Wait()
	if n := e.count(`SELECT count(*) FROM fos_deliverables d JOIN fos_agent_runs r ON r.id = d.run_id WHERE r.agent_id = $1`, a.ID); n != 0 {
		t.Fatalf("%d deliverables from a chat run and a failed run", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_tasks WHERE id = $1 AND status = 'blocked'`, tk.ID); n != 1 {
		t.Fatal("a failed task run doesn't block its task")
	}
}

func TestDeliverableRejectNeedsReason(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("deliver-reject")
	a := e.agent(tn, "Drafter", "Drafts", "")
	e.runTask(tn, a.ID, "Draft the offer")
	d := e.deliverables(tn, "pending")[0]
	wantErr(t, e.do(http.MethodPost, api+"/approvals/"+d.ApprovalID.String()+"/reject", &tn.member, tn.ws, map[string]any{"reason": "  "}), http.StatusBadRequest, "reason_required")
	want(t, e.do(http.MethodPost, api+"/approvals/"+d.ApprovalID.String()+"/reject", &tn.member, tn.ws, map[string]any{"reason": "Too long"}), http.StatusOK)
	got := e.deliverables(tn, "rejected")
	if len(got) != 1 || got[0].Reason == nil || *got[0].Reason != "Too long" {
		t.Fatalf("rejected %+v", got)
	}
}

// ---- broadcast ----

// concurrency counts model calls in flight, each lasting delay.
type concurrency struct {
	delay time.Duration
	mu    sync.Mutex
	now   int
	max   int
}

func (*concurrency) Name() string { return "stub" }
func (*concurrency) Live() bool   { return false }
func (c *concurrency) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	c.mu.Lock()
	c.now++
	if c.now > c.max {
		c.max = c.now
	}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.now--
		c.mu.Unlock()
	}()
	select {
	case <-ctx.Done():
		return llm.TurnResult{}, ctx.Err()
	case <-time.After(c.delay):
	}
	return llm.Stub{}.Complete(ctx, t, onText)
}

func (e *env) broadcastRuns(b uuid.UUID) []uuid.UUID {
	rows, err := e.pool.Query(context.Background(), `SELECT id FROM fos_agent_runs WHERE broadcast_id = $1`, b)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		_ = rows.Scan(&id)
		out = append(out, id)
	}
	return out
}

func TestBroadcastFansOutToActiveAgents(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("broadcast")
	var active []agents.Agent
	for _, n := range []string{"Alpha", "Bravo", "Charlie"} {
		active = append(active, e.agent(tn, n, n+" role", ""))
	}
	paused := e.agent(tn, "Paused", "Sleeps", "")
	want(t, e.do(http.MethodPatch, api+"/agents/"+paused.ID.String(), &tn.manager, tn.ws, map[string]any{"state": "paused"}), http.StatusOK)
	wantErr(t, e.do(http.MethodPost, api+"/agents/broadcast", &tn.member, tn.ws, map[string]any{"message": "hi"}), http.StatusForbidden, "role_required")
	r := e.do(http.MethodPost, api+"/agents/broadcast", &tn.manager, tn.ws, map[string]any{"message": "What did you ship this week?"})
	want(t, r, http.StatusAccepted)
	var res agents.BroadcastResult
	r.json(t, &res)
	// Every active agent but the Conductor: the three here, plus any module's own built-in.
	expected := e.count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND state = 'active' AND builtin_key IS DISTINCT FROM 'conductor'`, tn.ws)
	if res.AgentCount != expected || expected < 3 {
		t.Fatalf("broadcast to %d agents, want %d", res.AgentCount, expected)
	}
	runs := e.broadcastRuns(res.BroadcastID)
	if len(runs) != expected {
		t.Fatalf("%d runs", len(runs))
	}
	for _, id := range runs {
		if st := e.waitRun(id); st != agents.RunDone {
			t.Fatalf("broadcast run %s", st)
		}
	}
	e.s.Wait()
	team := e.team(tn, tn.member)
	replies := map[uuid.UUID]bool{}
	for _, m := range e.messages(tn, tn.member, team.ID) {
		if m.Role == agents.RoleAssistant {
			if m.RouteReason == nil || *m.RouteReason != agents.ReasonBroadcast || m.AgentID == nil {
				t.Fatalf("a broadcast reply without reason broadcast: %+v", m)
			}
			replies[*m.AgentID] = true
		}
	}
	for _, a := range active {
		if !replies[a.ID] {
			t.Fatalf("%s didn't answer", a.Name)
		}
	}
	if replies[paused.ID] || replies[e.conductor(tn)] || len(replies) != expected {
		t.Fatalf("replies from %v", replies)
	}
	r = e.do(http.MethodGet, api+"/agents/broadcasts", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var bl struct {
		Items []agents.Broadcast `json:"items"`
	}
	r.json(t, &bl)
	if len(bl.Items) != 1 || bl.Items[0].ReplyCount != expected || len(bl.Items[0].Replies) != expected || bl.Items[0].AgentCount != expected {
		t.Fatalf("broadcasts %+v", bl.Items)
	}
	// /broadcast in the team thread is the same, for a manager.
	r = e.do(http.MethodPost, api+"/threads/"+team.ID.String()+"/messages", &tn.member, tn.ws, map[string]any{"content": "/broadcast hello"})
	wantErr(t, r, http.StatusForbidden, "role_required")
	r = e.do(http.MethodPost, api+"/threads/"+team.ID.String()+"/messages", &tn.manager, tn.ws, map[string]any{"content": "/broadcast Status please"})
	want(t, r, http.StatusAccepted)
	e.s.Wait()
	if n := e.count(`SELECT count(*) FROM fos_broadcasts WHERE workspace_id = $1`, tn.ws); n != 2 {
		t.Fatalf("%d broadcasts", n)
	}
}

func TestBroadcastConcurrency4(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("broadcast-four")
	for i := 0; i < 7; i++ {
		e.agent(tn, "Agent "+string(rune('A'+i)), "Works", "")
	}
	c := &concurrency{delay: 300 * time.Millisecond}
	e.llm.UseProvider(c)
	r := e.do(http.MethodPost, api+"/agents/broadcast", &tn.manager, tn.ws, map[string]any{"message": "Go"})
	want(t, r, http.StatusAccepted)
	var res agents.BroadcastResult
	r.json(t, &res)
	for _, id := range e.broadcastRuns(res.BroadcastID) {
		e.waitRun(id)
	}
	e.s.Wait()
	if c.max != agents.BroadcastConcurrency {
		t.Fatalf("at most %d agents answered at once, want %d", c.max, agents.BroadcastConcurrency)
	}
}

func TestBroadcastRefusedOverCap(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("broadcast-cap")
	e.agent(tn, "One", "Works", "")
	e.agent(tn, "Two", "Works", "")
	e.exec(`INSERT INTO fos_usage_events (workspace_id, kind, unit, quantity, cost_cents) VALUES ($1, 'llm', 'tokens', 1, 500)`, tn.ws)
	e.exec(`INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents, alert_pct, hard_stop) VALUES ($1, 'workspace', 100, 80, true)`, tn.ws)
	r := e.do(http.MethodPost, api+"/agents/broadcast", &tn.manager, tn.ws, map[string]any{"message": "Spend"})
	wantErr(t, r, http.StatusConflict, "budget_exceeded")
	if n := e.count(`SELECT count(*) FROM fos_broadcasts WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatal("a refused broadcast was stored")
	}
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'held'`, tn.ws); n != 0 {
		t.Fatalf("%d holds left after a refusal", n)
	}
	// Over a soft cap: 412 with the total, then the confirmed send goes.
	e.exec(`UPDATE fos_budgets SET hard_stop = false WHERE workspace_id = $1`, tn.ws)
	r = e.do(http.MethodPost, api+"/agents/broadcast", &tn.manager, tn.ws, map[string]any{"message": "Spend"})
	wantErr(t, r, http.StatusPreconditionFailed, "confirm_required")
	if !regexp.MustCompile(`A broadcast to \d+ agents costs about`).Match(r.body) || !strings.Contains(string(r.body), "in all") {
		t.Fatalf("412 without the total: %s", r.body)
	}
	r = e.do(http.MethodPost, api+"/agents/broadcast", &tn.manager, tn.ws, map[string]any{"message": "Spend", "confirm": true})
	want(t, r, http.StatusAccepted)
	e.s.Wait()
}

// ---- dispatch ----

func (e *env) receipts(tn tenant, thread uuid.UUID) []agents.Message {
	var out []agents.Message
	for _, m := range e.messages(tn, tn.member, thread) {
		if m.Role == agents.RoleReceipt {
			out = append(out, m)
		}
	}
	return out
}

func TestDispatchAgentReceipt(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dispatch-agent")
	a := e.agent(tn, "Builder", "Builds pages", "")
	team := e.team(tn, tn.member)
	r := e.do(http.MethodPost, api+"/agents/dispatch", &tn.member, tn.ws, map[string]any{
		"target": map[string]any{"kind": "agent", "id": a.ID}, "request": "Build the pricing page", "thread_id": team.ID})
	want(t, r, http.StatusCreated)
	var out struct {
		Receipt agents.Receipt `json:"receipt"`
	}
	r.json(t, &out)
	rc := out.Receipt
	if rc.Text != "Sent to Builder as a task" || rc.RunID == nil || rc.TaskID == nil || !strings.Contains(rc.Href, rc.RunID.String()) {
		t.Fatalf("receipt %+v", rc)
	}
	if st := e.waitRun(*rc.RunID); st != agents.RunDone {
		t.Fatalf("dispatch run %s", st)
	}
	e.s.Wait()
	if n := e.count(`SELECT count(*) FROM fos_agent_tasks WHERE id = $1 AND owner_kind = 'agent' AND source = 'dispatch' AND agent_id = $2`, *rc.TaskID, a.ID); n != 1 {
		t.Fatal("no dispatch task")
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_runs WHERE id = $1 AND trigger = 'dispatch' AND dispatch_id = $2 AND task_id = $3`, *rc.RunID, rc.ID, *rc.TaskID); n != 1 {
		t.Fatal("the run isn't a dispatch run on the task")
	}
	if n := e.count(`SELECT count(*) FROM fos_dispatches WHERE id = $1 AND status = 'done'`, rc.ID); n != 1 {
		t.Fatal("the dispatch isn't done")
	}
	rs := e.receipts(tn, team.ID)
	if len(rs) != 1 || rs[0].Content != "Sent to Builder as a task" || !strings.Contains(string(rs[0].Parts), rc.ID.String()) {
		t.Fatalf("receipts %+v", rs)
	}
	// The explicit prefix in the team thread does the same and keeps the message.
	pr := e.post(tn, tn.member, team.ID, "/dispatch @builder Add an FAQ")
	if pr.RunID == nil || pr.Message.Content != "/dispatch @builder Add an FAQ" {
		t.Fatalf("post %+v", pr)
	}
	e.waitRun(*pr.RunID)
	e.s.Wait()
	if rs := e.receipts(tn, team.ID); len(rs) != 2 {
		t.Fatalf("%d receipts after two dispatches", len(rs))
	}
	if n := e.count(`SELECT count(*) FROM fos_deliverables WHERE agent_id = $1`, a.ID); n != 2 {
		t.Fatalf("%d deliverables from two dispatch runs", n)
	}
}

func miosaEnv(t *testing.T) *env {
	return newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{"llm": true, "miosa": true} })
}

func (e *env) sandbox(tn tenant, name string) *compute.Computer {
	e.t.Helper()
	c, err := compute.From(e.d).CreateSandbox(platform.JobScope(context.Background(), tn.ws, "test"), compute.SystemActor("test"),
		compute.SandboxSpec{Name: name, Preset: "light", TTLSec: 3600, IdempotencyKey: "m05-" + name + "-" + uuid.NewString()})
	if err != nil {
		e.t.Fatalf("create sandbox: %v", err)
	}
	return c
}

func TestDispatchComputerReceipt(t *testing.T) {
	e := miosaEnv(t)
	tn := e.tenant("dispatch-computer")
	box := e.sandbox(tn, "buildbox")
	team := e.team(tn, tn.manager)
	r := e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, map[string]any{
		"target": map[string]any{"kind": "computer", "id": box.ID}, "request": "echo hi", "thread_id": team.ID})
	want(t, r, http.StatusCreated)
	var out struct {
		Receipt agents.Receipt `json:"receipt"`
	}
	r.json(t, &out)
	if out.Receipt.Text != "Running on buildbox" || out.Receipt.Href != "/compute/"+box.ID.String() || out.Receipt.Status != agents.DispatchDone || out.Receipt.Result != "exit 0: hi" {
		t.Fatalf("receipt %+v", out.Receipt)
	}
	if rs := e.receipts(tn, team.ID); len(rs) != 1 || rs[0].Content != "Running on buildbox" {
		t.Fatalf("receipts %+v", rs)
	}
	// The explicit prefix, by name.
	pr := e.post(tn, tn.manager, team.ID, "/dispatch computer:buildbox echo again")
	if pr.Message.Content == "" || pr.RunID != nil {
		t.Fatalf("post %+v", pr)
	}
	if rs := e.receipts(tn, team.ID); len(rs) != 2 {
		t.Fatalf("%d receipts", len(rs))
	}
	if n := e.count(`SELECT count(*) FROM fos_dispatches WHERE workspace_id = $1 AND target_kind = 'computer' AND compute_ref = $2`, tn.ws, box.ID.String()); n != 2 {
		t.Fatalf("%d computer dispatches", n)
	}
}

func TestDispatchFailureNoReceipt(t *testing.T) {
	e := miosaEnv(t)
	tn := e.tenant("dispatch-fail")
	team := e.team(tn, tn.manager)
	nothing := func(what string) {
		t.Helper()
		if n := e.count(`SELECT count(*) FROM fos_dispatches WHERE workspace_id = $1`, tn.ws); n != 0 {
			t.Fatalf("%s: %d dispatches written", what, n)
		}
		if rs := e.receipts(tn, team.ID); len(rs) != 0 {
			t.Fatalf("%s: %d receipts", what, len(rs))
		}
		if n := e.count(`SELECT count(*) FROM fos_messages WHERE thread_id = $1`, team.ID); n != 0 {
			t.Fatalf("%s: %d messages left by a refused dispatch", what, n)
		}
	}
	body := func(kind string, id uuid.UUID, req string) map[string]any {
		return map[string]any{"target": map[string]any{"kind": kind, "id": id}, "request": req, "thread_id": team.ID}
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, body("agent", uuid.New(), "x")), http.StatusNotFound, "not_found")
	paused := e.agent(tn, "Napper", "Naps", "")
	want(t, e.do(http.MethodPatch, api+"/agents/"+paused.ID.String(), &tn.manager, tn.ws, map[string]any{"state": "paused"}), http.StatusOK)
	wantErr(t, e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, body("agent", paused.ID, "x")), http.StatusConflict, "agent_paused")
	wantErr(t, e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, body("agent", paused.ID, " ")), http.StatusBadRequest, "empty_request")
	nothing("agent refusals")
	box := e.sandbox(tn, "sleepy")
	if _, err := compute.From(e.d).Sleep(platform.JobScope(context.Background(), tn.ws, "test"), box.ID, "test"); err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, body("computer", box.ID, "ls")), http.StatusConflict, "not_live")
	nothing("a sleeping computer")
	// The provider fails: 502 with its real error, and nothing written.
	box2 := e.sandbox(tn, "flaky")
	compute.FakeOf(e.d).Set(fakes.ScenarioError)
	r := e.do(http.MethodPost, api+"/agents/dispatch", &tn.manager, tn.ws, body("computer", box2.ID, "ls"))
	compute.FakeOf(e.d).Set(fakes.ScenarioOK)
	want(t, r, http.StatusBadGateway)
	if !strings.Contains(string(r.body), "fake service error") {
		t.Fatalf("502 without the provider's error: %s", r.body)
	}
	nothing("a provider failure")
	// /dispatch to a name nobody has.
	r = e.do(http.MethodPost, api+"/threads/"+team.ID.String()+"/messages", &tn.manager, tn.ws, map[string]any{"content": "/dispatch computer:nope ls"})
	wantErr(t, r, http.StatusBadRequest, "unknown_computer")
	nothing("an unknown computer")
}

func TestOneReceiptPerDispatch(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dispatch-once")
	a := e.agent(tn, "Single", "Works once", "")
	team := e.team(tn, tn.member)
	body := map[string]any{"target": map[string]any{"kind": "agent", "id": a.ID}, "request": "Once", "thread_id": team.ID}
	hdr := map[string]string{"Idempotency-Key": "dispatch-once-1"}
	r1 := e.do(http.MethodPost, api+"/agents/dispatch", &tn.member, tn.ws, body, hdr)
	want(t, r1, http.StatusCreated)
	r2 := e.do(http.MethodPost, api+"/agents/dispatch", &tn.member, tn.ws, body, hdr)
	want(t, r2, http.StatusCreated)
	if string(r1.body) != string(r2.body) {
		t.Fatalf("a retried dispatch answered differently:\n%s\n%s", r1.body, r2.body)
	}
	// And two separate dispatches: two rows, two receipts.
	want(t, e.do(http.MethodPost, api+"/agents/dispatch", &tn.member, tn.ws, body), http.StatusCreated)
	e.s.Wait()
	d := e.count(`SELECT count(*) FROM fos_dispatches WHERE workspace_id = $1`, tn.ws)
	rc := e.count(`SELECT count(*) FROM fos_messages WHERE thread_id = $1 AND role = 'receipt'`, team.ID)
	linked := e.count(`SELECT count(*) FROM fos_dispatches WHERE workspace_id = $1 AND receipt_message_id IS NOT NULL`, tn.ws)
	if d != 2 || rc != 2 || linked != 2 {
		t.Fatalf("dispatches %d receipts %d linked %d", d, rc, linked)
	}
}
