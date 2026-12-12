package brain_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var brainTools = []string{"brain_search", "brain_read", "brain_ask", "brain_files", "brain_ingest_text", "brain_ingest_url"}

// M07-B10: the §7 tools are registered with their classes, and declare
// Configured false while the brain is not set up (state none), so agents
// never see them unconfigured.
func TestBrainToolsHiddenWhenNone(t *testing.T) {
	classes := map[string]platform.ActionClass{
		"brain_search": platform.ClassRead, "brain_read": platform.ClassRead, "brain_ask": platform.ClassRead,
		"brain_files": platform.ClassRead, "brain_ingest_text": platform.ClassWrite, "brain_ingest_url": platform.ClassWrite,
	}
	for _, withOE := range []bool{false, true} {
		var e *env
		if withOE {
			e = newEnv(t)
		} else {
			e = newEnv(t, noOE)
		}
		tn := e.tenant("tools")
		tc := agents.ToolCtx{Ctx: scope(tn.ws, tn.member, platform.RoleMember), WorkspaceID: tn.ws.String(), Deps: e.d}
		for _, name := range brainTools {
			tool, ok := agents.LookupTool(e.d, name)
			if !ok {
				t.Fatalf("%s isn't registered", name)
			}
			if tool.Module != brain.Module || tool.Class != classes[name] || tool.Configured == nil {
				t.Fatalf("%s: module %s class %s", name, tool.Module, tool.Class)
			}
			ok, href := tool.Configured(tc)
			if ok != withOE {
				t.Fatalf("%s configured=%v with OE=%v", name, ok, withOE)
			}
			if !withOE && href != brain.SetupOE {
				t.Fatalf("%s setup %q", name, href)
			}
		}
		r := e.do(http.MethodGet, api+"/agents/tools", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		if !withOE && !strings.Contains(string(r.body), `"setup_href":"`+brain.SetupOE+`"`) {
			t.Fatalf("GET /agents/tools doesn't show the brain tools as not set up: %s", r.body)
		}
	}
}

func (e *env) waitRunStatus(run uuid.UUID, want ...string) string {
	e.t.Helper()
	var st string
	e.waitFor("run "+run.String(), func() bool {
		_ = e.pool.QueryRow(context.Background(), `SELECT status FROM fos_agent_runs WHERE id = $1`, run).Scan(&st)
		for _, w := range want {
			if st == w {
				return true
			}
		}
		return false
	})
	return st
}

// M07-B10: brain_ingest_text is a write tool: an agent's call waits for
// approval, nothing reaches the brain until a person approves, and then it
// runs once. Read tools run straight away.
func TestIngestToolNeedsApproval(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("approval")
	r := e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "Librarian", "role": "Keeps the brain"})
	want(t, r, http.StatusCreated)
	var ag agents.Agent
	r.json(t, &ag)
	r = e.do(http.MethodPut, api+"/agents/"+ag.ID.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []map[string]any{
		{"tool_name": "brain_ingest_text"}, {"tool_name": "brain_search"},
	}})
	want(t, r, http.StatusOK)
	r = e.do(http.MethodPost, api+"/threads", &tn.member, tn.ws, map[string]any{"kind": "direct", "agent_id": ag.ID})
	if r.code != http.StatusOK && r.code != http.StatusCreated {
		t.Fatalf("thread %d %s", r.code, r.body)
	}
	var th agents.Thread
	r.json(t, &th)

	post := func(content string) uuid.UUID {
		t.Helper()
		r := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &tn.member, tn.ws, map[string]any{"content": content})
		want(t, r, http.StatusAccepted)
		var out agents.PostResult
		r.json(t, &out)
		return *out.RunID
	}
	run := post(`note this [[tool:brain_ingest_text {"title":"Agent note","text":"An agent wants to remember this."}]]`)
	if st := e.waitRunStatus(run, "waiting_approval", "done", "failed"); st != "waiting_approval" {
		t.Fatalf("run %s, want waiting_approval", st)
	}
	if n := e.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatal("the write tool ran before approval")
	}
	var ap uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, run).Scan(&ap); err != nil {
		t.Fatalf("pending step: %v", err)
	}
	var class string
	if err := e.pool.QueryRow(context.Background(), `SELECT action_class FROM fos_approvals WHERE id = $1`, ap).Scan(&class); err != nil || class != "write" {
		t.Fatalf("approval class %q %v", class, err)
	}
	r = e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{})
	if r.code != http.StatusOK {
		t.Fatalf("approve %d %s", r.code, r.body)
	}
	e.waitFor("the approved ingest", func() bool {
		return e.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1 AND status = 'indexed' AND title = 'Agent note'`, tn.ws) == 1
	})
	// A read tool runs without approval.
	run = post(`look it up [[tool:brain_search {"q":"remember"}]]`)
	if st := e.waitRunStatus(run, "done", "failed", "waiting_approval"); st != "done" {
		t.Fatalf("read tool run %s", st)
	}
	e.s.Wait()
	agents.From(e.d).Wait()
}
