package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/threads"
)

// M05-B02: every module's tools pass the §7.1 contract, and a breach panics
// at boot.
func TestToolRegistryContract(t *testing.T) {
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	founderos.RegisterRoutes(gin.New().Group("/api/v1"), func(c *gin.Context) { c.Next() }, d)
	reg := map[string]agents.Tool{}
	for _, tool := range agents.Tools(d) {
		tool := tool
		if err := tool.Validate(); err != nil {
			t.Errorf("%v", err)
		}
		if s := tool.Schema(); s["type"] != "object" {
			t.Errorf("%s: args schema is %v, want an object", tool.Name, s["type"])
		}
		reg[tool.Name] = tool
	}
	if len(reg) == 0 {
		t.Fatal("no tools registered")
	}
	for _, info := range d.Tools.All() {
		tool, ok := reg[info.Name]
		if !ok {
			t.Errorf("%s (%s) is in the platform tool index but not in the M05 registry; register it with agents.RegisterTool or agents.RegisterSimple", info.Name, info.Module)
			continue
		}
		if tool.Module != info.Module || tool.Class != info.Class {
			t.Errorf("%s: index says %s/%s, registry %s/%s", info.Name, info.Module, info.Class, tool.Module, tool.Class)
		}
	}
	if _, ok := reg["settings_get_profile"]; !ok {
		t.Error("Settings' tools aren't adapted into the registry")
	}

	run := func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) { return agents.ToolResult{}, nil }
	type args struct {
		Q string `json:"q"`
	}
	cases := map[string]agents.Tool{
		"bad name":                   {Name: "Bad-Name", Module: "agents", Class: platform.ClassRead, Args: args{}, Description: "x", Run: run},
		"name without module prefix": {Name: "other_thing", Module: "agents", Class: platform.ClassRead, Args: args{}, Description: "x", Run: run},
		"no class":                   {Name: "agents_x1", Module: "agents", Args: args{}, Description: "x", Run: run},
		"no args":                    {Name: "agents_x2", Module: "agents", Class: platform.ClassRead, Description: "x", Run: run},
		"args not a struct":          {Name: "agents_x3", Module: "agents", Class: platform.ClassRead, Args: "q", Description: "x", Run: run},
		"no description":             {Name: "agents_x4", Module: "agents", Class: platform.ClassRead, Args: args{}, Run: run},
		"long description":           {Name: "agents_x5", Module: "agents", Class: platform.ClassRead, Args: args{}, Description: strings.Repeat("x", 401), Run: run},
		"spend without estimate":     {Name: "agents_x6", Module: "agents", Class: platform.ClassSpend, Args: args{}, Description: "x", Run: run},
		"destroy without loss":       {Name: "agents_x7", Module: "agents", Class: platform.ClassDestroy, Args: args{}, Description: "x", Run: run},
		"no run":                     {Name: "agents_x8", Module: "agents", Class: platform.ClassRead, Args: args{}, Description: "x"},
		"destroy default auto":       {Name: "agents_x9", Module: "agents", Class: platform.ClassDestroy, Args: args{}, Description: "x", Run: run, DefaultAutoApprove: true, Loss: func(agents.ToolCtx, json.RawMessage) (string, error) { return "x", nil }},
		"duplicate":                  {Name: "settings_get_profile", Module: "settings", Class: platform.ClassRead, Args: args{}, Description: "x", Run: run},
	}
	for name, tool := range cases {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Fatalf("RegisterTool accepted %s", name)
				}
			}()
			agents.RegisterTool(d, tool)
		})
	}
}

func TestSchemaOf(t *testing.T) {
	type in struct {
		Name  string   `json:"name" desc:"Who"`
		Tags  []string `json:"tags,omitempty"`
		Key   string   `json:"key,omitempty" secret:"true"`
		Mode  string   `json:"mode,omitempty" enum:"a,b"`
		Count *int     `json:"count"`
	}
	s, secrets, err := agents.SchemaOf(in{})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(s)
	for _, want := range []string{`"required":["name"]`, `"x-secret":true`, `"enum":["a","b"]`, `"description":"Who"`, `"additionalProperties":false`} {
		if !strings.Contains(string(b), want) {
			t.Fatalf("schema %s lacks %s", b, want)
		}
	}
	if len(secrets) != 1 || secrets[0] != "key" {
		t.Fatalf("secrets %v", secrets)
	}
}

// R4 (M05-B20): a module posts progress or a receipt into a thread.
func TestAppendSystemMessage(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("system")
	a := e.agent(tn, "Studio", "Video", "")
	th := e.direct(tn, tn.member, a.ID, "studio:t:"+uuid.NewString())
	s := e.stream(tn, tn.member, th.ID, "")
	api := threads.From(e.d)
	// A worker job posts for the thread's owner.
	job := platform.JobScope(context.Background(), tn.ws, "studio.render")
	if _, err := api.AppendSystemMessage(job, th.ID, threads.SystemMessage{Content: "Render 40% done"}); err == nil {
		t.Fatal("a job scope without ForUserID could write into a private thread")
	}
	m, err := api.AppendSystemMessage(job, th.ID, threads.SystemMessage{Content: "Render 40% done", ForUserID: tn.member.ID})
	if err != nil {
		t.Fatal(err)
	}
	if m.Role != agents.RoleSystem {
		t.Fatalf("role %s", m.Role)
	}
	rc, err := api.AppendSystemMessage(scope(tn.ws, tn.member, platform.RoleMember), th.ID, threads.SystemMessage{
		Role: agents.RoleReceipt, Content: "Revision requested", Parts: []map[string]any{{"type": "receipt", "ok": true, "tool": "studio_request_revision"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	evs := s.until(t, agents.EvReceipt)
	if strings.Join(names(evs), ",") != "message.created,message.created,receipt" {
		t.Fatalf("events %v", names(evs))
	}
	msgs := e.messages(tn, tn.member, th.ID)
	if len(msgs) != 2 || msgs[1].ID != rc.ID || !strings.Contains(string(msgs[1].Parts), `"type":"receipt"`) {
		t.Fatalf("messages %+v", msgs)
	}
	// Someone else's scope can't post into it.
	if _, err := api.AppendSystemMessage(scope(tn.ws, tn.admin, platform.RoleAdmin), th.ID, threads.SystemMessage{Content: "x"}); err == nil {
		t.Fatal("another member posted into a private thread")
	}
	if _, err := api.AppendSystemMessage(job, th.ID, threads.SystemMessage{Role: "assistant", Content: "x", ForUserID: tn.member.ID}); err == nil {
		t.Fatal("a module posted as the assistant")
	}
	// System lines reach the next turn as context.
	rec := &recorder{}
	e.llm.UseProvider(rec)
	out := e.post(tn, tn.member, th.ID, "how's the render?")
	e.waitRun(*out.RunID)
	var hist string
	for _, mm := range rec.turns[0].Messages {
		hist += mm.Text()
	}
	if !strings.Contains(hist, "[system] Render 40% done") || !strings.Contains(hist, "[receipt] Revision requested") {
		t.Fatalf("history %q", hist)
	}
}

// R13: edit your own last message, soft-delete a thread, commit memory.

func TestEditLastMessage(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("edit")
	a := e.agent(tn, "Ed", "Edits", "")
	th := e.direct(tn, tn.member, a.ID, "")
	first := e.post(tn, tn.member, th.ID, "first")
	e.waitRun(*first.RunID)
	last := e.post(tn, tn.member, th.ID, "draft")
	e.waitRun(*last.RunID)
	r := e.do(http.MethodPatch, api+"/threads/"+th.ID.String()+"/messages/"+first.Message.ID.String(), &tn.member, tn.ws, map[string]any{"content": "x"})
	wantErr(t, r, http.StatusConflict, "not_last_message")
	r = e.do(http.MethodPatch, api+"/threads/"+th.ID.String()+"/messages/"+last.Message.ID.String(), &tn.member, tn.ws, map[string]any{"content": "final words"})
	want(t, r, http.StatusAccepted)
	var out agents.PostResult
	r.json(t, &out)
	if out.Message.EditedAt == nil || out.Message.Content != "final words" {
		t.Fatalf("edited %+v", out.Message)
	}
	e.waitRun(*out.RunID)
	msgs := e.messages(tn, tn.member, th.ID)
	var got []string
	for _, m := range msgs {
		got = append(got, m.Role+":"+m.Content)
	}
	wantMsgs := "user:first,assistant:stub reply: first,user:final words,assistant:stub reply: final words"
	if strings.Join(got, ",") != wantMsgs {
		t.Fatalf("after edit\n got %v\nwant %s", got, wantMsgs)
	}
	// Only the author can edit; in a team thread a later message from
	// someone else blocks it.
	team := e.team(tn, tn.member)
	mine := e.post(tn, tn.member, team.ID, "@ed mine")
	e.waitRun(*mine.RunID)
	theirs := e.post(tn, tn.admin, team.ID, "@ed theirs")
	e.waitRun(*theirs.RunID)
	wantErr(t, e.do(http.MethodPatch, api+"/threads/"+team.ID.String()+"/messages/"+mine.Message.ID.String(), &tn.member, tn.ws, map[string]any{"content": "y"}), http.StatusConflict, "not_last_message")
	wantErr(t, e.do(http.MethodPatch, api+"/threads/"+team.ID.String()+"/messages/"+theirs.Message.ID.String(), &tn.member, tn.ws, map[string]any{"content": "y"}), http.StatusForbidden, "author_only")
}

func TestDeleteThreadSoft(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("delete")
	a := e.agent(tn, "Del", "Deletes", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "remember me")
	e.waitRun(*out.RunID)
	team := e.team(tn, tn.member)
	wantErr(t, e.do(http.MethodDelete, api+"/threads/"+team.ID.String(), &tn.owner, tn.ws, nil), http.StatusConflict, "team_thread")
	want(t, e.do(http.MethodDelete, api+"/threads/"+th.ID.String(), &tn.admin, tn.ws, nil), http.StatusNotFound)
	want(t, e.do(http.MethodDelete, api+"/threads/"+th.ID.String(), &tn.member, tn.ws, nil), http.StatusNoContent)
	want(t, e.do(http.MethodGet, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, nil), http.StatusNotFound)
	if n := e.count(`SELECT count(*) FROM fos_threads WHERE id = $1 AND deleted_at IS NOT NULL`, th.ID); n != 1 {
		t.Fatal("the thread row is gone; delete must be soft")
	}
	if n := e.count(`SELECT count(*) FROM fos_messages WHERE thread_id = $1`, th.ID); n != 2 {
		t.Fatalf("%d messages kept, want 2", n)
	}
	// A new direct thread with the same agent opens fresh.
	again := e.direct(tn, tn.member, a.ID, "")
	if again.ID == th.ID || again.MessageCount != 0 {
		t.Fatalf("reopened %+v", again)
	}
}

// commitEnv is an env with the OE fake on (FOS_FAKES=llm,oe).
func commitEnv(t *testing.T) *env {
	return newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{"llm": true, "oe": true} })
}

func (e *env) commit(tn tenant, u *tenant, th uuid.UUID) resp {
	return e.do(http.MethodPost, api+"/threads/"+th.String()+"/commit", &u.member, tn.ws, nil)
}

func TestThreadCommitSegment(t *testing.T) {
	e := commitEnv(t)
	tn := e.tenant("commit")
	a := e.agent(tn, "Mem", "Remembers", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, `remember [[tool:agents_test_read {"text":"x"}]]`)
	e.waitRun(*out.RunID)
	r := e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	var res agents.CommitResult
	r.json(t, &res)
	if res.CorrelationID != agents.CorrelationID(th.ID, 1, 3) || res.Committed != 3 {
		t.Fatalf("commit %+v", res)
	}
	if n := e.count(`SELECT last_committed_seq FROM fos_threads WHERE id = $1`, th.ID); n != 3 {
		t.Fatalf("last_committed_seq %d", n)
	}
	// Nothing new: skipped.
	r = e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	r.json(t, &res)
	if !res.Skipped {
		t.Fatalf("second commit %+v", res)
	}
}

func TestCommitRetrySameCorrelation(t *testing.T) {
	e := commitEnv(t)
	tn := e.tenant("retry")
	a := e.agent(tn, "Mem", "Remembers", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "hello")
	e.waitRun(*out.RunID)
	r := e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	var first agents.CommitResult
	r.json(t, &first)
	// The segment didn't stick on our side (a crash after OE answered): the
	// retry sends the same correlation id and OE replays it.
	e.exec(`UPDATE fos_threads SET last_committed_seq = 0 WHERE id = $1`, th.ID)
	r = e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	var second agents.CommitResult
	r.json(t, &second)
	if second.CorrelationID != first.CorrelationID {
		t.Fatalf("retry correlation %s, first %s", second.CorrelationID, first.CorrelationID)
	}
}

func TestCommitSplitsOver1000(t *testing.T) {
	e := commitEnv(t)
	tn := e.tenant("split")
	a := e.agent(tn, "Mem", "Remembers", "")
	th := e.direct(tn, tn.member, a.ID, "")
	e.exec(`INSERT INTO fos_messages (workspace_id, thread_id, seq, role, author_user_id, content)
		SELECT $1, $2, g, 'user', $3, 'line ' || g FROM generate_series(1, 2500) g`, tn.ws, th.ID, tn.member.ID)
	e.exec(`UPDATE fos_threads SET next_seq = 2501, message_count = 2500 WHERE id = $1`, th.ID)
	r := e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	var res agents.CommitResult
	r.json(t, &res)
	wantSegs := []string{agents.CorrelationID(th.ID, 1, 1000), agents.CorrelationID(th.ID, 1001, 2000), agents.CorrelationID(th.ID, 2001, 2500)}
	if strings.Join(res.Segments, " ") != strings.Join(wantSegs, " ") {
		t.Fatalf("segments %v", res.Segments)
	}
}

func TestCommitSkippedWhenNotConfigured(t *testing.T) {
	e := newEnv(t) // no OE configured, no oe fake
	tn := e.tenant("nooe")
	a := e.agent(tn, "Mem", "Remembers", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "hello")
	e.waitRun(*out.RunID)
	wantErr(t, e.commit(tn, &tn, th.ID), http.StatusServiceUnavailable, "not_configured")
	if n := e.count(`SELECT last_committed_seq FROM fos_threads WHERE id = $1`, th.ID); n != 0 {
		t.Fatal("a commit with no brain moved last_committed_seq")
	}
}

func TestCommitSkippedWhenMemoryOff(t *testing.T) {
	e := commitEnv(t)
	tn := e.tenant("memoff")
	a := e.agent(tn, "Mem", "Remembers", "")
	th := e.direct(tn, tn.member, a.ID, "")
	want(t, e.do(http.MethodPatch, api+"/threads/"+th.ID.String(), &tn.member, tn.ws, map[string]any{"memory_enabled": false}), http.StatusOK)
	out := e.post(tn, tn.member, th.ID, "off the record")
	e.waitRun(*out.RunID)
	wantErr(t, e.commit(tn, &tn, th.ID), http.StatusConflict, "memory_off")
}

// TestCommitAgainstLiveOE commits a thread to the local engine's
// /api/sessions/commit (auth on). It skips, with the reason, when the
// engine isn't running.
func TestCommitAgainstLiveOE(t *testing.T) {
	url, key := liveOE(t)
	e := newEnv(t, func(c *platform.Config) {
		c.OE.URL, c.OE.BootstrapKey = url, key
	})
	tn := e.tenant("liveoe")
	a := e.agent(tn, "Mem", "Remembers", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "live memory check "+uuid.NewString())
	e.waitRun(*out.RunID)
	r := e.commit(tn, &tn, th.ID)
	if r.code != http.StatusAccepted {
		t.Fatalf("live commit: %d %s", r.code, r.body)
	}
	var res agents.CommitResult
	r.json(t, &res)
	r = e.commit(tn, &tn, th.ID)
	want(t, r, http.StatusAccepted)
	_ = oe.SessionCommit{}
}
