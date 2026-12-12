package founderos_test

// S-H-04 (S §3 H3, SPEC CR65): one bypass-flag list. The list is
// desktop/src/main/security/bypass-flags.ts; Go's mirror is
// security.BypassList, BypassAliases and BypassExact; x30's bypassFlag regex
// is what every tracked file is scanned with. This test holds the three to
// the same strings and spells no flag itself.

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

const bypassTS = "desktop/src/main/security/bypass-flags.ts"

// tsList reads `export const <name> = [ "a", "b" ] as const;` from the TS file.
func tsList(t *testing.T, src, name string) []string {
	t.Helper()
	re := regexp.MustCompile(`(?s)export const ` + name + ` = \[(.*?)\] as const;`)
	m := re.FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("%s: no `export const %s = [...] as const;`", bypassTS, name)
	}
	var out []string
	for _, s := range regexp.MustCompile(`"([^"\\]*)"`).FindAllStringSubmatch(m[1], -1) {
		out = append(out, s[1])
	}
	if len(out) == 0 {
		t.Fatalf("%s: %s is empty", bypassTS, name)
	}
	return out
}

// alternatives splits a regex source on the '|' that are outside parentheses.
func alternatives(src string) []string {
	var out []string
	depth, start := 0, 0
	for i := 0; i < len(src); i++ {
		switch src[i] {
		case '\\':
			i++
		case '(':
			depth++
		case ')':
			depth--
		case '|':
			if depth == 0 {
				out = append(out, src[start:i])
				start = i + 1
			}
		}
	}
	return append(out, src[start:])
}

func sameList(t *testing.T, what string, ts, goList []string) {
	t.Helper()
	if len(ts) != len(goList) {
		t.Fatalf("%s: bypass-flags.ts has %d entries, Go has %d", what, len(ts), len(goList))
	}
	for i := range ts {
		if ts[i] != goList[i] {
			t.Errorf("%s[%d]: bypass-flags.ts and Go differ", what, i)
		}
	}
}

func TestBypassFlagListsAgree(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(platform.RepoRoot(), bypassTS))
	if err != nil {
		t.Fatalf("the one list is missing: %v", err)
	}
	src := string(b)
	list := tsList(t, src, "BYPASS_LIST")
	sameList(t, "BYPASS_LIST", list, security.BypassList)
	sameList(t, "BYPASS_ALIASES", tsList(t, src, "BYPASS_ALIASES"), security.BypassAliases)
	sameList(t, "BYPASS_EXACT", tsList(t, src, "BYPASS_EXACT"), security.BypassExact)

	// Every list entry is one x30 scans for, and every alternative of x30's
	// regex is some entry: the list and the regex match the same strings.
	for i, e := range list {
		if !bypassFlag.MatchString(e) {
			t.Errorf("BYPASS_LIST[%d] isn't matched by x30's bypassFlag regex", i)
		}
	}
	for i, alt := range alternatives(bypassFlag.String()) {
		re := regexp.MustCompile(alt)
		hit := false
		for _, e := range list {
			hit = hit || re.MatchString(e)
		}
		if !hit {
			t.Errorf("x30 regex alternative %d matches no BYPASS_LIST entry", i)
		}
	}
	// The aliases and exact switches are beyond x30's regex by design.
	for i, e := range append(append([]string{}, security.BypassAliases...), security.BypassExact...) {
		if bypassFlag.MatchString(e) {
			t.Errorf("alias or exact switch %d is matched by x30's regex: it belongs in BYPASS_LIST", i)
		}
	}
	// The list file carries its flagMentions row; nothing else in this test
	// file names a flag (x30 would fail on it).
	if flagMentions[bypassTS] == "" {
		t.Errorf("%s has no flagMentions row", bypassTS)
	}
}

func TestBypassFlagRuleRefusesEveryForm(t *testing.T) {
	for i, e := range append(append([]string{}, security.BypassList...), security.BypassAliases...) {
		bare := strings.TrimLeft(e, "-")
		for _, f := range []string{e, e + "=true", strings.ToUpper(e), strings.ReplaceAll(e, "-", "_"), " " + e + " ", "--sandbox=" + bare, `sandbox_mode="` + bare + `"`, `{"permissions":{"defaultMode":"` + bare + `"}}`, "--allow-" + bare} {
			if !security.IsBypassFlag(f) {
				t.Errorf("entry %d: a form isn't refused", i)
			}
		}
	}
	for i, e := range security.BypassExact {
		if !security.IsBypassFlag(e) || !security.IsBypassFlag(e+"=1") || !security.IsBypassFlag(" "+strings.ToUpper(e)+" ") {
			t.Errorf("exact switch %d isn't refused", i)
		}
	}
	for _, ok := range []string{"--sandbox", "workspace-write", "--ask-for-approval", "on-request", "--resume", "{sessionId}", "--continue", "--fork-session", "--format", "-yes-please", "auto_approve", "--prompt", "--", "fix the login bug"} {
		if security.IsBypassFlag(ok) {
			t.Errorf("%q is refused but isn't a bypass flag", ok)
		}
	}
	// The import commit refuses through the same rule (terminals.RejectArg).
	if !terminals.RejectArg(security.BypassList[0]) || terminals.RejectArg("--resume") {
		t.Error("terminals.RejectArg isn't security.IsBypassFlag")
	}
}
