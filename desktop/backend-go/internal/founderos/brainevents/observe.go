package brainevents

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/oe"
)

// CoreNode is the graph's core ring: a knowledge.* event's target when the
// operation named no single document (B §7.5: the pulse falls back to it).
const CoreNode = "core"

// Observed is the OE client decorator (B-56): every OptimalEngine call
// FounderOS makes goes through it (Attach wraps the install client; WithKey
// keeps the wrapper). It emits, after a call succeeds:
//   - knowledge.read for Search (op search), Read (read), Rag and RagStream
//     (ask), only under an actor (WithActor): system reads (the refresh,
//     Coverage, the probe) read on nobody's behalf and emit nothing;
//   - knowledge.write (ingest) for an Ingest OE indexed (a signal id came
//     back) and an UploadAsset it took;
//   - knowledge.write (session_commit) for a CommitSession it took.
//
// A failed call emits nothing.
type Observed struct {
	inner oe.API
	s     *Service
}

var _ oe.API = (*Observed)(nil)

// Observe wraps api (an Observed stays as it is).
func Observe(api oe.API, s *Service) oe.API {
	if api == nil {
		return nil
	}
	if o, ok := api.(*Observed); ok {
		return o
	}
	return &Observed{inner: api, s: s}
}

// Inner is the wrapped client (tests).
func (o *Observed) Inner() oe.API { return o.inner }

func pageNode(id string) string { return "kp:" + id }

func (o *Observed) read(ctx context.Context, op string, t *Target) {
	if _, ok := actorFrom(ctx); !ok {
		return
	}
	if t == nil || (t.URI == "" && t.Node == "") {
		t = &Target{Node: CoreNode}
	}
	o.s.Emit(ctx, Event{Type: KnowledgeRead, Op: op, Target: t})
}

func (o *Observed) write(ctx context.Context, kind string, t *Target) {
	if t == nil || (t.URI == "" && t.Node == "") {
		t = &Target{Node: CoreNode}
	}
	o.s.Emit(ctx, Event{Type: KnowledgeWrite, Kind: kind, Target: t})
}

func uriTarget(uri string) *Target {
	uri = strings.TrimSpace(uri)
	if uri == "" || len([]rune(uri)) > 2048 {
		return nil
	}
	return &Target{URI: uri}
}

func nodeTarget(id string) *Target {
	id = strings.TrimSpace(id)
	if id == "" || len([]rune(id)) > 500 {
		return nil
	}
	return &Target{Node: pageNode(id)}
}

// rawTarget reads a write's target from OE's raw answer: its uri, else its
// signal (or asset) id as the page node.
func rawTarget(raw json.RawMessage) *Target {
	var r struct {
		URI      string `json:"uri"`
		SignalID string `json:"signal_id"`
		AssetID  string `json:"asset_id"`
		ID       string `json:"id"`
	}
	_ = json.Unmarshal(raw, &r)
	if t := uriTarget(r.URI); t != nil {
		return t
	}
	for _, id := range []string{r.SignalID, r.AssetID, r.ID} {
		if t := nodeTarget(id); t != nil {
			return t
		}
	}
	return nil
}

func (o *Observed) Fake() bool { return o.inner.Fake() }

func (o *Observed) WithKey(key string) oe.API { return Observe(o.inner.WithKey(key), o.s) }

func (o *Observed) Search(ctx context.Context, ws string, q oe.SearchQuery) (oe.SearchResult, error) {
	r, err := o.inner.Search(ctx, ws, q)
	if err == nil {
		var t *Target
		if len(r.Results) > 0 {
			t = uriTarget(r.Results[0].URI)
		}
		o.read(ctx, OpSearch, t)
	}
	return r, err
}

func (o *Observed) Read(ctx context.Context, ws, uri, tier string) (oe.ReadResult, error) {
	r, err := o.inner.Read(ctx, ws, uri, tier)
	if err == nil {
		t := uriTarget(r.URI)
		if t == nil {
			t = uriTarget(uri)
		}
		o.read(ctx, OpRead, t)
	}
	return r, err
}

func ragTarget(r oe.RagResult) *Target {
	if len(r.Envelope.Sources) > 0 {
		return uriTarget(r.Envelope.Sources[0])
	}
	return nil
}

func (o *Observed) Rag(ctx context.Context, ws string, req oe.RagRequest) (oe.RagResult, error) {
	r, err := o.inner.Rag(ctx, ws, req)
	if err == nil {
		o.read(ctx, OpAsk, ragTarget(r))
	}
	return r, err
}

func (o *Observed) RagStream(ctx context.Context, ws string, req oe.RagRequest, on func(oe.RagEvent) error) (oe.RagResult, error) {
	r, err := o.inner.RagStream(ctx, ws, req, on)
	if err == nil {
		o.read(ctx, OpAsk, ragTarget(r))
	}
	return r, err
}

func (o *Observed) Ingest(ctx context.Context, ws string, in oe.IngestInput) (oe.IngestResult, error) {
	r, err := o.inner.Ingest(ctx, ws, in)
	if err == nil && r.SignalID != "" {
		o.write(ctx, WriteIngest, nodeTarget(r.SignalID))
	}
	return r, err
}

func (o *Observed) UploadAsset(ctx context.Context, ws, filename string, data []byte) (json.RawMessage, error) {
	r, err := o.inner.UploadAsset(ctx, ws, filename, data)
	if err == nil {
		o.write(ctx, WriteIngest, rawTarget(r))
	}
	return r, err
}

func (o *Observed) CommitSession(ctx context.Context, ws string, sc oe.SessionCommit) (json.RawMessage, error) {
	r, err := o.inner.CommitSession(ctx, ws, sc)
	if err == nil {
		o.write(ctx, WriteSessionCommit, rawTarget(r))
	}
	return r, err
}

// The rest pass through: they read or manage the engine, not knowledge an
// agent asked for.

func (o *Observed) Workspace(ctx context.Context, ws string) ([]oe.Node, error) {
	return o.inner.Workspace(ctx, ws)
}

func (o *Observed) Graph(ctx context.Context, ws string, limit, offset int) (oe.Graph, error) {
	return o.inner.Graph(ctx, ws, limit, offset)
}

func (o *Observed) NodeFiles(ctx context.Context, ws, slug string) ([]oe.FileNode, error) {
	return o.inner.NodeFiles(ctx, ws, slug)
}

func (o *Observed) Health(ctx context.Context) (oe.HealthReport, error) { return o.inner.Health(ctx) }

func (o *Observed) Stats(ctx context.Context, ws string) (oe.Stats, error) {
	return o.inner.Stats(ctx, ws)
}

func (o *Observed) ClaimReview(ctx context.Context, ws string) (oe.ClaimReview, error) {
	return o.inner.ClaimReview(ctx, ws)
}

func (o *Observed) Version(ctx context.Context) (oe.VersionInfo, error) { return o.inner.Version(ctx) }

func (o *Observed) CreateWorkspace(ctx context.Context, in oe.CreateWorkspaceInput) (oe.Workspace, error) {
	return o.inner.CreateWorkspace(ctx, in)
}

func (o *Observed) FindWorkspace(ctx context.Context, externalID, slug string) (*oe.Workspace, error) {
	return o.inner.FindWorkspace(ctx, externalID, slug)
}

func (o *Observed) MintKey(ctx context.Context, in oe.MintKeyInput) (oe.MintedKey, error) {
	return o.inner.MintKey(ctx, in)
}
