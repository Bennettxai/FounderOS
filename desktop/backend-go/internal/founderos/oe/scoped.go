package oe

// The per-scope OptimalEngine client (W12 §3.2, §3.10): every call resolves
// through platform.Clients, so a demo workspace's Brain always reaches the
// fake (its corpus per workspace) and real OE never sees demo traffic.
// Generated from the API interface; keep it in step.

import (
	"context"
	"encoding/json"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var _ = json.RawMessage(nil)

// Scoped is the install API modules use. key, when set, is a workspace's
// scoped key, applied to whichever client the call resolves to.
type Scoped struct {
	d    *platform.Deps
	real API
	fake API
	key  string
}

// For is the client ctx's scope resolves to (with the scoped key).
func (o *Scoped) For(ctx context.Context) API {
	c := o.fake
	if o.d != nil && !o.d.Clients.UseFake(ctx, "oe") {
		c = o.real
	}
	if o.key != "" {
		return c.WithKey(o.key)
	}
	return c
}

// Fake reports whether the install's client is the fake (FOS_FAKES=oe).
func (o *Scoped) Fake() bool { return o.d != nil && o.d.Clients.InstallFake("oe") }

// FakeFor reports whether ctx's calls reach the fake.
func (o *Scoped) FakeFor(ctx context.Context) bool {
	return o.d == nil || o.d.Clients.UseFake(ctx, "oe")
}

// WithKey returns a copy that authenticates with key.
func (o *Scoped) WithKey(key string) API {
	cp := *o
	cp.key = key
	return &cp
}

// Search resolves per call.
func (o *Scoped) Search(ctx context.Context, ws string, q SearchQuery) (SearchResult, error) {
	return o.For(ctx).Search(ctx, ws, q)
}

// Read resolves per call.
func (o *Scoped) Read(ctx context.Context, ws, uri, tier string) (ReadResult, error) {
	return o.For(ctx).Read(ctx, ws, uri, tier)
}

// Rag resolves per call.
func (o *Scoped) Rag(ctx context.Context, ws string, r RagRequest) (RagResult, error) {
	return o.For(ctx).Rag(ctx, ws, r)
}

// RagStream resolves per call.
func (o *Scoped) RagStream(ctx context.Context, ws string, r RagRequest, on func(RagEvent) error) (RagResult, error) {
	return o.For(ctx).RagStream(ctx, ws, r, on)
}

// Ingest resolves per call.
func (o *Scoped) Ingest(ctx context.Context, ws string, in IngestInput) (IngestResult, error) {
	return o.For(ctx).Ingest(ctx, ws, in)
}

// UploadAsset resolves per call.
func (o *Scoped) UploadAsset(ctx context.Context, ws, filename string, data []byte) (json.RawMessage, error) {
	return o.For(ctx).UploadAsset(ctx, ws, filename, data)
}

// Workspace resolves per call.
func (o *Scoped) Workspace(ctx context.Context, ws string) ([]Node, error) {
	return o.For(ctx).Workspace(ctx, ws)
}

// Graph resolves per call.
func (o *Scoped) Graph(ctx context.Context, ws string, limit, offset int) (Graph, error) {
	return o.For(ctx).Graph(ctx, ws, limit, offset)
}

// NodeFiles resolves per call.
func (o *Scoped) NodeFiles(ctx context.Context, ws, slug string) ([]FileNode, error) {
	return o.For(ctx).NodeFiles(ctx, ws, slug)
}

// CommitSession resolves per call.
func (o *Scoped) CommitSession(ctx context.Context, ws string, s SessionCommit) (json.RawMessage, error) {
	return o.For(ctx).CommitSession(ctx, ws, s)
}

// Health resolves per call.
func (o *Scoped) Health(ctx context.Context) (HealthReport, error) {
	return o.For(ctx).Health(ctx)
}

// Stats resolves per call.
func (o *Scoped) Stats(ctx context.Context, ws string) (Stats, error) {
	return o.For(ctx).Stats(ctx, ws)
}

// ClaimReview resolves per call.
func (o *Scoped) ClaimReview(ctx context.Context, ws string) (ClaimReview, error) {
	return o.For(ctx).ClaimReview(ctx, ws)
}

// Version resolves per call.
func (o *Scoped) Version(ctx context.Context) (VersionInfo, error) {
	return o.For(ctx).Version(ctx)
}

// CreateWorkspace resolves per call.
func (o *Scoped) CreateWorkspace(ctx context.Context, in CreateWorkspaceInput) (Workspace, error) {
	return o.For(ctx).CreateWorkspace(ctx, in)
}

// FindWorkspace resolves per call.
func (o *Scoped) FindWorkspace(ctx context.Context, externalID, slug string) (*Workspace, error) {
	return o.For(ctx).FindWorkspace(ctx, externalID, slug)
}

// MintKey resolves per call.
func (o *Scoped) MintKey(ctx context.Context, in MintKeyInput) (MintedKey, error) {
	return o.For(ctx).MintKey(ctx, in)
}
