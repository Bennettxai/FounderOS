package terminal

// FounderOS 2.1 W01: the terminal's logging and the typo guard.
//   LOG-01  TestTerminalInputNeverLogged
//   LOG-03  TestSanitizerIsATypoGuard
//   SEC-07c TestSandboxChangesOwnerOnly

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/rhl/businessos-backend/internal/logging"
)

// fakeSink records what one input path sent where.
type fakeSink struct {
	mu      sync.Mutex
	shell   bytes.Buffer
	errors  []string
	touches int
}

func (f *fakeSink) writeShell(p []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shell.Write(p)
	return nil
}
func (f *fakeSink) sendError(msg string) { f.errors = append(f.errors, msg) }
func (f *fakeSink) resize(int, int)      {}
func (f *fakeSink) touch()               { f.touches++ }

// captureLogs sends slog and internal/logging (at every level) to one buffer
// for the test's duration.
func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	var mu sync.Mutex
	w := writerFunc(func(p []byte) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		return buf.Write(p)
	})
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(w, &slog.HandlerOptions{Level: slog.LevelDebug})))
	cfg := logging.DefaultLogConfig()
	cfg.MinLevel = logging.LevelDebug
	logging.SetGlobalConfig(cfg)
	logging.GetLogger().SetOutput(w)
	t.Cleanup(func() {
		slog.SetDefault(prev)
		logging.SetGlobalConfig(logging.DefaultLogConfig())
		logging.GetLogger().SetOutput(stderrWriter{})
	})
	return &buf
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

type stderrWriter struct{}

func (stderrWriter) Write(p []byte) (int, error) { return os.Stderr.Write(p) }

func input(data string) []byte {
	b, _ := json.Marshal(TerminalMessage{Type: MsgTypeInput, Data: data})
	return b
}

func TestTerminalInputNeverLogged(t *testing.T) {
	logs := captureLogs(t)
	const marker = "MARKERpw7Qx2"
	san := NewInputSanitizer(DefaultSanitizerConfig()) // logs blocked input
	rl := NewRateLimiter(DefaultRateLimitConfig())
	sink := &fakeSink{}
	cases := []struct {
		name      string
		msg       []byte
		reachesSh bool
	}{
		{"typed keystroke", input("x"), true},
		{"json input", input("export API_KEY=" + marker + "\r"), true},
		{"raw (non-JSON) input", []byte("echo " + marker), true},
		{"arrow keys around it", input("\x1b[A" + marker + "\x1b[B"), true},
		{"held paste", input("rm -rf ~/" + marker), false},
		{"held raw paste", []byte("rm -rf / " + marker), false},
		{"over the length cap", input(strings.Repeat(marker, 400)), false},
		{"null byte", input(marker + "\x00"), false},
		{"long but allowed", input(strings.Repeat("a", 150) + marker), true},
	}
	for _, c := range cases {
		before := sink.shell.Len()
		if err := handleInputMessage(c.msg, "user-1234567890", san, rl, sink); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		got := sink.shell.Len() > before
		if got != c.reachesSh {
			t.Errorf("%s: reached the shell = %v, want %v", c.name, got, c.reachesSh)
		}
	}
	if !strings.Contains(sink.shell.String(), marker) {
		t.Fatal("the marker never reached the shell; the test proves nothing")
	}
	out := logs.String()
	if out == "" {
		t.Fatal("nothing was logged at all; the capture isn't wired (the held inputs log a line)")
	}
	for _, needle := range []string{marker, hex.EncodeToString([]byte(marker)), "API_KEY="} {
		if strings.Contains(out, needle) {
			t.Fatalf("terminal input reached the logs (%q):\n%s", needle, out)
		}
	}
	// The held lines say what was held, by rule and length only.
	if !strings.Contains(out, "typo guard held an input") || !strings.Contains(out, "length=") {
		t.Fatalf("held inputs should log the rule and length:\n%s", out)
	}
}

// TestSanitizerIsATypoGuard pins what the input filter can and can't do. It
// sees one WebSocket message, and xterm sends one per keystroke, so a typed
// command passes character by character; only a paste is checked whole. A
// change that claims more than this must change this test (W01-LOG-03).
func TestSanitizerIsATypoGuard(t *testing.T) {
	san := NewInputSanitizer(DefaultSanitizerConfig())
	sink := &fakeSink{}
	for _, k := range []string{"r", "m", " ", "-", "r", "f", " ", "~"} {
		if err := handleInputMessage(input(k), "u1", san, nil, sink); err != nil {
			t.Fatal(err)
		}
	}
	if got := sink.shell.String(); got != "rm -rf ~" {
		t.Fatalf("typed keystrokes reached the shell as %q, want %q (each one passes the guard)", got, "rm -rf ~")
	}
	if len(sink.errors) != 0 {
		t.Fatalf("a keystroke was held: %v", sink.errors)
	}

	pasted := &fakeSink{}
	if err := handleInputMessage(input("rm -rf ~"), "u1", san, nil, pasted); err != nil {
		t.Fatal(err)
	}
	if pasted.shell.Len() != 0 {
		t.Fatalf("a pasted rm -rf ~ reached the shell: %q", pasted.shell.String())
	}
	if len(pasted.errors) != 1 || !strings.Contains(pasted.errors[0], "not a security control") {
		t.Fatalf("the client message must say the guard isn't a security control: %v", pasted.errors)
	}
}

func TestSandboxChangesOwnerOnly(t *testing.T) {
	m := &Manager{sessions: map[string]*Session{
		"s-alice": {ID: "s-alice", UserID: "alice", EnvironmentMode: "sandbox"},
	}}
	if _, err := m.GetSandboxChanges("s-alice", "alice"); err != nil {
		t.Fatalf("owner: %v", err)
	}
	_, errOther := m.GetSandboxChanges("s-alice", "mallory")
	_, errMissing := m.GetSandboxChanges("s-nobody", "mallory")
	if errOther == nil {
		t.Fatal("another user read the session's changes")
	}
	if errOther.Error() != errMissing.Error() {
		t.Fatalf("another user's session (%v) must look like a missing one (%v)", errOther, errMissing)
	}
	if _, err := m.GetSandboxChanges("s-alice", ""); err == nil {
		t.Fatal("an empty user id read the session's changes")
	}
}
