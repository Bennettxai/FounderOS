package studio

import (
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// PolicyRow is one §5.2 permission row: the minimum role, and what a member
// may do below it (enforced in the service by member filtering).
type PolicyRow struct {
	Action string
	Min    platform.Role
	Member string // the member limit, as §5.2 states it
}

// Policy is the §5.2 permission matrix. Routes and tools take their minimum
// role from it (TestPolicyMatrix checks every row against every role, and
// every route against its row).
var Policy = []PolicyRow{
	{"chat", platform.RoleManager, "no chat (SC6): members get My work"},
	{"watch.view", platform.RoleMember, "only edits they own or that are passed to them, and shoots passed to them"},
	{"team.view", platform.RoleManager, "My work only"},
	{"edit.begin", platform.RoleMember, "own or passed-on only; runs only on cloud workers"},
	{"note.write", platform.RoleMember, "own open notes on own or passed-on edits"},
	{"revision.request", platform.RoleMember, "own or passed-on only; cloud workers only"},
	{"edit.rerender", platform.RoleMember, "own or passed-on only; cloud workers only"},
	{"handoff.send", platform.RoleMember, "own handoff only (send for approval, keep, release)"},
	{"edit.review", platform.RoleManager, "denied (approve, unapprove, send back, take over, pass footage, resolve and reopen notes)"},
	{"revision.style_change", platform.RoleAdmin, "denied"},
	{"edit.rename", platform.RoleMember, "own, until the first approval (manager+ any)"},
	{"posts.write", platform.RoleManager, "read only (mark posted, views, post runs, calendar, ideas, angles, tracker)"},
	{"publish.member", platform.RoleMember, "own approved edits with handoff=team; limits apply"},
	{"footage", platform.RoleManager, "denied (all Footage tabs, uploads, dump, assign footage)"},
	{"queue.view", platform.RoleMember, "own jobs only"},
	{"queue.manage", platform.RoleManager, "denied (pause, reorder, cancel, move, answer questions, worker pause and resume)"},
	{"workers.admin", platform.RoleAdmin, "denied (register, cloud workers, resize, preset, disable, delete, sources)"},
	{"library.view", platform.RoleMember, "read only"},
	{"library.train", platform.RoleManager, "denied (train or revise a style, upload assets)"},
	{"rules.scoped", platform.RoleManager, "denied"},
	{"library.admin", platform.RoleAdmin, "denied (style review, universal rules, promote, retire, bans)"},
	{"settings.admin", platform.RoleAdmin, "denied (Studio settings, the turn log)"},
	{"settings.view", platform.RoleMember, "read"},
}

var policyIndex = func() map[string]PolicyRow {
	m := map[string]PolicyRow{}
	for _, r := range Policy {
		if _, dup := m[r.Action]; dup {
			panic("studio: policy action " + r.Action + " twice")
		}
		m[r.Action] = r
	}
	return m
}()

// MinRole is an action's minimum role (it panics on an unknown action, so a
// typo fails at boot).
func MinRole(action string) platform.Role {
	r, ok := policyIndex[action]
	if !ok {
		panic("studio: unknown policy action " + action)
	}
	return r.Min
}

// Can reports whether role may do action at all (member limits still apply).
func Can(role platform.Role, action string) bool { return role.AtLeast(MinRole(action)) }

// need refuses an actor below action's minimum role.
func need(a actor, action string) error {
	if a.atLeast(MinRole(action)) {
		return nil
	}
	return platform.Forbidden("role_required", "Your role can't do this. Ask an admin.")
}

// mayTouchEdit is the member filter for an edit: a member sees only edits
// they own or that were passed to them (§5.2).
func mayTouchEdit(a actor, e Edit) bool {
	if !a.member() {
		return true
	}
	return e.OwnerUserID == a.UserID || (e.HandoffUserID != nil && *e.HandoffUserID == a.UserID)
}

// mayTouchShoot is the member filter for a shoot (passed to them).
func mayTouchShoot(a actor, sh Shoot) bool {
	if !a.member() {
		return true
	}
	return sh.AssigneeUserID != nil && *sh.AssigneeUserID == a.UserID
}
