package notify_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ---- W14-26: approvals notify deciders and clear on settle ----

func f(v float64) *float64 { return &v }

func (e *env) request(ctx context.Context, kind string, est *float64) platform.Approval {
	e.t.Helper()
	ap, err := e.d.Approvals.Request(ctx, platform.ApprovalRequest{Kind: kind, Summary: "Send the March invoice to Acme", EstimateCents: est})
	if err != nil {
		e.t.Fatal(err)
	}
	return ap
}

func (e *env) noticeRows(ap uuid.UUID) (title, body, href, typ string, n int) {
	e.t.Helper()
	n = e.count(`SELECT count(*) FROM notifications n JOIN fos_approval_notices a ON a.notification_id = n.id WHERE a.approval_id = $1`, ap)
	_ = e.pool.QueryRow(context.Background(), `SELECT n.title, coalesce(n.body, ''), n.metadata->>'href', n.type FROM notifications n
		JOIN fos_approval_notices a ON a.notification_id = n.id WHERE a.approval_id = $1 LIMIT 1`, ap).Scan(&title, &body, &href, &typ)
	return
}

// TestApprovalNotifiesDeciders: a request notifies everyone who can decide
// it, with the summary and the cost line, linked to the approval. An agent
// asked, so the owner is told too.
func TestApprovalNotifiesDeciders(t *testing.T) {
	e := newEnv(t, false)
	ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(42))
	got := e.noticesFor(ap.ID)
	for _, u := range []fostest.User{e.owner, e.admin, e.manager, e.member} {
		if _, ok := got[u.ID]; !ok {
			t.Errorf("%s not notified", u.ID)
		}
	}
	if len(got) != 4 {
		t.Fatalf("%d notices, want 4", len(got))
	}
	title, body, href, typ, n := e.noticeRows(ap.ID)
	if n != 4 || title != notify.ApprovalTitle || body != "Send the March invoice to Acme. About $0.42." || href != "/approvals/"+ap.ID.String() || typ != notify.TypeApprovalRequested {
		t.Fatalf("notice %q %q %q %q (%d rows)", title, body, href, typ, n)
	}
	// The cost line when the estimate is null (master rule 6).
	ap2 := e.request(e.agentCtx(), e.kind(platform.RoleMember), nil)
	if _, body, _, _, _ := e.noticeRows(ap2.ID); body != "Send the March invoice to Acme. Cost not given." {
		t.Fatalf("null estimate body %q", body)
	}
	// A person who asks isn't told about their own request.
	ap3 := e.request(e.userCtx(e.manager, platform.RoleManager), e.kind(platform.RoleMember), f(100))
	if got := e.noticesFor(ap3.ID); len(got) != 3 || got[e.manager.ID] != uuid.Nil {
		t.Fatalf("human requester: %v", got)
	}
}

// TestApprovalNoticeRoleFloor: only people at or above min_role are told.
func TestApprovalNoticeRoleFloor(t *testing.T) {
	e := newEnv(t, false)
	viewer := fostest.NewUser(t, e.pool, "ntf-viewer")
	fostest.AddMember(t, e.pool, e.ws, viewer, "viewer")
	ap := e.request(e.agentCtx(), e.kind(platform.RoleAdmin), f(5))
	got := e.noticesFor(ap.ID)
	if len(got) != 2 {
		t.Fatalf("notices %v, want owner and admin", got)
	}
	for _, u := range []fostest.User{e.owner, e.admin} {
		if _, ok := got[u.ID]; !ok {
			t.Errorf("%s missing", u.ID)
		}
	}
	apm := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(5))
	if got := e.noticesFor(apm.ID); len(got) != 4 {
		t.Fatalf("member floor: %d notices (a viewer is below member)", len(got))
	}
}

// TestApprovalNoticeCap25: at most 25 people, highest role first.
func TestApprovalNoticeCap25(t *testing.T) {
	e := newEnv(t, false)
	for i := 0; i < 30; i++ {
		fostest.AddMember(t, e.pool, e.ws, fostest.NewUser(t, e.pool, fmt.Sprintf("ntf-m%d", i)), "member")
	}
	ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(1))
	got := e.noticesFor(ap.ID)
	if len(got) != notify.MaxDeciders {
		t.Fatalf("%d notices, want %d", len(got), notify.MaxDeciders)
	}
	for _, u := range []fostest.User{e.owner, e.admin, e.manager} {
		if _, ok := got[u.ID]; !ok {
			t.Errorf("higher role %s was cut before members", u.ID)
		}
	}
}

func (e *env) cleared(ap uuid.UUID) (n int, reasons map[string]int, unreadNotices int) {
	e.t.Helper()
	reasons = map[string]int{}
	rows, err := e.pool.Query(context.Background(), `SELECT coalesce(cleared_reason, ''), cleared_at IS NOT NULL FROM fos_approval_notices WHERE approval_id = $1`, ap)
	if err != nil {
		e.t.Fatal(err)
	}
	for rows.Next() {
		var r string
		var c bool
		_ = rows.Scan(&r, &c)
		if c {
			n++
			reasons[r]++
		}
	}
	rows.Close()
	unreadNotices = e.count(`SELECT count(*) FROM notifications n JOIN fos_approval_notices a ON a.notification_id = n.id
		WHERE a.approval_id = $1 AND NOT coalesce(n.is_read, false)`, ap)
	return
}

// TestSettleClearsNotices: approving, rejecting, cancelling and withdrawing
// mark every notice read and record why.
func TestSettleClearsNotices(t *testing.T) {
	e := newEnv(t, false)
	ownerCtx := e.userCtx(e.owner, platform.RoleOwner)
	cases := []struct {
		how    string
		settle func(id uuid.UUID) error
	}{
		{"approved", func(id uuid.UUID) error { _, err := e.d.Approvals.Approve(ownerCtx, id, ""); return err }},
		{"rejected", func(id uuid.UUID) error { _, err := e.d.Approvals.Reject(ownerCtx, id, "not now"); return err }},
		{"cancelled", func(id uuid.UUID) error { _, err := e.d.Approvals.Cancel(ownerCtx, id, ""); return err }},
		{"withdrawn", func(id uuid.UUID) error {
			_, err := e.d.Approvals.Withdraw(platform.JobScope(context.Background(), e.ws, "agents.recover"), id, "the run was cut off")
			return err
		}},
	}
	for _, c := range cases {
		ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(3))
		if n, _, unread := e.cleared(ap.ID); n != 0 || unread != 4 {
			t.Fatalf("%s: before: %d cleared, %d unread", c.how, n, unread)
		}
		if err := c.settle(ap.ID); err != nil {
			t.Fatalf("%s: %v", c.how, err)
		}
		n, reasons, unread := e.cleared(ap.ID)
		if n != 4 || reasons[c.how] != 4 || unread != 0 {
			t.Fatalf("%s: %d cleared %v, %d still unread", c.how, n, reasons, unread)
		}
	}
	// A refused decision (already decided) clears nothing more.
	ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(3))
	if _, err := e.d.Approvals.Approve(ownerCtx, ap.ID, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := e.d.Approvals.Reject(ownerCtx, ap.ID, "late"); err == nil {
		t.Fatal("a second decision was accepted")
	}
	if _, reasons, _ := e.cleared(ap.ID); reasons["approved"] != 4 || reasons["rejected"] != 0 {
		t.Fatalf("reasons after a refused second decision: %v", reasons)
	}
}

// TestExpiryClearsNotices: the sweep's expiry clears the notices as expired.
func TestExpiryClearsNotices(t *testing.T) {
	e := newEnv(t, false)
	ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(3))
	base := time.Now()
	e.d.Now = func() time.Time { return base.Add(73 * time.Hour) }
	if n, err := e.d.Approvals.Sweep(platform.JobScope(context.Background(), e.ws, "platform.sweep")); err != nil || n < 1 {
		t.Fatalf("sweep: %d %v", n, err)
	}
	n, reasons, unread := e.cleared(ap.ID)
	if n != 4 || reasons["expired"] != 4 || unread != 0 {
		t.Fatalf("after expiry: %d cleared %v, %d unread", n, reasons, unread)
	}
}

// TestMigration275: the table, its checks, its indexes and forced RLS.
func TestMigration275(t *testing.T) {
	pool := fostest.DB(t)
	ctx := context.Background()
	var rls, force bool
	if err := pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'fos_approval_notices'`).Scan(&rls, &force); err != nil {
		t.Fatal(err)
	}
	if !rls || !force {
		t.Fatalf("rls %v force %v", rls, force)
	}
	for _, idx := range []string{"uq_fos_approval_notices_user", "idx_fos_approval_notices_ws"} {
		var n int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE tablename = 'fos_approval_notices' AND indexname = $1`, idx).Scan(&n)
		if n != 1 {
			t.Errorf("index %s missing", idx)
		}
	}
	owner := fostest.NewUser(t, pool, "m275")
	ws := fostest.NewWorkspace(t, pool, owner, "m275")
	var ap uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO fos_approvals (workspace_id, kind, action_class, requested_by_kind, expires_at) VALUES ($1, 'm275.kind', 'write', 'system', now() + interval '1 hour') RETURNING id`, ws).Scan(&ap); err != nil {
		t.Fatal(err)
	}
	ins := `INSERT INTO fos_approval_notices (workspace_id, approval_id, user_id, notification_id, cleared_reason) VALUES ($1, $2, $3, gen_random_uuid(), $4)`
	if _, err := pool.Exec(ctx, ins, ws, ap, "u1", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, ins, ws, ap, "u1", nil); err == nil {
		t.Fatal("two notices for one person and approval")
	}
	if _, err := pool.Exec(ctx, ins, ws, ap, "u2", "forgotten"); err == nil {
		t.Fatal("an unknown cleared_reason was accepted")
	}
	for _, r := range []string{"approved", "rejected", "cancelled", "withdrawn", "expired"} {
		if _, err := pool.Exec(ctx, ins, ws, ap, "u-"+r, r); err != nil {
			t.Fatalf("%s: %v", r, err)
		}
	}
	if _, err := pool.Exec(ctx, `DELETE FROM fos_approvals WHERE id = $1`, ap); err != nil {
		t.Fatal(err)
	}
	var left int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM fos_approval_notices WHERE approval_id = $1`, ap).Scan(&left)
	if left != 0 {
		t.Fatal("notices outlived their approval")
	}
}

// TestApprovalNoticesRLS: fos_app reads and writes only the scoped
// workspace's notices.
func TestApprovalNoticesRLS(t *testing.T) {
	e := newEnv(t, false)
	other := fostest.NewUser(t, e.pool, "ntf-other")
	ws2 := fostest.NewWorkspace(t, e.pool, other, "notify other")
	ap := e.request(e.agentCtx(), e.kind(platform.RoleMember), f(1))
	ctx2 := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws2, Actor: platform.ActorAgent, ActorID: "x"})
	ap2, err := e.d.Approvals.Request(ctx2, platform.ApprovalRequest{Kind: e.kind(platform.RoleMember), Summary: "theirs"})
	if err != nil {
		t.Fatal(err)
	}
	count := func(ws uuid.UUID) (n int) {
		_ = e.d.Tx(platform.JobScope(context.Background(), ws, "test"), func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM fos_approval_notices`).Scan(&n)
		})
		return
	}
	if n := count(e.ws); n != 4 {
		t.Fatalf("own workspace sees %d", n)
	}
	if n := count(ws2); n != 1 {
		t.Fatalf("other workspace sees %d", n)
	}
	// Writing another workspace's row is refused.
	err = e.d.Tx(platform.JobScope(context.Background(), e.ws, "test"), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_approval_notices (workspace_id, approval_id, user_id, notification_id) VALUES ($1, $2, 'x', gen_random_uuid())`, ws2, ap2.ID)
		return err
	})
	if err == nil {
		t.Fatal("fos_app wrote another workspace's notice")
	}
	var tag int64
	_ = e.d.Tx(platform.JobScope(context.Background(), ws2, "test"), func(ctx context.Context, tx pgx.Tx) error {
		ct, err := tx.Exec(ctx, `UPDATE fos_approval_notices SET cleared_reason = 'approved' WHERE approval_id = $1`, ap.ID)
		tag = ct.RowsAffected()
		return err
	})
	if tag != 0 {
		t.Fatal("another workspace updated these notices")
	}
}
