package studio_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// ---- chat helpers ----

func (e *env) thread(u fostest.User, about *uuid.UUID) uuid.UUID {
	e.t.Helper()
	body := map[string]any{}
	if about != nil {
		body["about"] = map[string]any{"kind": "edit", "id": about}
	}
	r := e.call("POST", "/threads", u, body)
	want(e.t, r, 201)
	return uuid.MustParse(r.body["thread_id"].(string))
}

// say posts a message in an M05 thread and waits for the Studio agent's turn.
func (e *env) say(u fostest.User, thread uuid.UUID, content string) {
	e.t.Helper()
	req := httptest.NewRequest("POST", "/api/v1/fos/threads/"+thread.String()+"/messages", reader(map[string]any{"content": content}))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	r := e.send(req)
	if r.status != 202 {
		e.t.Fatalf("post: %d %s", r.status, r.raw)
	}
	agents.From(e.d).Wait()
}

type msg struct {
	Role    string           `json:"role"`
	Content string           `json:"content"`
	Parts   []map[string]any `json:"parts"`
}

func (e *env) messages(u fostest.User, thread uuid.UUID) []msg {
	e.t.Helper()
	req := httptest.NewRequest("GET", "/api/v1/fos/threads/"+thread.String()+"/messages?limit=200", nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	r := e.send(req)
	want(e.t, r, 200)
	var out struct {
		Items []msg `json:"items"`
	}
	r.decode(e.t, &out)
	return out.Items
}

func toolCall(name string, args any) string {
	b, _ := json.Marshal(args)
	return "[[tool:" + name + " " + string(b) + "]]"
}

// runTool calls a registered Studio tool the way M05's loop does.
func (e *env) runTool(u fostest.User, role platform.Role, thread *uuid.UUID, run, name string, args any) map[string]any {
	e.t.Helper()
	tool, ok := agents.LookupTool(e.d, name)
	if !ok {
		e.t.Fatalf("tool %s not registered", name)
	}
	raw, _ := json.Marshal(args)
	tc := agents.ToolCtx{Ctx: platform.AgentScope(e.userCtx(u, role), "studio"), WorkspaceID: e.ws.String(), RunID: run, UserID: u.ID, Deps: e.d}
	if thread != nil {
		tc.ThreadID = thread.String()
	}
	res, err := tool.Run(tc, raw)
	if err != nil {
		e.t.Fatalf("%s: %v", name, err)
	}
	b, _ := json.Marshal(res.Data)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	return out
}

func cardKind(d map[string]any) string {
	c, _ := d["card"].(map[string]any)
	k, _ := c["kind"].(string)
	return k
}

// ---- M02-C02 the agent and T0 tools ----

func TestStudioToolsRegistered(t *testing.T) {
	e := newEnv(t)
	tiers := map[string]platform.ActionClass{}
	for _, tl := range agents.Tools(e.d) {
		if tl.Module == studio.Module {
			tiers[tl.Name] = tl.Class
			if !tl.Locked {
				t.Errorf("%s isn't locked", tl.Name)
			}
		}
	}
	want := map[string]platform.ActionClass{"studio_needs_you": "read", "studio_search_edits": "read", "studio_get_edit": "read", "studio_list_files": "read",
		"studio_list_notes": "read", "studio_compare_versions": "read", "studio_list_runs": "read", "studio_list_rules": "read", "studio_list_styles": "read",
		"studio_search_footage": "read", "studio_get_shot": "read", "studio_search_photos": "read", "studio_footage_status": "read", "studio_draft_rule": "read",
		"studio_add_note": "write", "studio_resolve_note": "write", "studio_reopen_note": "write", "studio_mark_posted": "write", "studio_mark_seen": "write",
		"studio_request_revision": "spend", "studio_approve": "write", "studio_start_edit": "spend", "studio_answer_run": "write", "studio_save_rule": "write",
		"studio_cancel_request": "destroy", "studio_assign_footage": "write", "studio_search_ideas": "read", "studio_capture_idea": "write"}
	for name, class := range want {
		if tiers[name] != class {
			t.Errorf("%s: %q, want %q", name, tiers[name], class)
		}
	}
	if len(tiers) != len(want) {
		t.Fatalf("%d Studio tools, want %d", len(tiers), len(want))
	}
	for _, x := range []string{"studio_add_note", "studio_mark_seen", "studio_capture_idea"} {
		if tl, _ := agents.LookupTool(e.d, x); !tl.DefaultAutoApprove {
			t.Errorf("%s (T1) doesn't default to auto-approve", x)
		}
	}
	if tl, _ := agents.LookupTool(e.d, "studio_approve"); tl.DefaultAutoApprove || tl.ApprovalKind != "studio.approve" || tl.ApprovalExpiry != 30*time.Minute {
		t.Fatalf("T2 approve: auto %v kind %s expiry %s", tl.DefaultAutoApprove, tl.ApprovalKind, tl.ApprovalExpiry)
	}
	if err := agents.From(e.d).EnsureBuiltins(e.ownerCtx()); err != nil {
		t.Fatal(err)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_agent_tools t JOIN fos_agents a ON a.id = t.agent_id WHERE a.builtin_key = 'studio' AND a.workspace_id = $1
		AND t.tool_name LIKE 'studio\_%' AND t.auto_approve = (t.tool_name IN ('studio_add_note', 'studio_resolve_note', 'studio_reopen_note', 'studio_mark_posted', 'studio_mark_seen', 'studio_capture_idea'))`, e.ws); n != "28" {
		t.Fatalf("%s Studio grants with their fixed tier", n)
	}
}

func TestT0ToolsOnFixture(t *testing.T) {
	e := newEnv(t)
	f := e.fixture()
	review := f.edits["review"][0]
	cases := []struct {
		tool string
		args map[string]any
		kind string
	}{
		{"studio_needs_you", nil, "brief"},
		{"studio_search_edits", map[string]any{"q": "Austin", "stage": []string{"review"}}, "edit_list"},
		{"studio_get_edit", map[string]any{"edit": review}, "edit"},
		{"studio_list_files", map[string]any{"edit": review}, "files"},
		{"studio_list_notes", map[string]any{"edit": review, "status": "open"}, "notes"},
		{"studio_compare_versions", map[string]any{"edit": review, "a": 1, "b": 2}, "compare"},
		{"studio_list_runs", map[string]any{"open": true}, "runs"},
		{"studio_list_rules", map[string]any{}, ""},
		{"studio_list_styles", map[string]any{}, ""},
		{"studio_search_footage", map[string]any{"tod": "night", "shot_type": "drone", "limit": 10}, "shots"},
		{"studio_search_photos", map[string]any{"q": "photo"}, "photos"},
		{"studio_footage_status", nil, ""},
		{"studio_draft_rule", map[string]any{"text": "Never put captions over my face", "scope": "global"}, "rule_draft"},
	}
	for _, c := range cases {
		d := e.runTool(e.owner, platform.RoleOwner, nil, "t0-"+c.tool, c.tool, c.args)
		if d["ok"] != true || cardKind(d) != c.kind {
			t.Errorf("%s: %v", c.tool, d)
		}
	}
	d := e.runTool(e.owner, platform.RoleOwner, nil, "t0-list", "studio_search_edits", map[string]any{"q": "Austin", "stage": []string{"review"}})
	if n := len(d["card"].(map[string]any)["items"].([]any)); n != 11 {
		t.Fatalf("Austin reels in review: %d", n)
	}
	shot := e.scalar(`SELECT id::text FROM fos_studio_shots WHERE workspace_id = $1 LIMIT 1`, e.ws)
	if d := e.runTool(e.owner, platform.RoleOwner, nil, "t0-shot", "studio_get_shot", map[string]any{"id": shot}); cardKind(d) != "shots" {
		t.Fatalf("get_shot %v", d)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_actions WHERE workspace_id = $1`, e.ws); n != "0" {
		t.Fatalf("reads wrote %s actions", n)
	}
}

func TestToolsDefaultToSubject(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Subject reel", "review", 3)
	th := e.thread(e.owner, &ed)
	d := e.runTool(e.owner, platform.RoleOwner, &th, "subj", "studio_get_edit", map[string]any{})
	snap := d["card"].(map[string]any)["snapshot"].(map[string]any)
	if snap["id"] != ed.String() || !strings.Contains(d["summary"].(string), "v3") {
		t.Fatalf("subject default %v", d)
	}
	d = e.runTool(e.owner, platform.RoleOwner, &th, "subj2", "studio_list_notes", map[string]any{"edit": "this"})
	if d["ok"] != true {
		t.Fatalf("'this': %v", d)
	}
}

func TestTurnLimit20Calls(t *testing.T) {
	e := newEnv(t)
	for i := 1; i <= 21; i++ {
		d := e.runTool(e.owner, platform.RoleOwner, nil, "same-run", "studio_needs_you", nil)
		if i <= 20 && d["ok"] != true || i == 21 && d["code"] != "turn_limit" {
			t.Fatalf("call %d: %v", i, d)
		}
	}
}

func TestRefusalsAsData(t *testing.T) {
	e := newEnv(t)
	d := e.runTool(e.owner, platform.RoleOwner, nil, "ref", "studio_get_edit", map[string]any{"edit": "the vanished one"})
	if d["ok"] != false || d["code"] != "no_match" {
		t.Fatalf("no match: %v", d)
	}
	ed := e.edit("Posted reel", "posted", 1)
	d = e.runTool(e.owner, platform.RoleOwner, nil, "ref2", "studio_add_note", map[string]any{"edit": ed, "body": "late note"})
	if d["ok"] != false || d["code"] != "posted_no_revisions" {
		t.Fatalf("refusal: %v", d)
	}
	d = e.runTool(e.manager, platform.RoleManager, nil, "ref3", "studio_assign_footage", map[string]any{"clips": []string{}, "shoot": uuid.NewString()})
	if d["ok"] != false {
		t.Fatalf("bad assign %v", d)
	}
}

func TestPersonFilterNotConfigured(t *testing.T) {
	e := newEnv(t)
	d := e.runTool(e.owner, platform.RoleOwner, nil, "p", "studio_search_footage", map[string]any{"person": "Bennett"})
	if d["code"] != "not_configured" || cardKind(d) != "not_configured" || d["card"].(map[string]any)["setup"] != nil {
		t.Fatalf("people: %v", d)
	}
	// A level-1 source: a facet ask names the footage index, a shoot ask still lists.
	e.exec(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'drive_folder', 'Files only', 'filesonly01')`, e.ws)
	sh := e.shoot("Nov 19 shoot")
	e.clip(sh, "C1.MP4")
	d = e.runTool(e.owner, platform.RoleOwner, nil, "p2", "studio_search_footage", map[string]any{"tod": "night"})
	if cardKind(d) != "not_configured" || !strings.Contains(str(d["card"].(map[string]any)["message"]), "Footage index") {
		t.Fatalf("level 1 facet: %v", d)
	}
	d = e.runTool(e.owner, platform.RoleOwner, nil, "p3", "studio_search_footage", map[string]any{"trip": "Nov 19"})
	if cardKind(d) != "files" || len(d["card"].(map[string]any)["clips"].([]any)) != 1 {
		t.Fatalf("level 1 listing: %v", d)
	}
}

// ---- M02-C03 threads, subject, refs, mentions ----

func TestThreadPerContextKey(t *testing.T) {
	e := newEnv(t)
	a, b := e.thread(e.owner, nil), e.thread(e.owner, nil)
	if a == b {
		t.Fatal("one thread for two chats")
	}
	keys := e.scalar(`SELECT string_agg(context_key, ',' ORDER BY created_at) FROM fos_threads WHERE id IN ($1, $2)`, a, b)
	if strings.Count(keys, "studio:t:") != 2 {
		t.Fatalf("keys %s", keys)
	}
	r := e.call("GET", "/threads", e.owner, nil)
	if n := len(r.body["items"].([]any)); n != 2 {
		t.Fatalf("listed %d", n)
	}
	if r := e.call("GET", "/threads", e.manager, nil); len(r.body["items"].([]any)) != 0 {
		t.Fatal("another reviewer sees the owner's threads")
	}
	wantErr(t, e.call("PUT", "/threads/"+a.String()+"/subject", e.manager, map[string]any{"subject": nil, "via": "clear"}), 404, "not_found")
}

func TestSubjectNeverChangesSilently(t *testing.T) {
	e := newEnv(t)
	one, two := e.edit("Austin reel", "review", 1), e.edit("Bali reel", "review", 1)
	th := e.thread(e.owner, nil)
	want(t, e.call("PUT", "/threads/"+th.String()+"/subject", e.owner, map[string]any{"subject": map[string]any{"kind": "edit", "id": one}, "via": "player"}), 200)
	wantErr(t, e.call("PUT", "/threads/"+th.String()+"/subject", e.owner, map[string]any{"subject": map[string]any{"kind": "shoot", "id": one}, "via": "pick"}), 400, "subject_kind")
	e.say(e.owner, th, "compare [Bali](fos-ref:edit/"+two.String()+") with [Austin](fos-ref:edit/"+one.String()+")")
	if s := e.scalar(`SELECT subject_edit_id::text FROM fos_studio_threads WHERE thread_id = $1`, th); s != one.String() {
		t.Fatalf("a two-edit message moved the subject to %s", s)
	}
	e.say(e.owner, th, "now [Bali](fos-ref:edit/"+two.String()+")")
	if s := e.scalar(`SELECT subject_edit_id::text FROM fos_studio_threads WHERE thread_id = $1`, th); s != two.String() {
		t.Fatalf("a one-edit mention didn't pin: %s", s)
	}
	notes := 0
	for _, m := range e.messages(e.owner, th) {
		if m.Role == "system" && strings.HasPrefix(m.Content, "Subject: ") {
			notes++
		}
	}
	if notes != 2 {
		t.Fatalf("%d subject notes, want 2 (player, then mention)", notes)
	}
}

func TestRefsIndexedForChatsAbout(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Indexed reel", "review", 1)
	th := e.thread(e.owner, nil)
	e.say(e.owner, th, "look at [this](fos-ref:edit/"+ed.String()+"?v=1)")
	r := e.call("GET", "/edits/"+ed.String(), e.owner, nil)
	chats := r.body["chats"].([]any)
	if len(chats) != 1 || chats[0].(map[string]any)["thread_id"] != th.String() {
		t.Fatalf("chats about %s", r.raw)
	}
	r = e.call("GET", "/threads?about=edit:"+ed.String(), e.owner, nil)
	if len(r.body["items"].([]any)) != 1 {
		t.Fatalf("about filter %s", r.raw)
	}
}

func TestMentionsRankReviewFirst(t *testing.T) {
	e := newEnv(t)
	e.edit("Austin draft", "in_edit", 0)
	rev := e.edit("Austin final", "review", 1)
	e.edit("Austin old", "approved", 1)
	r := e.call("GET", "/mentions?q=aus&kinds=edit", e.manager, nil)
	want(t, r, 200)
	items := r.body["items"].([]any)
	if len(items) != 3 || items[0].(map[string]any)["ref"].(map[string]any)["id"] != rev.String() {
		t.Fatalf("mentions %s", r.raw)
	}
}

// ---- M02-C04 the Needs-you brief ----

func TestBriefMatchesFixture(t *testing.T) {
	e := newEnv(t)
	f := e.fixture()
	e.exec(`UPDATE fos_studio_edits SET due_on = $2::date WHERE id = $1`, f.edits["review"][1], e.clock().Format("2006-01-02"))
	e.exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, drive_file_id, filename, dump_state) VALUES ($1, $2, 'drive', 'dumpx', 'IMG_1.MOV', 'waiting')`, e.ws, f.level1)
	r := e.call("GET", "/brief", e.manager, nil)
	want(t, r, 200)
	got := map[string]int{}
	order := []string{}
	for _, l := range r.body["lines"].([]any) {
		m := l.(map[string]any)
		got[m["key"].(string)] = int(m["count"].(float64))
		order = append(order, m["key"].(string))
		if n := len(m["items"].([]any)); n > 6 {
			t.Errorf("%s has %d cards", m["key"], n)
		}
	}
	wantLines := map[string]int{"questions": 1, "review": 12, "failed": 1, "rendering": 1, "due": 1, "unassigned": 1}
	for k, v := range wantLines {
		if got[k] != v {
			t.Errorf("%s: %d, want %d", k, got[k], v)
		}
	}
	if strings.Join(order, ",") != "questions,review,failed,rendering,due,unassigned" {
		t.Fatalf("order %v", order)
	}
}

func TestBriefOneSentenceWhenEmpty(t *testing.T) {
	e := newEnv(t)
	r := e.call("GET", "/brief", e.manager, nil)
	if n := len(r.body["lines"].([]any)); n != 0 {
		t.Fatalf("lines %s", r.raw)
	}
	d := e.runTool(e.owner, platform.RoleOwner, nil, "empty", "studio_needs_you", nil)
	if d["summary"] != "Nothing needs you right now" {
		t.Fatalf("summary %v", d["summary"])
	}
}

func TestBriefNoModelCall(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) { delete(c.Fakes, "llm") })
	e.fixture()
	want(t, e.call("GET", "/brief", e.manager, nil), 200)
	if n := e.scalar(`SELECT count(*)::text FROM fos_usage_events WHERE kind = 'llm' AND workspace_id = $1`, e.ws); n != "0" {
		t.Fatalf("%s llm calls", n)
	}
	wantErr(t, e.call("POST", "/threads", e.owner, map[string]any{}), 503, "not_configured")
}

func TestEmptySlotsAbsentWithoutTargets(t *testing.T) {
	e := newEnv(t)
	r := e.call("GET", "/brief", e.manager, nil)
	for _, l := range r.body["lines"].([]any) {
		if l.(map[string]any)["key"] == "empty_slots" {
			t.Fatal("empty slots without targets")
		}
	}
	want(t, e.call("PUT", "/targets", e.manager, map[string]any{"instagram": 5}), 200)
	r = e.call("GET", "/brief", e.manager, nil)
	l := r.body["lines"].([]any)
	if len(l) != 1 || l[0].(map[string]any)["key"] != "empty_slots" || l[0].(map[string]any)["count"].(float64) != 6 {
		t.Fatalf("slots %s", r.raw)
	}
}

// ---- M02-C10 actions, receipts, undo ----

func (e *env) noteAction(th *uuid.UUID, ed uuid.UUID, via string) map[string]any {
	e.t.Helper()
	body := map[string]any{"tool": "studio_add_note", "via": via, "args": map[string]any{"edit": ed, "at_ms": 14000, "body": "Tighten here"}}
	if th != nil {
		body["thread_id"] = th
	}
	r := e.call("POST", "/actions", e.owner, body)
	want(e.t, r, 201)
	return r.body["action"].(map[string]any)
}

func TestActionWritesOneReceipt(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Receipt reel", "review", 1)
	th := e.thread(e.owner, &ed)
	act := e.noteAction(&th, ed, "note_mode")
	receipts := 0
	for _, m := range e.messages(e.owner, th) {
		if m.Role == "receipt" {
			receipts++
			if m.Parts[0]["type"] != "receipt" || m.Parts[0]["action_id"] != act["id"] || m.Parts[0]["undo_until"] == nil {
				t.Fatalf("receipt part %v", m.Parts)
			}
		}
	}
	if receipts != 1 || act["message_id"] == nil {
		t.Fatalf("%d receipts, message %v", receipts, act["message_id"])
	}
	if at := e.scalar(`SELECT at_ms::text || ':' || author_kind FROM fos_studio_notes WHERE edit_id = $1`, ed); at != "14000:user" {
		t.Fatalf("note %s", at)
	}
}

func TestUndoWithin10Min(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Undo reel", "review", 1)
	act := e.noteAction(nil, ed, "watch")
	e.advance(9 * time.Minute)
	r := e.call("POST", "/actions/"+act["id"].(string)+"/undo", e.owner, nil)
	want(t, r, 201)
	if r.body["action"].(map[string]any)["tool"] != "studio_add_note_undo" {
		t.Fatalf("undo action %s", r.raw)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_notes WHERE edit_id = $1`, ed); n != "0" {
		t.Fatal("note survived undo")
	}
}

func TestUndoExpired409(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Late undo", "review", 1)
	act := e.noteAction(nil, ed, "card")
	e.advance(11 * time.Minute)
	wantErr(t, e.call("POST", "/actions/"+act["id"].(string)+"/undo", e.owner, nil), 409, "undo_expired")
}

func TestUndoBlockedWhenNoteSent(t *testing.T) {
	e := newEnv(t)
	e.mac("Undo Mac", false)
	ed := e.edit("Sent undo", "review", 1)
	act := e.noteAction(nil, ed, "command")
	want(t, e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{}), 201)
	r := e.call("POST", "/actions/"+act["id"].(string)+"/undo", e.owner, nil)
	if r.status != 409 || r.code() != "undo_blocked" || r.msg() != "The note was already sent to the revision" {
		t.Fatalf("undo: %s", r.raw)
	}
}

func TestEveryWriteAudited(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Audited", "review", 1)
	th := e.thread(e.owner, &ed)
	for _, via := range []string{"card", "note_mode", "command", "watch"} {
		e.noteAction(&th, ed, via)
	}
	e.say(e.owner, th, toolCall("studio_add_note", map[string]any{"body": "from the model"}))
	e.say(e.owner, th, toolCall("studio_approve", map[string]any{}))
	ap := e.id(`SELECT id FROM fos_approvals WHERE kind = 'studio.approve' AND workspace_id = $1`, e.ws)
	e.exec(`UPDATE fos_studio_notes SET status = 'resolved' WHERE edit_id = $1`, ed)
	if _, err := e.d.Approvals.Approve(e.userCtx(e.owner, platform.RoleOwner), ap, ""); err != nil {
		t.Fatal(err)
	}
	agents.From(e.d).Wait()
	vias := e.scalar(`SELECT string_agg(DISTINCT data->>'via', ',' ORDER BY data->>'via') FROM fos_activity WHERE workspace_id = $1 AND type LIKE 'action.studio_%'`, e.ws)
	if vias != "auto,card,command,note_mode,proposal,watch" {
		t.Fatalf("vias %q", vias)
	}
}

// ---- M02-C11 proposals ----

func (e *env) studioApproval(kind string) uuid.UUID {
	e.t.Helper()
	return e.id(`SELECT id FROM fos_approvals WHERE kind = $2 AND workspace_id = $1 ORDER BY created_at DESC LIMIT 1`, e.ws, kind)
}

func TestConfirmTwiceRunsOnce(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Confirm reel", "review", 1)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_approve", map[string]any{}))
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "review" {
		t.Fatalf("ran before confirm: %s", st)
	}
	ap := e.studioApproval("studio.approve")
	var payload map[string]any
	_ = json.Unmarshal([]byte(e.scalar(`SELECT payload::text FROM fos_approvals WHERE id = $1`, ap)), &payload)
	if payload["summary"] != nil || payload["effects"] == nil || len(payload["targets"].([]any)) != 1 {
		t.Fatalf("payload %v", payload)
	}
	ctx := e.userCtx(e.owner, platform.RoleOwner)
	if _, err := e.d.Approvals.Approve(ctx, ap, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := e.d.Approvals.Approve(ctx, ap, ""); err == nil {
		t.Fatal("a second confirm was accepted")
	}
	agents.From(e.d).Wait()
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_actions WHERE tool = 'studio_approve' AND ok AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s approve actions", n)
	}
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "approved" {
		t.Fatalf("stage %s", st)
	}
}

func TestConfirmRechecksLiveData(t *testing.T) {
	e := newEnv(t)
	e.mac("Recheck Mac", false)
	ed := e.edit("Recheck reel", "review", 1)
	e.note(ed, 1, ms(1000), "fix", "open")
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_request_revision", map[string]any{"version": 1, "ask": "tighter"}))
	ap := e.studioApproval("studio.request_revision")
	e.exec(`INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, duration_s) VALUES ($1, $2, 2, 'k2', 3)`, e.ws, ed)
	if _, err := e.d.Approvals.Approve(e.userCtx(e.owner, platform.RoleOwner), ap, ""); err != nil {
		t.Fatal(err)
	}
	agents.From(e.d).Wait()
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_jobs WHERE edit_id = $1`, ed); n != "0" {
		t.Fatal("a stale revision ran")
	}
}

func TestProposalStaleAfter30Min(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Stale reel", "review", 1)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_approve", map[string]any{}))
	ap := e.studioApproval("studio.approve")
	e.advance(31 * time.Minute)
	_, err := e.d.Approvals.Approve(e.userCtx(e.owner, platform.RoleOwner), ap, "")
	if err == nil || platform.AsError(err).Code != "approval_expired" {
		t.Fatalf("confirm after 30 min: %v", err)
	}
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "review" {
		t.Fatal("a stale proposal ran")
	}
}

func TestBatchOneProposalManyTargets(t *testing.T) {
	e := newEnv(t)
	a, b := e.edit("Batch A", "review", 1), e.edit("Batch B", "review", 1)
	th := e.thread(e.owner, nil)
	e.say(e.owner, th, toolCall("studio_approve", map[string]any{"targets": []uuid.UUID{a, b}}))
	if n := e.scalar(`SELECT count(*)::text FROM fos_approvals WHERE kind = 'studio.approve' AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s proposals", n)
	}
	ap := e.studioApproval("studio.approve")
	if _, err := e.d.Approvals.Approve(e.userCtx(e.owner, platform.RoleOwner), ap, ""); err != nil {
		t.Fatal(err)
	}
	agents.From(e.d).Wait()
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_edits WHERE id IN ($1, $2) AND stage = 'approved'`, a, b); n != "2" {
		t.Fatalf("%s approved", n)
	}
}

func TestFiveProposalsPerTurn(t *testing.T) {
	e := newEnv(t)
	th := e.thread(e.owner, nil)
	calls := ""
	for i := 0; i < 6; i++ {
		calls += toolCall("studio_approve", map[string]any{"edit": e.edit("Many "+string(rune('A'+i)), "review", 1)}) + " "
	}
	e.say(e.owner, th, calls)
	if n := e.scalar(`SELECT count(*)::text FROM fos_approvals WHERE kind = 'studio.approve' AND workspace_id = $1`, e.ws); n != "5" {
		t.Fatalf("%s proposals in one turn", n)
	}
}

func TestStyleChangeNeedsAdmin(t *testing.T) {
	e := newEnv(t)
	e.mac("Style Mac", false)
	ed := e.edit("Style reel", "review", 1)
	style := e.id(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'other', 'Other', 'short-form', '9:16', 'ready') RETURNING id`, e.ws)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/revisions", e.manager, map[string]any{"ask": "new look", "style_id": style}), 409, "style_change_needs_admin")
	want(t, e.call("POST", "/edits/"+ed.String()+"/revisions", e.admin, map[string]any{"ask": "new look", "style_id": style}), 201)
}

// ---- M02-C12 T1 and T2 tools ----

func TestT1RunsInlineWithUndo(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Inline reel", "review", 2)
	th := e.thread(e.owner, &ed)
	want(t, e.call("PUT", "/threads/"+th.String()+"/player", e.owner, map[string]any{"edit_id": ed, "version": 1, "at_ms": 14000}), 204)
	e.say(e.owner, th, toolCall("studio_add_note", map[string]any{"at_ms": 14000, "body": "Cut the first pause"}))
	if n := e.scalar(`SELECT count(*)::text FROM fos_approvals WHERE workspace_id = $1 AND kind LIKE 'studio.%'`, e.ws); n != "0" {
		t.Fatal("a T1 call asked for approval")
	}
	if got := e.scalar(`SELECT version::text || ':' || author_kind FROM fos_studio_notes WHERE edit_id = $1`, ed); got != "1:agent" {
		t.Fatalf("note %s (the docked version, written by the agent)", got)
	}
	if u := e.scalar(`SELECT undo_until::text FROM fos_studio_actions WHERE tool = 'studio_add_note' AND workspace_id = $1`, e.ws); u == "" {
		t.Fatal("no undo window")
	}
}

func TestT2ModelCallAlwaysProposes(t *testing.T) {
	e := newEnv(t)
	e.mac("T2 Mac", false)
	ed := e.edit("Proposed reel", "review", 1)
	e.note(ed, 1, ms(5000), "fix", "open")
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_request_revision", map[string]any{"ask": "the hook drags, cut the first pause"}))
	if n := e.scalar(`SELECT count(*)::text FROM fos_approvals WHERE kind = 'studio.request_revision' AND status = 'pending' AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s proposals", n)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_jobs WHERE edit_id = $1`, ed); n != "0" {
		t.Fatal("ran before confirm")
	}
}

func TestGrantsLocked(t *testing.T) {
	e := newEnv(t)
	if err := agents.From(e.d).EnsureBuiltins(e.ownerCtx()); err != nil {
		t.Fatal(err)
	}
	agent := e.id(`SELECT id FROM fos_agents WHERE builtin_key = 'studio' AND workspace_id = $1`, e.ws)
	_, err := agents.From(e.d).SetTools(e.userCtx(e.owner, platform.RoleOwner), agent, []agents.GrantInput{{ToolName: "studio_approve", AutoApprove: true}})
	if err == nil {
		t.Fatal("the Studio agent's T2 grant was made inline")
	}
	if auto := e.scalar(`SELECT auto_approve::text FROM fos_agent_tools WHERE agent_id = $1 AND tool_name = 'studio_approve'`, agent); auto != "false" {
		t.Fatalf("auto %s", auto)
	}
}

func TestCancelRequestStatesLoss(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Cancel Mac", false)
	ed := e.edit("Cancel reel", "in_edit", 0)
	queued := e.job("start_edit", &ed, nil)
	th := e.thread(e.owner, nil)
	e.say(e.owner, th, toolCall("studio_cancel_request", map[string]any{"request": queued}))
	if st := e.scalar(`SELECT statement FROM fos_approvals WHERE kind = 'studio.cancel_request' AND workspace_id = $1`, e.ws); st != "Removes Cancel reel from the queue." {
		t.Fatalf("queued loss %q", st)
	}
	want(t, e.claim(m, queued), 200)
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": queued, "phase": "Motion render"}), 200)
	r := e.call("POST", "/actions", e.owner, map[string]any{"tool": "studio_cancel_request", "via": "card", "args": map[string]any{"request": queued}})
	if r.status != 412 || r.msg() != "Stops Cancel reel at Motion render. The work so far is lost." {
		t.Fatalf("running loss: %s", r.raw)
	}
	r = e.call("POST", "/actions", e.owner, map[string]any{"tool": "studio_cancel_request", "via": "card", "args": map[string]any{"request": queued}, "confirm": true})
	want(t, r, 201)
	if r.body["action"].(map[string]any)["approval_id"] == nil {
		t.Fatal("a user's own destroy wrote no approval")
	}
}

func TestRequestRevisionCarriesShots(t *testing.T) {
	e := newEnv(t)
	e.mac("Shots Mac", false)
	ed := e.edit("Austin reel", "review", 3)
	sh := e.shoot("Nov 19")
	clip := e.clip(sh, "C0007.MP4")
	shot := e.id(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms) VALUES ($1, $2, 3000, 9000) RETURNING id`, e.ws, clip)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_request_revision", map[string]any{"ask": "swap the B-roll at 0:14 for this", "shots": []map[string]any{{"shot_id": shot, "at_ms": 14000}}}))
	ap := e.studioApproval("studio.request_revision")
	if _, err := e.d.Approvals.Approve(e.userCtx(e.owner, platform.RoleOwner), ap, ""); err != nil {
		t.Fatal(err)
	}
	agents.From(e.d).Wait()
	got := e.scalar(`SELECT payload->'shots'->0 FROM fos_studio_jobs WHERE edit_id = $1`, ed)
	var p map[string]any
	_ = json.Unmarshal([]byte(got), &p)
	if p["shot_id"] != shot.String() || p["clip_id"] != clip.String() || p["t_in_ms"].(float64) != 3000 || p["t_out_ms"].(float64) != 9000 || p["at_ms"].(float64) != 14000 {
		t.Fatalf("shot pin %v", p)
	}
	if th := e.scalar(`SELECT thread_id::text FROM fos_studio_jobs WHERE edit_id = $1`, ed); th == "" {
		t.Fatal("the job doesn't know its thread")
	}
}

// ---- M02-T05 the turn log ----

func TestTurnLogView(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Logged reel", "review", 1)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_needs_you", map[string]any{})+" "+toolCall("studio_approve", map[string]any{}))
	r := e.call("GET", "/turns?thread_id="+th.String(), e.owner, nil)
	want(t, r, 200)
	items := r.body["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("turns %s", r.raw)
	}
	row := items[0].(map[string]any)
	if len(row["latencies"].([]any)) != 2 || row["proposals_created"].(float64) != 1 {
		t.Fatalf("row %v", row)
	}
	wantErr(t, e.call("GET", "/turns", e.manager, nil), 403, "role_required")
}

var _ = context.Background

// ---- M02-C05 "play v3" docks a version ----

func TestGetEditPlayDocksVersion(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Play reel", "review", 3)
	th := e.thread(e.owner, &ed)
	d := e.runTool(e.owner, platform.RoleOwner, &th, "play", "studio_get_edit", map[string]any{"version": 2, "play": true})
	c, _ := d["card"].(map[string]any)
	ref, _ := c["ref"].(map[string]any)
	if cardKind(d) != "edit" || c["play"] != true || ref["id"] != ed.String() || ref["version"] != float64(2) {
		t.Fatalf("play v2 card %v", c)
	}
	// Play with no version docks the latest; without play the card never asks to dock.
	c, _ = e.runTool(e.owner, platform.RoleOwner, &th, "play-latest", "studio_get_edit", map[string]any{"play": true})["card"].(map[string]any)
	if ref, _ := c["ref"].(map[string]any); c["play"] != true || ref["version"] != float64(3) {
		t.Fatalf("play latest card %v", c)
	}
	c, _ = e.runTool(e.owner, platform.RoleOwner, &th, "status", "studio_get_edit", map[string]any{})["card"].(map[string]any)
	if _, ok := c["play"]; ok {
		t.Fatalf("a status ask docks: %v", c)
	}
	// A version that doesn't exist is refused as data, with no card.
	d = e.runTool(e.owner, platform.RoleOwner, &th, "nine", "studio_get_edit", map[string]any{"version": 9, "play": true})
	if d["code"] != "no_version" || cardKind(d) != "" {
		t.Fatalf("v9 %v", d)
	}
}

// ---- M02-C17 a proposal carries the shot's time in and out ----

func TestRevisionProposalStatesShotTimes(t *testing.T) {
	e := newEnv(t)
	e.mac("Times Mac", false)
	ed := e.edit("Times reel", "review", 3)
	sh := e.shoot("Nov 19")
	clip := e.clip(sh, "C0007.MP4")
	shot := e.id(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms) VALUES ($1, $2, 3000, 9000) RETURNING id`, e.ws, clip)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_request_revision", map[string]any{"ask": "swap the B-roll at 0:14 for this", "shots": []map[string]any{{"shot_id": shot, "at_ms": 14000}}}))
	ap := e.studioApproval("studio.request_revision")
	var payload struct {
		Effects []string         `json:"effects"`
		Shots   []map[string]any `json:"shots"`
	}
	_ = json.Unmarshal([]byte(e.scalar(`SELECT payload::text FROM fos_approvals WHERE id = $1`, ap)), &payload)
	if !slices.Contains(payload.Effects, "Brings in C0007.MP4 0:03 to 0:09 at 0:14") {
		t.Fatalf("effects %v", payload.Effects)
	}
	// The card's shot rows: the clip, its time in and out, and where it goes.
	if len(payload.Shots) != 1 || payload.Shots[0]["shot_id"] != shot.String() || payload.Shots[0]["clip_id"] != clip.String() || payload.Shots[0]["filename"] != "C0007.MP4" ||
		payload.Shots[0]["t_in_ms"] != float64(3000) || payload.Shots[0]["t_out_ms"] != float64(9000) || payload.Shots[0]["at_ms"] != float64(14000) {
		t.Fatalf("shots %v", payload.Shots)
	}
	if n := e.scalar(`SELECT count(*) FROM fos_approvals WHERE workspace_id = $1 AND kind = 'studio.request_revision'`, e.ws); n != "1" {
		t.Fatalf("%s proposals, want 1", n)
	}
	if n := e.scalar(`SELECT count(*) FROM fos_studio_jobs WHERE edit_id = $1`, ed); n != "0" {
		t.Fatalf("ran before confirm: %s jobs", n)
	}
}

// ---- M02-C15, C16 the run talks to the thread that started it ----

func TestRunNoticesPostIntoStartingThread(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Notice Mac", false)
	ed := e.edit("Notice reel", "in_edit", 1)
	th := e.thread(e.owner, &ed)
	j := e.job("revise", &ed, nil)
	e.exec(`UPDATE fos_studio_jobs SET thread_id = $2 WHERE id = $1`, j, th)
	want(t, e.claim(m, j), 200)
	last := func(role string) msg {
		var out msg
		for _, x := range e.messages(e.owner, th) {
			if x.Role == role {
				out = x
			}
		}
		return out
	}
	cardOf := func(x msg) (string, map[string]any) {
		for _, p := range x.Parts {
			if c, ok := p["card"].(map[string]any); ok {
				return str(p["tool"]), c
			}
		}
		return "", nil
	}

	// The worker asks: the question shows in the starting thread, as a question card on the run.
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Plan cut", "phase_index": 1, "phase_count": 3, "ask": "Use the second take of the intro?"}), 200)
	run := e.runOf(j)
	q := last("system")
	tool, c := cardOf(q)
	if !contains(q.Content, "asks: Use the second take of the intro?") || tool != "studio_answer_run" || c["kind"] != "question" || c["ref"].(map[string]any)["id"] != run {
		t.Fatalf("question notice %+v", q)
	}
	// Answering resumes the run: the worker reads the answer on its run.
	want(t, e.call("POST", "/runs/"+run+"/answer", e.owner, map[string]any{"answer": "approved"}), 200)
	if r := e.wcall("GET", "/studio/runs/"+run, m.token, nil); r.body["answer"] != "approved" {
		t.Fatalf("answer not seen by the worker: %s", r.raw)
	}

	// v2 lands: "Notice reel v2 is ready to review" posts there with the edit card.
	vid := e.workerUpload(m, "v2.mp4", []byte("mp4 bytes"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 2, "video_upload_id": vid, "duration_s": 12, "job_id": j}), 201)
	v := last("system")
	tool, c = cardOf(v)
	if v.Content != "Notice reel v2 is ready to review" || tool != "studio_get_edit" || c["kind"] != "edit" {
		t.Fatalf("version notice %+v", v)
	}

	// With the thread unread, its row counts both notices (the Chat tab badge sums these).
	r := e.call("GET", "/threads", e.owner, nil)
	want(t, r, 200)
	rows, _ := r.body["items"].([]any)
	unread := -1
	for _, x := range rows {
		if row := x.(map[string]any); row["thread_id"] == th.String() {
			unread = int(row["unread"].(float64))
		}
	}
	if unread < 2 {
		t.Fatalf("unread %d, want at least 2", unread)
	}
}

// ---- M02-C11 the approval card names the style a revision changes to ----

func TestRevisionProposalNamesStyle(t *testing.T) {
	e := newEnv(t)
	e.mac("Style card Mac", false)
	ed := e.edit("Style card reel", "review", 1)
	style := e.id(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'night', 'Night vlog', 'short-form', '9:16', 'ready') RETURNING id`, e.ws)
	th := e.thread(e.owner, &ed)
	e.say(e.owner, th, toolCall("studio_request_revision", map[string]any{"ask": "make it moodier", "style": style}))
	var payload struct {
		Effects []string       `json:"effects"`
		Style   map[string]any `json:"style"`
		Shots   []any          `json:"shots"`
	}
	_ = json.Unmarshal([]byte(e.scalar(`SELECT payload::text FROM fos_approvals WHERE id = $1`, e.studioApproval("studio.request_revision"))), &payload)
	if payload.Style["id"] != style.String() || payload.Style["name"] != "Night vlog" || payload.Shots != nil {
		t.Fatalf("style %v shots %v", payload.Style, payload.Shots)
	}
	if !slices.Contains(payload.Effects, "Changes the style (an admin or owner must confirm)") {
		t.Fatalf("effects %v", payload.Effects)
	}
}
