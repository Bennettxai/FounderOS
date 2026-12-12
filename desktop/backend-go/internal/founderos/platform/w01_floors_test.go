package platform

// W01-SEC-09d: approval role floors. Spend and send need a manager, destroy
// an admin; a kind or a request may raise the role, never lower it, and a
// row stored with a lower role (written before the floors) still needs them.

import (
	"context"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestApprovalRoleFloors(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("floors")
	var c counter

	// The floors themselves.
	for class, want := range map[ActionClass]Role{ClassWrite: RoleMember, ClassSpend: RoleManager, ClassSend: RoleManager, ClassDestroy: RoleAdmin} {
		if got := ClassFloor(class); got != want {
			t.Errorf("ClassFloor(%s) = %s, want %s", class, got, want)
		}
	}

	// A kind that asks for less than its floor gets the floor on every
	// queued approval; one that asks for more keeps it.
	mustKind(t, e, ApprovalKind{Name: "floors.spend", Class: ClassSpend, DecideRole: RoleMember, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "floors.send", Class: ClassSend, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "floors.destroy", Class: ClassDestroy, DecideRole: RoleManager, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "floors.write", Class: ClassWrite, Execute: c.exec})
	mustKind(t, e, ApprovalKind{Name: "floors.destroy_owner", Class: ClassDestroy, DecideRole: RoleOwner, Execute: c.exec})
	ask := func(kind string, r Role) Approval {
		t.Helper()
		ap, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: kind, Summary: "Floor " + kind, Statement: "The test row goes.", DecideRole: r})
		if err != nil {
			t.Fatal(err)
		}
		return ap
	}
	decide := func(ap Approval, who *tenant, as string) int {
		user := who.member
		switch as {
		case "manager":
			user = who.manager
		case "admin":
			user = who.admin
		case "owner":
			user = who.owner
		}
		return e.do(http.MethodPost, "/api/v1/fos/approvals/"+ap.ID.String()+"/approve", &user, tn.ws, nil, map[string]string{"Idempotency-Key": ap.ID.String() + as}).code
	}

	// Stored roles and who may decide.
	cases := []struct {
		kind    string
		req     Role
		stored  Role
		refused []string
		allowed string
	}{
		{"floors.write", RoleNone, RoleMember, nil, "member"},
		{"floors.spend", RoleNone, RoleManager, []string{"member"}, "manager"},
		{"floors.send", RoleNone, RoleManager, []string{"member"}, "manager"},
		{"floors.destroy", RoleNone, RoleAdmin, []string{"member", "manager"}, "admin"},
		{"floors.destroy_owner", RoleNone, RoleOwner, []string{"member", "manager", "admin"}, "owner"},
		// A request may raise a kind's role, never lower it.
		{"floors.write", RoleAdmin, RoleAdmin, []string{"member", "manager"}, "admin"},
		{"floors.destroy", RoleMember, RoleAdmin, []string{"member", "manager"}, "admin"},
	}
	for _, tc := range cases {
		ap := ask(tc.kind, tc.req)
		if ParseRole(ap.MinRole) != tc.stored {
			t.Errorf("%s (asked %s): stored %s, want %s", tc.kind, tc.req, ap.MinRole, tc.stored)
		}
		for _, who := range tc.refused {
			if code := decide(ap, &tn, who); code != http.StatusForbidden {
				t.Errorf("%s: a %s deciding got %d, want 403", tc.kind, who, code)
			}
		}
		if code := decide(ap, &tn, tc.allowed); code != http.StatusOK {
			t.Errorf("%s: a %s deciding got %d, want 200", tc.kind, tc.allowed, code)
		}
	}

	// A row stored with a lower role (an old row, or one written straight to
	// the table) is still held to its class floor at decide time.
	ap := ask("floors.destroy", RoleNone)
	if err := WithWorkspaceTx(WithScope(context.Background(), Scope{WorkspaceID: tn.ws, Actor: ActorSystem, ActorID: "test"}), e.d.DB,
		func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE fos_approvals SET min_role = 'member' WHERE id = $1`, ap.ID)
			return err
		}); err != nil {
		t.Fatal(err)
	}
	if code := decide(ap, &tn, "manager"); code != http.StatusForbidden {
		t.Fatalf("an old destroy row stored at member: a manager deciding got %d, want 403", code)
	}
	if code := decide(ap, &tn, "admin"); code != http.StatusOK {
		t.Fatalf("an old destroy row: an admin deciding got %d, want 200", code)
	}
}

// A person's own confirmed action (Direct) keeps its route's role and the
// kind's: the floors are for approvals someone else decides.
func TestApprovalRoleFloorsLeaveDirectActions(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("floors-direct")
	var c counter
	mustKind(t, e, ApprovalKind{Name: "floors.direct_send", Class: ClassSend, DecideRole: RoleMember, Execute: c.exec})
	ctx := WithScope(context.Background(), userScope(tn.ws, tn.member, RoleMember))
	ap, err := e.d.Approvals.Direct(ctx, ApprovalRequest{Kind: "floors.direct_send", Summary: "My own post"})
	if err != nil || ap.Status != ApprovalApproved || c.n.Load() != 1 {
		t.Fatalf("a member's own send: %+v %v ran=%d", ap, err, c.n.Load())
	}
	// The same kind queued by an agent needs a manager.
	q, err := e.d.Approvals.Request(agentCtx(tn.ws), ApprovalRequest{Kind: "floors.direct_send", Summary: "The agent's post"})
	if err != nil || ParseRole(q.MinRole) != RoleManager {
		t.Fatalf("queued: %+v %v", q, err)
	}
}
