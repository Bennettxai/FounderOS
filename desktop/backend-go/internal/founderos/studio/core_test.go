package studio_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

var studioTables = []string{"fos_studio_settings", "fos_studio_workers", "fos_studio_worker_presets", "fos_studio_sources", "fos_studio_shoots",
	"fos_studio_clips", "fos_studio_shots", "fos_studio_photos", "fos_studio_transcripts", "fos_studio_dump_plans", "fos_studio_oe_docs",
	"fos_studio_edits", "fos_studio_edit_shoots", "fos_studio_versions", "fos_studio_notes", "fos_studio_handoffs", "fos_studio_jobs",
	"fos_studio_runs", "fos_studio_styles", "fos_studio_style_versions", "fos_studio_style_sources", "fos_studio_skills",
	"fos_studio_skill_versions", "fos_studio_rules", "fos_studio_rule_events", "fos_studio_assets", "fos_studio_uploads",
	"fos_studio_upload_parts", "fos_studio_pillars", "fos_studio_targets", "fos_studio_ideas", "fos_studio_idea_shoots",
	"fos_studio_entries", "fos_studio_angle_runs", "fos_studio_posts", "fos_studio_post_runs", "fos_studio_member_publishes",
	"fos_studio_threads", "fos_studio_thread_refs", "fos_studio_actions"}

// M02-B01: every table has the §6.2 contract (RLS enabled and forced, the
// workspace policy, grants to fos_app) and the turn log view exists.
func TestM02Migrations(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for _, tbl := range studioTables {
		var rls, force bool
		var policies int
		if err := e.pool.QueryRow(ctx, `SELECT c.relrowsecurity, c.relforcerowsecurity,
			(SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'fos_workspace_isolation')
			FROM pg_class c WHERE c.relname = $1`, tbl).Scan(&rls, &force, &policies); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !force || policies != 1 {
			t.Errorf("%s: rls %v force %v policy %d", tbl, rls, force, policies)
		}
		var canSelect bool
		_ = e.pool.QueryRow(ctx, `SELECT has_table_privilege('fos_app', $1, 'SELECT')`, tbl).Scan(&canSelect)
		if !canSelect {
			t.Errorf("%s: fos_app can't select", tbl)
		}
	}
	var view bool
	_ = e.pool.QueryRow(ctx, `SELECT has_table_privilege('fos_app', 'fos_studio_turn_log', 'SELECT')`).Scan(&view)
	if !view {
		t.Fatal("fos_studio_turn_log isn't readable by fos_app")
	}
}

func asApp(t *testing.T, e *env, user string, fn func(ctx context.Context, q func(string, ...any) error) error) error {
	t.Helper()
	ctx := context.Background()
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, e.ws.String(), user); err != nil {
		t.Fatal(err)
	}
	return fn(ctx, func(q string, args ...any) error { _, err := tx.Exec(ctx, q, args...); return err })
}

func TestHandoffLogAppendOnly(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_studio_handoffs (workspace_id, action) VALUES ($1, 'passed')`, e.ws)
	for _, q := range []string{`UPDATE fos_studio_handoffs SET action = 'kept'`, `DELETE FROM fos_studio_handoffs`} {
		if _, err := e.pool.Exec(context.Background(), q); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Fatalf("%s: %v", q, err)
		}
	}
	err := asApp(t, e, e.owner.ID, func(ctx context.Context, q func(string, ...any) error) error {
		return q(`INSERT INTO fos_studio_handoffs (workspace_id, action) VALUES ($1, 'kept')`, e.ws)
	})
	if err != nil {
		t.Fatalf("fos_app insert: %v", err)
	}
}

func TestRuleEventsAppendOnly(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_studio_rule_events (workspace_id, rule_id, action) VALUES ($1, gen_random_uuid(), 'created')`, e.ws)
	for _, q := range []string{`UPDATE fos_studio_rule_events SET action = 'edited'`, `DELETE FROM fos_studio_rule_events`} {
		if _, err := e.pool.Exec(context.Background(), q); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

func TestActionsAppendOnly(t *testing.T) {
	e := newEnv(t)
	id := e.id(`INSERT INTO fos_studio_actions (workspace_id, tool, via, ok) VALUES ($1, 'studio_add_note', 'auto', true) RETURNING id`, e.ws)
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE fos_studio_actions SET tool = 'x' WHERE id = $1`, id); err == nil {
		t.Fatal("an action's tool changed")
	}
	if _, err := e.pool.Exec(ctx, `UPDATE fos_studio_actions SET undone_at = now(), undone_by = 'u' WHERE id = $1`, id); err != nil {
		t.Fatalf("undo columns once: %v", err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE fos_studio_actions SET undone_at = now() + interval '1 s' WHERE id = $1`, id); err == nil {
		t.Fatal("undone_at was set twice")
	}
	if _, err := e.pool.Exec(ctx, `DELETE FROM fos_studio_actions WHERE id = $1`, id); err == nil {
		t.Fatal("an action was deleted")
	}
}

func TestStudioThreadRowsFollowThreadPrivacy(t *testing.T) {
	e := newEnv(t)
	agent := e.id(`INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'priv', 'Priv') RETURNING id`, e.ws)
	th := e.id(`INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key) VALUES ($1, 'direct', $2, $3, 'studio:t:x') RETURNING id`, e.ws, agent, e.owner.ID)
	e.exec(`INSERT INTO fos_studio_threads (workspace_id, thread_id) VALUES ($1, $2)`, e.ws, th)
	e.exec(`INSERT INTO fos_studio_thread_refs (workspace_id, thread_id, ref_kind, ref_id) VALUES ($1, $2, 'edit', 'x')`, e.ws, th)
	count := func(user string) (n int) {
		ctx := context.Background()
		tx, _ := e.pool.Begin(ctx)
		defer tx.Rollback(ctx)
		_, _ = tx.Exec(ctx, `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, e.ws.String(), user)
		var a, b int
		_ = tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM fos_studio_threads), (SELECT count(*) FROM fos_studio_thread_refs)`).Scan(&a, &b)
		return a + b
	}
	if n := count(e.owner.ID); n != 2 {
		t.Fatalf("owner sees %d rows", n)
	}
	if n := count(e.manager.ID); n != 0 {
		t.Fatalf("another member sees %d rows of a private thread", n)
	}
}

// ---- M02-B02 ----

func TestPolicyMatrix(t *testing.T) {
	want := map[string]platform.Role{"chat": platform.RoleManager, "watch.view": platform.RoleMember, "team.view": platform.RoleManager,
		"edit.begin": platform.RoleMember, "note.write": platform.RoleMember, "revision.request": platform.RoleMember, "edit.rerender": platform.RoleMember,
		"handoff.send": platform.RoleMember, "edit.review": platform.RoleManager, "revision.style_change": platform.RoleAdmin, "posts.write": platform.RoleManager,
		"publish.member": platform.RoleMember, "footage": platform.RoleManager, "queue.view": platform.RoleMember, "queue.manage": platform.RoleManager,
		"workers.admin": platform.RoleAdmin, "library.view": platform.RoleMember, "library.train": platform.RoleManager, "rules.scoped": platform.RoleManager,
		"library.admin": platform.RoleAdmin, "settings.admin": platform.RoleAdmin}
	for _, row := range studio.Policy {
		if w, ok := want[row.Action]; ok && w != row.Min {
			t.Errorf("%s: min %s, §5.2 says %s", row.Action, row.Min, w)
		}
		for _, r := range []platform.Role{platform.RoleMember, platform.RoleManager, platform.RoleAdmin, platform.RoleOwner} {
			if studio.Can(r, row.Action) != r.AtLeast(row.Min) {
				t.Errorf("%s × %s", row.Action, r)
			}
		}
	}
	e := newEnv(t)
	for _, ri := range e.d.Routes.All() {
		if !strings.HasPrefix(ri.Path, platform.PrefixSession+"/studio") {
			continue
		}
		if ri.MinRole == platform.RoleNone {
			t.Errorf("%s %s has no minimum role", ri.Method, ri.Path)
		}
	}
	// A member below a manager route gets 403; a viewer gets 403 everywhere.
	wantErr(t, e.call("GET", "/footage/search", e.member, nil), 403, "role_required")
	if r := e.call("GET", "/queue", e.viewer, nil); r.status != 403 {
		t.Fatalf("viewer: %d", r.status)
	}
}

func TestMemberSeesOnlyOwnEdits(t *testing.T) {
	e := newEnv(t)
	mine := e.edit("Owner cut", "review", 1)
	theirs := e.edit("Member cut", "review", 1)
	e.exec(`UPDATE fos_studio_edits SET handoff = 'team', handoff_user_id = $2 WHERE id = $1`, theirs, e.member.ID)
	want(t, e.call("GET", "/edits/"+theirs.String(), e.member, nil), 200)
	wantErr(t, e.call("GET", "/edits/"+mine.String(), e.member, nil), 404, "not_found")
	r := e.call("GET", "/edits/search", e.member, nil)
	want(t, r, 200)
	items := r.body["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != theirs.String() {
		t.Fatalf("member search: %s", r.raw)
	}
}

func TestMemberHasNoChat(t *testing.T) {
	e := newEnv(t)
	for _, p := range []string{"/brief", "/threads", "/mentions", "/refs?refs=edit:x"} {
		wantErr(t, e.call("GET", p, e.member, nil), 403, "role_required")
	}
	wantErr(t, e.call("POST", "/threads", e.member, map[string]any{}), 403, "role_required")
	wantErr(t, e.call("POST", "/actions", e.member, map[string]any{"tool": "studio_add_note", "via": "card"}), 403, "role_required")
}

// ---- M02-B03 ----

func TestWorkerProfileNeedsStudioRole(t *testing.T) {
	e := newEnv(t)
	res, err := compute.From(e.d).RegisterMachine(e.ownerCtx(), compute.Actor{Kind: platform.ActorUser, ID: e.owner.ID, Role: platform.RoleOwner}, "General Mac", "macos", compute.RoleGeneral)
	if err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.call("POST", "/workers", e.owner, map[string]any{"computer_id": res.Computer.ID}), 409, "not_studio_role")
	m := e.mac("Studio Mac", true)
	wantErr(t, e.call("POST", "/workers", e.owner, map[string]any{"computer_id": m.computer}), 409, "profile_exists")
	wantErr(t, e.call("POST", "/workers", e.manager, map[string]any{"computer_id": m.computer}), 403, "role_required")
}

func TestWorkerProfileHasNoTokenColumns(t *testing.T) {
	e := newEnv(t)
	rows, err := e.pool.Query(context.Background(), `SELECT column_name FROM information_schema.columns WHERE table_name = 'fos_studio_workers'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var c string
		_ = rows.Scan(&c)
		for _, bad := range []string{"token", "name", "host", "state", "last_seen"} {
			if strings.Contains(c, bad) {
				t.Errorf("fos_studio_workers.%s: identity and liveness are M06's (R1)", c)
			}
		}
	}
}

func TestOtherWorkspaceMachine404(t *testing.T) {
	e := newEnv(t)
	other := fostest.NewWorkspace(t, e.pool, e.owner, "other "+t.Name())
	cid := e.id(`INSERT INTO fos_computers (workspace_id, kind, role, name, status) VALUES ($1, 'own_machine', 'studio_worker', 'B Mac', 'waiting') RETURNING id`, other)
	wantErr(t, e.call("POST", "/workers", e.owner, map[string]any{"computer_id": cid}), 404, "not_found")
}

func TestMachineWithoutProfile404(t *testing.T) {
	e := newEnv(t)
	res, err := compute.From(e.d).RegisterMachine(e.ownerCtx(), compute.Actor{Kind: platform.ActorUser, ID: e.owner.ID, Role: platform.RoleOwner}, "Bare Mac", "macos", compute.RoleStudioWorker)
	if err != nil {
		t.Fatal(err)
	}
	wantErr(t, e.wcall("GET", "/studio/jobs?queue=1", res.Token, nil), 404, "not_a_studio_worker")
	if r := e.wcall("GET", "/studio/jobs?queue=1", "fosm_nope", nil); r.status != 401 {
		t.Fatalf("bogus token: %d", r.status)
	}
}

// ---- M02-B04 ----

func TestPollCarriesPausedCancelUpdate(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Poll Mac", false)
	ed := e.edit("Poll cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	r := e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	want(t, r, 200)
	if r.body["paused"] != false || len(r.body["jobs"].([]any)) != 1 || r.body["poll_every_s"].(float64) != 10 {
		t.Fatalf("poll: %s", r.raw)
	}
	want(t, e.claim(m, j), 200)
	want(t, e.call("POST", "/jobs/"+j.String()+"/cancel", e.manager, nil), 200)
	want(t, e.call("POST", "/queue/pause", e.manager, map[string]any{"paused": true}), 200)
	r = e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	if r.body["paused"] != true || len(r.body["cancel"].([]any)) != 1 || r.body["cancel"].([]any)[0] != j.String() {
		t.Fatalf("paused and cancel: %s", r.raw)
	}
	if _, ok := r.body["update"]; ok {
		t.Fatal("update offered with the release gate unarmed")
	}
	env := e.s.EnvNow()
	env.ShaSet, env.PipelineSHA = true, "abcdef1234567890"
	e.s.SetEnv(env)
	e.beat(m, []string{"edit", "render"}, "0000000-0.0.1", &j, true)
	r = e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	if r.body["update"] != "fake-"+studio.AdapterVersion && r.body["update"] != "abcdef1-"+studio.AdapterVersion {
		t.Fatalf("update: %s", r.raw)
	}
}

func TestStaleRequeuesAfter120s(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Stale Mac", false)
	ed := e.edit("Stale cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	e.beat(m, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, &j, true)
	e.advance(100 * time.Second)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "running" {
		t.Fatalf("requeued after 100 s: %s", st)
	}
	e.advance(30 * time.Second)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "queued" {
		t.Fatalf("after 130 s silent: %s", st)
	}
	if v := e.scalar(`SELECT current_job_id::text FROM fos_studio_workers WHERE id = $1`, m.worker); v != "" {
		t.Fatal("the worker still reads busy")
	}
}

func TestOrphanUsesHeartbeatRunningJob(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Orphan Mac", false)
	ed := e.edit("Orphan cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	for i := 0; i < 4; i++ { // beats that name the job keep it running
		e.advance(40 * time.Second)
		e.beat(m, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, &j, true)
		e.s.SweepOnce(context.Background())
	}
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "running" {
		t.Fatalf("named by the heartbeat but %s", st)
	}
	e.beat(m, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "queued" {
		t.Fatalf("orphan claim stayed %s", st)
	}
}

func TestRestartGrace180s(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Grace Mac", false)
	ed := e.edit("Grace cut", "in_edit", 0)
	j := e.job("start_edit", &ed, nil)
	want(t, e.claim(m, j), 200)
	e.s.SetBootAt(e.clock())
	e.advance(170 * time.Second)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "running" {
		t.Fatalf("requeued inside the restart grace: %s", st)
	}
	e.advance(20 * time.Second)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, j); st != "queued" {
		t.Fatalf("after the grace: %s", st)
	}
}

func TestAsleepStaysAsleep(t *testing.T) {
	e := newEnv(t)
	c := e.cloud("Sleepy", ptrF(100), "asleep")
	e.exec(`UPDATE fos_computers SET last_seen_at = $2 WHERE id = $1`, c.computer, e.clock().Add(-3*time.Hour))
	r := e.call("GET", "/workers", e.manager, nil)
	want(t, r, 200)
	w := r.body["items"].([]any)[0].(map[string]any)
	if w["state"] != "asleep" {
		t.Fatalf("state %v", w["state"])
	}
}

func ptrF(v float64) *float64 { return &v }

// ---- M02-B05 ----

func TestClaimRefusals(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Claim Mac", false)
	other := e.mac("Other Mac", false)
	named := func(n string) uuid.UUID { return e.edit(n, "in_edit", 0) }
	check := func(name string, r resp, msg string) {
		t.Helper()
		if r.status != 409 || !strings.Contains(r.msg(), msg) {
			t.Errorf("%s: %d %s, want 409 %q", name, r.status, r.msg(), msg)
		}
	}
	// 1 not queued
	done := e.job("start_edit", ptrU(named("Done cut")), nil)
	e.exec(`UPDATE fos_studio_jobs SET status = 'done', finished_at = now() WHERE id = $1`, done)
	check("1", e.claim(m, done), "Done cut is done")
	// 2 paused
	j := e.job("start_edit", ptrU(named("Queued cut")), nil)
	e.exec(`INSERT INTO fos_studio_settings (workspace_id, queue_paused) VALUES ($1, true)`, e.ws)
	check("2", e.claim(m, j), "the queue is paused")
	e.exec(`UPDATE fos_studio_settings SET queue_paused = false`)
	// 3 paused worker, not ready, offline; switched off via the service
	e.exec(`UPDATE fos_studio_workers SET paused = true WHERE id = $1`, m.worker)
	check("3 paused", e.claim(m, j), "Claim Mac is paused")
	e.exec(`UPDATE fos_studio_workers SET paused = false, ready_at = NULL WHERE id = $1`, m.worker)
	e.exec(`UPDATE fos_computers SET self_check = jsonb_build_object('ok', false, 'failing', '[]'::jsonb) WHERE id = $1`, m.computer)
	check("3 not ready", e.claim(m, j), "Claim Mac is not ready yet")
	e.beat(m, []string{"edit", "render", "train"}, "fake-"+studio.AdapterVersion, nil, true)
	e.advance(60 * time.Second)
	check("3 offline", e.claim(m, j), "Claim Mac is offline")
	e.beat(m, []string{"edit", "render", "train"}, "fake-"+studio.AdapterVersion, nil, true)
	// 4 for another worker
	e.exec(`UPDATE fos_studio_jobs SET worker_id = $2 WHERE id = $1`, j, other.worker)
	check("4", e.claim(m, j), "Queued cut is for Other Mac")
	e.exec(`UPDATE fos_studio_jobs SET worker_id = NULL WHERE id = $1`, j)
	// 5 grade on a non-grade worker
	g := e.job("grade", nil, nil)
	check("5", e.claim(m, g), "Claim Mac cannot grade")
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id = $1`, g)
	// 6 the release gate, armed with a pinned SHA
	env := e.s.EnvNow()
	armed := env
	armed.ShaSet = true
	e.s.SetEnv(armed)
	e.beat(m, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, false, "ffmpeg", "node", "whisper", "claude", "yt-dlp")
	check("6 failing", e.claim(m, j), "Claim Mac failed its self-check: ffmpeg, node, whisper, claude")
	e.beat(m, []string{"edit", "render"}, "fake-0.0.0", nil, true)
	check("6 behind", e.claim(m, j), "Claim Mac is on fake-0.0.0; the release is fake-"+studio.AdapterVersion+". It updates before it takes work")
	e.beat(m, []string{"render"}, "fake-"+studio.AdapterVersion, nil, true)
	check("6 caps", e.claim(m, j), "Claim Mac cannot edit yet")
	e.exec(`UPDATE fos_computers SET self_check = NULL WHERE id = $1`, m.computer)
	check("6 never", e.claim(m, j), "Claim Mac has not run its self-check yet")
	e.s.SetEnv(env)
	e.beat(m, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	// 7 training needs the train cap, and finished uploads
	style := e.id(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'train-me', 'Train me', 'short-form', '9:16', 'training') RETURNING id`, e.ws)
	tr := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, style_id) VALUES ($1, 'skill_train', $2) RETURNING id`, e.ws, style)
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id = $1`, j)
	check("7 train", e.claim(m, tr), "Claim Mac has not passed the train check")
	e.beat(m, []string{"edit", "render", "train"}, "fake-"+studio.AdapterVersion, nil, true)
	up := e.id(`INSERT INTO fos_studio_uploads (workspace_id, purpose, name, size_bytes, parts_total, storage_key, created_by_kind, expires_at)
		VALUES ($1, 'style_source', 's.mp4', 1, 1, 'k', 'user', now() + interval '1 day') RETURNING id`, e.ws)
	e.exec(`INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, upload_id, state) VALUES ($1, $2, 'upload', $3, 'uploading')`, e.ws, style, up)
	check("7 uploads", e.claim(m, tr), "Train me waits for its uploads to finish")
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id = $1`, tr)
	// 8 a member's job never on a Mac
	mj := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, payload) VALUES ($1, 'start_edit', $2, jsonb_build_object('owner_user_id', $3::text)) RETURNING id`,
		e.ws, named("Member cut"), e.member.ID)
	check("8", e.claim(m, mj), "Member cut is a team member's; it runs on a cloud worker, never on Claim Mac")
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id = $1`, mj)
	// 9 one job at a time
	a := e.job("start_edit", ptrU(named("First cut")), nil)
	b := e.job("start_edit", ptrU(named("Second cut")), nil)
	want(t, e.claim(m, a), 200)
	check("9", e.claim(m, b), "First cut is still running on Claim Mac; one job at a time")
	// 10 ahead in the queue
	c := e.job("start_edit", ptrU(named("Third cut")), nil)
	e.beat(other, []string{"edit", "render"}, "fake-"+studio.AdapterVersion, nil, true)
	check("10", e.claim(other, c), "Second cut is ahead in the queue")
	// 11 a pinned skill that changed fails the job
	e.exec(`INSERT INTO fos_studio_skills (workspace_id, slug, version) VALUES ($1, 'captions', 'aaaaaaaaaaaa')`, e.ws)
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id IN ($1, $2)`, b, c)
	s := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, skills) VALUES ($1, 'start_edit', $2, '[{"slug": "captions", "version": "bbbbbbbbbbbb"}]') RETURNING id`, e.ws, named("Skill cut"))
	check("11", e.claim(other, s), "captions changed since this was queued. Queue it again to use the new version")
	if st := e.scalar(`SELECT status FROM fos_studio_jobs WHERE id = $1`, s); st != "failed" {
		t.Fatalf("skill job is %s", st)
	}
	// 3 switched off (the route needs an enabled profile, so through the service)
	e.exec(`UPDATE fos_studio_workers SET enabled = false WHERE id = $1`, other.worker)
	q := e.job("start_edit", ptrU(named("Off cut")), nil)
	_, err := e.s.Claim(platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorMachine, MachineID: other.computer}), studio.Worker{ID: other.worker}, q)
	if err == nil || !strings.Contains(err.Error(), "Other Mac is switched off") {
		t.Fatalf("switched off: %v", err)
	}
	wantErr(t, e.wcall("GET", "/studio/jobs", other.token, nil), 404, "not_a_studio_worker")
}

func ptrU(id uuid.UUID) *uuid.UUID { return &id }

func TestOneJobPerWorkerIndex(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Index Mac", false)
	e.exec(`INSERT INTO fos_studio_jobs (workspace_id, kind, status, taken_by_worker_id) VALUES ($1, 'smoke', 'running', $2)`, e.ws, m.worker)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_studio_jobs (workspace_id, kind, status, taken_by_worker_id) VALUES ($1, 'smoke', 'running', $2)`, e.ws, m.worker); err == nil {
		t.Fatal("two running jobs on one worker")
	}
}

func TestQueueForFilters(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Filter Mac", false)
	other := e.mac("Elsewhere", false)
	ok := e.job("start_edit", ptrU(e.edit("Open cut", "in_edit", 0)), nil)
	e.job("start_edit", ptrU(e.edit("Theirs", "in_edit", 0)), &other.worker)
	e.job("grade", nil, nil)
	e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, payload) VALUES ($1, 'start_edit', jsonb_build_object('owner_user_id', $2::text)) RETURNING id`, e.ws, e.member.ID)
	e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, skills) VALUES ($1, 'start_edit', '[{"slug": "gone", "version": "000000000000"}]') RETURNING id`, e.ws)
	idx := e.job("footage_index", nil, nil)
	r := e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	want(t, r, 200)
	jobs := r.body["jobs"].([]any)
	if len(jobs) != 2 || jobs[0].(map[string]any)["id"] != ok.String() || jobs[1].(map[string]any)["id"] != idx.String() {
		t.Fatalf("queue for the Mac: %s", r.raw)
	}
}

func TestWaitingReasons(t *testing.T) {
	e := newEnv(t)
	g := e.job("grade", nil, nil)
	r := e.call("GET", "/jobs/"+g.String(), e.owner, nil)
	if r.body["waiting_reason"] != "Waiting for a Mac with DaVinci Resolve. None is registered." {
		t.Fatalf("no Mac: %s", r.raw)
	}
	m := e.mac("Grader", true)
	e.advance(2 * time.Hour)
	r = e.call("GET", "/jobs/"+g.String(), e.owner, nil)
	if r.body["waiting_reason"] != "Waiting for a Mac that can grade (none online)" {
		t.Fatalf("offline Mac: %s", r.raw)
	}
	j := e.job("start_edit", ptrU(e.edit("Pinned cut", "in_edit", 0)), &m.worker)
	r = e.call("GET", "/jobs/"+j.String(), e.owner, nil)
	if r.body["waiting_reason"] != "Waiting for Grader (offline 2 h)" {
		t.Fatalf("pinned to an offline worker: %s", r.raw)
	}
	want(t, e.call("POST", "/queue/pause", e.manager, map[string]any{"paused": true}), 200)
	r = e.call("GET", "/jobs/"+j.String(), e.owner, nil)
	if r.body["waiting_reason"] != "Waiting: the queue is paused" {
		t.Fatalf("paused: %s", r.raw)
	}
}
