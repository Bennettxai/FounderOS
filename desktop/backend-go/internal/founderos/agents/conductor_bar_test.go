package agents_test

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// A-01 (2.2 A §3.1): one private conductor thread per user per space, an
// M05 direct thread with the Conductor keyed "space:<space_id>".

func TestConductorThreadPerUserPerSpace(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("condbar")
	other := e.tenant("condbar2")
	spaceA, spaceB := uuid.New(), uuid.New()
	open := func(ws uuid.UUID, u fostest.User, space uuid.UUID) (agents.Thread, bool) {
		t.Helper()
		th, created, err := e.s.ConductorThread(scope(ws, u, platform.RoleMember), space)
		if err != nil {
			t.Fatalf("conductor thread for %s: %v", u.Email, err)
		}
		return th, created
	}

	a1, created := open(tn.ws, tn.member, spaceA)
	conductor := e.conductor(tn) // the built-ins exist once the first open has run
	if !created {
		t.Fatal("the first open didn't create the thread")
	}
	if a1.Kind != agents.KindDirect || a1.Agent == nil || a1.Agent.ID != conductor || a1.OwnerUserID == nil || *a1.OwnerUserID != tn.member.ID {
		t.Fatalf("not a direct thread with the Conductor owned by the member: %+v", a1)
	}
	if a1.ContextKey == nil || *a1.ContextKey != "space:"+spaceA.String() || *a1.ContextKey != agents.ConductorContextKey(spaceA) {
		t.Fatalf("context_key %v", a1.ContextKey)
	}

	// The same user and space: the same thread, not a new one.
	again, created := open(tn.ws, tn.member, spaceA)
	if created || again.ID != a1.ID {
		t.Fatalf("second open: created %v, %s vs %s", created, again.ID, a1.ID)
	}
	// What the bar calls (POST /threads with the key) lands on the same row.
	if th := e.direct(tn, tn.member, conductor, agents.ConductorContextKey(spaceA)); th.ID != a1.ID {
		t.Fatalf("POST /threads opened %s, not the conductor thread %s", th.ID, a1.ID)
	}

	// Another space, another user, another workspace: each its own thread.
	b1, _ := open(tn.ws, tn.member, spaceB)
	mgrA, _ := open(tn.ws, tn.manager, spaceA)
	ownerA, _ := open(tn.ws, tn.owner, spaceA)
	otherA, _ := open(other.ws, other.member, spaceA)
	seen := map[uuid.UUID]string{a1.ID: "member A"}
	for name, th := range map[string]agents.Thread{"member B": b1, "manager A": mgrA, "owner A": ownerA, "other workspace A": otherA} {
		if prev, dup := seen[th.ID]; dup {
			t.Fatalf("%s shares a thread with %s", name, prev)
		}
		seen[th.ID] = name
	}
	// The team thread is untouched: it isn't any of these.
	if team := e.team(tn, tn.member); seen[team.ID] != "" {
		t.Fatalf("the team thread is a conductor thread (%s)", seen[team.ID])
	}

	// No space, no thread.
	if _, _, err := e.s.ConductorThread(scope(tn.ws, tn.member, platform.RoleMember), uuid.Nil); err == nil {
		t.Fatal("a nil space opened a thread")
	} else {
		var pe *platform.Error
		if !errors.As(err, &pe) || pe.Code != "invalid_space" {
			t.Fatalf("nil space: %v", err)
		}
	}
}

func TestConductorThreadPrivate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("condpriv")
	space := uuid.New()
	mine, _, err := e.s.ConductorThread(scope(tn.ws, tn.member, platform.RoleMember), space)
	if err != nil {
		t.Fatal(err)
	}
	// Ask: the Conductor answers in the thread (the stub model streams it).
	out := e.post(tn, tn.member, mine.ID, "conductor-secret-plan for the launch")
	if out.RunID == nil {
		t.Fatal("no run started")
	}
	if st := e.waitRun(*out.RunID); st != agents.RunDone {
		t.Fatalf("run %s", st)
	}
	msgs := e.messages(tn, tn.member, mine.ID)
	if len(msgs) < 2 || !strings.Contains(msgs[len(msgs)-1].Content, "stub reply") {
		t.Fatalf("no reply in the owner's conductor thread: %+v", msgs)
	}

	id := mine.ID.String()
	for _, u := range []fostest.User{tn.owner, tn.admin, tn.manager} {
		// Every route on the thread answers 404 for anyone else, the
		// workspace owner included.
		want(t, e.do(http.MethodGet, api+"/threads/"+id+"/messages", &u, tn.ws, nil), http.StatusNotFound)
		want(t, e.do(http.MethodGet, api+"/threads/"+id+"/stream", &u, tn.ws, nil), http.StatusNotFound)
		want(t, e.do(http.MethodPost, api+"/threads/"+id+"/messages", &u, tn.ws, map[string]any{"content": "let me in"}), http.StatusNotFound)
		want(t, e.do(http.MethodPatch, api+"/threads/"+id, &u, tn.ws, map[string]any{"title": "mine now"}), http.StatusNotFound)
		want(t, e.do(http.MethodDelete, api+"/threads/"+id, &u, tn.ws, nil), http.StatusNotFound)
		// It isn't listed, by kind or by its key.
		for _, q := range []string{"", "?kind=direct", "?context_key=" + agents.ConductorContextKey(space)} {
			r := e.do(http.MethodGet, api+"/threads"+q, &u, tn.ws, nil)
			want(t, r, http.StatusOK)
			if strings.Contains(string(r.body), id) || strings.Contains(string(r.body), "conductor-secret-plan") {
				t.Fatalf("%s sees another member's conductor thread in GET /threads%s", u.Email, q)
			}
		}
		// Their own conductor thread for the same space is theirs, and empty.
		theirs, _, err := e.s.ConductorThread(scope(tn.ws, u, platform.RoleMember), space)
		if err != nil {
			t.Fatal(err)
		}
		if theirs.ID == mine.ID {
			t.Fatalf("%s got the member's conductor thread", u.Email)
		}
		if got := e.messages(tn, u, theirs.ID); len(got) != 0 {
			t.Fatalf("%s's conductor thread has %d messages", u.Email, len(got))
		}
	}
	// The workspace stream and activity carry none of it.
	var leaked int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND summary LIKE '%conductor-secret-plan%'`, tn.ws).Scan(&leaked); err != nil {
		t.Fatal(err)
	}
	if leaked != 0 {
		t.Fatalf("%d activity rows carry the private message", leaked)
	}
}
