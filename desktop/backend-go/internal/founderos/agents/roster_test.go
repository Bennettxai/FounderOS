package agents_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05-B13 to B15: the memory commit job, the activity union, stats,
// works-with, connected-to, people, M05's own tools and attachments.

func TestThreadCommitJobIdleThreads(t *testing.T) {
	e := commitEnv(t)
	tn := e.tenant("commit-job")
	a := e.agent(tn, "Mem", "Remembers", "")
	team := e.team(tn, tn.member)
	out := e.post(tn, tn.member, team.ID, "@mem remember the launch date")
	e.waitRun(*out.RunID)
	direct := e.direct(tn, tn.member, a.ID, "")
	out = e.post(tn, tn.member, direct.ID, "private note")
	e.waitRun(*out.RunID)
	fresh := e.direct(tn, tn.manager, a.ID, "")
	out = e.post(tn, tn.manager, fresh.ID, "still talking")
	e.waitRun(*out.RunID)
	off := e.direct(tn, tn.admin, a.ID, "")
	out = e.post(tn, tn.admin, off.ID, "don't keep this")
	e.waitRun(*out.RunID)
	e.s.Wait()
	e.exec(`UPDATE fos_threads SET memory_enabled = false WHERE id = $1`, off.ID)
	old := time.Now().Add(-31 * time.Minute)
	e.exec(`UPDATE fos_threads SET last_message_at = $2 WHERE id = ANY($1)`, []uuid.UUID{team.ID, direct.ID, off.ID}, old)
	sum, err := e.s.CommitIdle(context.Background(), []uuid.UUID{tn.ws})
	if err != nil {
		t.Fatal(err)
	}
	if sum.Committed != 2 || sum.Errors != 0 {
		t.Fatalf("commit job %+v", sum)
	}
	for id, wantSeq := range map[uuid.UUID]bool{team.ID: true, direct.ID: true, fresh.ID: false, off.ID: false} {
		n := e.count(`SELECT last_committed_seq FROM fos_threads WHERE id = $1`, id)
		if (n > 0) != wantSeq {
			t.Fatalf("thread %s committed to %d (want committed %v)", id, n, wantSeq)
		}
	}
	// Run again: nothing new, nothing sent.
	sum, _ = e.s.CommitIdle(context.Background(), []uuid.UUID{tn.ws})
	if sum.Committed != 0 {
		t.Fatalf("second pass %+v", sum)
	}
	// The job's handler takes one workspace.
	if _, err := e.s.CommitHandler()(context.Background(), map[string]any{"workspace_id": tn.ws.String()}); err != nil {
		t.Fatal(err)
	}
}

func TestCommitJobSkippedWithoutBrain(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("commit-job-off")
	team := e.team(tn, tn.member)
	out := e.post(tn, tn.member, team.ID, "hello")
	e.waitRun(*out.RunID)
	e.s.Wait()
	e.exec(`UPDATE fos_threads SET last_message_at = now() - interval '1 hour' WHERE id = $1`, team.ID)
	sum, err := e.s.CommitIdle(context.Background(), []uuid.UUID{tn.ws})
	if err != nil || sum.Committed != 0 || sum.Skipped != 1 {
		t.Fatalf("not configured %+v %v", sum, err)
	}
	if n := e.count(`SELECT last_committed_seq FROM fos_threads WHERE id = $1`, team.ID); n != 0 {
		t.Fatal("a thread was marked committed with no brain")
	}
}

func TestActivityExcludesUserTurns(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("activity")
	a := e.agent(tn, "Act", "Acts", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	team := e.team(tn, tn.member)
	out := e.post(tn, tn.member, team.ID, `@act look [[tool:agents_test_read {"text":"q"}]]`)
	e.waitRun(*out.RunID)
	e.s.Wait()
	userMsg := out.Message.ID.String()
	r := e.do(http.MethodGet, api+"/agents/activity", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items      []agents.ActivityItem `json:"items"`
		NextCursor *string               `json:"next_cursor"`
	}
	r.json(t, &list)
	kinds := map[string]int{}
	for _, it := range list.Items {
		if it.ID == userMsg {
			t.Fatal("a user turn is in the activity feed")
		}
		kinds[it.Kind]++
	}
	if kinds["run"] < 1 || kinds["message"] < 2 {
		t.Fatalf("activity kinds %v", kinds)
	}
	for i := 1; i < len(list.Items); i++ {
		if list.Items[i].At.After(list.Items[i-1].At) {
			t.Fatal("activity isn't newest first")
		}
	}
	// Paged with a cursor.
	r = e.do(http.MethodGet, api+"/agents/activity?limit=1&agent_id="+a.ID.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &list)
	if len(list.Items) != 1 || list.NextCursor == nil {
		t.Fatalf("page 1 %+v", list)
	}
	first := list.Items[0].ID
	r = e.do(http.MethodGet, api+"/agents/activity?limit=1&agent_id="+a.ID.String()+"&cursor="+*list.NextCursor, &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &list)
	if len(list.Items) != 1 || list.Items[0].ID == first {
		t.Fatalf("page 2 %+v", list)
	}
	// A private direct chat shows only to its owner.
	d := e.direct(tn, tn.member, a.ID, "")
	o := e.post(tn, tn.member, d.ID, "secret plans")
	e.waitRun(*o.RunID)
	e.s.Wait()
	r = e.do(http.MethodGet, api+"/agents/activity?limit=200", &tn.manager, tn.ws, nil)
	want(t, r, http.StatusOK)
	if strings.Contains(string(r.body), "secret plans") {
		t.Fatal("another member's direct chat is in their activity")
	}
}

func TestWorksWithDepthCap(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("works-with")
	var chain []agents.Agent
	for i := 0; i < 12; i++ {
		a := e.agent(tn, fmt.Sprintf("Link %02d", i), "Link", "")
		if i > 0 {
			want(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": chain[i-1].ID}), http.StatusOK)
		}
		chain = append(chain, a)
	}
	get := func(depth string) []agents.WorksWithItem {
		t.Helper()
		r := e.do(http.MethodGet, api+"/agents/"+chain[0].ID.String()+"/works-with?depth="+depth, &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var out struct {
			Items []agents.WorksWithItem `json:"items"`
		}
		r.json(t, &out)
		return out.Items
	}
	one := get("1")
	if len(one) != 1 || one[0].Agent.ID != chain[1].ID || one[0].Relation != "report" || one[0].Depth != 1 {
		t.Fatalf("depth 1 %+v", one)
	}
	ten := get("10")
	if len(ten) != 10 || ten[9].Depth != 10 || ten[9].Agent.ID != chain[10].ID {
		t.Fatalf("depth 10: %d items", len(ten))
	}
	for _, it := range ten {
		if it.Agent.ID == chain[11].ID {
			t.Fatal("the walk went past depth 10")
		}
	}
	wantErr(t, e.do(http.MethodGet, api+"/agents/"+chain[0].ID.String()+"/works-with?depth=11", &tn.member, tn.ws, nil), http.StatusBadRequest, "invalid_depth")
	// Upward: reports_to.
	r := e.do(http.MethodGet, api+"/agents/"+chain[5].ID.String()+"/works-with", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), `"relation":"reports_to"`) {
		t.Fatalf("no reports_to: %s", r.body)
	}
}

func TestConnectedToHonestStates(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("connected")
	a := e.agent(tn, "Poster", "Posts", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_unset"}, agents.GrantInput{ToolName: "agents_test_read"})
	r := e.do(http.MethodGet, api+"/agents/"+a.ID.String()+"/connected", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var c agents.Connected
	r.json(t, &c)
	got := map[string]agents.ConnectedTool{}
	for _, x := range c.Tools {
		got[x.Name] = x
		if x.State == "live" {
			t.Fatalf("%s claims Live with nothing verified", x.Name)
		}
	}
	unset := got["agents_test_unset"]
	if unset.State != "not_set_up" || unset.Slug == nil || *unset.Slug != "zernio" || unset.SetupHref == nil || *unset.SetupHref != "/connections#zernio" {
		t.Fatalf("unset tool %+v", unset)
	}
	if rd := got["agents_test_read"]; rd.State != agents.ConnNone || rd.SetupHref != nil {
		t.Fatalf("a tool with no connection %+v", rd)
	}
	if c.Computer != nil {
		t.Fatalf("a computer with none assigned: %+v", c.Computer)
	}
	if !c.Model.Fake {
		t.Fatalf("the stub model isn't marked fake: %+v", c.Model)
	}
}

func TestStatsNullWhenUnknown(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("stats")
	e.agent(tn, "Counted", "Counts", "")
	stats := func() map[string]any {
		t.Helper()
		r := e.do(http.MethodGet, api+"/agents/stats", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var m map[string]any
		r.json(t, &m)
		return m
	}
	m := stats()
	for _, k := range []string{"total", "active", "open_tasks", "schedules", "runs_7d", "pending_deliverables"} {
		if _, ok := m[k].(float64); !ok {
			t.Fatalf("%s is %v, want a number", k, m[k])
		}
	}
	total := e.count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND state <> 'archived'`, tn.ws)
	if m["total"] != float64(total) || total < 2 || m["runs_7d"] != float64(0) {
		t.Fatalf("stats %v (agents %d)", m, total)
	}
	// Its source can't answer: the tile is null, never 0.
	e.exec(`REVOKE EXECUTE ON FUNCTION fos_agent_runs_7d() FROM fos_app`)
	t.Cleanup(func() { e.exec(`GRANT EXECUTE ON FUNCTION fos_agent_runs_7d() TO fos_app`) })
	m = stats()
	if m["runs_7d"] != nil {
		t.Fatalf("runs_7d %v with its source gone, want null", m["runs_7d"])
	}
	if m["total"] != float64(total) {
		t.Fatalf("total %v: one unknown tile hid the others", m["total"])
	}
}

func TestPeopleSeatedInDepartments(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("people")
	var dept uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Growth', 'growth') RETURNING id`, tn.ws).Scan(&dept); err != nil {
		t.Fatal(err)
	}
	body := map[string]any{"department_id": dept, "user_id": tn.member.ID, "title": "Growth lead"}
	wantErr(t, e.do(http.MethodPost, api+"/agents/people", &tn.member, tn.ws, body), http.StatusForbidden, "role_required")
	r := e.do(http.MethodPost, api+"/agents/people", &tn.manager, tn.ws, body)
	want(t, r, http.StatusCreated)
	var p agents.Person
	r.json(t, &p)
	if p.UserID != tn.member.ID || p.Title != "Growth lead" || p.Email == nil {
		t.Fatalf("seated %+v", p)
	}
	wantErr(t, e.do(http.MethodPost, api+"/agents/people", &tn.manager, tn.ws, body), http.StatusConflict, "already_seated")
	stranger := fostest.NewUser(t, e.pool, "people-stranger")
	wantErr(t, e.do(http.MethodPost, api+"/agents/people", &tn.manager, tn.ws, map[string]any{"department_id": dept, "user_id": stranger.ID}), http.StatusBadRequest, "not_a_member")
	r = e.do(http.MethodGet, api+"/agents/people?department_id="+dept.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), p.ID.String()) {
		t.Fatalf("list %s", r.body)
	}
	want(t, e.do(http.MethodDelete, api+"/agents/people/"+p.ID.String(), &tn.manager, tn.ws, nil), http.StatusNoContent)
	wantErr(t, e.do(http.MethodDelete, api+"/agents/people/"+p.ID.String(), &tn.manager, tn.ws, nil), http.StatusNotFound, "not_found")
}

func TestDockWidthPerUser(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dock")
	r := e.do(http.MethodGet, api+"/threads/dock", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var d agents.DockWidth
	r.json(t, &d)
	if d.Width != agents.DockDefault || d.Stored {
		t.Fatalf("default %+v", d)
	}
	wantErr(t, e.do(http.MethodPut, api+"/threads/dock", &tn.member, tn.ws, map[string]any{"width": 900}), http.StatusBadRequest, "invalid_width")
	r = e.do(http.MethodPut, api+"/threads/dock", &tn.member, tn.ws, map[string]any{"width": 560})
	want(t, r, http.StatusOK)
	if !strings.Contains(r.hdr.Get("Set-Cookie"), "fos-dock-width=560") {
		t.Fatalf("no cookie mirror: %q", r.hdr.Get("Set-Cookie"))
	}
	// Stored per user in M12's user settings, not per workspace.
	if n := e.count(`SELECT count(*) FROM user_settings WHERE user_id = $1 AND (custom_settings->>'fos_dock_width')::int = 560`, tn.member.ID); n != 1 {
		t.Fatal("not in user_settings.custom_settings")
	}
	r = e.do(http.MethodGet, api+"/threads/dock", &tn.member, tn.ws, nil)
	r.json(t, &d)
	if d.Width != 560 || !d.Stored {
		t.Fatalf("after put %+v", d)
	}
	r = e.do(http.MethodGet, api+"/threads/dock", &tn.manager, tn.ws, nil)
	r.json(t, &d)
	if d.Width != agents.DockDefault {
		t.Fatalf("another person's dock %+v", d)
	}
}

// ---- M05's own tools ----

func TestAgentsDelegateNeedsApproval(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("delegate")
	boss := e.agent(tn, "Boss", "Leads", "")
	worker := e.agent(tn, "Worker Bee", "Does the work", "")
	e.grant(tn, boss.ID, agents.GrantInput{ToolName: agents.DelegateTool})
	th := e.direct(tn, tn.member, boss.ID, "")
	out := e.post(tn, tn.member, th.ID, `hand it on [[tool:agents_delegate {"slug":"worker-bee","request":"Write the FAQ"}]]`)
	if st := e.waitRun(*out.RunID); st != agents.RunWaitingApproval {
		t.Fatalf("run %s, want waiting_approval", st)
	}
	run := *out.RunID
	var ap uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, run).Scan(&ap); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_tasks WHERE agent_id = $1`, worker.ID); n != 0 {
		t.Fatal("a write tool ran before approval")
	}
	// The card says who gets the work.
	var summary string
	if err := e.pool.QueryRow(t.Context(), `SELECT payload->>'summary_detail' FROM fos_approvals WHERE id = $1`, ap).Scan(&summary); err != nil {
		t.Fatal(err)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{}), http.StatusOK)
	e.waitFor("the delegated run", func() bool {
		return e.count(`SELECT count(*) FROM fos_agent_runs WHERE agent_id = $1 AND trigger = 'task' AND parent_run_id = $2`, worker.ID, run) == 1
	})
	e.s.Wait()
	if n := e.count(`SELECT count(*) FROM fos_agent_tasks WHERE agent_id = $1 AND source = 'delegate' AND status = 'done'`, worker.ID); n != 1 {
		t.Fatal("no delegate task done")
	}
	// The delegated run is private like the chat it came from.
	if n := e.asApp(tn.ws, tn.manager.ID, `SELECT count(*) FROM fos_agent_runs WHERE agent_id = $1`, worker.ID); n != 0 {
		t.Fatal("a run delegated from a private chat is visible to another member")
	}
	if !strings.Contains(summary, "worker-bee") {
		t.Fatalf("approval summary %q", summary)
	}
}

func TestOwnToolsDefaultGrants(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("own-tools")
	a := e.agent(tn, "Fresh", "New", "")
	got := map[string]bool{}
	for _, g := range a.Tools {
		got[g.ToolName] = true
	}
	for _, n := range []string{"agents_list", "agents_get", "agents_tasks_list", "agents_activity_recent"} {
		if !got[n] {
			t.Fatalf("a new agent lacks the read tool %s: %v", n, got)
		}
	}
	for _, n := range []string{agents.DelegateTool, "agents_tasks_create", "agents_dispatch_run"} {
		if got[n] {
			t.Fatalf("a new agent got %s by default", n)
		}
	}
	r := e.do(http.MethodGet, api+"/agents/"+e.conductor(tn).String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), `"tool_name":"agents_delegate"`) {
		t.Fatal("the Conductor can't delegate")
	}
	// agents_list runs inline and sees the roster.
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_list"})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, `who [[tool:agents_list {}]]`)
	e.waitRun(*out.RunID)
	if reply := e.replyOf(*out.RunID); !strings.Contains(reply, `"slug":"fresh"`) {
		t.Fatalf("agents_list reply %q", reply)
	}
}

// ---- attachments ----

func (e *env) upload(tn tenant, u fostest.User, files map[string][]byte) resp {
	e.t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for name, b := range files {
		fw, err := w.CreateFormFile("files", name)
		if err != nil {
			e.t.Fatal(err)
		}
		_, _ = fw.Write(b)
	}
	_ = w.Close()
	req := httptest.NewRequest(http.MethodPost, api+"/threads/attachments", &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, tn.ws.String())
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	return resp{code: rec.Code, body: rec.Body.Bytes(), hdr: rec.Header()}
}

func TestAttachmentLimits(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("attach")
	six := map[string][]byte{}
	for i := 0; i < 6; i++ {
		six[fmt.Sprintf("f%d.txt", i)] = []byte("x")
	}
	wantErr(t, e.upload(tn, tn.member, six), http.StatusBadRequest, "too_many_files")
	wantErr(t, e.upload(tn, tn.member, map[string][]byte{"big.txt": bytes.Repeat([]byte("a"), agents.MaxAttachmentBytes+1)}), http.StatusBadRequest, "file_too_large")
	wantErr(t, e.upload(tn, tn.member, map[string][]byte{"tool.exe": []byte("MZ")}), http.StatusBadRequest, "file_type_not_allowed")
	var shot bytes.Buffer
	_ = png.Encode(&shot, image.NewRGBA(image.Rect(0, 0, 4, 4)))
	deck := []byte("%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n")
	r := e.upload(tn, tn.member, map[string][]byte{"notes.md": []byte("The launch is on Friday."), "shot.png": shot.Bytes(), "deck.pdf": deck, "fake.png": {0x89, 'P', 'N', 'G'}})
	want(t, r, http.StatusCreated)
	var up struct {
		Items []agents.Attachment `json:"items"`
	}
	r.json(t, &up)
	if len(up.Items) != 4 {
		t.Fatalf("uploaded %+v", up.Items)
	}
	keys := []string{}
	for _, it := range up.Items {
		if !strings.HasPrefix(it.StorageKey, tn.ws.String()+"/chat/") || it.Bytes == 0 {
			t.Fatalf("attachment %+v", it)
		}
		keys = append(keys, it.StorageKey)
	}
	rec := &recorder{}
	e.llm.UseProvider(rec)
	a := e.agent(tn, "Reader", "Reads files", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "Read these", map[string]any{"attachments": keys})
	if !strings.Contains(string(out.Message.Parts), `"type":"attachment"`) {
		t.Fatalf("message parts %s", out.Message.Parts)
	}
	e.waitRun(*out.RunID)
	// The text file reached the model as text, the image and the PDF as
	// image and document blocks, and a file that isn't really an image as a
	// line saying so.
	rec.mu.Lock()
	var seen string
	media := map[string]string{}
	for _, tt := range rec.turns {
		b, _ := json.Marshal(tt.Messages)
		seen += string(b)
		for _, m := range tt.Messages {
			for _, bl := range m.Content {
				if bl.IsMedia() && len(bl.Data) > 0 {
					media[bl.Title] = string(bl.Type) + " " + bl.MediaType
				}
			}
		}
	}
	rec.mu.Unlock()
	if !strings.Contains(seen, "The launch is on Friday.") || !strings.Contains(seen, "fake.png isn't a JPEG, PNG, WebP or GIF image.") {
		t.Fatalf("the model saw %s", seen)
	}
	if media["shot.png"] != "image image/png" || media["deck.pdf"] != "document application/pdf" || len(media) != 2 {
		t.Fatalf("media blocks %v", media)
	}
	// Another workspace's key, or a key outside chat, is refused.
	other := e.tenant("attach-b")
	foreign := strings.Replace(keys[0], tn.ws.String(), other.ws.String(), 1)
	r = e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, map[string]any{"content": "x", "attachments": []string{foreign}})
	wantErr(t, r, http.StatusBadRequest, "unknown_attachment")
	r = e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, map[string]any{"content": "x", "attachments": []string{tn.ws.String() + "/studio/x/a.txt"}})
	wantErr(t, r, http.StatusBadRequest, "unknown_attachment")
}
