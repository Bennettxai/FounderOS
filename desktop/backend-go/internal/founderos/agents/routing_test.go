package agents_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
)

// M05-B07: Conductor routing (§6.2).

type routed struct {
	agent  uuid.UUID
	reason string
	note   *string
	text   string
}

func (e *env) teamReply(tn tenant, content string) routed {
	e.t.Helper()
	th := e.team(tn, tn.member)
	out := e.post(tn, tn.member, th.ID, content)
	e.waitRun(*out.RunID)
	var r routed
	if err := e.pool.QueryRow(context.Background(), `SELECT m.routed_agent_id, m.route_reason, m.route_note, m.content
		FROM fos_agent_runs r JOIN fos_messages m ON m.id = r.reply_message_id WHERE r.id = $1`, *out.RunID).
		Scan(&r.agent, &r.reason, &r.note, &r.text); err != nil {
		e.t.Fatalf("team reply: %v", err)
	}
	return r
}

func (e *env) conductor(tn tenant) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM fos_agents WHERE workspace_id = $1 AND builtin_key = 'conductor'`, tn.ws).Scan(&id); err != nil {
		e.t.Fatalf("conductor: %v", err)
	}
	return id
}

func TestRouteMention(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("mention")
	ada := e.agent(tn, "Ada Lovelace", "Researcher", "")
	e.agent(tn, "Bob", "Designer", "")
	r := e.teamReply(tn, "@ada-lovelace what's new?")
	if r.agent != ada.ID || r.reason != agents.ReasonMention {
		t.Fatalf("routed %+v", r)
	}
	if !strings.Contains(r.text, "stub reply: what's new?") {
		t.Fatalf("the @token wasn't stripped for the agent: %q", r.text)
	}
	// By slug of the id too.
	if r := e.teamReply(tn, "@"+ada.ID.String()+" ping"); r.agent != ada.ID || r.reason != agents.ReasonMention {
		t.Fatalf("by id %+v", r)
	}
}

func TestRouteUnknownMentionFallsThrough(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("unknown")
	e.agent(tn, "Pricer", "Pricing analyst", "Sets prices and discounts.")
	r := e.teamReply(tn, "@nobody what discounts do we give on pricing?")
	if r.reason != agents.ReasonKeyword || r.note == nil || !strings.Contains(*r.note, "No agent called @nobody; the Conductor picked Pricer") {
		t.Fatalf("routed %+v note %v", r, r.note)
	}
}

func TestRouteBadPickUsesKeyword(t *testing.T) {
	e := newEnv(t)
	rec := &recorder{pick: "not-an-agent!"}
	e.llm.UseProvider(rec)
	tn := e.tenant("badpick")
	e.agent(tn, "Writer", "Copywriter", "Writes captions and scripts.")
	ed := e.agent(tn, "Editor", "Video editor", "Cuts video and edits reels.")
	r := e.teamReply(tn, "can someone cut the video for the reels")
	if r.agent != ed.ID || r.reason != agents.ReasonKeyword {
		t.Fatalf("routed %+v", r)
	}
	// No overlap at all: the Conductor answers itself.
	if r := e.teamReply(tn, "zzz qqq"); r.agent != e.conductor(tn) || r.reason != agents.ReasonFallback {
		t.Fatalf("fallback %+v", r)
	}
}

func TestRouteConductorPick(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("pick")
	e.agent(tn, "Writer", "Copywriter", "")
	ed := e.agent(tn, "Editor", "Video editor", "")
	e.llm.UseProvider(&recorder{pick: ed.Slug})
	r := e.teamReply(tn, "help me with something")
	if r.agent != ed.ID || r.reason != agents.ReasonConductor {
		t.Fatalf("routed %+v", r)
	}
	// The router call is metered against the Conductor.
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND agent_id = $2 AND module = 'agents'`, tn.ws, e.conductor(tn)); n < 1 {
		t.Fatal("the router call wasn't metered")
	}
}

func TestRouterTimeoutFallsBack(t *testing.T) {
	e := newEnv(t)
	e.s.RouterTimeout = 100 * time.Millisecond
	e.llm.UseProvider(&recorder{pick: "editor", hang: 2 * time.Second})
	tn := e.tenant("timeout")
	e.agent(tn, "Editor", "Video editor", "")
	start := time.Now()
	// No word overlaps any agent, built-ins included (a module's own agent is routable).
	r := e.teamReply(tn, "qzxv wjkp")
	if r.agent != e.conductor(tn) || r.reason != agents.ReasonFallback {
		t.Fatalf("routed %+v", r)
	}
	if time.Since(start) > 1500*time.Millisecond {
		t.Fatalf("routing waited %s past the router timeout", time.Since(start))
	}
}

func TestEveryTeamReplyHasRoutedTo(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("routedto")
	a := e.agent(tn, "Ada", "Researcher", "Researches markets.")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_write"})
	for _, msg := range []string{"@ada hi", "@ghost hello", "research the markets", "zzz", "@ada [[error]]",
		`@ada do [[tool:agents_test_write {"text":"x"}]]`} {
		e.teamReply(tn, msg)
	}
	// Approve the pending write so a resume reply lands too.
	var ap uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT s.approval_id FROM fos_run_steps s JOIN fos_agent_runs r ON r.id = s.run_id
		WHERE r.workspace_id = $1 AND s.status = 'pending_approval'`, tn.ws).Scan(&ap); err != nil {
		t.Fatal(err)
	}
	want(t, e.do(http.MethodPost, api+"/approvals/"+ap.String()+"/approve", &tn.member, tn.ws, map[string]any{}), http.StatusOK)
	e.s.Wait()
	th := e.team(tn, tn.member)
	n := 0
	for _, m := range e.messages(tn, tn.member, th.ID) {
		if m.Role != agents.RoleAssistant {
			continue
		}
		n++
		if m.RoutedAgentID == nil || m.RouteReason == nil || *m.RouteReason == "" {
			t.Fatalf("assistant message %s has no routed_to: %+v", m.ID, m)
		}
	}
	if n != 7 {
		t.Fatalf("%d assistant replies, want 7", n)
	}
}
