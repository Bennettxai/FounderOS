package agents_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// A tool's Data.card (a module's own card, M02's studio_* tools) is kept on
// the persisted tool row, so its renderer draws it after a reload too, for
// an inline call and for one that ran after approval.
func TestToolRowKeepsCard(t *testing.T) {
	e := newEnv(t)
	card := func(kind string) func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
		return func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
			return agents.ToolResult{Summary: "2 edits.", Data: map[string]any{"items": 2, "card": map[string]any{"kind": kind, "items": []string{"a", "b"}}}}, nil
		}
	}
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_test_card", Module: agents.Module, Class: platform.ClassRead, Args: echoArgs{},
		Description: "Returns a card.", Run: card("edit_list")})
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_test_card_write", Module: agents.Module, Class: platform.ClassWrite, Args: echoArgs{},
		Description: "Returns a card after approval.", Run: card("pick")})
	agents.RegisterTool(e.d, agents.Tool{Name: "agents_test_card_huge", Module: agents.Module, Class: platform.ClassRead, Args: echoArgs{},
		Description: "Returns a card too large to keep.",
		Run: func(agents.ToolCtx, json.RawMessage) (agents.ToolResult, error) {
			return agents.ToolResult{Summary: "huge", Data: map[string]any{"card": map[string]any{"kind": "files", "blob": strings.Repeat("x", agents.MaxCardBytes)}}}, nil
		}})
	tn := e.tenant("card")
	a := e.agent(tn, "Carder", "Shows cards", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_card"}, agents.GrantInput{ToolName: "agents_test_card_write"}, agents.GrantInput{ToolName: "agents_test_card_huge"})
	th := e.direct(tn, tn.member, a.ID, "")
	toolPart := func(tool string) map[string]any {
		t.Helper()
		for _, m := range e.messages(tn, tn.member, th.ID) {
			if m.Role != agents.RoleTool {
				continue
			}
			var parts []map[string]any
			_ = json.Unmarshal(m.Parts, &parts)
			for _, p := range parts {
				if p["type"] == "tool" && p["tool"] == tool {
					return p
				}
			}
		}
		t.Fatalf("no tool row for %s", tool)
		return nil
	}
	out := e.post(tn, tn.member, th.ID, `show [[tool:agents_test_card {"text":"x"}]]`)
	e.waitRun(*out.RunID)
	c, _ := toolPart("agents_test_card")["card"].(map[string]any)
	if c["kind"] != "edit_list" || len(c["items"].([]any)) != 2 {
		t.Fatalf("inline tool row card %v", c)
	}
	// After approval, the patched row carries the card too.
	out = e.post(tn, tn.member, th.ID, `pick [[tool:agents_test_card_write {"text":"y"}]]`)
	if st := e.waitRun(*out.RunID); st != agents.RunWaitingApproval {
		t.Fatalf("run %s", st)
	}
	if _, has := toolPart("agents_test_card_write")["card"]; has {
		t.Fatal("a card before the call ran")
	}
	var ap uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, *out.RunID).Scan(&ap); err != nil {
		t.Fatal(err)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{}), http.StatusOK)
	e.s.Wait()
	if c, _ := toolPart("agents_test_card_write")["card"].(map[string]any); c["kind"] != "pick" {
		t.Fatalf("approved tool row card %v", c)
	}
	// A card over the cap is left out; the row keeps its summary.
	out = e.post(tn, tn.member, th.ID, `big [[tool:agents_test_card_huge {"text":"z"}]]`)
	e.waitRun(*out.RunID)
	p := toolPart("agents_test_card_huge")
	if _, has := p["card"]; has || p["summary"] != "huge" {
		t.Fatalf("huge card kept: %v", p["summary"])
	}
}
