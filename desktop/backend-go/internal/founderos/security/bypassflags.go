package security

import "strings"

// The Go side of S's one bypass-flag list (S-H-04, S §3 H3, SPEC CR65). The
// list itself is desktop/src/main/security/bypass-flags.ts, the only file
// that spells the flags out. Go can't import it, so this file builds the
// same strings from parts (so it spells none, and TestNoPermissionBypassFlags
// doesn't match it) and TestBypassFlagListsAgree holds the two equal, entry
// by entry and in order, and checks both against x30's regex.
//
// The server uses it wherever a preset arrives whatever the client checked:
// the import commit (terminals.RejectArg) and preset saves.

// BypassList mirrors BYPASS_LIST: one entry per alternative of x30's regex.
var BypassList = []string{
	"--dangerously-" + "skip-permissions",
	"--dangerously-" + "bypass-approvals-and-sandbox",
	"danger-" + "full-access",
	"bypass" + "Permissions",
	"dangerously" + "SkipPermissions",
	"allowDangerously" + "SkipPermissions",
	"--" + "yolo",
}

// BypassAliases mirrors BYPASS_ALIASES: other harnesses' allow-everything
// switches.
var BypassAliases = []string{
	"--dangerously-" + "allow-all",
	"--skip-" + "permissions-unsafe",
	"--allow-" + "all-tools",
	"--allow-" + "all-paths",
	"--trust-" + "all-tools",
}

// BypassExact mirrors BYPASS_EXACT: refused only whole or as --x=value.
var BypassExact = []string{"--" + "force", "-" + "f", "-" + "y", "--allow-" + "all", "--auto-" + "approve"}

// NormalizeArg is lower case with every '-' and '_' removed, the form list
// entries are compared in (normalizeArg in bypass-flags.ts).
func NormalizeArg(s string) string {
	return strings.NewReplacer("-", "", "_", "").Replace(strings.ToLower(s))
}

var bypassSubstrings = func() []string {
	out := make([]string, 0, len(BypassList)+len(BypassAliases))
	for _, e := range append(append([]string{}, BypassList...), BypassAliases...) {
		out = append(out, NormalizeArg(e))
	}
	return out
}()

// IsBypassFlag reports whether FounderOS must refuse this argument, by the
// same rule as isBypassFlag in bypass-flags.ts: an entry of the list or the
// aliases anywhere in it (any case, '-' or '_' either way, as --flag=value,
// inside a -c key=value or a JSON string), or an exact switch whole or as
// --x=value.
func IsBypassFlag(arg string) bool {
	n := NormalizeArg(arg)
	for _, e := range bypassSubstrings {
		if strings.Contains(n, e) {
			return true
		}
	}
	t := strings.ToLower(strings.TrimSpace(arg))
	for _, e := range BypassExact {
		if t == e || strings.HasPrefix(t, e+"=") {
			return true
		}
	}
	return false
}
