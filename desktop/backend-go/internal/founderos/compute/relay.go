package compute

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The exec and file relay (§5.4). Running a command on a machine that's
// already running is `write`; waking it first is `spend` (R3), so Exec
// refuses a sleeping machine with not_live and the caller wakes it through
// Wake (the spend gate) first.

// WorkspaceRoot is the only tree the relay reads and writes.
const WorkspaceRoot = "/workspace"

var errPathRefused = platform.BadRequest("path_refused", "Paths must stay under /workspace.")

// CleanPath checks a relay path: absolute, under /workspace, no traversal.
func CleanPath(p string) (string, error) {
	if p == "" || strings.ContainsRune(p, 0) || !strings.HasPrefix(p, "/") {
		return "", errPathRefused
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", errPathRefused
		}
	}
	c := path.Clean(p)
	if c != WorkspaceRoot && !strings.HasPrefix(c, WorkspaceRoot+"/") {
		return "", errPathRefused
	}
	return c, nil
}

func (s *Service) relayTarget(ctx context.Context, a Actor, id uuid.UUID) (*Computer, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if c.Kind == KindMac {
		return nil, platform.Conflict("wrong_kind", "Macs take work by pulling it, so FounderOS can't run commands on one.")
	}
	if err := s.mayOperate(a, c, "exec"); err != nil {
		return nil, err
	}
	if !s.configured(ctx) {
		return nil, platform.NotConfigured("FounderOS Compute", SetupHref)
	}
	if c.Status == StatusGone {
		return nil, platform.Conflict("state_conflict", "It was deleted.")
	}
	if c.Status != StatusRunning {
		return nil, platform.Conflict("not_live", fmt.Sprintf("%s is %s. Wake it first; waking it is a spend.", c.Name, strings.ToLower(c.StatusText)))
	}
	return c, nil
}

// Exec runs a command on a running cloud machine (M02 boot, M05 dispatch).
// Output is capped at 1 MB with a truncated flag.
func (s *Service) Exec(ctx context.Context, a Actor, id uuid.UUID, cmd string, timeoutSec int) (ExecResult, error) {
	if strings.TrimSpace(cmd) == "" || len(cmd) > ExecMaxCommand {
		return ExecResult{}, platform.BadRequest("invalid_command", "A command is 1 to 4,000 characters.")
	}
	if timeoutSec == 0 {
		timeoutSec = 60
	}
	if timeoutSec < 1 || timeoutSec > ExecMaxTimeout {
		return ExecResult{}, platform.BadRequest("invalid_timeout", "timeout_sec is 1 to 600.")
	}
	c, err := s.relayTarget(ctx, a, id)
	if err != nil {
		return ExecResult{}, err
	}
	start := time.Now()
	r, err := s.exec(ctx, c, cmd, timeoutSec)
	if err != nil {
		return ExecResult{}, providerError(err)
	}
	out := capOutput(r, ExecMaxOutput)
	out.DurationMS = time.Since(start).Milliseconds()
	summary := cmd
	if len(summary) > 200 {
		summary = summary[:197] + "..."
	}
	_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.exec",
		SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("Ran a command on %s (exit %d).", c.Name, out.ExitCode),
		Data: map[string]any{"id": c.ID, "command": summary, "exit_code": out.ExitCode}})
	return out, nil
}

func (s *Service) exec(ctx context.Context, c *Computer, cmd string, timeoutSec int) (miosa.ExecResult, error) {
	if c.Kind == KindSandbox {
		return s.client().SandboxExec(ctx, *c.ProviderID, cmd, timeoutSec)
	}
	return s.client().Exec(ctx, *c.ProviderID, cmd, timeoutSec)
}

func capOutput(r miosa.ExecResult, limit int) ExecResult {
	out := ExecResult{ExitCode: r.ExitCode, Stdout: r.Stdout, Stderr: r.Stderr}
	if out.Stdout == "" && out.Stderr == "" && r.Output != "" {
		out.Stdout = r.Output
	}
	if len(out.Stdout) > limit {
		out.Stdout, out.Truncated = out.Stdout[:limit], true
	}
	if room := limit - len(out.Stdout); len(out.Stderr) > room {
		if room < 0 {
			room = 0
		}
		out.Stderr, out.Truncated = out.Stderr[:room], true
	}
	return out
}

// PutFile writes r to path on a running cloud machine. Writes go in 6 MB
// pieces (MIOSA takes at most 8 MB of base64 per write): a larger file is
// written as numbered parts, then joined on the machine.
func (s *Service) PutFile(ctx context.Context, a Actor, id uuid.UUID, p string, r io.Reader) (int64, error) {
	p, err := CleanPath(p)
	if err != nil {
		return 0, err
	}
	c, err := s.relayTarget(ctx, a, id)
	if err != nil {
		return 0, err
	}
	write := func(dst string, b []byte) error {
		if c.Kind == KindSandbox {
			return s.client().SandboxWriteFile(ctx, *c.ProviderID, dst, b)
		}
		return s.client().WriteFile(ctx, *c.ProviderID, dst, b)
	}
	buf := make([]byte, FilePieceBytes)
	var parts []string
	var total int64
	for i := 0; ; i++ {
		n, rerr := io.ReadFull(r, buf)
		if n > 0 {
			piece := buf[:n]
			total += int64(n)
			if i == 0 && rerr != nil { // the whole file fits in one piece
				if err := write(p, piece); err != nil {
					return 0, providerError(err)
				}
				return total, nil
			}
			part := fmt.Sprintf("%s.fospart.%04d", p, i)
			if err := write(part, append([]byte(nil), piece...)); err != nil {
				return 0, providerError(err)
			}
			parts = append(parts, part)
		}
		if errors.Is(rerr, io.EOF) || errors.Is(rerr, io.ErrUnexpectedEOF) {
			break
		}
		if rerr != nil {
			return 0, rerr
		}
	}
	if len(parts) == 0 {
		if err := write(p, []byte{}); err != nil {
			return 0, providerError(err)
		}
		return 0, nil
	}
	quoted := make([]string, len(parts))
	for i, part := range parts {
		quoted[i] = shellQuote(part)
	}
	cmd := "cat " + strings.Join(quoted, " ") + " > " + shellQuote(p) + " && rm -f " + strings.Join(quoted, " ")
	res, err := s.exec(ctx, c, cmd, 300)
	if err != nil {
		return 0, providerError(err)
	}
	if res.ExitCode != 0 {
		return 0, platform.UpstreamFailed("FounderOS Compute", fmt.Errorf("joining the file pieces exited %d: %s", res.ExitCode, Scrub(res.Stderr)))
	}
	return total, nil
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// GetFile reads a file from a running cloud machine.
func (s *Service) GetFile(ctx context.Context, a Actor, id uuid.UUID, p string) ([]byte, error) {
	p, err := CleanPath(p)
	if err != nil {
		return nil, err
	}
	c, err := s.relayTarget(ctx, a, id)
	if err != nil {
		return nil, err
	}
	var b []byte
	if c.Kind == KindSandbox {
		b, err = s.client().SandboxReadFile(ctx, *c.ProviderID, p)
	} else {
		b, err = s.client().ReadFile(ctx, *c.ProviderID, p)
	}
	if err != nil {
		return nil, providerError(err)
	}
	return bytes.Clone(b), nil
}

// ListFiles lists a directory under /workspace on a running cloud machine.
func (s *Service) ListFiles(ctx context.Context, a Actor, id uuid.UUID, p string) ([]FileEntry, error) {
	p, err := CleanPath(p)
	if err != nil {
		return nil, err
	}
	c, err := s.relayTarget(ctx, a, id)
	if err != nil {
		return nil, err
	}
	var items []miosa.FileEntry
	if c.Kind == KindSandbox {
		items, err = s.client().SandboxListFiles(ctx, *c.ProviderID, p)
	} else {
		items, err = s.client().ListFiles(ctx, *c.ProviderID, p)
	}
	if err != nil {
		return nil, providerError(err)
	}
	out := make([]FileEntry, 0, len(items))
	for _, f := range items {
		if _, err := CleanPath(f.Path); err != nil {
			continue
		}
		out = append(out, FileEntry{Name: f.Name, Path: f.Path, Size: f.Size, IsDir: f.IsDir})
	}
	return childrenOf(p, out), nil
}

// Files is the §5.4 relay for one machine and actor.
type Files struct {
	s  *Service
	a  Actor
	id uuid.UUID
}

// Files returns the file relay for a machine.
func (s *Service) Files(a Actor, id uuid.UUID) Files { return Files{s: s, a: a, id: id} }

// Put writes r to path.
func (f Files) Put(ctx context.Context, p string, r io.Reader) (int64, error) {
	return f.s.PutFile(ctx, f.a, f.id, p, r)
}

// Get reads path.
func (f Files) Get(ctx context.Context, p string) ([]byte, error) {
	return f.s.GetFile(ctx, f.a, f.id, p)
}

// List lists a directory.
func (f Files) List(ctx context.Context, p string) ([]FileEntry, error) {
	return f.s.ListFiles(ctx, f.a, f.id, p)
}
