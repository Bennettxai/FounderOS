package parse

import (
	"bufio"
	"bytes"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

func lines(t *testing.T, path string) [][]byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var out [][]byte
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		out = append(out, append([]byte(nil), sc.Bytes()...))
	}
	return out
}

func claudeFixture(t *testing.T) (ok []Reading, unknown, skipped int) {
	for _, l := range lines(t, "testdata/claude/session-a.jsonl") {
		r, st := Claude(l)
		switch st {
		case OK:
			ok = append(ok, r)
		case Unknown:
			unknown++
		default:
			skipped++
		}
	}
	return
}

// W04-01: burn = input + output + cache writes, from message.usage, with
// the model, the time and the lane.
func TestClaudeBurnFields(t *testing.T) {
	rs, _, _ := claudeFixture(t)
	if len(rs) != 3 {
		t.Fatalf("readings = %d, want 3 (two lines of msg_1, one of msg_2)", len(rs))
	}
	r := rs[0]
	if r.Plan != PlanClaude || r.Model != "claude-opus-4-5" || r.Lane != LaneSessions {
		t.Fatalf("reading = %+v", r)
	}
	if r.Input != 100 || r.Output != 50 || r.CacheWrite != 1000 || r.Burn() != 1150 {
		t.Fatalf("tokens = %+v burn %d, want 100, 50, 1000 = 1150", r.Tokens, r.Burn())
	}
	if !r.At.Equal(time.Date(2026, 11, 20, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("at = %v", r.At)
	}
	if rs[2].Lane != LaneAutomation || rs[2].Model != "claude-sonnet-4-5" || rs[2].Burn() != 15 {
		t.Fatalf("headless reading = %+v", rs[2])
	}
}

// W04-01: cache reads are stored, never burned.
func TestClaudeCacheReadNotBurn(t *testing.T) {
	rs, _, _ := claudeFixture(t)
	if rs[0].CacheRead != 5000 {
		t.Fatalf("cache read = %d, want 5000 kept", rs[0].CacheRead)
	}
	if rs[0].Burn() != rs[0].Input+rs[0].Output+rs[0].CacheWrite {
		t.Fatal("burn counts cache reads")
	}
}

// W04-01: one API call written on two lines carries one key, so the reader
// counts it once (the fold dedupes on Key).
func TestClaudeDuplicateCountedOnce(t *testing.T) {
	rs, _, _ := claudeFixture(t)
	if rs[0].Key == 0 || rs[0].Key != rs[1].Key {
		t.Fatalf("keys %x and %x: the two lines of msg_1 must share a key", rs[0].Key, rs[1].Key)
	}
	if rs[2].Key == rs[0].Key {
		t.Fatal("msg_2 shares msg_1's key")
	}
	seen := map[uint64]bool{}
	var burn int64
	for _, r := range rs {
		if seen[r.Key] {
			continue
		}
		seen[r.Key] = true
		burn += r.Burn()
	}
	if burn != 1150+15 {
		t.Fatalf("deduped burn = %d, want 1165", burn)
	}
}

// W04-01: malformed lines and lines with no usage are skipped, and a token
// line whose shape isn't understood is counted as unknown, never guessed.
func TestClaudeMalformedSkipped(t *testing.T) {
	_, unknown, skipped := claudeFixture(t)
	if unknown != 2 {
		t.Fatalf("unknown = %d, want 2 (the cut-off line and the line with no timestamp)", unknown)
	}
	if skipped != 3 {
		t.Fatalf("skipped = %d, want 3 (user text, tool result, summary)", skipped)
	}
	for _, l := range []string{``, `not json`, `{"usage":`, `{"type":"assistant","timestamp":"2026-11-20T10:00:00Z","message":{"id":"m"}}`} {
		if _, st := Claude([]byte(l)); st == OK {
			t.Fatalf("%q parsed as a reading", l)
		}
	}
}

func codexFixture(t *testing.T, name string) (*CodexSession, []Reading, int) {
	s := &CodexSession{}
	var out []Reading
	unknown := 0
	for _, l := range lines(t, filepath.Join("testdata/codex/2026/11/20", name)) {
		r, st := s.Line(l)
		if st == OK {
			out = append(out, r)
		}
		if st == Unknown {
			unknown++
		}
	}
	return s, out, unknown
}

// W04-02: token_count totals are cumulative per session; each reading is the
// delta from the one before, on its own day.
func TestCodexCumulativeDeltas(t *testing.T) {
	_, rs, unknown := codexFixture(t, "rollout-2026-11-20T09-00-00-0193a.jsonl")
	if unknown != 1 {
		t.Fatalf("unknown = %d, want 1 (the cut-off last line)", unknown)
	}
	byDay := map[string]int64{}
	for _, r := range rs {
		byDay[r.At.Format("2006-01-02")] += r.Burn()
	}
	// 20 Nov: 600+100, then (2000-600)+(300-100) = 1600; 21 Nov: (3000-2000)+(500-300) = 1200.
	if byDay["2026-11-20"] != 700+1600 || byDay["2026-11-21"] != 1200 {
		t.Fatalf("per day = %v, want 2026-11-20: 2300, 2026-11-21: 1200", byDay)
	}
	// A total that went down starts over from zero.
	s := &CodexSession{}
	s.Line([]byte(`{"timestamp":"2026-11-20T09:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":500,"output_tokens":50}}}}`))
	r, _ := s.Line([]byte(`{"timestamp":"2026-11-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":80,"output_tokens":8}}}}`))
	if r.Burn() != 88 {
		t.Fatalf("after a reset burn = %d, want 88", r.Burn())
	}
}

// W04-02: input_tokens includes cached_input_tokens, a cache read.
func TestCodexCachedInputSubtracted(t *testing.T) {
	_, rs, _ := codexFixture(t, "rollout-2026-11-20T09-00-00-0193a.jsonl")
	if rs[0].Input != 600 || rs[0].CacheRead != 400 || rs[0].Output != 100 || rs[0].CacheWrite != 0 {
		t.Fatalf("first reading = %+v, want input 600 (1000 less 400 cached), cache read 400", rs[0].Tokens)
	}
}

// W04-02: rate_limits are the official windows, assigned by length.
func TestCodexOfficialWindows(t *testing.T) {
	_, rs, _ := codexFixture(t, "rollout-2026-11-20T09-00-00-0193a.jsonl")
	w := rs[0].Windows
	sort.Slice(w, func(i, j int) bool { return w[i].Window < w[j].Window })
	if len(w) != 2 || w[0].Window != "session" || w[0].UsedPct != 12.5 || w[0].WindowMinutes != 300 || w[1].Window != "weekly" || w[1].UsedPct != 40 {
		t.Fatalf("windows = %+v", w)
	}
	if w[0].ResetsAt == nil || !w[0].ResetsAt.Equal(time.Date(2026, 11, 21, 9, 0, 0, 0, time.UTC)) {
		t.Fatalf("session resets at %v", w[0].ResetsAt)
	}
	// A gauge-only event (info null) still reads its window, with no tokens;
	// a weekly window in the primary slot is still weekly.
	last := rs[len(rs)-1]
	if last.Burn() != 0 || len(last.Windows) != 1 || last.Windows[0].Window != "weekly" || last.Windows[0].ResetsAt == nil {
		t.Fatalf("gauge-only reading = %+v", last)
	}
}

// W04-02: the session's lane comes from session_meta.
func TestCodexSessionLane(t *testing.T) {
	s, rs, _ := codexFixture(t, "rollout-2026-11-20T09-00-00-0193a.jsonl")
	if s.Lane != LaneBoard || rs[0].Lane != LaneBoard {
		t.Fatalf("lane = %q, want board (cwd under .paperclip)", s.Lane)
	}
	s2, rs2, _ := codexFixture(t, "rollout-2026-11-20T11-00-00-exec.jsonl")
	if s2.Lane != LaneAutomation || rs2[0].Lane != LaneAutomation || rs2[0].Burn() != 220 {
		t.Fatalf("exec session lane %q readings %+v", s2.Lane, rs2)
	}
}

// W04-05: the lane rules, first match wins, with .paradev.
func TestLaneRules(t *testing.T) {
	cases := []struct {
		cwd, entry, orig, src string
		claude, codex         string
	}{
		{"/Users/b/.paperclip/seat/x", "cli", "", "", LaneBoard, LaneBoard},
		{"/Users/b/.paperclip/seat/x", "sdk-ts", "codex_exec", "exec", LaneBoard, LaneBoard},
		{"/Users/b/.superset/worktrees/a", "cli", "", "", LaneSessions, LaneSessions},
		{"/Users/b/.superset/projects/a", "cli", "", "", LaneSessions, LaneSessions},
		{"/Users/b/.paradev/worktrees/a/b", "cli", "", "", LaneSessions, LaneSessions},
		{"/Users/b/.paradev/projects/glados", "sdk-cli", "codex_exec", "", LaneSessions, LaneSessions},
		{"/Users/b/.paradev/other", "cli", "", "", LaneTerminal, LaneTerminal},
		{"/Users/b/code", "sdk-cli", "codex_exec", "", LaneAutomation, LaneAutomation},
		{"/Users/b/code", "sdk", "", "exec", LaneAutomation, LaneAutomation},
		{"/Users/b/code", "cli", "codex_cli_rs", "cli", LaneTerminal, LaneTerminal},
		{"", "", "", "", LaneTerminal, LaneTerminal},
	}
	for _, c := range cases {
		if got := ClaudeLane(c.cwd, c.entry); got != c.claude {
			t.Errorf("ClaudeLane(%q, %q) = %q, want %q", c.cwd, c.entry, got, c.claude)
		}
		if got := CodexLane(c.cwd, c.orig, c.src); got != c.codex {
			t.Errorf("CodexLane(%q, %q, %q) = %q, want %q", c.cwd, c.orig, c.src, got, c.codex)
		}
	}
	for _, l := range Lanes {
		if LaneLabel[l] == "" {
			t.Errorf("lane %q has no label", l)
		}
	}
}

// W04-04: content never leaves the parser. Every reading from every fixture
// is printed in full and searched for the canaries planted in message text,
// tool input, tool results, summaries and cwd.
func TestNoTranscriptContentEscapesParser(t *testing.T) {
	var all []Reading
	rs, _, _ := claudeFixture(t)
	all = append(all, rs...)
	for _, f := range []string{"rollout-2026-11-20T09-00-00-0193a.jsonl", "rollout-2026-11-20T11-00-00-exec.jsonl"} {
		_, r, _ := codexFixture(t, f)
		all = append(all, r...)
	}
	var b strings.Builder
	for _, r := range all {
		b.WriteString(r.Plan + r.Model + r.Lane + r.At.String() + strconv.FormatUint(r.Key, 16))
		for _, w := range r.Windows {
			b.WriteString(w.Window)
		}
	}
	if strings.Contains(b.String(), "CANARY") || strings.Contains(b.String(), "/Users") {
		t.Fatalf("transcript content escaped the parser: %s", b.String())
	}
}

// W04-04: the parser imports only the allowed standard packages.
func TestParsePackageImports(t *testing.T) {
	allowed := map[string]bool{"bytes": true, "encoding/json": true, "strings": true, "time": true}
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		af, err := parser.ParseFile(token.NewFileSet(), f, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, im := range af.Imports {
			p, _ := strconv.Unquote(im.Path.Value)
			if !allowed[p] {
				t.Errorf("%s imports %q; burn/parse may import only bytes, encoding/json, strings and time", f, p)
			}
		}
	}
}

func TestModelName(t *testing.T) {
	if Model("") != "unknown" || Model("claude opus<4>") != "claude-opus-4-" || len(Model(strings.Repeat("a", 300))) != MaxModelLen {
		t.Fatal("model names are cleaned to ^[A-Za-z0-9._:/-]*$, at most 120")
	}
}
