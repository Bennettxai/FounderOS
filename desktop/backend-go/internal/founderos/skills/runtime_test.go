package skills_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
)

// M08-B06 and B11: the runtime integration (§6.5) through M05 stub runs,
// and the agent tools (§7).

// recorder wraps the stub and keeps every turn's system prompt.
type recorder struct {
	mu    sync.Mutex
	turns []llm.Turn
}

func (*recorder) Name() string { return "stub" }
func (*recorder) Live() bool   { return false }
func (r *recorder) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	r.mu.Lock()
	r.turns = append(r.turns, t)
	r.mu.Unlock()
	return llm.Stub{}.Complete(ctx, t, onText)
}

func (r *recorder) systems() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, t := range r.turns {
		out = append(out, t.System)
	}
	return out
}

func (e *env) waitFor(what string, cond func() bool) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %s", what)
}

// say opens a direct thread with agent and runs one turn; it returns the run.
func (e *env) say(tn tenant, u fostest.User, agent uuid.UUID, text string) uuid.UUID {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/threads", &u, tn.ws, map[string]any{"kind": "direct", "agent_id": agent})
	if r.code != http.StatusOK && r.code != http.StatusCreated {
		e.t.Fatalf("open direct: %d %s", r.code, r.body)
	}
	var th agents.Thread
	r.json(e.t, &th)
	p := e.do(http.MethodPost, api+"/threads/"+th.ID.String()+"/messages", &u, tn.ws, map[string]any{"content": text})
	want(e.t, p, http.StatusAccepted)
	var out agents.PostResult
	p.json(e.t, &out)
	if out.RunID == nil {
		e.t.Fatalf("no run: %s", p.body)
	}
	e.waitFor("run", func() bool {
		var st string
		_ = e.pool.QueryRow(context.Background(), `SELECT status FROM fos_agent_runs WHERE id = $1`, *out.RunID).Scan(&st)
		return st == agents.RunDone || st == agents.RunFailed || st == agents.RunWaitingApproval || st == agents.RunCancelled
	})
	return *out.RunID
}

func (e *env) stepsOf(run uuid.UUID, tool string) (statuses []string, summaries []string) {
	e.t.Helper()
	rows, err := e.pool.Query(context.Background(), `SELECT status, result_summary FROM fos_run_steps WHERE run_id = $1 AND tool_name = $2 ORDER BY seq`, run, tool)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var s, m string
		_ = rows.Scan(&s, &m)
		statuses, summaries = append(statuses, s), append(summaries, m)
	}
	return
}

func TestPromptListsLinkedSkillsOnly(t *testing.T) {
	e := newEnv(t)
	rec := &recorder{}
	e.llm.UseProvider(rec)
	tn := e.tenant("prompt")
	a := e.agent(tn, "Writer", nil)
	b := e.agent(tn, "Other", nil)
	e.create(tn, "voice", "Write in the brand voice.", "M", "V")
	e.create(tn, "unlinked", "Nobody links this.", "M", "V")
	e.create(tn, "others", "Linked to the other agent.", "M", "V")
	e.create(tn, "gone", "Archived later.", "M", "V")
	e.link(tn, "voice", a.ID, "")
	e.link(tn, "gone", a.ID, "")
	e.link(tn, "others", b.ID, "")
	want(t, e.do(http.MethodPatch, api+"/skills/voice", &tn.manager, tn.ws, map[string]any{"status": "live"}), http.StatusOK)
	want(t, e.do(http.MethodPatch, api+"/skills/gone", &tn.admin, tn.ws, map[string]any{"status": "archived"}), http.StatusOK)
	e.say(tn, tn.member, a.ID, "hello")
	var sys string
	for _, s := range rec.systems() {
		if strings.HasPrefix(s, "You are Writer") {
			sys = s
		}
	}
	if !strings.Contains(sys, "- voice: Write in the brand voice.\n") {
		t.Fatalf("linked skill missing:\n%s", sys)
	}
	for _, not := range []string{"unlinked", "others", "gone"} {
		if strings.Contains(sys, "- "+not+":") {
			t.Fatalf("%s listed:\n%s", not, sys)
		}
	}
	// Drafts are marked.
	e.create(tn, "drafty", "A draft.", "M", "V")
	e.link(tn, "drafty", a.ID, "")
	idx, err := e.s.PromptIndex(tn.ctx(), a.ID)
	if err != nil || !strings.Contains(idx, "- drafty: A draft. (draft)") {
		t.Fatalf("draft mark %v\n%s", err, idx)
	}
}

func TestSkillsIndexCap(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cap")
	a := e.agent(tn, "Hoarder", nil)
	long := strings.Repeat("word ", 40)
	for i := 0; i < 60; i++ {
		slug := fmt.Sprintf("s-%02d", i)
		e.create(tn, slug, fmt.Sprintf("Skill %d. %s", i, long), "M", "V")
		e.link(tn, slug, a.ID, "")
	}
	// The most-run skill comes first.
	run := e.say(tn, tn.member, a.ID, "warm up")
	sk := e.get(tn, "s-59")
	e.exec(`INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id, at) VALUES ($1, $2, $3, $4, $5, $6)`, tn.ws, sk.ID, sk.CurrentSHA, a.ID, run, e.now)
	idx, err := e.s.PromptIndex(tn.ctx(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	lines := 0
	for _, l := range strings.Split(idx, "\n") {
		if strings.HasPrefix(l, "- ") {
			lines++
		}
	}
	if len(idx) > 8_000+200 || lines > 50 || lines == 0 {
		t.Fatalf("index %d chars, %d skills", len(idx), lines)
	}
	if !strings.HasPrefix(strings.SplitN(idx, "\n", 3)[1], "- s-59:") {
		t.Fatalf("most-run not first:\n%s", idx[:300])
	}
	if !strings.Contains(idx, "more linked skills not listed") {
		t.Fatal("the cut isn't stated")
	}
}

func TestSkillLoadCountsOncePerRun(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("load")
	a := e.agent(tn, "Loader", nil)
	sk := e.create(tn, "loadable", "Load me.", "M", "V")
	e.link(tn, sk.Slug, a.ID, "")
	run := e.say(tn, tn.member, a.ID, `[[tool:skills_load {"slug":"loadable"}]] [[tool:skills_load {"slug":"loadable"}]]`)
	st, sums := e.stepsOf(run, "skills_load")
	if len(st) != 2 || st[0] != "ok" || st[1] != "ok" || !strings.Contains(sums[0], "Loaded skill loadable") {
		t.Fatalf("steps %v %v", st, sums)
	}
	if n := e.count(`SELECT count(*) FROM fos_skill_runs WHERE run_id = $1`, run); n != 1 {
		t.Fatalf("%d run rows, want 1", n)
	}
	// The clock is frozen in tests: move it, so the newest run sorts first for certain.
	e.advance(time.Minute)
	run2 := e.say(tn, tn.member, a.ID, `[[tool:skills_load {"slug":"loadable"}]]`)
	if e.count(`SELECT count(*) FROM fos_skill_runs WHERE skill_id = $1`, sk.ID) != 2 {
		t.Fatal("a second run wasn't counted")
	}
	var out struct {
		Items []struct {
			RunID uuid.UUID `json:"run_id"`
			OK    *bool     `json:"ok"`
		} `json:"items"`
		Stats struct {
			D7, D30, Total int
			Daily          []int `json:"daily"`
		} `json:"stats"`
	}
	e.do(http.MethodGet, api+"/skills/loadable/runs", &tn.member, tn.ws, nil).json(t, &out)
	daily := 0
	for _, n := range out.Stats.Daily {
		daily += n
	}
	if out.Stats.Total != 2 || out.Stats.D7 != 2 || out.Stats.D30 != 2 || len(out.Stats.Daily) != 30 || daily != 2 || out.Stats.Daily[29] < 1 {
		t.Fatalf("stats %+v", out.Stats)
	}
	if len(out.Items) != 2 || out.Items[0].RunID != run2 || out.Items[0].OK == nil || !*out.Items[0].OK {
		t.Fatalf("runs %+v", out.Items)
	}
	if got := e.get(tn, "loadable"); got.Runs30d != 2 || got.LastRunAt == nil {
		t.Fatalf("summary runs %d", got.Runs30d)
	}
	// skills_read_file reads a file of the agent's version.
	r := e.do(http.MethodPut, api+"/skills/loadable/body", &tn.manager, tn.ws, map[string]any{"body": sk.Body,
		"files": []map[string]any{{"path": "ref/tone.md", "content_base64": "dG9uZQ=="}}}, map[string]string{"If-Match": sk.CurrentSHA})
	want(t, r, http.StatusOK)
	run3 := e.say(tn, tn.member, a.ID, `[[tool:skills_read_file {"slug":"loadable","path":"ref/tone.md"}]]`)
	if st, _ := e.stepsOf(run3, "skills_read_file"); len(st) != 1 || st[0] != "ok" {
		t.Fatalf("read_file %v", st)
	}
}

func TestUnlinkedSkillLoadRefused(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("unlinked")
	a := e.agent(tn, "Stranger", nil)
	e.create(tn, "private-skill", "Not yours.", "M", "V")
	run := e.say(tn, tn.member, a.ID, `[[tool:skills_load {"slug":"private-skill"}]]`)
	st, sums := e.stepsOf(run, "skills_load")
	if len(st) != 1 || st[0] != "error" || !strings.Contains(sums[0], "private-skill isn't linked to this agent") {
		t.Fatalf("steps %v %v", st, sums)
	}
	if e.count(`SELECT count(*) FROM fos_skill_runs WHERE run_id = $1`, run) != 0 {
		t.Fatal("a refused load was counted")
	}
	run = e.say(tn, tn.member, a.ID, `[[tool:skills_read_file {"slug":"private-skill","path":"SKILL.md"}]]`)
	if st, _ := e.stepsOf(run, "skills_read_file"); len(st) != 1 || st[0] != "error" {
		t.Fatalf("read_file %v", st)
	}
}

func TestSkillsCreateToolNeedsApproval(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("toolgate")
	a := e.agent(tn, "Builder", nil)
	r := e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []map[string]any{
		{"tool_name": "skills_create"}, {"tool_name": "skills_list"}, {"tool_name": "skills_load"},
	}})
	want(t, r, http.StatusOK)
	run := e.say(tn, tn.manager, a.ID, `[[tool:skills_create {"name":"agent-made","description":"Made by an agent.","domain":"Ops","group":"Agents"}]]`)
	st, _ := e.stepsOf(run, "skills_create")
	if len(st) != 1 || st[0] != "pending_approval" {
		t.Fatalf("skills_create step %v, want pending_approval", st)
	}
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 0 {
		t.Fatal("the skill exists before approval")
	}
	var apID uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND tool_name = 'skills_create'`, run).Scan(&apID); err != nil {
		t.Fatal(err)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+apID.String()+"/approve", &tn.manager, tn.ws, map[string]any{}), http.StatusOK)
	e.waitFor("the approved create", func() bool {
		return e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1 AND slug = 'agent-made' AND source = 'api'`, tn.ws) == 1
	})
	// The registry contract: every M08 tool is registered with its class.
	classes := map[string]string{"skills_list": "read", "skills_load": "read", "skills_read_file": "read", "skills_propose": "read",
		"skills_create": "write", "skills_update_body": "write", "skills_link_agent": "write"}
	for name, class := range classes {
		tool, ok := agents.LookupTool(e.d, name)
		if !ok || string(tool.Class) != class || tool.Module != "skills" {
			t.Fatalf("%s: %v %+v", name, ok, tool.Class)
		}
	}
	// Read tools are granted to every new agent (M05 §7.2).
	b := e.agent(tn, "Fresh", nil)
	var full agents.Agent
	e.do(http.MethodGet, api+"/agents/"+b.ID.String(), &tn.member, tn.ws, nil).json(t, &full)
	have := map[string]bool{}
	for _, g := range full.Tools {
		have[g.ToolName] = true
	}
	if !have["skills_load"] || !have["skills_read_file"] || have["skills_create"] {
		t.Fatalf("default grants %v", have)
	}
}
