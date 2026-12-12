package tools_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/compute/tools"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

type env struct {
	d     *platform.Deps
	ws    uuid.UUID
	agent string
	ctx   context.Context
}

func newEnv(t *testing.T) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "tools-test"
	cfg.Fakes = map[string]bool{"miosa": true, "llm": true}
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	founderos.RegisterRoutes(gin.New().Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	owner := fostest.NewUser(t, pool, "tools-owner")
	e := &env{d: d, ws: fostest.NewWorkspace(t, pool, owner, "tools "+t.Name())}
	if err := pool.QueryRow(context.Background(), `INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'tool-agent', 'Tool agent') RETURNING id::text`, e.ws).Scan(&e.agent); err != nil {
		t.Fatal(err)
	}
	e.ctx = platform.JobScope(context.Background(), e.ws, "tools-test")
	return e
}

func (e *env) tc() agents.ToolCtx {
	return agents.ToolCtx{Ctx: e.ctx, WorkspaceID: e.ws.String(), AgentID: e.agent, RunID: uuid.NewString(), Deps: e.d}
}

func (e *env) run(t *testing.T, name string, args any) (agents.ToolResult, error) {
	t.Helper()
	tool, ok := agents.LookupTool(e.d, name)
	if !ok {
		t.Fatalf("no tool %s", name)
	}
	b, _ := json.Marshal(args)
	return tool.Run(e.tc(), b)
}

// sandbox makes a running sandbox assigned as given.
func (e *env) sandbox(t *testing.T, name string, kind compute.AssignKind, id string) *compute.Computer {
	t.Helper()
	spec := compute.SandboxSpec{Name: name, Size: "small", Role: compute.RoleGeneral, Assign: kind, AssignID: id, TTLSec: 3600, IdempotencyKey: uuid.NewString()}
	c, err := compute.From(e.d).CreateSandbox(e.ctx, compute.SystemActor("test"), spec)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// TestComputeToolsContract (M06-B18): the five §7 tools, their classes, the
// zero estimate on stop, and no tool that resizes, deletes or assigns.
func TestComputeToolsContract(t *testing.T) {
	e := newEnv(t)
	want := map[string]platform.ActionClass{
		"compute_list": platform.ClassRead, "compute_start": platform.ClassSpend, "compute_stop": platform.ClassSpend,
		"compute_create": platform.ClassSpend, "compute_exec": platform.ClassWrite,
	}
	got := map[string]bool{}
	for _, tool := range agents.Tools(e.d) {
		if tool.Module != compute.Module {
			continue
		}
		got[tool.Name] = true
		if c, ok := want[tool.Name]; !ok || c != tool.Class {
			t.Errorf("%s: class %s, want %s", tool.Name, tool.Class, c)
		}
		if err := tool.Validate(); err != nil {
			t.Error(err)
		}
	}
	for n := range want {
		if !got[n] {
			t.Errorf("tool %s missing", n)
		}
	}
	for _, n := range []string{"compute_delete", "compute_resize", "compute_assign"} {
		if _, ok := agents.LookupTool(e.d, n); ok {
			t.Errorf("%s exists; no agent tool deletes, resizes or assigns", n)
		}
	}
	stop, _ := agents.LookupTool(e.d, "compute_stop")
	est, err := stop.Estimate(e.tc(), json.RawMessage(`{}`))
	if err != nil || est.Cents == nil || *est.Cents != 0 {
		t.Fatalf("stop estimate %+v %v", est, err)
	}
	mine := e.sandbox(t, "mine", compute.AssignAgent, e.agent)
	start, _ := agents.LookupTool(e.d, "compute_start")
	if est, err := start.Estimate(e.tc(), json.RawMessage(`{"computer_id":"`+mine.ID.String()+`"}`)); err != nil || est.Cents == nil || *est.Cents != 12 {
		t.Fatalf("start estimate %+v %v", est, err)
	}
	exec, _ := agents.LookupTool(e.d, "compute_exec")
	if c, err := exec.ClassFor(e.tc(), json.RawMessage(`{"computer_id":"`+mine.ID.String()+`"}`)); err != nil || c != platform.ClassWrite {
		t.Fatalf("exec on a running machine: %s %v", c, err)
	}
	res, err := e.run(t, "compute_list", map[string]any{"mine": true})
	if err != nil || !strings.Contains(res.Summary, "1 machines") {
		t.Fatalf("list %+v %v", res, err)
	}
	made, err := e.run(t, "compute_create", map[string]any{"kind": "sandbox", "name": "agent-made", "size": "xs"})
	if err != nil {
		t.Fatal(err)
	}
	id := made.Data.(map[string]any)["id"].(uuid.UUID)
	c, _ := compute.From(e.d).Get(e.ctx, id)
	if c.Assigned == nil || c.Assigned.Kind != compute.AssignAgent || *c.Assigned.ID != e.agent {
		t.Fatalf("agent-made machine assigned %+v", c.Assigned)
	}
	if _, err := e.run(t, "compute_create", map[string]any{"kind": "mac", "name": "x", "size": "xs"}); err == nil {
		t.Fatal("an agent made a Mac")
	}
}

// TestToolNotAssigned403: start, stop and exec refuse a machine that isn't
// the agent's.
func TestToolNotAssigned403(t *testing.T) {
	e := newEnv(t)
	theirs := e.sandbox(t, "theirs", compute.AssignNone, "")
	for _, name := range []string{"compute_start", "compute_stop", "compute_exec"} {
		_, err := e.run(t, name, map[string]any{"computer_id": theirs.ID.String(), "command": "echo hi"})
		if pe := platform.AsError(err); err == nil || pe.Status != 403 || pe.Code != "not_assigned" {
			t.Errorf("%s: %v", name, err)
		}
	}
	studio := e.sandbox(t, "studio-box", compute.AssignStudio, "")
	if _, err := e.run(t, "compute_stop", map[string]any{"computer_id": studio.ID.String()}); platform.AsError(err).Code != "not_assigned" {
		t.Fatalf("a non-Studio agent stopped a Studio machine: %v", err)
	}
	mine := e.sandbox(t, "mine", compute.AssignAgent, e.agent)
	if _, err := e.run(t, "compute_stop", map[string]any{"computer_id": mine.ID.String()}); err != nil {
		t.Fatalf("own machine: %v", err)
	}
}

// TestExecOutputCapped16KB: the model sees at most 16 KB, flagged.
func TestExecOutputCapped16KB(t *testing.T) {
	e := newEnv(t)
	mine := e.sandbox(t, "loud", compute.AssignAgent, e.agent)
	big := strings.Repeat("x", 40_000)
	res, err := e.run(t, "compute_exec", map[string]any{"computer_id": mine.ID.String(), "command": "echo " + big[:3900]})
	if err != nil {
		t.Fatal(err)
	}
	out := res.Data.(tools.ModelResult)
	if out.Truncated || out.Stdout != big[:3900]+"\n" {
		t.Fatalf("short output %d %v", len(out.Stdout), out.Truncated)
	}
	if _, err := compute.From(e.d).Files(compute.SystemActor("t"), mine.ID).Put(e.ctx, "/workspace/big.txt", strings.NewReader(big)); err != nil {
		t.Fatal(err)
	}
	res, err = e.run(t, "compute_exec", map[string]any{"computer_id": mine.ID.String(), "command": "cat /workspace/big.txt"})
	if err != nil {
		t.Fatal(err)
	}
	out = res.Data.(tools.ModelResult)
	if len(out.Stdout)+len(out.Stderr) > tools.ModelOutputCap || len(out.Stdout) != 16<<10 || !out.Truncated {
		t.Fatalf("capped %d %d %v", len(out.Stdout), len(out.Stderr), out.Truncated)
	}
}

// TestComputeExecNeverAutoApproved (W01-SEC-09c): compute_exec is in the
// never-auto class. Whatever its grant says, every call asks, whether the
// machine is running (write) or must be woken (spend), tainted turn or not;
// a grant can't even be saved with auto-approve on.
func TestComputeExecNeverAutoApproved(t *testing.T) {
	e := newEnv(t)
	exec, ok := agents.LookupTool(e.d, "compute_exec")
	if !ok {
		t.Fatal("compute_exec isn't registered")
	}
	if !exec.IsNeverAuto() || exec.DefaultAutoApprove {
		t.Fatalf("compute_exec: never-auto %v, default auto-approve %v", exec.IsNeverAuto(), exec.DefaultAutoApprove)
	}
	for _, class := range []string{"write", "spend"} {
		for _, tainted := range []bool{false, true} {
			if !agents.NeedsApproval(exec, class, true, tainted) {
				t.Errorf("compute_exec as %s (tainted %v) on an auto-approve grant ran without asking", class, tainted)
			}
		}
	}
	// The same rule leaves an ordinary auto-approved write alone, so the
	// check above is the never-auto class, not every write.
	if other, ok := agents.LookupTool(e.d, "agents_tasks_create"); !ok || agents.NeedsApproval(other, "write", true, false) {
		t.Fatal("an ordinary auto-approved write asks: the rule is wider than never-auto")
	}
	// Saving the grant with auto-approve on is refused for every role.
	ag, err := uuid.Parse(e.agent)
	if err != nil {
		t.Fatal(err)
	}
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: "owner", Role: platform.RoleOwner})
	_, err = agents.From(e.d).SetTools(ctx, ag, []agents.GrantInput{{ToolName: "compute_exec", AutoApprove: true}})
	if pe := platform.AsError(err); err == nil || pe.Code != "auto_approve_not_allowed" {
		t.Fatalf("an auto-approve grant on compute_exec: %v", err)
	}
	if _, err := agents.From(e.d).SetTools(ctx, ag, []agents.GrantInput{{ToolName: "compute_exec"}}); err != nil {
		t.Fatalf("a plain grant on compute_exec: %v", err)
	}
	// The agent sheet shows it can't be auto-approved.
	views, err := agents.From(e.d).ListTools(ctx)
	if err != nil {
		t.Fatalf("tool list: %v", err)
	}
	for _, v := range views {
		if v.Name == "compute_exec" && v.AutoApproveAllowed {
			t.Fatal("the agent sheet offers auto-approve for compute_exec")
		}
	}
}
