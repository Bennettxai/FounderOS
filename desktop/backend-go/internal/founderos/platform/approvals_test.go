package platform

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

type counter struct{ n atomic.Int32 }

func (c *counter) exec(context.Context, Approval) (any, error) {
	c.n.Add(1)
	time.Sleep(20 * time.Millisecond) // widen the race window
	return map[string]any{"ran": true}, nil
}

func mustKind(t *testing.T, e *env, k ApprovalKind) {
	t.Helper()
	if err := e.d.Approvals.RegisterKind(k); err != nil {
		t.Fatal(err)
	}
}

func agentCtx(ws uuid.UUID) context.Context {
	return WithScope(context.Background(), Scope{WorkspaceID: ws, Actor: ActorAgent, ActorID: "agent-1"})
}

func TestDoubleApproveExecutesOnce(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("dbl")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "test.post", Class: ClassSend, Execute: c.exec})

	ap, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.post", Summary: "Post the reel", Payload: map[string]string{"caption": "hi"}})
	if err != nil {
		t.Fatal(err)
	}
	if ap.Status != ApprovalPending || ap.ExpiresAt.Sub(ap.CreatedAt) != DefaultApprovalExpiry {
		t.Fatalf("new approval: status %s, expiry %s", ap.Status, ap.ExpiresAt.Sub(ap.CreatedAt))
	}

	// Concurrent approvals from two people over HTTP: one wins, one gets 409.
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			who := tn.owner
			if i == 1 {
				who = tn.admin
			}
			codes[i] = e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", &who, tn.ws, nil, nil).code
		}(i)
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, c := range codes {
		switch c {
		case 200:
			ok++
		case 409:
			conflict++
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatalf("codes %v, want one 200 and one 409", codes)
	}
	// A third, sequential approve is refused too.
	r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", &tn.owner, tn.ws, nil, nil)
	if r.code != 409 || r.errCode(t) != "approval_decided" {
		t.Fatalf("third approve: %d %s", r.code, r.body)
	}
	if got := c.n.Load(); got != 1 {
		t.Fatalf("executor ran %d times, want 1", got)
	}
	final, err := e.d.Approvals.Get(WithScope(context.Background(), userScope(tn.ws, tn.owner, RoleOwner)), ap.ID)
	if err != nil {
		t.Fatal(err)
	}
	if final.ExecutedAt == nil || string(final.Result) != `{"ran": true}` {
		t.Fatalf("executed_at %v result %s", final.ExecutedAt, final.Result)
	}
	// executed_at is write-once in the database too.
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_approvals SET executed_at = now() WHERE id = $1`, ap.ID); err == nil {
		t.Fatal("executed_at was rewritten")
	}
}

// TestRunOnceGuard calls the executor path concurrently for one approved row.
func TestRunOnceGuard(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("guard")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "test.run", Class: ClassWrite, Execute: c.exec})
	ctx := WithScope(context.Background(), userScope(tn.ws, tn.owner, RoleOwner))
	ap, err := e.d.Approvals.Request(ctx, ApprovalRequest{Kind: "test.run", Summary: "run"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_approvals SET status = 'approved', decided_at = now() WHERE id = $1`, ap.ID); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = e.d.Approvals.execute(ctx, ap.ID) }()
	}
	wg.Wait()
	if got := c.n.Load(); got != 1 {
		t.Fatalf("executor ran %d times, want 1", got)
	}
}

func TestExpiredApprovalRefused(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("exp")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "test.default", Class: ClassWrite, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "test.short", Class: ClassWrite, Expiry: 30 * time.Minute, Execute: c.exec})

	long, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.default", Summary: "long"})
	if err != nil {
		t.Fatal(err)
	}
	short, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.short", Summary: "short"})
	if err != nil {
		t.Fatal(err)
	}
	if d := short.ExpiresAt.Sub(short.CreatedAt); d != 30*time.Minute {
		t.Fatalf("short kind expiry %s", d)
	}

	e.clock.add(31 * time.Minute) // past the short kind, inside the 72 h default
	r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+short.ID.String()+"/approve", &tn.owner, tn.ws, nil, nil)
	if r.code != 409 || r.errCode(t) != "approval_expired" {
		t.Fatalf("approve expired: %d %s", r.code, r.body)
	}
	got, _ := e.d.Approvals.Get(WithScope(context.Background(), userScope(tn.ws, tn.owner, RoleOwner)), short.ID)
	if got.Status != ApprovalExpired {
		t.Fatalf("status %s, want expired", got.Status)
	}

	e.clock.add(72 * time.Hour)
	n, err := e.d.Approvals.Sweep(JobScope(context.Background(), tn.ws, "test"))
	if err != nil || n != 1 {
		t.Fatalf("sweep expired %d (%v), want 1", n, err)
	}
	r = e.do(http.MethodPost, "/api/v1/fos/approvals/"+long.ID.String()+"/approve", &tn.owner, tn.ws, nil, nil)
	if r.code != 409 {
		t.Fatalf("approve swept: %d", r.code)
	}
	if c.n.Load() != 0 {
		t.Fatal("an expired approval ran")
	}
}

func TestRejectNeedsReasonOnlyWhenKindRequires(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("rej")
	mustKind(t, e, ApprovalKind{Name: "test.deliverable", Class: ClassWrite, ReasonRequired: true})
	mustKind(t, e, ApprovalKind{Name: "test.proposal", Class: ClassWrite, Expiry: 30 * time.Minute})

	review, _ := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.deliverable", Summary: "review"})
	proposal, _ := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.proposal", Summary: "proposal"})

	r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+review.ID.String()+"/reject", &tn.member, tn.ws, map[string]string{"reason": "  "}, nil)
	if r.code != 400 || r.errCode(t) != "reason_required" {
		t.Fatalf("reject without reason: %d %s", r.code, r.body)
	}
	r = e.do(http.MethodPost, "/api/v1/fos/approvals/"+review.ID.String()+"/reject", &tn.member, tn.ws, map[string]string{"reason": "Cut is too long"}, nil)
	var got Approval
	r.json(t, &got)
	if r.code != 200 || got.Status != ApprovalRejected || got.Reason == nil || *got.Reason != "Cut is too long" || !got.ReasonRequired {
		t.Fatalf("reject with reason: %d %s", r.code, r.body)
	}
	// A chat proposal declines in one tap: no body at all.
	r = e.do(http.MethodPost, "/api/v1/fos/approvals/"+proposal.ID.String()+"/reject", &tn.member, tn.ws, nil, nil)
	if r.code != 200 {
		t.Fatalf("one-tap decline: %d %s", r.code, r.body)
	}
}

func TestApprovalRolesAndCancel(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("roles")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "test.computer", Class: ClassSpend, DecideRole: RoleAdmin, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "test.delete", Class: ClassDestroy, Execute: c.exec})

	if _, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.delete", Summary: "delete"}); err == nil {
		t.Fatal("destroy without a loss statement was accepted")
	}
	ap, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.computer", Summary: "Make a computer", EstimateCents: ptr(1250.0)})
	if err != nil {
		t.Fatal(err)
	}
	r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", &tn.manager, tn.ws, nil, nil)
	if r.code != 403 || r.errCode(t) != "role_required" {
		t.Fatalf("manager approving admin kind: %d %s", r.code, r.body)
	}
	// The member can't see it in the list; the admin can, with can_decide.
	var list List[Approval]
	e.do(http.MethodGet, "/api/v1/fos/approvals", &tn.member, tn.ws, nil, nil).json(t, &list)
	if len(list.Items) != 0 {
		t.Fatalf("member sees %d approvals they can't decide", len(list.Items))
	}
	e.do(http.MethodGet, "/api/v1/fos/approvals", &tn.admin, tn.ws, nil, nil).json(t, &list)
	if len(list.Items) != 1 || !list.Items[0].CanDecide || list.Items[0].EstimateCents == nil || *list.Items[0].EstimateCents != 1250 {
		t.Fatalf("admin list: %+v", list.Items)
	}
	pending, total, err := e.d.Approvals.PendingFor(WithScope(context.Background(), userScope(tn.ws, tn.admin, RoleAdmin)), RoleAdmin, 10)
	if err != nil || total != 1 || len(pending) != 1 {
		t.Fatalf("PendingFor: %d items, total %d, %v", len(pending), total, err)
	}

	// The requester (a user) can cancel their own request without the role.
	mctx := WithScope(context.Background(), userScope(tn.ws, tn.member, RoleMember))
	own, err := e.d.Approvals.Request(mctx, ApprovalRequest{Kind: "test.computer", Summary: "mine"})
	if err != nil {
		t.Fatal(err)
	}
	r = e.do(http.MethodPost, "/api/v1/fos/approvals/"+own.ID.String()+"/cancel", &tn.member, tn.ws, nil, nil)
	if r.code != 200 {
		t.Fatalf("requester cancel: %d %s", r.code, r.body)
	}
	r = e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/cancel", &tn.member, tn.ws, nil, nil)
	if r.code != 403 {
		t.Fatalf("member cancelling someone else's: %d", r.code)
	}
	if c.n.Load() != 0 {
		t.Fatal("nothing should have run")
	}
}

// TestDirectApproval: a user-started action writes an approved row by that
// user and runs once (§6.10 "Who needs approval").
func TestDirectApproval(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("direct")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "test.publish", Class: ClassSend, Execute: c.exec})
	ctx := WithScope(context.Background(), userScope(tn.ws, tn.member, RoleMember))
	ap, err := e.d.Approvals.Direct(ctx, ApprovalRequest{Kind: "test.publish", Summary: "Post without review"})
	if err != nil {
		t.Fatal(err)
	}
	if ap.Status != ApprovalApproved || ap.DecidedBy == nil || *ap.DecidedBy != tn.member.ID || ap.ExecutedAt == nil || c.n.Load() != 1 {
		t.Fatalf("direct: %+v ran=%d", ap, c.n.Load())
	}
	if _, err := e.d.Approvals.Direct(agentCtx(tn.ws), ApprovalRequest{Kind: "test.publish"}); err == nil {
		t.Fatal("an agent used Direct")
	}
}

func TestExecutorFailureRecorded(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("fail")
	mustKind(t, e, ApprovalKind{Name: "test.boom", Class: ClassWrite, Execute: func(context.Context, Approval) (any, error) {
		return nil, errors.New("provider said no")
	}})
	ap, _ := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "test.boom", Summary: "boom"})
	r := e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", &tn.owner, tn.ws, nil, nil)
	var got Approval
	r.json(t, &got)
	if r.code != 200 || got.ExecError == nil || *got.ExecError != "provider said no" || got.ExecutedAt != nil {
		t.Fatalf("failure: %d %s", r.code, r.body)
	}
}

func TestApprovalsCrossWorkspace404(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("xa"), e.tenant("xb")
	mustKind(t, e, ApprovalKind{Name: "test.x", Class: ClassWrite})
	bap, _ := e.d.Approvals.Request(agentCtx(b.ws), ApprovalRequest{Kind: "test.x", Summary: "b"})
	for _, path := range []string{"/approve", "/reject", "/cancel", ""} {
		method := http.MethodPost
		if path == "" {
			method = http.MethodGet
		}
		r := e.do(method, "/api/v1/fos/approvals/"+bap.ID.String()+path, &a.owner, a.ws, map[string]string{"reason": "x"}, nil)
		if r.code != 404 {
			t.Fatalf("%s %s from A: %d", method, path, r.code)
		}
	}
}

func ptr[T any](v T) *T { return &v }
