//go:build fos_hosted

package terminal

import (
	"errors"
	"testing"
)

// In the hosted build itself, a host shell can't start and the default
// working directory is the container's, never the server user's home.
func TestHostedBuildRefusesHostPTY(t *testing.T) {
	if HostPTYBuilt {
		t.Fatal("HostPTYBuilt in the hosted build")
	}
	s := &Session{Shell: "zsh", Cols: 80, Rows: 24}
	if err := startPTY(s); !errors.Is(err, ErrNoHostPTY) || s.PTY != nil || s.Cmd != nil {
		t.Fatalf("startPTY in the hosted build: %v (pty %v, cmd %v)", err, s.PTY, s.Cmd)
	}
	if d := getDefaultWorkingDir(); d != "/workspace" {
		t.Fatalf("default working dir %q", d)
	}
}
