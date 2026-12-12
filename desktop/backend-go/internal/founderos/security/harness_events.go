package security

// 2.2's security events (S §3 H11, §9, migration 350; item S-H-14).
//
// Each harness launch and each refusal writes one workspace event with the
// preset, the binary's realpath and sha256, the terminal workspace, who
// asked (owner or dispatch) and the approval id. Never the prompt, the env
// or the argv: HarnessEvent builds the detail from named, shape-checked
// fields only, so there is no map a caller could put them in. The caller
// writes the event with platform.RecordSecurityEvent inside the request's
// workspace scope (this package can't import platform).

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// The actions migration 350 adds. They are dotted, unlike 2.1's.
const (
	ActHarnessLaunch       Action = "harness.launch"
	ActHarnessRefused      Action = "harness.refused"
	ActHarnessPinConfirmed Action = "harness.pin_confirmed"
	ActImportRun           Action = "import.run"
	ActImportRefused       Action = "import.refused"
	ActShareReachRefused   Action = "share.reach_refused"
)

// Actions22 is every action migration 350 adds, in its order. Actions holds
// 2.1's (W01's event test drives each of those through a real path);
// TestHarnessLaunchWritesSecurityEvent checks the database's CHECK list is
// exactly Actions plus Actions22.
var Actions22 = []Action{
	ActHarnessLaunch, ActHarnessRefused, ActHarnessPinConfirmed,
	ActImportRun, ActImportRefused, ActShareReachRefused,
}

// HarnessRefusals are the reasons a harness.refused event may carry: T's
// launch refusal codes (planLaunch) and the server's own.
var HarnessRefusals = map[string]bool{
	"guest": true, "off": true, "policy": true, "preset": true, "bypass_flag": true,
	"prompt": true, "cwd": true, "binary": true, "operator": true, "demo": true,
	"needs_confirm": true, "needs_approval": true,
}

// HarnessDetailKeys is every key a harness event's detail can hold.
var HarnessDetailKeys = []string{"preset_id", "binary_realpath", "binary_sha256", "term_workspace_id", "initiator", "approval_id", "reason"}

// HarnessLaunch is one launch or refusal, as T's launcher reports it.
type HarnessLaunch struct {
	Refused         bool
	Reason          string // a HarnessRefusals key; required when Refused
	PresetID        string // a preset row id (uuid) or a seed id ("claude")
	BinaryRealpath  string // absolute; empty when refused before resolving
	BinarySHA256    string // 64 hex; empty when not hashed (Q-S-1: recorded, not enforced)
	TermWorkspaceID string // uuid, or empty
	Initiator       string // owner or dispatch
	ApprovalID      string // uuid, or empty
}

var (
	reHarnessID  = regexp.MustCompile(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[a-z0-9][a-z0-9_.-]{0,63})$`)
	reUUIDOnly   = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	reSHA256     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	rePathSafe   = regexp.MustCompile(`^/[^\x00-\x1f\x7f$` + "`" + `;|&<>'"\\]*$`)
	errHarnessEv = errors.New("harness event")
)

// HarnessEvent builds the security event for one launch or refusal. It
// refuses any field that isn't the shape it names, so a prompt, an env value
// or an argv can't ride in a field.
func HarnessEvent(l HarnessLaunch) (Event, error) {
	bad := func(f string) (Event, error) {
		return Event{}, fmt.Errorf("%w: %s isn't the shape it names", errHarnessEv, f)
	}
	if !reHarnessID.MatchString(l.PresetID) {
		return bad("preset_id")
	}
	if l.Initiator != "owner" && l.Initiator != "dispatch" {
		return bad("initiator")
	}
	// A realpath: absolute, clean, at most 1024 bytes, no control or shell
	// characters and no " -" (an argv would need one).
	if l.BinaryRealpath != "" && (len(l.BinaryRealpath) > 1024 || !rePathSafe.MatchString(l.BinaryRealpath) ||
		strings.Contains(l.BinaryRealpath, " -") || filepath.Clean(l.BinaryRealpath) != l.BinaryRealpath) {
		return bad("binary_realpath")
	}
	if l.BinarySHA256 != "" && !reSHA256.MatchString(l.BinarySHA256) {
		return bad("binary_sha256")
	}
	if l.TermWorkspaceID != "" && !reUUIDOnly.MatchString(l.TermWorkspaceID) {
		return bad("term_workspace_id")
	}
	if l.ApprovalID != "" && !reUUIDOnly.MatchString(l.ApprovalID) {
		return bad("approval_id")
	}
	e := Event{Action: ActHarnessLaunch, Outcome: OutcomeOK, TargetKind: "harness_preset", TargetID: l.PresetID}
	d := map[string]any{"preset_id": l.PresetID, "initiator": l.Initiator}
	if l.Refused {
		if !HarnessRefusals[l.Reason] {
			return bad("reason")
		}
		e.Action, e.Outcome = ActHarnessRefused, OutcomeDenied
		d["reason"] = l.Reason
	} else if l.Reason != "" {
		return bad("reason")
	} else if l.BinaryRealpath == "" {
		return bad("binary_realpath") // a launch always names what ran
	}
	for k, v := range map[string]string{"binary_realpath": l.BinaryRealpath, "binary_sha256": l.BinarySHA256, "term_workspace_id": l.TermWorkspaceID, "approval_id": l.ApprovalID} {
		if v != "" {
			d[k] = v
		}
	}
	e.Detail = d
	return e, nil
}
