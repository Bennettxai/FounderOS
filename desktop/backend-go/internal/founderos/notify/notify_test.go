package notify_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// ---- W14-22: one notifier, upstream's push service attached ----

// TestPushSentWhenKeysSet: with VAPID keys set, a notice writes its row and
// reaches the subscriber's push endpoint, encrypted, with the payload the
// service worker reads (notification_id for /n/<id>).
func TestPushSentWhenKeysSet(t *testing.T) {
	e := newEnv(t, true)
	if !e.n.PushConfigured() {
		t.Fatal("push not configured with keys set")
	}
	e.push.subscribe(t, e.pool, e.owner.ID)
	ids, err := e.n.Notify(e.userCtx(e.owner, platform.RoleOwner), e.ws, []string{e.owner.ID}, notify.TypeApprovalRequested, "Approval needed", "Send the invoice. About $0.42.", "/approvals/x")
	if err != nil || len(ids) != 1 {
		t.Fatalf("notify: %v %v", ids, err)
	}
	got := e.waitPushes(1)
	if len(got) != 1 {
		t.Fatalf("%d pushes, want 1", len(got))
	}
	m := got[0]
	if m.Err != nil {
		t.Fatalf("push did not decrypt: %v", m.Err)
	}
	if m.Payload.Title != "Approval needed" || m.Payload.Body != "Send the invoice. About $0.42." {
		t.Fatalf("payload %+v", m.Payload)
	}
	if m.Payload.Data["notification_id"] != ids[0] || m.Payload.Data["type"] != notify.TypeApprovalRequested {
		t.Fatalf("data %+v, want notification_id %s", m.Payload.Data, ids[0])
	}
	if m.Payload.Icon != "/icon-192.png" || m.Payload.Badge != "/badge-72.png" {
		t.Fatalf("icon %q badge %q", m.Payload.Icon, m.Payload.Badge)
	}
	if !strings.HasPrefix(m.Headers.Get("Authorization"), "vapid ") || m.Headers.Get("Content-Encoding") != "aes128gcm" {
		t.Fatalf("headers %v", m.Headers)
	}
	var href string
	if err := e.pool.QueryRow(context.Background(), `SELECT metadata->>'href' FROM notifications WHERE id = $1 AND user_id = $2`, ids[0], e.owner.ID).Scan(&href); err != nil || href != "/approvals/x" {
		t.Fatalf("row href %q %v", href, err)
	}
}

// TestNoPushWithoutKeys: keys unset means push off (master §8): the row is
// written and nothing reaches the push endpoint.
func TestNoPushWithoutKeys(t *testing.T) {
	e := newEnv(t, false)
	if e.n.PushConfigured() {
		t.Fatal("push configured without keys")
	}
	e.push.subscribe(t, e.pool, e.owner.ID)
	ids, err := e.n.Notify(e.userCtx(e.owner, platform.RoleOwner), e.ws, []string{e.owner.ID}, notify.TypeChatReply, "Ada replied", "Done.", "/chat")
	if err != nil || len(ids) != 1 {
		t.Fatalf("notify: %v %v", ids, err)
	}
	time.Sleep(200 * time.Millisecond)
	if got := e.waitPushes(0); len(got) != 0 {
		t.Fatalf("%d pushes without keys", len(got))
	}
	if n := e.count(`SELECT count(*) FROM notifications WHERE id = $1`, ids[0]); n != 1 {
		t.Fatal("no row")
	}
}

// TestQuietHoursRespected: upstream's dispatcher holds push during the
// person's quiet hours; the row (the bell) still lands.
func TestQuietHoursRespected(t *testing.T) {
	e := newEnv(t, true)
	e.push.subscribe(t, e.pool, e.member.ID)
	e.push.subscribe(t, e.pool, e.admin.ID)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO notification_preferences (user_id, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, quiet_hours_timezone)
		VALUES ($1, true, '00:00', '23:59:59', 'UTC')`, e.member.ID); err != nil {
		t.Fatal(err)
	}
	ids, err := e.n.Notify(e.userCtx(e.owner, platform.RoleOwner), e.ws, []string{e.member.ID, e.admin.ID}, notify.TypeReviewReady, "Ready for review", "Cut v2 is waiting for your review.", "/studio/videos/x")
	if err != nil || len(ids) != 2 {
		t.Fatalf("notify: %v %v", ids, err)
	}
	got := e.waitPushes(1)
	time.Sleep(200 * time.Millisecond)
	got = e.push.all()
	if len(got) != 1 || got[0].Err != nil || got[0].Payload.Data["notification_id"] != ids[1] {
		t.Fatalf("pushes %+v: want only the admin's (the member is in quiet hours)", got)
	}
	if n := e.count(`SELECT count(*) FROM notifications WHERE id = $1 AND user_id = $2`, ids[0], e.member.ID); n != 1 {
		t.Fatal("the quiet member has no row")
	}
}

// TestUsageAlertPushes: a budget alert from M11 goes through the notifier
// and pushes with no other change (W14 §4.5).
func TestUsageAlertPushes(t *testing.T) {
	e := newEnv(t, true)
	e.push.subscribe(t, e.pool, e.owner.ID)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop)
		VALUES ($1, 'workspace', NULL, 1000, 80, false)`, e.ws); err != nil {
		t.Fatal(err)
	}
	u := usage.From(e.d)
	cents := 900.0
	if _, err := u.Record(e.userCtx(e.owner, platform.RoleOwner), platform.UsageEvent{Kind: "other", Unit: "item", Quantity: 1, CostCents: &cents}); err != nil {
		t.Fatal(err)
	}
	u.SweepAlerts(context.Background())
	got := e.waitPushes(1)
	var alert *pushMsg
	for i := range got {
		if got[i].Payload.Data["type"] == usage.NotifyAlert {
			alert = &got[i]
		}
	}
	if alert == nil || alert.Err != nil {
		t.Fatalf("no budget alert push in %+v", got)
	}
	if !strings.Contains(alert.Payload.Title, "alert level") {
		t.Fatalf("title %q", alert.Payload.Title)
	}
}

// ---- W14-28: the demo workspace never pushes ----

// TestDemoScopeNoPush: a notice in the demo workspace is in-app only, even
// with keys set and the person subscribed; the guard resolves the webpush
// slug to its fake there.
func TestDemoScopeNoPush(t *testing.T) {
	e := newEnv(t, true)
	demo := fostest.NewDemoWorkspace(t, e.pool, e.owner, e.ws)
	e.push.subscribe(t, e.pool, e.owner.ID)
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
	if !e.d.Clients.UseFake(ctx, notify.Slug) {
		t.Fatal("the demo scope resolves webpush to the real client")
	}
	ids, err := e.n.Notify(ctx, demo, []string{e.owner.ID}, notify.TypeApprovalRequested, "Approval needed", "Cost not given.", "/approvals/x")
	if err != nil || len(ids) != 1 {
		t.Fatalf("notify: %v %v", ids, err)
	}
	time.Sleep(300 * time.Millisecond)
	if got := e.waitPushes(0); len(got) != 0 {
		t.Fatalf("the demo scope pushed %d times", len(got))
	}
	// The same notice in the real workspace does push.
	if _, err := e.n.Notify(e.userCtx(e.owner, platform.RoleOwner), e.ws, []string{e.owner.ID}, notify.TypeApprovalRequested, "Approval needed", "Cost not given.", "/approvals/y"); err != nil {
		t.Fatal(err)
	}
	if got := e.waitPushes(1); len(got) != 1 {
		t.Fatalf("real workspace: %d pushes", len(got))
	}
}

// ---- W14-24: the target route ----

func (e *env) note(u fostest.User, href string) uuid.UUID {
	e.t.Helper()
	ids, err := e.n.Notify(e.userCtx(u, platform.RoleMember), e.ws, []string{u.ID}, notify.TypeChatReply, "Ada replied", "Done.", href)
	if err != nil || len(ids) != 1 {
		e.t.Fatalf("notify: %v %v", ids, err)
	}
	return uuid.MustParse(ids[0])
}

const targetPath = "/api/v1/fos/notifications/"

// TestTargetOwnerOnly: only the notification's own person gets its target;
// anyone else (even an owner of the same workspace) and an unknown id get
// the same 404.
func TestTargetOwnerOnly(t *testing.T) {
	e := newEnv(t, false)
	id := e.note(e.member, "/approvals/abc")
	if r := e.call("GET", targetPath+id.String()+"/target", e.member, e.ws); r.status != 200 || r.body["href"] != "/approvals/abc" {
		t.Fatalf("own: %d %s", r.status, r.raw)
	}
	for _, u := range []fostest.User{e.owner, e.admin} {
		if r := e.call("GET", targetPath+id.String()+"/target", u, e.ws); r.status != 404 {
			t.Fatalf("another person: %d %s", r.status, r.raw)
		}
	}
	if r := e.call("GET", targetPath+uuid.NewString()+"/target", e.member, e.ws); r.status != 404 {
		t.Fatalf("unknown: %d", r.status)
	}
	// An id that can't exist answers like an unknown one (the phone's /n/<id> hop treats both the same).
	if r := e.call("GET", targetPath+"not-a-uuid/target", e.member, e.ws); r.status != 404 {
		t.Fatalf("bad id: %d", r.status)
	}
	stranger := fostest.NewUser(t, e.pool, "ntf-stranger")
	if r := e.call("GET", targetPath+id.String()+"/target", stranger, e.ws); r.status != 404 && r.status != 403 {
		t.Fatalf("non-member: %d", r.status)
	}
	// Someone else reading it never marked it read.
	var read bool
	_ = e.pool.QueryRow(context.Background(), `SELECT is_read FROM notifications WHERE id = $1`, id).Scan(&read)
	if !read {
		t.Fatal("the owner's own read should have marked it read")
	}
}

// TestTargetRejectsOffsitePath: a stored link that isn't a same-origin path
// is answered as "/".
func TestTargetRejectsOffsitePath(t *testing.T) {
	e := newEnv(t, false)
	for href, want := range map[string]string{
		"https://evil.example/x": "/",
		"//evil.example/x":       "/",
		"/\\evil.example":        "/",
		"javascript:alert(1)":    "/",
		"":                       "/",
		"/studio/videos/1?t=12":  "/studio/videos/1?t=12",
	} {
		id := e.note(e.member, href)
		if r := e.call("GET", targetPath+id.String()+"/target", e.member, e.ws); r.status != 200 || r.body["href"] != want {
			t.Errorf("%q: %d %s, want %q", href, r.status, r.raw, want)
		}
	}
	for _, h := range []string{"//x", "https://x", "/ok"} {
		if got := notify.SafeHref(h); (h == "/ok") != (got == h) {
			t.Errorf("SafeHref(%q) = %q", h, got)
		}
	}
}

// TestTargetMarksRead: reading the target marks the notification read, and
// the unread count drops.
func TestTargetMarksRead(t *testing.T) {
	e := newEnv(t, false)
	id := e.note(e.member, "/approvals/abc")
	unread := func() int {
		return e.count(`SELECT count(*) FROM notifications WHERE user_id = $1 AND NOT coalesce(is_read, false)`, e.member.ID)
	}
	if unread() != 1 {
		t.Fatal("not unread to start")
	}
	if r := e.call("GET", targetPath+id.String()+"/target", e.member, e.ws); r.status != 200 {
		t.Fatalf("%d %s", r.status, r.raw)
	}
	if unread() != 0 {
		t.Fatal("still unread")
	}
	if n := e.count(`SELECT count(*) FROM notifications WHERE id = $1 AND read_at IS NOT NULL`, id); n != 1 {
		t.Fatal("no read_at")
	}
	// A second read still answers.
	if r := e.call("GET", targetPath+id.String()+"/target", e.member, e.ws); r.status != 200 {
		t.Fatalf("again: %d", r.status)
	}
}

// ---- W14-27: chat replies and edits ready for review ----

func (e *env) thread(starter fostest.User) (agent, thread uuid.UUID) {
	e.t.Helper()
	ctx := context.Background()
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, $2, 'Ada') RETURNING id`,
		e.ws, "ada-"+strings.ToLower(uuid.NewString()[:6])).Scan(&agent); err != nil {
		e.t.Fatal(err)
	}
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, created_by) VALUES ($1, 'direct', $2, $3, $3) RETURNING id`,
		e.ws, agent, starter.ID).Scan(&thread); err != nil {
		e.t.Fatal(err)
	}
	return agent, thread
}

// finishRun stores a finished chat run in a private direct thread (its
// visibility is the starter's, as M05 writes it) and writes its event in the
// scope the runtime uses: the agent acting for the starter.
func (e *env) finishRun(agent, thread uuid.UUID, status, summary string) {
	e.t.Helper()
	var run uuid.UUID
	var owner string
	_ = e.pool.QueryRow(context.Background(), `SELECT owner_user_id FROM fos_threads WHERE id = $1`, thread).Scan(&owner)
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, thread_id, trigger, status, summary, created_by, visibility_user_id)
		VALUES ($1, $2, $3, 'chat', $4, $5, $6, $6) RETURNING id`, e.ws, agent, thread, status, summary, owner).Scan(&run); err != nil {
		e.t.Fatal(err)
	}
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorAgent, ActorID: agent.String(), UserID: owner, Role: platform.RoleMember})
	if _, err := e.d.Activity.Record(ctx, e.d.DB, platform.Entry{Topic: platform.TopicAgents, Type: "run." + status, SubjectKind: "agent_run",
		SubjectID: run.String(), Summary: "Ada's run " + status + ".", Data: map[string]any{"agent_id": agent, "trigger": "chat"}}); err != nil {
		e.t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	e.n.Wait()
}

func (e *env) notesOf(u fostest.User, typ string) []map[string]any {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT title, coalesce(body, ''), metadata->>'href' FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at`, u.ID, typ)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var title, body, href string
		if err := rows.Scan(&title, &body, &href); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, map[string]any{"title": title, "body": body, "href": href})
	}
	return out
}

// TestRunFinishedNotifiesStarter: an agent run that finishes in a thread
// someone started tells them, with a link to the thread.
func TestRunFinishedNotifiesStarter(t *testing.T) {
	e := newEnv(t, false)
	agent, thread := e.thread(e.member)
	e.finishRun(agent, thread, "done", "The draft is ready in your Drive.")
	got := e.notesOf(e.member, notify.TypeChatReply)
	if len(got) != 1 || got[0]["title"] != "Ada replied" || got[0]["body"] != "The draft is ready in your Drive." || got[0]["href"] != "/chat?thread="+thread.String() {
		t.Fatalf("notices %+v", got)
	}
	if others := e.notesOf(e.owner, notify.TypeChatReply); len(others) != 0 {
		t.Fatalf("someone else was told: %+v", others)
	}
	e.finishRun(agent, thread, "failed", "")
	if got = e.notesOf(e.member, notify.TypeChatReply); len(got) != 2 || got[1]["title"] != "Ada's run failed" {
		t.Fatalf("failed run notice %+v", got)
	}
}

// TestChatReplyNamesAgent (the W14 half of L-W05-3): a chat reply's notice
// carries the agent's id in its metadata, beside href and source, so the
// notifications inbox can show that agent's avatar. A notice no agent sent
// (an edit ready for review) has none.
func TestChatReplyNamesAgent(t *testing.T) {
	e := newEnv(t, false)
	agent, thread := e.thread(e.member)
	e.finishRun(agent, thread, "done", "The draft is ready in your Drive.")
	e.finishRun(agent, thread, "failed", "")
	rows, err := e.pool.Query(context.Background(), `SELECT metadata FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at`, e.member.ID, notify.TypeChatReply)
	if err != nil {
		t.Fatal(err)
	}
	var metas []map[string]any
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		metas = append(metas, m)
	}
	rows.Close()
	if len(metas) != 2 {
		t.Fatalf("chat reply notices %d, want 2: %+v", len(metas), metas)
	}
	for _, m := range metas {
		if m["agent_id"] != agent.String() || m["href"] != "/chat?thread="+thread.String() || m["source"] != "founderos" {
			t.Errorf("metadata %+v, want agent_id %s", m, agent)
		}
	}
	// Not an agent's notice: no agent_id.
	edit := uuid.New()
	ctx := platform.JobScope(context.Background(), e.ws, "studio.upload")
	if _, err := e.d.Activity.Record(ctx, e.d.DB, platform.Entry{Topic: platform.TopicStudio, Type: "edit.review_ready", SubjectKind: "edit", SubjectID: edit.String(),
		Summary: "x", Data: map[string]any{"edit_id": edit, "version": 1, "owner_user_id": e.owner.ID}}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	e.n.Wait()
	var has bool
	if err := e.pool.QueryRow(context.Background(), `SELECT metadata ? 'agent_id' FROM notifications WHERE user_id = $1 AND type = $2`, e.owner.ID, notify.TypeReviewReady).Scan(&has); err != nil || has {
		t.Fatalf("review notice has agent_id %v (%v)", has, err)
	}
}

// TestNoNoticeWhileViewing: no chat reply notice while the starter has the
// thread's stream open; one once they close it.
func TestNoNoticeWhileViewing(t *testing.T) {
	e := newEnv(t, false)
	agent, thread := e.thread(e.member)
	stop := platform.ViewThread(e.userCtx(e.member, platform.RoleMember), thread)
	e.finishRun(agent, thread, "done", "Here it is.")
	if got := e.notesOf(e.member, notify.TypeChatReply); len(got) != 0 {
		t.Fatalf("told while viewing: %+v", got)
	}
	stop()
	e.finishRun(agent, thread, "done", "And again.")
	if got := e.notesOf(e.member, notify.TypeChatReply); len(got) != 1 {
		t.Fatalf("after closing: %+v", got)
	}
}

// TestReviewReadyNotifies: W09-62's edit.review_ready reaches the edit's
// handoff and owner once each, with a link to Watch.
func TestReviewReadyNotifies(t *testing.T) {
	e := newEnv(t, false)
	edit := uuid.New()
	ctx := platform.JobScope(context.Background(), e.ws, "studio.upload")
	if _, err := e.d.Activity.Record(ctx, e.d.DB, platform.Entry{Topic: platform.TopicStudio, Type: "edit.review_ready", SubjectKind: "edit", SubjectID: edit.String(),
		Summary: "Launch cut v2 is waiting for your review.",
		Data:    map[string]any{"edit_id": edit, "version": 2, "owner_user_id": e.owner.ID, "handoff_user_id": e.manager.ID}}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	e.n.Wait()
	for _, u := range []fostest.User{e.owner, e.manager} {
		got := e.notesOf(u, notify.TypeReviewReady)
		if len(got) != 1 || got[0]["title"] != "Ready for review" || got[0]["href"] != "/studio/videos/"+edit.String() || !strings.Contains(got[0]["body"].(string), "v2 is waiting for your review") {
			t.Fatalf("%s: %+v", u.ID, got)
		}
	}
	if got := e.notesOf(e.member, notify.TypeReviewReady); len(got) != 0 {
		t.Fatalf("member told: %+v", got)
	}
	// Owner and handoff the same person: one notice.
	edit2 := uuid.New()
	if _, err := e.d.Activity.Record(ctx, e.d.DB, platform.Entry{Topic: platform.TopicStudio, Type: "edit.review_ready", SubjectKind: "edit", SubjectID: edit2.String(),
		Summary: "x", Data: map[string]any{"edit_id": edit2, "version": 1, "owner_user_id": e.member.ID, "handoff_user_id": e.member.ID}}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	e.n.Wait()
	if got := e.notesOf(e.member, notify.TypeReviewReady); len(got) != 1 {
		t.Fatalf("same person twice: %+v", got)
	}
	_ = json.Marshal
}
