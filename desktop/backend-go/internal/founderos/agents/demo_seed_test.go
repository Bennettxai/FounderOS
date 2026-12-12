package agents_test

import (
	"context"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// TestDemoSeed (W12-12): the world's agents, avatars, schedules, tasks,
// runs, deliverables, threads and approvals, read back through Agents' own
// services; refused for a real workspace, which gets none of it.
func TestDemoSeed(t *testing.T) {
	e := newEnv(t)
	owner := fostest.NewUser(t, e.pool, "demo-agents-owner")
	real := fostest.NewWorkspace(t, e.pool, owner, "Real agents")
	demo := fostest.NewDemoWorkspace(t, e.pool, owner, real)
	w, err := world.Generate(42, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	bg := context.Background()
	if err := agents.DemoSeed(platform.JobScope(bg, real, "demo.generate"), e.d, w); err == nil {
		t.Fatal("DemoSeed wrote into a real workspace")
	}
	jctx := platform.JobScope(bg, demo, "demo.generate")
	if err := settings.DemoSeed(jctx, e.d, w); err != nil { // the departments come first
		t.Fatal(err)
	}
	start := time.Now()
	if err := agents.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("agents DemoSeed: %s", time.Since(start).Round(time.Millisecond))
	if err := agents.DemoSeed(jctx, e.d, w); err != nil {
		t.Fatalf("second run: %v", err)
	}

	as := platform.WithScope(bg, platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner, Demo: true})
	list, _, err := e.s.ListAgents(as, agents.AgentFilter{}, platform.Page{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	slugs := map[string]agents.AgentSummary{}
	for _, a := range list {
		slugs[a.Slug] = a
	}
	for _, a := range w.Agents {
		got, ok := slugs[a.Slug]
		if !ok {
			t.Errorf("agent %s missing", a.Slug)
			continue
		}
		if got.Name != a.Name || got.DepartmentID == nil {
			t.Errorf("agent %s: %+v", a.Slug, got)
		}
	}
	tasks, _, err := e.s.ListTasks(as, agents.TaskFilter{}, platform.Page{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != len(w.Tasks) {
		t.Errorf("tasks %d, want %d", len(tasks), len(w.Tasks))
	}
	blocked := 0
	for _, x := range tasks {
		if x.Status == "blocked" {
			blocked++
		}
	}
	if blocked != 1 {
		t.Errorf("blocked tasks %d, want 1", blocked)
	}
	sch, err := e.s.ListSchedules(as, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(sch.Items) != len(w.Schedules) {
		t.Errorf("schedules %d, want %d", len(sch.Items), len(w.Schedules))
	}
	pend, err := e.s.Deliverables(as, "pending", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(pend) != 3 {
		t.Errorf("pending deliverables %d, want 3", len(pend))
	}
	direct, err := e.s.ListThreads(as, "direct", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(direct) != 8 {
		t.Errorf("direct threads %d, want 8", len(direct))
	}
	count := func(q string, args ...any) int {
		var n int
		if err := e.pool.QueryRow(bg, q, args...).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}
	if n := count(`SELECT count(*) FROM fos_agent_runs WHERE workspace_id = $1`, demo); n != len(w.Runs) {
		t.Errorf("runs %d, want %d", n, len(w.Runs))
	}
	if n := count(`SELECT count(*) FROM fos_deliverables WHERE workspace_id = $1`, demo); n != 60 {
		t.Errorf("deliverables %d, want 60", n)
	}
	if n := count(`SELECT count(*) FROM fos_agent_avatars WHERE workspace_id = $1`, demo); n != len(w.Agents) {
		t.Errorf("avatars %d, want %d", n, len(w.Agents))
	}
	if n := count(`SELECT count(*) FROM fos_messages m JOIN fos_threads t ON t.id = m.thread_id WHERE m.workspace_id = $1 AND t.kind = 'team'`, demo); n < 24 {
		t.Errorf("team messages %d", n)
	}
	if n := count(`SELECT count(*) FROM fos_approvals WHERE workspace_id = $1 AND status = 'pending'`, demo); n != 6 {
		t.Errorf("pending approvals %d, want 6 (3 reviews, 3 today)", n)
	}
	// The real workspace has none of the world's agents.
	if n := count(`SELECT count(*) FROM fos_agents WHERE workspace_id = $1 AND builtin_key IS NULL`, real); n != 0 {
		t.Errorf("real workspace agents %d", n)
	}
	// The daily advance adds a weekday's runs once.
	day := time.Date(2026, 11, 23, 0, 0, 0, 0, time.UTC) // a Monday
	actx := platform.JobScope(bg, demo, "demo.advance")
	before := count(`SELECT count(*) FROM fos_agent_runs WHERE workspace_id = $1`, demo)
	for i := 0; i < 2; i++ {
		if err := agents.DemoAdvance(actx, e.d, w, day); err != nil {
			t.Fatal(err)
		}
	}
	if added := count(`SELECT count(*) FROM fos_agent_runs WHERE workspace_id = $1`, demo) - before; added != 6 {
		t.Errorf("advance added %d runs, want 6 once", added)
	}
	if err := agents.DemoAdvance(platform.JobScope(bg, real, "demo.advance"), e.d, w, day); err == nil {
		t.Fatal("DemoAdvance ran on a real workspace")
	}
	for _, a := range w.Agents {
		for _, s := range []string{a.Name, a.Role, a.Charter} {
			if d, ok := world.ContainsDenyWord(s); ok {
				t.Errorf("%q shows %q", s, d)
			}
		}
	}
}
