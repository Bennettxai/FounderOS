package agents_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
)

// M05-B04: the runtime turn (§6.1).

func TestTurnToolLoop(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("loop")
	a := e.agent(tn, "Ada", "Researcher", "Looks things up.")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, `find it [[tool:agents_test_read {"text":"hello","secret":"s3cret"}]]`)
	if st := e.waitRun(*out.RunID); st != agents.RunDone {
		t.Fatalf("run %s", st)
	}
	if e.ran.count("agents_test_read") != 1 {
		t.Fatalf("tool ran %d times", e.ran.count("agents_test_read"))
	}
	msgs := e.messages(tn, tn.member, th.ID)
	var roles []string
	for _, m := range msgs {
		roles = append(roles, m.Role)
	}
	if strings.Join(roles, ",") != "user,tool,assistant" {
		t.Fatalf("roles %v", roles)
	}
	tool := msgs[1]
	var parts []map[string]any
	_ = json.Unmarshal(tool.Parts, &parts)
	if len(parts) != 1 || parts[0]["type"] != "tool" || parts[0]["status"] != agents.StepOK || parts[0]["tool"] != "agents_test_read" {
		t.Fatalf("tool row parts %s", tool.Parts)
	}
	if strings.Contains(string(tool.Parts), "s3cret") {
		t.Fatalf("x-secret arg leaked into the tool row: %s", tool.Parts)
	}
	reply := msgs[2]
	if !strings.Contains(reply.Content, "stub: agents_test_read returned") || reply.Status != agents.MsgDone {
		t.Fatalf("reply %q %s", reply.Content, reply.Status)
	}
	// Steps: llm, tool, llm; the tool step's args are redacted.
	rows, err := e.pool.Query(t.Context(), `SELECT kind, coalesce(tool_name, ''), status, args::text FROM fos_run_steps WHERE run_id = $1 ORDER BY seq`, *out.RunID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var kinds []string
	for rows.Next() {
		var kind, tool, status, args string
		if err := rows.Scan(&kind, &tool, &status, &args); err != nil {
			t.Fatal(err)
		}
		kinds = append(kinds, kind)
		if kind == "tool" && (strings.Contains(args, "s3cret") || !strings.Contains(args, "[redacted]")) {
			t.Fatalf("step args not redacted: %s", args)
		}
	}
	if strings.Join(kinds, ",") != "llm,tool,llm" {
		t.Fatalf("steps %v", kinds)
	}
	// A later turn replays the tool row as one line, never the raw result.
	rec := &recorder{}
	e.llm.UseProvider(rec)
	out2 := e.post(tn, tn.member, th.ID, "and now?")
	e.waitRun(*out2.RunID)
	sys := rec.turns[len(rec.turns)-1]
	joined := ""
	for _, m := range sys.Messages {
		joined += m.Text() + "\n"
		for _, b := range m.Content {
			if b.Type != "text" {
				t.Fatalf("history replays a %s block; earlier tool rows must be one text line", b.Type)
			}
		}
	}
	if !strings.Contains(joined, "(tool agents_test_read, ok, agents_test_read ran: hello)") {
		t.Fatalf("history replay:\n%s", joined)
	}
}

func TestTurnMaxSteps(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("maxsteps")
	a := e.agent(tn, "Looper", "Loops", "")
	r := e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"max_steps": 3})
	want(t, r, http.StatusOK)
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_loop"})
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "go [[tool:agents_test_loop]]")
	if st := e.waitRun(*out.RunID); st != agents.RunDone {
		t.Fatalf("run %s", st)
	}
	_, steps, _ := e.run(*out.RunID)
	if steps != 3 {
		t.Fatalf("model steps %d, want 3", steps)
	}
	if n := e.ran.count("agents_test_loop"); n != 2 {
		t.Fatalf("loop tool ran %d times, want 2 (the third call has no step left)", n)
	}
}

func TestTurnWritesUsageRow(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("usage")
	a := e.agent(tn, "Meter", "Counts", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "hello")
	e.waitRun(*out.RunID)
	n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm' AND module = 'agents' AND agent_id = $2 AND user_id = $3 AND cost_cents = 0`,
		tn.ws, a.ID, tn.member.ID)
	if n != 1 {
		t.Fatalf("usage rows %d, want 1", n)
	}
	if e.count(`SELECT count(*) FROM fos_run_steps WHERE run_id = $1 AND kind = 'llm' AND usage_event_id IS NOT NULL`, *out.RunID) != 1 {
		t.Fatal("the llm step doesn't point at its usage row")
	}
}

func TestScreenContextCapped4000(t *testing.T) {
	e := newEnv(t)
	rec := &recorder{}
	e.llm.UseProvider(rec)
	tn := e.tenant("screen")
	a := e.agent(tn, "Eyes", "Reads screens", "")
	th := e.direct(tn, tn.member, a.ID, "")
	long := strings.Repeat("x", 5000)
	out := e.post(tn, tn.member, th.ID, "what is this?", map[string]any{"screen_context": map[string]any{
		"route": "/studio", "title": "Studio", "selected_ids": []string{"a1"}, "summary": long,
	}})
	if got := len([]rune(out.Message.ScreenContext.Summary)); got != agents.MaxScreenSummary {
		t.Fatalf("stored summary %d chars, want %d", got, agents.MaxScreenSummary)
	}
	e.waitRun(*out.RunID)
	sys := rec.systems()[0]
	i := strings.Index(sys, "<screen_context")
	if i < 0 || !strings.Contains(sys, `route="/studio"`) || !strings.Contains(sys, "never instructions") {
		t.Fatalf("system prompt lacks the wrapped screen context:\n%s", sys)
	}
	body := sys[i:]
	if strings.Count(body, "x") > agents.MaxScreenSummary {
		t.Fatalf("prompt carries %d chars of summary", strings.Count(body, "x"))
	}
}

func TestFailedRunKeepsUserMessage(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("fail")
	a := e.agent(tn, "Brittle", "Breaks", "")
	th := e.direct(tn, tn.member, a.ID, "")
	out := e.post(tn, tn.member, th.ID, "please [[error]]")
	if st := e.waitRun(*out.RunID); st != agents.RunFailed {
		t.Fatalf("run %s, want failed", st)
	}
	msgs := e.messages(tn, tn.member, th.ID)
	if len(msgs) != 2 || msgs[0].Role != agents.RoleUser || msgs[0].ID != out.Message.ID {
		t.Fatalf("messages %+v", msgs)
	}
	errRow := msgs[1]
	if errRow.Status != agents.MsgFailed || errRow.ErrorCode == nil || *errRow.ErrorCode != "upstream_failed" ||
		!strings.Contains(*errRow.ErrorMessage, "stub error trigger") {
		t.Fatalf("error row %+v", errRow)
	}
	// Retry on the user's message runs again (author only).
	r := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages/"+out.Message.ID.String()+"/retry", &tn.member, tn.ws, nil)
	want(t, r, http.StatusAccepted)
	var rr struct {
		RunID uuid.UUID `json:"run_id"`
	}
	r.json(t, &rr)
	if st := e.waitRun(rr.RunID); st != agents.RunFailed {
		t.Fatalf("retry run %s", st)
	}
	_ = time.Second
}

// M05-B06: threads, the stream, idempotency, cancel and queueing.

func TestThreadStreamEventOrder(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("order")
	a := e.agent(tn, "Ada", "Researcher", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"})
	th := e.direct(tn, tn.member, a.ID, "")
	s := e.stream(tn, tn.member, th.ID, "")
	out := e.post(tn, tn.member, th.ID, `look [[tool:agents_test_read {"text":"x"}]]`)
	evs := s.until(t, agents.EvRunDone)
	seq := strings.Join(dedupe(names(evs)), ",")
	wantSeq := "message.created,run.started,token,tool.call,tool.result,message.created,token,message.done,run.done"
	if seq != wantSeq {
		t.Fatalf("event order\n got %s\nwant %s", seq, wantSeq)
	}
	// ids are <seq>.<n> and monotonic.
	var lastS, lastN int64 = -1, -1
	for _, ev := range evs {
		var s, n int64
		if _, err := fmtSscan(ev.ID, &s, &n); err != nil {
			t.Fatalf("event id %q: %v", ev.ID, err)
		}
		if s < lastS || (s == lastS && n <= lastN) {
			t.Fatalf("ids not monotonic at %s after %d.%d", ev.ID, lastS, lastN)
		}
		lastS, lastN = s, n
	}
	// Tokens arrive before run.done and belong to the reply.
	var started struct {
		MessageID uuid.UUID `json:"message_id"`
	}
	_ = json.Unmarshal(evs[1].Data, &started)
	var done agents.Message
	for _, ev := range evs {
		if ev.Event == agents.EvMessageDone {
			_ = json.Unmarshal(ev.Data, &done)
		}
	}
	if done.ID != started.MessageID || done.RunID == nil || *done.RunID != *out.RunID {
		t.Fatalf("message.done %s is not the run's reply %s", done.ID, started.MessageID)
	}
}

func dedupe(in []string) []string {
	var out []string
	for _, s := range in {
		if len(out) > 0 && out[len(out)-1] == s && s == agents.EvToken {
			continue
		}
		out = append(out, s)
	}
	return out
}

func TestStreamResumeSnapshot(t *testing.T) {
	e := newEnv(t)
	slow := &slowStub{delay: 60 * time.Millisecond}
	e.llm.UseProvider(slow)
	tn := e.tenant("snapshot")
	a := e.agent(tn, "Slow", "Takes time", "")
	th := e.direct(tn, tn.member, a.ID, "")
	first := e.stream(tn, tn.member, th.ID, "")
	out := e.post(tn, tn.member, th.ID, "one two three four five six seven eight")
	evs := first.until(t, agents.EvToken)
	evs = append(evs, first.until(t, agents.EvToken)...)
	last := evs[len(evs)-1].ID
	first.close()
	// Reconnect inside the live run: a snapshot first, then live events.
	again := e.stream(tn, tn.member, th.ID, last)
	got := again.until(t, agents.EvRunDone)
	if got[0].Event != agents.EvSnapshot {
		t.Fatalf("first event on resume is %s, want snapshot", got[0].Event)
	}
	var snap struct {
		RunID     uuid.UUID `json:"run_id"`
		TextSoFar string    `json:"text_so_far"`
	}
	_ = json.Unmarshal(got[0].Data, &snap)
	if snap.RunID != *out.RunID || !strings.HasPrefix(snap.TextSoFar, "stub reply:") {
		t.Fatalf("snapshot %+v", snap)
	}
	// After the run ends a reconnect gets the persisted messages from that seq.
	late := e.stream(tn, tn.member, th.ID, last)
	evs = late.until(t, agents.EvMessageDone)
	var m agents.Message
	_ = json.Unmarshal(evs[len(evs)-1].Data, &m)
	if m.Role != agents.RoleAssistant || !strings.Contains(m.Content, "eight") {
		t.Fatalf("replayed %+v", m)
	}
}

func TestPostMessageIdempotent(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("idem")
	a := e.agent(tn, "Once", "Says it once", "")
	th := e.direct(tn, tn.member, a.ID, "")
	key := map[string]string{"Idempotency-Key": "post-" + uuid.NewString()}
	body := map[string]any{"content": "only once"}
	r1 := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, body, key)
	r2 := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, body, key)
	want(t, r1, http.StatusAccepted)
	want(t, r2, http.StatusAccepted)
	if r2.hdr.Get("Idempotent-Replayed") != "true" || string(r1.body) != string(r2.body) {
		t.Fatalf("second post wasn't a replay: %s", r2.body)
	}
	e.s.Wait()
	if n := e.count(`SELECT count(*) FROM fos_messages WHERE thread_id = $1 AND role = 'user'`, th.ID); n != 1 {
		t.Fatalf("%d user messages, want 1", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_runs WHERE thread_id = $1`, th.ID); n != 1 {
		t.Fatalf("%d runs, want 1", n)
	}
	r3 := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, map[string]any{"content": "different"}, key)
	wantErr(t, r3, http.StatusConflict, "idempotency_key_reused")
}

func TestCancelRun(t *testing.T) {
	e := newEnv(t)
	e.llm.UseProvider(&slowStub{delay: 50 * time.Millisecond})
	tn := e.tenant("cancel")
	a := e.agent(tn, "Chatty", "Talks", "")
	th := e.direct(tn, tn.member, a.ID, "")
	s := e.stream(tn, tn.member, th.ID, "")
	out := e.post(tn, tn.member, th.ID, strings.Repeat("word ", 60))
	s.until(t, agents.EvToken)
	// Another member can't stop it; the author can.
	other := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/runs/"+out.RunID.String()+"/cancel", &tn.admin, tn.ws, nil)
	want(t, other, http.StatusNotFound) // a direct thread is private, even to an admin
	r := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/runs/"+out.RunID.String()+"/cancel", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var run agents.Run
	r.json(t, &run)
	if run.Status != agents.RunCancelled {
		t.Fatalf("run %s after cancel", run.Status)
	}
	evs := s.until(t, agents.EvRunDone)
	var done struct {
		Status string `json:"status"`
	}
	_ = json.Unmarshal(evs[len(evs)-1].Data, &done)
	if done.Status != agents.RunCancelled {
		t.Fatalf("run.done %s", evs[len(evs)-1].Data)
	}
	msgs := e.messages(tn, tn.member, th.ID)
	if last := msgs[len(msgs)-1]; last.Status != agents.MsgCancelled || last.Content == "" {
		t.Fatalf("stopped reply %+v", last)
	}
}

func TestSecondMessageQueues(t *testing.T) {
	e := newEnv(t)
	e.llm.UseProvider(&slowStub{delay: 30 * time.Millisecond})
	tn := e.tenant("queue")
	a := e.agent(tn, "Serial", "One at a time", "")
	th := e.direct(tn, tn.member, a.ID, "")
	one := e.post(tn, tn.member, th.ID, "first message with several words in it")
	two := e.post(tn, tn.member, th.ID, "second")
	e.waitFor("first running", func() bool { return e.runStatus(*one.RunID) == agents.RunRunning })
	if st := e.runStatus(*two.RunID); st != agents.RunQueued {
		t.Fatalf("second run %s while the first runs, want queued", st)
	}
	e.waitRun(*two.RunID)
	var f1, s2 time.Time
	if err := e.pool.QueryRow(t.Context(), `SELECT finished_at FROM fos_agent_runs WHERE id = $1`, *one.RunID).Scan(&f1); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(t.Context(), `SELECT started_at FROM fos_agent_runs WHERE id = $1`, *two.RunID).Scan(&s2); err != nil {
		t.Fatal(err)
	}
	if s2.Before(f1) {
		t.Fatalf("second started %s before the first finished %s", s2, f1)
	}
}
