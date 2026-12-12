package miosa

// Code below is the per-scope MIOSA client (W12 §3.2): every call resolves
// through platform.Clients, so a demo workspace always reaches the fake and
// a real workspace the REST client (or the fake under FOS_FAKES=miosa).
// Written by scripts from the Client interface; keep it in step with it.

import (
	"context"
	"encoding/json"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var _ = json.RawMessage(nil)

// Scoped is the Client modules get from From: it picks per call.
type Scoped struct {
	d    *platform.Deps
	real Client
	fake *Fake
	fc   Client
}

// NewScoped builds the switch over real and the fake.
func NewScoped(d *platform.Deps, real Client, fake *Fake) *Scoped {
	return &Scoped{d: d, real: real, fake: fake, fc: fake.Client()}
}

// For is the client ctx's scope resolves to.
func (s *Scoped) For(ctx context.Context) Client {
	if c, ok := s.d.Clients.Resolve(ctx, "miosa").(Client); ok && c != nil {
		return c
	}
	return s.fc
}

// Fake reports whether the install-wide client is the fake (FOS_FAKES).
func (s *Scoped) Fake() bool { return s.d.Clients.InstallFake("miosa") }

// FakeFor reports whether ctx's calls reach the fake (a demo scope, or FOS_FAKES).
func (s *Scoped) FakeFor(ctx context.Context) bool { return s.d.Clients.UseFake(ctx, "miosa") }

// TheFake is the fake behind the switch.
func (s *Scoped) TheFake() *Fake { return s.fake }

// Real is the install's real client.
func (s *Scoped) Real() Client { return s.real }

// Health resolves per call.
func (s *Scoped) Health(ctx context.Context) platform.ServiceHealth {
	return s.For(ctx).Health(ctx)
}

// ListComputers resolves per call.
func (s *Scoped) ListComputers(ctx context.Context) ([]Computer, error) {
	return s.For(ctx).ListComputers(ctx)
}

// GetComputer resolves per call.
func (s *Scoped) GetComputer(ctx context.Context, id string) (Computer, error) {
	return s.For(ctx).GetComputer(ctx, id)
}

// CreateComputer resolves per call.
func (s *Scoped) CreateComputer(ctx context.Context, in CreateComputerInput, idemKey string) (Computer, error) {
	return s.For(ctx).CreateComputer(ctx, in, idemKey)
}

// DeleteComputer resolves per call.
func (s *Scoped) DeleteComputer(ctx context.Context, id string) error {
	return s.For(ctx).DeleteComputer(ctx, id)
}

// StartComputer resolves per call.
func (s *Scoped) StartComputer(ctx context.Context, id, idemKey string) error {
	return s.For(ctx).StartComputer(ctx, id, idemKey)
}

// StopComputer resolves per call.
func (s *Scoped) StopComputer(ctx context.Context, id string) error {
	return s.For(ctx).StopComputer(ctx, id)
}

// RestartComputer resolves per call.
func (s *Scoped) RestartComputer(ctx context.Context, id, idemKey string) error {
	return s.For(ctx).RestartComputer(ctx, id, idemKey)
}

// ResizeComputer resolves per call.
func (s *Scoped) ResizeComputer(ctx context.Context, id, size, idemKey string) (Computer, error) {
	return s.For(ctx).ResizeComputer(ctx, id, size, idemKey)
}

// ComputerEmbed resolves per call.
func (s *Scoped) ComputerEmbed(ctx context.Context, id string) (Embed, error) {
	return s.For(ctx).ComputerEmbed(ctx, id)
}

// ComputerStreamToken resolves per call.
func (s *Scoped) ComputerStreamToken(ctx context.Context, id string) (StreamToken, error) {
	return s.For(ctx).ComputerStreamToken(ctx, id)
}

// ListSandboxes resolves per call.
func (s *Scoped) ListSandboxes(ctx context.Context) ([]Sandbox, error) {
	return s.For(ctx).ListSandboxes(ctx)
}

// GetSandbox resolves per call.
func (s *Scoped) GetSandbox(ctx context.Context, id string) (Sandbox, error) {
	return s.For(ctx).GetSandbox(ctx, id)
}

// CreateSandbox resolves per call.
func (s *Scoped) CreateSandbox(ctx context.Context, in CreateSandboxInput, idemKey string) (Sandbox, error) {
	return s.For(ctx).CreateSandbox(ctx, in, idemKey)
}

// PauseSandbox resolves per call.
func (s *Scoped) PauseSandbox(ctx context.Context, id string) error {
	return s.For(ctx).PauseSandbox(ctx, id)
}

// ResumeSandbox resolves per call.
func (s *Scoped) ResumeSandbox(ctx context.Context, id, idemKey string) error {
	return s.For(ctx).ResumeSandbox(ctx, id, idemKey)
}

// StopSandbox resolves per call.
func (s *Scoped) StopSandbox(ctx context.Context, id string) error {
	return s.For(ctx).StopSandbox(ctx, id)
}

// ExtendSandbox resolves per call.
func (s *Scoped) ExtendSandbox(ctx context.Context, id string, timeoutSec int, idemKey string) error {
	return s.For(ctx).ExtendSandbox(ctx, id, timeoutSec, idemKey)
}

// ResizeSandbox resolves per call.
func (s *Scoped) ResizeSandbox(ctx context.Context, id string, cpu, memoryMB int, idemKey string) (SandboxUsage, error) {
	return s.For(ctx).ResizeSandbox(ctx, id, cpu, memoryMB, idemKey)
}

// DeleteSandbox resolves per call.
func (s *Scoped) DeleteSandbox(ctx context.Context, id string) error {
	return s.For(ctx).DeleteSandbox(ctx, id)
}

// SandboxUsage resolves per call.
func (s *Scoped) SandboxUsage(ctx context.Context, id string) (SandboxUsage, error) {
	return s.For(ctx).SandboxUsage(ctx, id)
}

// Exec resolves per call.
func (s *Scoped) Exec(ctx context.Context, computerID, command string, timeoutSec int) (ExecResult, error) {
	return s.For(ctx).Exec(ctx, computerID, command, timeoutSec)
}

// ExecPython resolves per call.
func (s *Scoped) ExecPython(ctx context.Context, computerID, code string, timeoutSec int) (ExecResult, error) {
	return s.For(ctx).ExecPython(ctx, computerID, code, timeoutSec)
}

// SandboxExec resolves per call.
func (s *Scoped) SandboxExec(ctx context.Context, sandboxID, command string, timeoutSec int) (ExecResult, error) {
	return s.For(ctx).SandboxExec(ctx, sandboxID, command, timeoutSec)
}

// ListFiles resolves per call.
func (s *Scoped) ListFiles(ctx context.Context, computerID, path string) ([]FileEntry, error) {
	return s.For(ctx).ListFiles(ctx, computerID, path)
}

// WriteFile resolves per call.
func (s *Scoped) WriteFile(ctx context.Context, computerID, path string, data []byte) error {
	return s.For(ctx).WriteFile(ctx, computerID, path, data)
}

// ReadFile resolves per call.
func (s *Scoped) ReadFile(ctx context.Context, computerID, path string) ([]byte, error) {
	return s.For(ctx).ReadFile(ctx, computerID, path)
}

// SandboxWriteFile resolves per call.
func (s *Scoped) SandboxWriteFile(ctx context.Context, sandboxID, path string, data []byte) error {
	return s.For(ctx).SandboxWriteFile(ctx, sandboxID, path, data)
}

// SandboxListFiles resolves per call.
func (s *Scoped) SandboxListFiles(ctx context.Context, sandboxID, path string) ([]FileEntry, error) {
	return s.For(ctx).SandboxListFiles(ctx, sandboxID, path)
}

// SandboxReadFile resolves per call.
func (s *Scoped) SandboxReadFile(ctx context.Context, sandboxID, path string) ([]byte, error) {
	return s.For(ctx).SandboxReadFile(ctx, sandboxID, path)
}

// CreditsBalance resolves per call.
func (s *Scoped) CreditsBalance(ctx context.Context) (CreditsBalance, error) {
	return s.For(ctx).CreditsBalance(ctx)
}

// CreditsUsage resolves per call.
func (s *Scoped) CreditsUsage(ctx context.Context) (CreditsUsage, error) {
	return s.For(ctx).CreditsUsage(ctx)
}

// CreditsTransactions resolves per call.
func (s *Scoped) CreditsTransactions(ctx context.Context, page, perPage int) ([]Transaction, error) {
	return s.For(ctx).CreditsTransactions(ctx, page, perPage)
}

// UsageSummary resolves per call.
func (s *Scoped) UsageSummary(ctx context.Context) (UsageSummary, error) {
	return s.For(ctx).UsageSummary(ctx)
}

// UsageSessions resolves per call.
func (s *Scoped) UsageSessions(ctx context.Context, computerID, cursor string, limit int) (SessionsPage, error) {
	return s.For(ctx).UsageSessions(ctx, computerID, cursor, limit)
}

// UpdateComputer resolves per call.
func (s *Scoped) UpdateComputer(ctx context.Context, id string, name *string, metadata map[string]string) (Computer, error) {
	return s.For(ctx).UpdateComputer(ctx, id, name, metadata)
}

// UpdateSandbox resolves per call.
func (s *Scoped) UpdateSandbox(ctx context.Context, id string, metadata map[string]string) (Sandbox, error) {
	return s.For(ctx).UpdateSandbox(ctx, id, metadata)
}

// GetAutoStop resolves per call.
func (s *Scoped) GetAutoStop(ctx context.Context, id string) (int, error) {
	return s.For(ctx).GetAutoStop(ctx, id)
}

// SetAutoStop resolves per call.
func (s *Scoped) SetAutoStop(ctx context.Context, id string, seconds int) error {
	return s.For(ctx).SetAutoStop(ctx, id, seconds)
}

// ResizeSandboxWith resolves per call.
func (s *Scoped) ResizeSandboxWith(ctx context.Context, id string, in ResizeSandboxInput, idemKey string) (ResizeResult, error) {
	return s.For(ctx).ResizeSandboxWith(ctx, id, in, idemKey)
}

// Sizes resolves per call.
func (s *Scoped) Sizes(ctx context.Context) (json.RawMessage, error) {
	return s.For(ctx).Sizes(ctx)
}

// Pricing resolves per call.
func (s *Scoped) Pricing(ctx context.Context) (json.RawMessage, error) {
	return s.For(ctx).Pricing(ctx)
}

// Templates resolves per call.
func (s *Scoped) Templates(ctx context.Context) (json.RawMessage, error) {
	return s.For(ctx).Templates(ctx)
}

// ExecStream resolves per call.
func (s *Scoped) ExecStream(ctx context.Context, kind, id string) (ExecConn, error) {
	return s.For(ctx).ExecStream(ctx, kind, id)
}

// RegisterWebhook resolves per call.
func (s *Scoped) RegisterWebhook(ctx context.Context, url string, events []string, secret, idemKey string) error {
	return s.For(ctx).RegisterWebhook(ctx, url, events, secret, idemKey)
}

// ListHosts resolves per call.
func (s *Scoped) ListHosts(ctx context.Context) ([]Host, error) {
	return s.For(ctx).ListHosts(ctx)
}

// RegisterHost resolves per call.
func (s *Scoped) RegisterHost(ctx context.Context, in RegisterHostInput, idemKey string) (Host, error) {
	return s.For(ctx).RegisterHost(ctx, in, idemKey)
}

// DeleteHost resolves per call.
func (s *Scoped) DeleteHost(ctx context.Context, id string) error {
	return s.For(ctx).DeleteHost(ctx, id)
}
