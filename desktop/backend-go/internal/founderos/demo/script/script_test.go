package script

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
)

func testWorld(t *testing.T) *world.World {
	w, err := world.Generate(42, time.Date(2026, 11, 24, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	return w
}

// quickActions are every quick-action prompt the web app offers (grep for
// "prompt:" in web/src/modules), with the templates filled in.
var quickActions = []string{
	"Play the latest version", "Use these shots in an edit", "What deliverables need my review?",
	"What did the brain learn this week?", "What needs me?", "Which agents are idle right now?",
	"Which notes are still open?", "Which skills are unused?", "Which tasks are overdue?",
	"Who should I push today, and why?", "/dispatch @reed ", "Draft the body for a skill that does this: qualify a lead",
	"Improve the skill write-a-hook.", "Summarise Client brief: Fern Hollow Dental.", "Talk about The missed-call text that pays for itself",
	"What did @wren do today?", "What does the Sales department do?", "Which agent should use the skill write-a-hook?",
	"Which skills does Atlas use?",
}

// TestScriptedReplyForEveryQuickAction (W12-17).
func TestScriptedReplyForEveryQuickAction(t *testing.T) {
	w := testWorld(t)
	a := w.Agents[0]
	for _, q := range quickActions {
		r := Reply(w, a, q)
		if r == offer(a) {
			t.Errorf("%q: no scripted reply (fell back to the offer)", q)
		}
		if d, bad := world.ContainsDenyWord(r); bad {
			t.Errorf("%q: reply says %q: %s", q, d, r)
		}
	}
}

// TestScriptLibraryHasNoDenyWords (W12-17).
func TestScriptLibraryHasNoDenyWords(t *testing.T) {
	w := testWorld(t)
	for _, s := range Library(w) {
		if d, bad := world.ContainsDenyWord(s); bad {
			t.Errorf("%q says %q", s, d)
		}
		for _, x := range []string{"stub", "script", "scripted", "canned", "simulat"} {
			if strings.Contains(strings.ToLower(s), x) {
				t.Errorf("%q gives itself away (%s)", s, x)
			}
		}
	}
}

// TestUnmatchedPromptStaysInCharacter (W12-17).
func TestUnmatchedPromptStaysInCharacter(t *testing.T) {
	w := testWorld(t)
	p := &Provider{World: func(context.Context) *world.World { return w }}
	var streamed []string
	res, err := p.Complete(context.Background(), llm.Turn{Model: "claude-sonnet-5-5", System: "You are Reed, Pinecrest's sales lead.",
		Messages: []llm.Message{{Role: "user", Content: []llm.Block{{Type: llm.BlockText, Text: "zxqv purple elephant"}}}}},
		func(s string) { streamed = append(streamed, s) })
	if err != nil {
		t.Fatal(err)
	}
	txt := res.Message.Text()
	if !strings.Contains(txt, "sales lead") || len(streamed) < 10 || res.Model != "claude-sonnet-5-5" || p.Name() != "anthropic" || p.Live() {
		t.Fatalf("reply %q (%d words) model %s", txt, len(streamed), res.Model)
	}
	if d, bad := world.ContainsDenyWord(txt); bad {
		t.Fatalf("says %q", d)
	}
}
