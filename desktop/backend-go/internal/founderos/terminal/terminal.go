// Package terminal is the host terminal's client slug (W12 §3.2, W12-29, W13).
//
// This Mac's terminal is Electron's PTY (W13 §4.2): a shell as the host
// user. Electron opens one only after the server says local operator mode is
// on for the workspace the window is in (GET /fos/local/operator with
// X-Workspace-ID, desktophost). That answer resolves this slug: the real
// client is the host PTY, and the fake, which a demo scope always gets, is
// Scripted, a terminal that prints a fixed transcript and runs nothing. So a
// demo workspace never gets a shell on this Mac, whoever asks.
package terminal

import (
	"sort"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Slug is the outbound-client slug the demo guard resolves.
const Slug = "terminal"

// HostPTY is the real client: the host user's shell, opened by Electron
// main. A hosted install has no host terminal, so it registers none.
type HostPTY struct{}

// Scripted is the fake: a terminal with a fixed transcript. It reads no
// file, starts no process and reaches no network.
type Scripted struct{}

// Prompt is the scripted terminal's prompt.
const Prompt = "pinecrest@studio ~ % "

var script = map[string]string{
	"pwd":         "/Users/pinecrest",
	"whoami":      "pinecrest",
	"ls":          "Briefs  Clients  Footage  Notes  Scripts",
	"date":        "Tue Nov 25 10:00:00 PST 2026",
	"git status":  "On branch main\nnothing to commit, working tree clean",
	"echo $SHELL": "/bin/zsh",
}

// Run answers one line from the transcript. Anything else gets the shell's
// own answer for an unknown command; nothing is ever executed.
func (Scripted) Run(line string) string {
	l := strings.Join(strings.Fields(line), " ")
	if l == "" {
		return ""
	}
	if out, ok := script[l]; ok {
		return out
	}
	name := strings.Fields(l)[0]
	return "zsh: command not found: " + name
}

// Commands lists the lines the transcript answers, sorted.
func (Scripted) Commands() []string {
	out := make([]string, 0, len(script))
	for k := range script {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Attach registers the slug. hosted is true in the hosted build, where the
// real client is nil (no host terminal) and every scope gets the fake.
func Attach(d *platform.Deps, hosted bool) {
	d.Clients.MustRegister(Slug, platform.ClientSpec{
		Real: func() any {
			if hosted {
				return nil
			}
			return HostPTY{}
		},
		Fake: func() any { return Scripted{} },
	})
}

// IsHostPTY reports whether the slug resolved to the host's own shell for a
// client c (Clients.Resolve's answer).
func IsHostPTY(c any) bool {
	_, ok := c.(HostPTY)
	return ok
}
