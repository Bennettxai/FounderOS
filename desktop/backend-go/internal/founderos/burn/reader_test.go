package burn

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func claudeLine(id string, at time.Time, in, out, cw int64) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"requestId":"r-%s","cwd":"/tmp/w","message":{"id":%q,"model":"claude-opus-4-5","content":[{"type":"text","text":"hi"}],"usage":{"input_tokens":%d,"output_tokens":%d,"cache_creation_input_tokens":%d,"cache_read_input_tokens":7}}}`,
		at.Format(time.RFC3339), id, id, in, out, cw) + "\n"
}

func appendFile(t *testing.T, p, s string) {
	t.Helper()
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(s); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
}

func sumBurn(p Pass) int64 {
	var n int64
	for _, r := range p.Rows {
		n += r.Burn
	}
	return n
}

var t0 = time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

// W04-03: only complete lines advance the offset; a partial last line waits.
func TestTailCompleteLinesOnly(t *testing.T) {
	dir := t.TempDir()
	proj := filepath.Join(dir, "projA")
	_ = os.MkdirAll(proj, 0o700)
	f := filepath.Join(proj, "s.jsonl")
	full := claudeLine("m1", t0, 10, 20, 30)
	appendFile(t, f, full)
	second := claudeLine("m2", t0, 1, 1, 1)
	appendFile(t, f, second[:40]) // a line still being written
	r := NewReader([]SourceDir{{Plan: PlanClaude, Dir: dir}})
	p := r.Pass(time.UTC)
	if sumBurn(p) != 60 {
		t.Fatalf("burn = %d, want 60 from the one complete line", sumBurn(p))
	}
	st := r.files[f]
	if st.offset != int64(len(full)) {
		t.Fatalf("offset %d, want %d (the partial line must not advance it)", st.offset, len(full))
	}
	appendFile(t, f, second[40:])
	p = r.Pass(time.UTC)
	if sumBurn(p) != 63 {
		t.Fatalf("after the line completes burn = %d, want 63", sumBurn(p))
	}
	// Small chunks: lines across chunk boundaries still parse once each.
	r2 := NewReader([]SourceDir{{Plan: PlanClaude, Dir: dir}})
	r2.Chunk = 333
	if got := sumBurn(r2.Pass(time.UTC)); got != 63 {
		t.Fatalf("with 333-byte chunks burn = %d, want 63", got)
	}
}

// W04-03: a file that got shorter is read again from the start.
func TestRewrittenShorterRestarts(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "s.jsonl")
	appendFile(t, f, claudeLine("a", t0, 100, 0, 0)+claudeLine("b", t0, 100, 0, 0))
	r := NewReader([]SourceDir{{Plan: PlanClaude, Dir: dir}})
	if sumBurn(r.Pass(time.UTC)) != 200 {
		t.Fatal("first pass")
	}
	if err := os.WriteFile(f, []byte(claudeLine("c", t0, 5, 0, 0)), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := sumBurn(r.Pass(time.UTC)); got != 5 {
		t.Fatalf("after the rewrite burn = %d, want 5 (read from the start, old totals gone)", got)
	}
}

// W04-03: a 100 MB file with one 40 MB line is read in bounded memory; the
// long line is skipped and counted, the lines around it still count.
func TestHugeLineBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("writes 100 MB")
	}
	dir := t.TempDir()
	f := filepath.Join(dir, "big.jsonl")
	fh, err := os.Create(f)
	if err != nil {
		t.Fatal(err)
	}
	var want int64
	pad := `{"type":"user","message":{"content":"` + strings.Repeat("x", 4000) + `"}}` + "\n"
	written := 0
	i := 0
	write := func(s string) {
		n, _ := fh.WriteString(s)
		written += n
	}
	for written < 30<<20 {
		write(claudeLine(fmt.Sprintf("a%d", i), t0, 1, 1, 1))
		want += 3
		write(pad)
		i++
	}
	// The 40 MB line: an assistant line with usage, so it isn't prefiltered away.
	huge := `{"type":"assistant","timestamp":"2026-11-20T12:00:00Z","message":{"id":"huge","usage":{"input_tokens":999},"content":"` +
		strings.Repeat("y", 40<<20) + `"}}` + "\n"
	write(huge)
	for written < 100<<20 {
		write(claudeLine(fmt.Sprintf("b%d", i), t0, 1, 1, 1))
		want += 3
		write(pad)
		i++
	}
	_ = fh.Close()
	huge = ""
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	r := NewReader([]SourceDir{{Plan: PlanClaude, Dir: dir}})
	r.Chunk = 32 << 20
	p := r.Pass(time.UTC)
	runtime.ReadMemStats(&after)
	if got := sumBurn(p); got != want {
		t.Fatalf("burn = %d, want %d (every normal line, the huge one skipped)", got, want)
	}
	if p.Unknown != 1 {
		t.Fatalf("unknown = %d, want the one huge line", p.Unknown)
	}
	growth := int64(after.HeapInuse) - int64(before.HeapInuse)
	if peak := int64(after.HeapSys) - int64(before.HeapSys); peak > 96<<20 || growth > 96<<20 {
		t.Fatalf("heap grew %d MB in use, %d MB from the OS; the bound is 96 MB", growth>>20, peak>>20)
	}
	st := r.files[f]
	if st.offset != int64(written) {
		t.Fatalf("offset %d, want the whole file %d", st.offset, written)
	}
}

// W04-03: a folder that doesn't exist is "not found", never 0.
func TestMissingFolderNotZero(t *testing.T) {
	dir := t.TempDir()
	r := NewReader([]SourceDir{{Plan: PlanClaude, Dir: filepath.Join(dir, "nope")}, {Plan: PlanCodex, Dir: dir}})
	p := r.Pass(time.UTC)
	if p.Found[PlanClaude] || p.Sources.Claude {
		t.Fatal("a missing folder reads as found")
	}
	if !p.Found[PlanCodex] || !p.Sources.Codex || len(p.Rows) != 0 {
		t.Fatalf("an empty folder that exists is found with no rows: %+v", p)
	}
}

// W04-08: FOS_USAGE_SOURCES parsing and off.
func TestUsageSourcesEnv(t *testing.T) {
	off, srcs, probs := ParseSources("", "/home/op")
	if off || len(probs) != 0 || len(srcs) != 2 || srcs[0] != (SourceDir{PlanClaude, "/home/op/.claude/projects"}) || srcs[1] != (SourceDir{PlanCodex, "/home/op/.codex/sessions"}) {
		t.Fatalf("default = %v %v %v", off, srcs, probs)
	}
	if off, _, _ := ParseSources(" OFF ", "/h"); !off {
		t.Fatal("off")
	}
	_, srcs, _ = ParseSources("codex=/data/codex", "/h")
	if len(srcs) != 1 || srcs[0].Plan != PlanCodex {
		t.Fatalf("one plan: %v", srcs)
	}
	_, srcs, probs = ParseSources("claude=~/c,ollama=/x,claude=/y,codex", "/h")
	if len(srcs) != 1 || srcs[0].Dir != "/h/c" || len(probs) != 3 {
		t.Fatalf("bad entries: %v %v", srcs, probs)
	}
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	if e := LoadEnv(env(map[string]string{"SERVER_HOST": "0.0.0.0"})); e.OperatorMode {
		t.Fatal("a non-loopback bind is not operator mode")
	}
	if e := LoadEnv(env(map[string]string{"ENVIRONMENT": "production"})); e.OperatorMode {
		t.Fatal("production is not operator mode")
	}
	if e := LoadEnv(env(map[string]string{"FOS_USAGE_MACHINE": "studio-mac"})); !e.OperatorMode || e.Machine != "studio-mac" {
		t.Fatalf("loopback default: %+v", e)
	}
}

// The reader never keeps a path in what it returns.
func TestPassHoldsNoPaths(t *testing.T) {
	dir := t.TempDir()
	sub := filepath.Join(dir, "CANARY_FILE_dir")
	_ = os.MkdirAll(sub, 0o700)
	appendFile(t, filepath.Join(sub, "CANARY_FILE_name.jsonl"), claudeLine("x", t0, 1, 2, 3))
	p := NewReader([]SourceDir{{Plan: PlanClaude, Dir: dir}}).Pass(time.UTC)
	if bytes.Contains([]byte(fmt.Sprintf("%+v", p)), []byte("CANARY")) || bytes.Contains([]byte(fmt.Sprintf("%+v", p)), []byte(dir)) {
		t.Fatal("a path escaped the pass")
	}
}
