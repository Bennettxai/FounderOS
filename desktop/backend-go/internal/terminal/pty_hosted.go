//go:build fos_hosted

package terminal

// FounderOS 2.1 W01-SEC-07d: the hosted build (-tags fos_hosted) has no host
// PTY. pty_host.go, which starts a shell on this machine, isn't compiled in;
// a session here can only be a workspace container (the container manager,
// which the hosted boot check refuses too) or nothing.

import "errors"

// ErrNoHostPTY is what a host-shell start answers in the hosted build.
var ErrNoHostPTY = errors.New("this server has no host shell (hosted build)")

// HostPTYBuilt reports whether this build can start a shell on the host.
const HostPTYBuilt = false

func startPTY(*Session) error { return ErrNoHostPTY }

// getDefaultWorkingDir is the container workspace, never the server's home.
func getDefaultWorkingDir() string { return "/workspace" }
