package compute

// T's two touches on the exec stream (spec/v3/workstreams/T-terminals.md
// §3.10, §3.11; items T-37 and T-40). M06's frames, roles and checks are
// unchanged:
//
//   - a stream opened with ?session=<id> names a cloud terminal session of
//     this workspace on this computer. T's hook checks the row; an unknown
//     or foreign id is not_found before the upgrade;
//   - on such a stream, when the machine has tmux, the shell starts inside
//     `tmux new -A -s fos-<session id>`, so a dropped stream reattaches to
//     the same shell (Q-T-10). Without tmux, a dropped stream ends the
//     session, and the first frame says so;
//   - every output frame of such a stream also goes, read-only and
//     unchanged, to T's view mirror (the tee). Nothing from a mirror ever
//     reaches the stream.

import (
	"context"
	"strings"
	"sync"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
)

// ExecSession is what T's hook answers for a session id.
type ExecSession struct {
	ID  uuid.UUID
	Tee func(miosa.ExecFrame) // output frames, read-only; nil for none
}

// ExecSessions checks a session id for a computer and returns its tee.
type ExecSessions func(ctx context.Context, computer, session uuid.UUID) (*ExecSession, error)

var execSessions sync.Map // *Service -> ExecSessions

// SetExecSessions installs T's hook (terminals.Attach).
func (s *Service) SetExecSessions(fn ExecSessions) {
	if s != nil {
		execSessions.Store(s, fn)
	}
}

func (s *Service) execSessions() ExecSessions {
	if v, ok := execSessions.Load(s); ok {
		return v.(ExecSessions)
	}
	return nil
}

// TmuxProbe prints fos-tmux-yes when tmux is on the machine's PATH, and
// fos-tmux-no otherwise. Its output is matched exactly.
const TmuxProbe = `if command -v tmux >/dev/null 2>&1; then echo fos-tmux-yes; else echo fos-tmux-no; fi`

// TmuxSession is the tmux session name for a terminal session.
func TmuxSession(id uuid.UUID) string { return "fos-" + id.String() }

// TmuxAttachLine is the line typed into a fresh stream's shell so it runs
// inside tmux: -A attaches when the session already exists (reattach after a
// drop) and creates it otherwise. The name is a uuid, so nothing in it needs
// quoting.
func TmuxAttachLine(id uuid.UUID) string { return "exec tmux new -A -s " + TmuxSession(id) + "\n" }

// NoTmuxNotice is the first frame on a stream whose machine has no tmux.
const NoTmuxNotice = "\r\nThis machine has no tmux, so if the connection drops this terminal ends.\r\n"

// HasTmux reads TmuxProbe's output.
func HasTmux(stdout string) bool {
	for _, l := range strings.Split(stdout, "\n") {
		if strings.TrimSpace(l) == "fos-tmux-yes" {
			return true
		}
	}
	return false
}

// WrapTmux runs the probe and, when tmux is there, types the attach line
// into the stream. It returns the notice frame to send first when tmux is
// absent (empty when it's there). The probe runs on the same computer over
// exec, never in the user's shell.
func WrapTmux(ctx context.Context, up miosa.ExecConn, probe func(context.Context, string) (string, error), session uuid.UUID) (string, error) {
	out, err := probe(ctx, TmuxProbe)
	if err != nil {
		return NoTmuxNotice, nil
	}
	if !HasTmux(out) {
		return NoTmuxNotice, nil
	}
	return "", up.Send(miosa.ExecFrame{Type: "stdin", Data: TmuxAttachLine(session)})
}
