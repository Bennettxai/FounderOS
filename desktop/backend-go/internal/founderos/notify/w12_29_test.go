package notify_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// TestDemoWebPushRefused (W12-29): on the real resolver (founderos.Build)
// and a real demo workspace (fos_demo_create), with VAPID keys set and the
// owner subscribed, nothing a demo scope does reaches the push service: a
// person's notice, an agent's approval request (the notifier's hook) and a
// job's notice all write their in-app rows and send 0 pushes. The same three
// in the real workspace do push, so the counter can see a send.
//
// The push endpoint is a loopback server that decrypts what it gets, so it
// counts every send. The SEC-10 dial audit (-tags egressaudit) records only
// non-loopback dials, so it can't see this endpoint; the counter is the
// detector here, and the egress suite covers the live server.
func TestDemoWebPushRefused(t *testing.T) {
	e := newEnv(t, true)
	if !e.n.PushConfigured() {
		t.Fatal("push not configured with keys set")
	}
	demo := fostest.NewDemoWorkspace(t, e.pool, e.owner, e.ws)
	e.push.subscribe(t, e.pool, e.owner.ID)
	bg := context.Background()
	person := func(ws uuid.UUID) context.Context {
		return platform.WithScope(bg, platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
	}
	agent := func(ws uuid.UUID) context.Context {
		return platform.WithScope(bg, platform.Scope{WorkspaceID: ws, Actor: platform.ActorAgent, ActorID: uuid.NewString()})
	}

	// The guard: the webpush slug resolves to its fake in every demo scope.
	for name, ctx := range map[string]context.Context{"person": person(demo), "agent": agent(demo), "job": platform.JobScope(bg, demo, "notify.approval")} {
		if got := e.d.Clients.Resolve(ctx, notify.Slug); got != notify.Slug+".fake" {
			t.Fatalf("demo %s scope resolves webpush to %v", name, got)
		}
	}
	if got := e.d.Clients.Resolve(person(e.ws), notify.Slug); got != notify.Slug {
		t.Fatalf("the real workspace resolves webpush to %v", got)
	}

	kind := e.kind(platform.RoleMember)
	run := func(ws uuid.UUID, tag string) (rows int) {
		t.Helper()
		if _, err := e.n.Notify(person(ws), ws, []string{e.owner.ID}, notify.TypeChatReply, "Ada replied", "Done.", "/chat/"+tag); err != nil {
			t.Fatal(err)
		}
		ap, err := e.d.Approvals.Request(agent(ws), platform.ApprovalRequest{Kind: kind, Summary: "Send the invoice " + tag})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.n.Notify(platform.JobScope(bg, ws, "notify.studio"), ws, []string{e.owner.ID}, notify.TypeReviewReady, "Ready for review", "Austin reel.", "/studio/"+tag); err != nil {
			t.Fatal(err)
		}
		e.n.Wait()
		if n := len(e.noticesFor(ap.ID)); n == 0 {
			t.Fatalf("%s: the approval request told no one", tag)
		}
		return e.count(`SELECT count(*) FROM notifications WHERE workspace_id = $1 AND user_id = $2`, ws, e.owner.ID)
	}

	if rows := run(demo, "demo"); rows < 3 {
		t.Fatalf("the demo workspace wrote %d in-app rows, want 3", rows)
	}
	time.Sleep(300 * time.Millisecond)
	if got := e.waitPushes(0); len(got) != 0 {
		t.Fatalf("the demo workspace sent %d pushes", len(got))
	}

	// The control: the same three in the real workspace push.
	if rows := run(e.ws, "real"); rows < 3 {
		t.Fatalf("the real workspace wrote %d rows", rows)
	}
	if got := e.waitPushes(3); len(got) < 3 {
		t.Fatalf("the real workspace sent %d pushes, want 3", len(got))
	}
}
