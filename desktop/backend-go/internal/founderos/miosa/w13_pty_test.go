package miosa

// W13-14: the MIOSA fake's exec stream (and a sandbox's line shell, which is
// the same code) behaves like a PTY for the interactive terminal: a prompt,
// raw keystrokes echoed, Backspace, Ctrl-C, resize, CRLF output.

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func readPTY(t *testing.T, c ExecConn, want string) string {
	t.Helper()
	timer := time.AfterFunc(5*time.Second, func() { _ = c.Close() })
	defer timer.Stop()
	var all strings.Builder
	for !strings.Contains(all.String(), want) {
		f, err := c.Recv()
		if err != nil {
			t.Fatalf("waiting for %q: %v (so far %q)", want, err, all.String())
		}
		all.WriteString(f.Data)
	}
	return all.String()
}

func keys(t *testing.T, c ExecConn, s string) {
	t.Helper()
	for _, r := range s {
		if err := c.Send(ExecFrame{Type: "stdin", Data: string(r)}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFakePTYResize(t *testing.T) {
	ctx := context.Background()
	f := NewFake()
	cl := f.Client()
	sb, err := cl.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: uuid.New(), Name: "pty", Size: "small", TimeoutSec: 3600}, "")
	if err != nil {
		t.Fatal(err)
	}
	c, err := cl.ExecStream(ctx, "sandbox", sb.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if got := readPTY(t, c, Prompt); got != Prompt {
		t.Fatalf("first frame %q, want the prompt", got)
	}
	// Default size, then a resize, answered by stty size.
	keys(t, c, "stty size\r")
	if got := readPTY(t, c, "24 80\r\n"+Prompt); !strings.HasPrefix(got, "stty size\r\n") {
		t.Fatalf("echo then size: %q", got)
	}
	if err := c.Send(ExecFrame{Type: "resize", Rows: 40, Cols: 132}); err != nil {
		t.Fatal(err)
	}
	keys(t, c, "stty size\r")
	readPTY(t, c, "40 132\r\n"+Prompt)
	// A nonsense size is ignored.
	_ = c.Send(ExecFrame{Type: "resize", Rows: 0, Cols: 99999})
	keys(t, c, "stty size\r")
	readPTY(t, c, "40 132\r\n"+Prompt)

	// Raw echo with Backspace: "echx" + BS + "o hi" runs "echo hi".
	keys(t, c, "echx\x7fo hi\r")
	if got := readPTY(t, c, "hi\r\n"+Prompt); !strings.Contains(got, "\b \b") || !strings.HasPrefix(got, "echx") {
		t.Fatalf("backspace echo: %q", got)
	}
	// An arrow key's escape sequence isn't echoed or run.
	keys(t, c, "\x1b[A")
	keys(t, c, "echo ok\r")
	if got := readPTY(t, c, "ok\r\n"+Prompt); strings.Contains(got, "[A") {
		t.Fatalf("escape sequence echoed: %q", got)
	}
	// Ctrl-C drops the line and prints a fresh prompt.
	keys(t, c, "echo never\x03")
	if got := readPTY(t, c, "^C\r\n"+Prompt); strings.Contains(got, "never\r\n") {
		t.Fatalf("ctrl-c ran the line: %q", got)
	}
	// Output uses CRLF line ends.
	keys(t, c, "echo two lines\r")
	readPTY(t, c, "two lines\r\n"+Prompt)
	keys(t, c, "exit\r")
	for {
		fr, err := c.Recv()
		if err != nil {
			t.Fatal("no exit frame")
		}
		if fr.Type == "exit" {
			if fr.Code == nil || *fr.Code != 0 {
				t.Fatalf("exit %+v", fr)
			}
			break
		}
	}
}
