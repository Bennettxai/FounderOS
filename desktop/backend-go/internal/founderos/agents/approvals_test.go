package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05-B05 and the B02 gate: approvals in the loop.

// pendingApproval runs a turn that calls tool and returns the approval id.
func (e *env) pendingApproval(tn tenant, thread uuid.UUID, tool, text string) (run, approval uuid.UUID) {
	e.t.Helper()
	return e.pendingApprovalBy(tn, tn.member, thread, tool, text)
}

func (e *env) pendingApprovalBy(tn tenant, who fostest.User, thread uuid.UUID, tool, text string) (run, approval uuid.UUID) {
	e.t.Helper()
	out := e.post(tn, who, thread, `do it [[tool:`+tool+` {"text":"`+text+`"}]]`)
	if st := e.waitRun(*out.RunID); st != agents.RunWaitingApproval {
		e.t.Fatalf("run %s, want waiting_approval", st)
	}
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, *out.RunID).Scan(&id); err != nil {
		e.t.Fatalf("pending step: %v", err)
	}
	return *out.RunID, id
}

func (e *env) stepStatus(approval uuid.UUID) (status, summary string) {
	e.t.Helper()
	if err := e.pool.QueryRow(context.Background(), `SELECT status, result_summary FROM fos_run_steps WHERE approval_id = $1`, approval).Scan(&status, &summary); err != nil {
		e.t.Fatalf("step: %v", err)
	}
	return
}

// resumeOf waits for the resume run of parent and returns it once finished.
func (e *env) resumeOf(parent uuid.UUID) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	e.waitFor("resume run", func() bool {
		return e.pool.QueryRow(context.Background(), `SELECT id FROM fos_agent_runs WHERE parent_run_id = $1 AND trigger = 'resume'`, parent).Scan(&id) == nil
	})
	e.waitRun(id)
	return id
}

func (e *env) replyOf(run uuid.UUID) string {
	e.t.Helper()
	var s string
	if err := e.pool.QueryRow(context.Background(), `SELECT m.content FROM fos_agent_runs r JOIN fos_messages m ON m.id = r.reply_message_id WHERE r.id = $1`, run).Scan(&s); err != nil {
		e.t.Fatalf("reply of %s: %v", run, err)
	}
	return s
}

func TestToolApprovalRunsOnceAndResumes(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("approve")
	a := e.agent(tn, "Writer", "Writes", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	th := e.direct(tn, tn.member, a.ID, "")
	s := e.stream(tn, tn.member, th.ID, "")
	run, ap := e.pendingApproval(tn, th.ID, "agents_test_write", "note")
	evs := s.until(t, agents.EvRunDone)
	var req struct {
		Approval map[string]any `json:"approval"`
	}
	for _, ev := range evs {
		if ev.Event == agents.EvApprovalRequired {
			_ = json.Unmarshal(ev.Data, &req)
		}
	}
	if req.Approval["id"] != ap.String() || req.Approval["class"] != "write" {
		t.Fatalf("approval.required %v", req.Approval)
	}
	if e.ran.count("agents_test_write") != 0 {
		t.Fatal("a write tool ran before approval")
	}
	// The model was told it is waiting, and the reply says so.
	if reply := e.replyOf(run); !strings.Contains(reply, "awaiting_approval") {
		t.Fatalf("reply %q", reply)
	}
	// The approval row holds the exact args.
	var kind, class string
	var payload []byte
	if err := e.pool.QueryRow(t.Context(), `SELECT kind, action_class, payload FROM fos_approvals WHERE id = $1`, ap).Scan(&kind, &class, &payload); err != nil {
		t.Fatal(err)
	}
	if kind != "agents.tool_write" || class != "write" || !strings.Contains(string(payload), `"text": "note"`) && !strings.Contains(string(payload), `"text":"note"`) {
		t.Fatalf("approval %s %s %s", kind, class, payload)
	}
	r := e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{})
	want(t, r, http.StatusOK)
	if e.ran.count("agents_test_write") != 1 {
		t.Fatalf("tool ran %d times after approve", e.ran.count("agents_test_write"))
	}
	if st, sum := e.stepStatus(ap); st != agents.StepOK || !strings.Contains(sum, "agents_test_write ran: note") {
		t.Fatalf("step %s %q", st, sum)
	}
	if st := e.runStatus(run); st != agents.RunDone {
		t.Fatalf("parent run %s after the decision, want done", st)
	}
	resume := e.resumeOf(run)
	if st := e.runStatus(resume); st != agents.RunDone {
		t.Fatalf("resume run %s", st)
	}
	if reply := e.replyOf(resume); !strings.Contains(reply, "approved and ran") {
		t.Fatalf("resumed reply %q", reply)
	}
	// The tool row shows the result and the approval as approved.
	var tool agents.Message
	for _, m := range e.messages(tn, tn.member, th.ID) {
		if m.Role == agents.RoleTool {
			tool = m
		}
	}
	if !strings.Contains(string(tool.Parts), `"status":"ok"`) || !strings.Contains(string(tool.Parts), `"status":"approved"`) {
		t.Fatalf("tool row after approve %s", tool.Parts)
	}
}

func TestDoubleApproveExecutesOnce(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("double")
	a := e.agent(tn, "Writer", "Writes", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	th := e.direct(tn, tn.member, a.ID, "")
	run, ap := e.pendingApproval(tn, th.ID, "agents_test_write", "twice")
	var wg sync.WaitGroup
	codes := make([]int, 4)
	for i := range codes {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{}).code
		}(i)
	}
	wg.Wait()
	e.resumeOf(run)
	e.s.Wait()
	if n := e.ran.count("agents_test_write"); n != 1 {
		t.Fatalf("tool ran %d times for one approval (codes %v)", n, codes)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_runs WHERE parent_run_id = $1`, run); n != 1 {
		t.Fatalf("%d resume runs, want 1", n)
	}
}

func TestRejectResumesWithReason(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("reject")
	a := e.agent(tn, "Sender", "Sends", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_send"})
	// W01-SEC-09d: a send needs a manager to decide it, so a manager's chat.
	th := e.direct(tn, tn.manager, a.ID, "")
	run, ap := e.pendingApprovalBy(tn, tn.manager, th.ID, "agents_test_send", "hi")
	// The tool rows' approvals need a reason (§3.2).
	r := e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/reject", &tn.manager, tn.ws, map[string]any{})
	wantErr(t, r, http.StatusBadRequest, "reason_required")
	r = e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/reject", &tn.manager, tn.ws, map[string]any{"reason": "Wrong person"})
	want(t, r, http.StatusOK)
	e.waitFor("rejected row", func() bool { st, _ := e.stepStatus(ap); return st == agents.StepRejected })
	if _, sum := e.stepStatus(ap); sum != "Rejected: Wrong person" {
		t.Fatalf("row %q", sum)
	}
	resume := e.resumeOf(run)
	if reply := e.replyOf(resume); !strings.Contains(reply, "rejected: Wrong person") {
		t.Fatalf("resumed reply %q", reply)
	}
	if e.ran.count("agents_test_send") != 0 {
		t.Fatal("a rejected call ran")
	}
}

func TestExpiredApprovalRow(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("expire")
	a := e.agent(tn, "Destroyer", "Deletes", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_destroy"})
	th := e.direct(tn, tn.member, a.ID, "")
	run, ap := e.pendingApproval(tn, th.ID, "agents_test_destroy", "rec")
	var statement string
	if err := e.pool.QueryRow(t.Context(), `SELECT statement FROM fos_approvals WHERE id = $1`, ap).Scan(&statement); err != nil {
		t.Fatal(err)
	}
	if statement != "The test record is deleted for good." {
		t.Fatalf("loss statement %q", statement)
	}
	now := time.Now()
	e.d.Now = func() time.Time { return now.Add(73 * time.Hour) }
	e.d.SweepOnce(context.Background())
	e.waitFor("expired row", func() bool { st, _ := e.stepStatus(ap); return st == agents.StepExpired })
	if _, sum := e.stepStatus(ap); sum != "Expired" {
		t.Fatalf("row %q", sum)
	}
	time.Sleep(100 * time.Millisecond)
	if n := e.count(`SELECT count(*) FROM fos_agent_runs WHERE parent_run_id = $1`, run); n != 0 {
		t.Fatalf("an expired approval started %d resume runs", n)
	}
	if e.ran.count("agents_test_destroy") != 0 {
		t.Fatal("an expired call ran")
	}
}

func TestToolGateClasses(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("gate")
	a := e.agent(tn, "Gated", "Tries everything", "")
	e.grant(tn, a.ID,
		agents.GrantInput{ToolName: "agents_test_read"},
		agents.GrantInput{ToolName: "agents_test_write", AutoApprove: true},
		agents.GrantInput{ToolName: "agents_test_spend", AutoApprove: true},
		agents.GrantInput{ToolName: "agents_test_send"},
		agents.GrantInput{ToolName: "agents_test_destroy"},
		agents.GrantInput{ToolName: "agents_test_unset"},
	)
	th := e.direct(tn, tn.member, a.ID, "")
	inline := func(tool string) {
		t.Helper()
		before := e.ran.count(tool)
		out := e.post(tn, tn.member, th.ID, `x [[tool:`+tool+` {"text":"t"}]]`)
		if st := e.waitRun(*out.RunID); st != agents.RunDone {
			t.Fatalf("%s: run %s, want done (inline)", tool, st)
		}
		if e.ran.count(tool) != before+1 {
			t.Fatalf("%s didn't run inline", tool)
		}
	}
	asks := func(tool string) {
		t.Helper()
		before := e.ran.count(tool)
		e.pendingApproval(tn, th.ID, tool, "t")
		if e.ran.count(tool) != before {
			t.Fatalf("%s ran without approval", tool)
		}
	}
	inline("agents_test_read")
	inline("agents_test_write") // auto-approved write
	asks("agents_test_spend")   // auto-approved, but no agent budget: asks
	asks("agents_test_send")
	asks("agents_test_destroy")
	// With an agent budget, an auto-approved spend call under it runs inline.
	e.exec(`INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, hard_stop) VALUES ($1, 'agent', $2, 10000, false)`, tn.ws, a.ID.String())
	inline("agents_test_spend")
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'settled' AND kind = 'compute'`, tn.ws); n != 1 {
		t.Fatalf("spend holds settled %d, want 1", n)
	}
	// A write without auto-approve asks.
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	asks("agents_test_write")
	// A tool whose integration isn't set up isn't offered to the model.
	out := e.post(tn, tn.member, th.ID, `x [[tool:agents_test_unset]]`)
	e.waitRun(*out.RunID)
	if e.ran.count("agents_test_unset") != 0 {
		t.Fatal("an unconfigured tool ran")
	}
}

func TestAutoApproveRefusedForSendDestroy(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("autoapprove")
	a := e.agent(tn, "Careful", "Asks", "")
	for _, tool := range []string{"agents_test_send", "agents_test_destroy"} {
		for _, u := range []struct {
			name string
			who  *tenant
		}{{"owner", &tn}} {
			r := e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &u.who.owner, tn.ws,
				map[string]any{"grants": []map[string]any{{"tool_name": tool, "auto_approve": true}}})
			wantErr(t, r, http.StatusBadRequest, "auto_approve_not_allowed")
		}
	}
	// A manager can grant a write tool but can't turn on its auto-approve.
	r := e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.manager, tn.ws,
		map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_write", "auto_approve": true}}})
	wantErr(t, r, http.StatusForbidden, "role_required")
	r = e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.manager, tn.ws,
		map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_write"}, {"tool_name": "nope_tool"}}})
	wantErr(t, r, http.StatusBadRequest, "unknown_tool")
	// And a tool can't default to auto-approve when it sends.
	defer func() {
		if recover() == nil {
			t.Fatal("RegisterTool accepted DefaultAutoApprove on a send tool")
		}
	}()
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_bad_send", Module: agents.Module, Class: platform.ClassSend, Args: echoArgs{},
		Description: "Bad.", DefaultAutoApprove: true, Run: func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) { return agents.ToolResult{}, nil }})
}
