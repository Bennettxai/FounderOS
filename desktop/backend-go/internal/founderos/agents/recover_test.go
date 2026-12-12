package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// A restart loses in-memory runs; the next boot says so in the thread,
// marks them interrupted and cancels their pending approvals.
func TestInterruptedRunsOnBoot(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("restart")
	a := e.agent(tn, "Worker", "Works", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	// A private run that was mid-turn, with an approval already queued.
	th := e.direct(tn, tn.member, a.ID, "")
	priv, ap := e.pendingApproval(tn, th.ID, "agents_test_write", "half-done")
	e.exec(`UPDATE fos_agent_runs SET status = 'running', finished_at = NULL WHERE id = $1`, priv)
	// A team run still queued when the process stopped.
	team := e.team(tn, tn.member)
	var queued uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, thread_id, trigger, status, routed_reason, created_by)
		VALUES ($1, $2, $3, 'chat', 'queued', 'mention', $4) RETURNING id`, tn.ws, a.ID, team.ID, tn.member.ID).Scan(&queued); err != nil {
		t.Fatal(err)
	}
	// A finished run is left alone.
	done := e.post(tn, tn.member, team.ID, "@worker hello")
	e.waitRun(*done.RunID)
	e.s.Wait()
	before := time.Now()
	// A run made after boot started isn't touched either.
	var fresh uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_agent_runs (workspace_id, agent_id, thread_id, trigger, status, created_at)
		VALUES ($1, $2, $3, 'chat', 'queued', $4) RETURNING id`, tn.ws, a.ID, team.ID, before.Add(time.Second)).Scan(&fresh); err != nil {
		t.Fatal(err)
	}

	// The next process: fresh deps on the same database.
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.Fakes = map[string]bool{"llm": true}
	d2 := founderos.Build(cfg, fostest.AppFor(t, e.pool), nil)
	n, err := agents.From(d2).RecoverInterrupted(context.Background(), before)
	if err != nil {
		t.Fatal(err)
	}
	if n < 2 {
		t.Fatalf("%d runs marked interrupted, want at least the 2 cut off here", n)
	}
	for _, id := range []uuid.UUID{priv, queued} {
		var status, code string
		var ok *bool
		if err := e.pool.QueryRow(t.Context(), `SELECT status, error_code, ok FROM fos_agent_runs WHERE id = $1`, id).Scan(&status, &code, &ok); err != nil {
			t.Fatal(err)
		}
		if status != agents.RunInterrupted || code != "interrupted" || ok == nil || *ok {
			t.Fatalf("run %s: %s %s %v", id, status, code, ok)
		}
	}
	if st := e.runStatus(*done.RunID); st != agents.RunDone {
		t.Fatalf("a finished run became %s", st)
	}
	if st := e.runStatus(fresh); st != agents.RunQueued {
		t.Fatalf("a run made after boot became %s", st)
	}
	// Each thread says so, as a system message on the run.
	for _, c := range []struct {
		thread uuid.UUID
		run    uuid.UUID
	}{{th.ID, priv}, {team.ID, queued}} {
		var m agents.Message
		for _, x := range e.messages(tn, tn.member, c.thread) {
			if x.Role == agents.RoleSystem && x.RunID != nil && *x.RunID == c.run {
				m = x
			}
		}
		if m.Content != "This run stopped when FounderOS restarted. Send it again to retry." {
			t.Fatalf("thread %s: no interrupted line for run %s", c.thread, c.run)
		}
	}
	// Its pending approval is cancelled (not decided by a person), and the
	// tool row says why; approving it now is refused.
	var status string
	var decidedBy, reason *string
	if err := e.pool.QueryRow(t.Context(), `SELECT status, decided_by, reason FROM fos_approvals WHERE id = $1`, ap).Scan(&status, &decidedBy, &reason); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" || decidedBy != nil || reason == nil || !strings.Contains(*reason, "restarted") {
		t.Fatalf("approval %s by %v: %v", status, decidedBy, reason)
	}
	if st, sum := e.stepStatus(ap); st != agents.StepCancelled || !strings.Contains(sum, "restarted") {
		t.Fatalf("step %s %q", st, sum)
	}
	for _, m := range e.messages(tn, tn.member, th.ID) {
		if m.Role == agents.RoleTool {
			var parts []map[string]any
			_ = json.Unmarshal(m.Parts, &parts)
			if parts[0]["status"] != agents.StepCancelled {
				t.Fatalf("tool row %s", m.Parts)
			}
		}
	}
	wantErr(t, e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{}), http.StatusConflict, "approval_decided")
	if e.ran.count("agents_test_write") != 0 {
		t.Fatal("a cut-off run's call ran")
	}
	// A second boot finds nothing more to do.
	if n, err := agents.From(d2).RecoverInterrupted(context.Background(), before); err != nil || n != 0 {
		t.Fatalf("second sweep: %d, %v", n, err)
	}
}
