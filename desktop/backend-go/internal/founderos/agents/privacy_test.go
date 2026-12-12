package agents_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// A direct thread's approvals are as private as its messages: every other
// member, the workspace owner included, gets 404 on read, approve, reject
// and cancel, and never sees them in a list or on the workspace stream.
func TestDirectThreadApprovalsPrivate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("approvalprivacy")
	a := e.agent(tn, "Confidant", "Keeps secrets", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	th := e.direct(tn, tn.member, a.ID, "")
	_, ap := e.pendingApproval(tn, th.ID, "agents_test_write", "secret-plan")
	id := ap.String()

	for _, u := range []fostest.User{tn.owner, tn.admin, tn.manager} {
		r := e.do(http.MethodGet, api+"/approvals?status=all", &u, tn.ws, nil)
		want(t, r, http.StatusOK)
		if strings.Contains(string(r.body), id) {
			t.Fatalf("%s lists another member's direct-thread approval", u.Email)
		}
		r = e.do(http.MethodGet, api+"/approvals?thread_id="+th.ID.String(), &u, tn.ws, nil)
		want(t, r, http.StatusOK)
		if strings.Contains(string(r.body), id) {
			t.Fatal("the thread filter shows a private approval")
		}
		want(t, e.do(http.MethodGet, api+"/approvals/"+id, &u, tn.ws, nil), http.StatusNotFound)
		want(t, e.do(http.MethodPost, api+"/approvals/"+id+"/approve", &u, tn.ws, map[string]any{}), http.StatusNotFound)
		want(t, e.do(http.MethodPost, api+"/approvals/"+id+"/reject", &u, tn.ws, map[string]any{"reason": "no"}), http.StatusNotFound)
		want(t, e.do(http.MethodPost, api+"/approvals/"+id+"/cancel", &u, tn.ws, map[string]any{}), http.StatusNotFound)
		if items, total, err := e.d.Approvals.PendingFor(scope(tn.ws, u, platform.RoleOwner), platform.RoleOwner, 50); err != nil || total != 0 || len(items) != 0 {
			t.Fatalf("Home's Needs you for %s: %d items, total %d, %v", u.Email, len(items), total, err)
		}
	}
	if e.ran.count("agents_test_write") != 0 {
		t.Fatal("someone else's approve ran the tool")
	}
	// The workspace stream carries no detail of the private call.
	var leaked int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND summary LIKE '%secret-plan%'`, tn.ws).Scan(&leaked); err != nil {
		t.Fatal(err)
	}
	if leaked != 0 {
		t.Fatalf("%d activity rows carry the private args", leaked)
	}

	// The owner of the thread sees it, with the full card, and can cancel it.
	r := e.do(http.MethodGet, api+"/approvals", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), id) {
		t.Fatal("the thread's owner can't see their own approval")
	}
	r = e.do(http.MethodGet, api+"/approvals/"+id, &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), "secret-plan") {
		t.Fatalf("the owner's approval lost its payload: %s", r.body)
	}
	if n, err := countPending(e, tn.ws, tn.member); err != nil || n != 1 {
		t.Fatalf("owner's pending count %d, %v", n, err)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+id+"/cancel", &tn.member, tn.ws, map[string]any{}), http.StatusOK)

	// A team-thread approval stays visible to every member.
	team := e.team(tn, tn.member)
	out := e.post(tn, tn.member, team.ID, `@confidant do [[tool:agents_test_write {"text":"open"}]]`)
	e.waitRun(*out.RunID)
	var teamAp uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT approval_id FROM fos_run_steps WHERE run_id = $1 AND status = 'pending_approval'`, *out.RunID).Scan(&teamAp); err != nil {
		t.Fatal(err)
	}
	want(t, e.do(http.MethodGet, api+"/approvals/"+teamAp.String(), &tn.owner, tn.ws, nil), http.StatusOK)
}

func countPending(e *env, ws uuid.UUID, u fostest.User) (int, error) {
	_, n, err := e.d.Approvals.PendingFor(scope(ws, u, platform.RoleMember), platform.RoleMember, 50)
	return n, err
}
