package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/brain/fetch"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// Config is M07's own env (§6.8).
type Config struct {
	UploadMaxBytes   int64 // FOS_BRAIN_UPLOAD_MAX_MB, default 20
	URLFetchMaxBytes int64 // FOS_BRAIN_URL_FETCH_MAX_MB, default 5
	// Bundled is the packaged app's local server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1,
	// which Electron passes through to it): a loopback engine there is the
	// bundled one (W06-22).
	Bundled bool
}

// ConfigFrom reads Config with getenv (nil: os.Getenv).
func ConfigFrom(getenv func(string) string) Config {
	if getenv == nil {
		getenv = os.Getenv
	}
	mb := func(name string, def int64) int64 {
		if n, err := strconv.ParseInt(strings.TrimSpace(getenv(name)), 10, 64); err == nil && n > 0 && n <= 1024 {
			return n << 20
		}
		return def << 20
	}
	return Config{UploadMaxBytes: mb("FOS_BRAIN_UPLOAD_MAX_MB", 20), URLFetchMaxBytes: mb("FOS_BRAIN_URL_FETCH_MAX_MB", 5),
		Bundled: strings.TrimSpace(getenv("FOUNDEROS_ENABLE_LOCAL_BACKEND")) == "1"}
}

// Service is M07's backend.
type Service struct {
	d   *platform.Deps
	cfg Config
	res *resolver

	// FetchPolicy decides which resolved IPs a website ingest may dial
	// (nil: fetch.Public). Tests allow their httptest server here;
	// production never sets it.
	FetchPolicy fetch.Policy

	asks *askHub
	jobs sync.WaitGroup
}

type depKey struct{}

// Attach builds the service on d (founderos.Build calls it).
func Attach(d *platform.Deps) *Service {
	s := &Service{d: d, cfg: ConfigFrom(nil), res: newResolver(), asks: newAskHub()}
	d.Clients.MustRegister("fetch", platform.ClientSpec{Real: func() any { return fetch.Func(fetch.Fetch) }, Fake: func() any { return fetch.Func(fetch.Fake) }})
	d.Provide(depKey{}, s)
	registerKnowledgeView(d, s)
	registerBrainViews(d, s)
	s.useEvents() // 2.2 B: K6's refresh and Replay's nodes (events_b.go)
	return s
}

// fetchPage reads a URL through the reader ctx's scope resolves to.
func (s *Service) fetchPage(ctx context.Context, raw string, o fetch.Options) (fetch.Page, error) {
	if f, ok := s.d.Clients.Resolve(ctx, "fetch").(fetch.Func); ok && f != nil {
		return f(ctx, raw, o)
	}
	return fetch.Fake(ctx, raw, o)
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// SetConfig replaces the env config (tests).
func (s *Service) SetConfig(c Config) { s.cfg = c }

// Wait blocks until background ingests and asks finish (tests, shutdown).
func (s *Service) Wait() { s.jobs.Wait() }

// ---- state gates ----

// requireLive answers with the honest refusal when the brain isn't live:
// 503 not_configured for none, 502 oe_failed for snapshot and down.
func (s *Service) requireLive(ctx context.Context) (*reading, error) {
	r, err := s.read(ctx)
	if err != nil {
		return nil, err
	}
	switch r.state.State {
	case StateLive:
		return r, nil
	case StateNone:
		return nil, platform.NotConfigured("The brain (OptimalEngine)", SetupOE)
	case StateSnapshot:
		return nil, &platform.Error{Status: 502, Code: "oe_failed",
			Message: "The brain is unreachable; showing a snapshot from " + ageText(r.state.AgeS) + ".", Detail: map[string]any{"state": r.state.State, "error": r.state.Error}}
	default:
		msg := "The brain is down."
		if r.state.Error != nil && *r.state.Error != "" {
			msg = "The brain is down: " + *r.state.Error
		}
		return nil, &platform.Error{Status: 502, Code: "oe_failed", Message: msg, Detail: map[string]any{"state": r.state.State}}
	}
}

// ageText is a snapshot's age in words.
func ageText(age *int64) string {
	if age == nil {
		return "an unknown time ago"
	}
	d := time.Duration(*age) * time.Second
	switch {
	case d < time.Minute:
		return "under a minute ago"
	case d < time.Hour:
		return fmt.Sprintf("%d min ago", int(d.Minutes()))
	default:
		return fmt.Sprintf("%d h ago", int(d.Hours()))
	}
}

// oeFail maps an OE call's error to §5: OE failures are 502 oe_failed with
// OE's message; a missing link is 503 not_configured; not found stays 404.
func oeFail(err error) error {
	if err == nil {
		return nil
	}
	var pe *platform.Error
	if errors.As(err, &pe) {
		switch {
		case pe.Status == 503 && pe.Code == "not_configured":
			cp := *pe
			cp.Setup = SetupOE
			return &cp
		case pe.Status == 404 || pe.Status == 400 || pe.Status == 413 || pe.Status == 415 || pe.Status == 422:
			return pe
		}
		return &platform.Error{Status: 502, Code: "oe_failed", Message: pe.Message, Detail: pe.Detail, Cause: pe}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return &platform.Error{Status: 502, Code: "oe_failed", Message: "OptimalEngine didn't answer in time.", Cause: err}
	}
	if errors.Is(err, context.Canceled) {
		return err
	}
	return &platform.Error{Status: 502, Code: "oe_failed", Message: "OptimalEngine failed: " + err.Error(), Cause: err}
}

// meterOE writes one kind=oe usage row (cost unknown, never guessed).
func (s *Service) meterOE(ctx context.Context, op string, calls int) {
	if calls <= 0 || s.d.DB == nil {
		return
	}
	sc, _ := platform.ScopeFrom(ctx)
	e := platform.UsageEvent{Kind: platform.UsageOE, Quantity: float64(calls), Unit: "call", Module: Module, UserID: sc.UserID,
		Provider: "optimalengine", ProviderRef: op}
	var err error
	if u := usage.From(s.d); u != nil {
		_, err = u.Record(ctx, e)
	} else {
		_, err = s.d.Spend.Record(ctx, e)
	}
	if err != nil {
		s.d.Log.Warn("fos brain: oe usage row", "err", err)
	}
}

// ---- search and read (§6.4) ----

// Search is GET /brain/search. An empty query answers nothing without
// calling OE.
func (s *Service) Search(ctx context.Context, q string, limit int) (SearchResult, error) {
	q = strings.TrimSpace(q)
	out := SearchResult{Query: q, Results: []Citation{}}
	if limit <= 0 {
		limit = 8
	}
	if q == "" {
		r, err := s.read(ctx)
		if err == nil {
			out.KeywordOnly = r.state.KeywordOnly
		}
		return out, nil
	}
	r, err := s.requireLive(ctx)
	if err != nil {
		return out, err
	}
	out.KeywordOnly = r.state.KeywordOnly
	api, ws, err := s.conn(ctx)
	if err != nil {
		return out, oeFail(err)
	}
	mode := "auto"
	if r.state.KeywordOnly {
		mode = "lexical" // hybrid is never requested while the embedder is down
	}
	var res oe.SearchResult
	calls := 0
	for attempt := 0; attempt < 2; attempt++ {
		c, cancel := context.WithTimeout(ctx, CallTimeout)
		res, err = api.Search(c, ws, oe.SearchQuery{Q: q, Limit: limit, Mode: mode, Content: "snippet"})
		cancel()
		calls++
		e := oe.ErrorOf(err)
		if attempt == 0 && e != nil && e.Status == 503 {
			wait := e.RetryAfter
			if wait > 2*time.Second {
				wait = 2 * time.Second
			}
			select {
			case <-time.After(wait):
			case <-ctx.Done():
				return out, ctx.Err()
			}
			continue
		}
		break
	}
	s.meterOE(ctx, "search", calls)
	if err != nil {
		return out, oeFail(err)
	}
	for _, h := range res.Results {
		if h.Inherited {
			out.InheritedHidden++ // no org sections in this run (§10)
			continue
		}
		out.Results = append(out.Results, Citation{URI: h.URI, Title: titleOr(h.Title, h.URI), L0Abstract: h.L0Abstract, Score: h.Score, WorkspaceID: h.WorkspaceID})
	}
	out.Total = len(out.Results)
	var pg struct {
		Total *int `json:"total"`
	}
	if json.Unmarshal(res.Pagination, &pg) == nil && pg.Total != nil {
		out.Total = *pg.Total - out.InheritedHidden
		if out.Total < len(out.Results) {
			out.Total = len(out.Results)
		}
	}
	return out, nil
}

// titleOr is a hit's title, else the last segment of its uri.
func titleOr(title, uri string) string {
	if t := strings.TrimSpace(title); t != "" {
		return t
	}
	u := strings.TrimRight(uri, "/")
	if i := strings.LastIndex(u, "/"); i >= 0 {
		u = u[i+1:]
	}
	return strings.TrimSuffix(u, ".md")
}

// Read is GET /brain/read: it reports the tier OE served, honestly.
func (s *Service) Read(ctx context.Context, uri, tier string) (ReadResult, error) {
	uri = strings.TrimSpace(uri)
	if uri == "" {
		return ReadResult{}, platform.BadRequest("uri_required", "Say which item to read (uri).")
	}
	if tier == "" {
		tier = "full"
	}
	if tier != "l0" && tier != "l1" && tier != "full" {
		return ReadResult{}, platform.BadRequest("invalid_tier", "tier is l0, l1 or full.")
	}
	if _, err := s.requireLive(ctx); err != nil {
		return ReadResult{}, err
	}
	api, ws, err := s.conn(ctx)
	if err != nil {
		return ReadResult{}, oeFail(err)
	}
	c, cancel := context.WithTimeout(ctx, CallTimeout)
	rr, err := api.Read(c, ws, uri, tier)
	cancel()
	s.meterOE(ctx, "read", 1)
	if err != nil {
		return ReadResult{}, oeFail(err)
	}
	var extra struct {
		Genre      *string `json:"genre"`
		Node       *string `json:"node"`
		ModifiedAt *string `json:"modified_at"`
	}
	_ = json.Unmarshal(rr.Raw, &extra)
	served := rr.ServedTier
	if served == "" {
		served = rr.Tier
	}
	if served == "" {
		served = tier
	}
	return ReadResult{URI: orStr(rr.URI, uri), Title: titleOr(rr.Title, orStr(rr.URI, uri)), Content: rr.Text, ServedTier: served, RequestedTier: tier,
		Genre: extra.Genre, Node: extra.Node, ModifiedAt: extra.ModifiedAt}, nil
}

func orStr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// ---- nodes, files, stats (§3.3) ----

// Nodes is GET /brain/nodes: the OE node forest, plus every node that holds
// contexts but has no row in it (W06-48). The engine's /api/workspace lists
// only its nodes table, and a note ingested without a node lands in "inbox",
// which isn't there; /api/graph's node summary counts contexts by node, so
// those nodes come from it, at the top level, and Files can open them.
func (s *Service) Nodes(ctx context.Context) ([]NodeItem, error) {
	if _, err := s.requireLive(ctx); err != nil {
		return nil, err
	}
	api, ws, err := s.conn(ctx)
	if err != nil {
		return nil, oeFail(err)
	}
	var (
		wg         sync.WaitGroup
		nodes      []oe.Node
		g          oe.Graph
		nErr, gErr error
	)
	cNode, cancelNode := context.WithTimeout(ctx, CallTimeout)
	defer cancelNode()
	cGraph, cancelGraph := context.WithTimeout(ctx, CallTimeout)
	defer cancelGraph()
	wg.Add(2)
	go func() { defer wg.Done(); nodes, nErr = api.Workspace(cNode, ws) }()
	go func() { defer wg.Done(); g, gErr = api.Graph(cGraph, ws, 1, 0) }()
	wg.Wait()
	s.meterOE(ctx, "workspace", 1)
	s.meterOE(ctx, "graph_nodes", 1)
	if nErr != nil {
		return nil, oeFail(nErr)
	}
	out := make([]NodeItem, 0, len(nodes))
	listed := map[string]bool{}
	for _, n := range nodes {
		out = append(out, NodeItem{ID: n.ID, Slug: n.Slug, Name: orStr(n.Name, n.Slug), Kind: n.Kind, ParentID: n.ParentID, SignalCount: n.SignalCount})
		listed[n.Slug] = true
	}
	if gErr != nil {
		// The forest still answers; the unlisted nodes wait for the next open.
		s.d.Log.Info("fos brain: graph node summary read failed", "err", gErr)
		return out, nil
	}
	return append(out, unlistedNodes(g.Nodes, listed)...), nil
}

// unlistedNodes reads /api/graph's node summary ([{node, context_count}])
// and returns, by slug, each node with contexts that the forest left out.
func unlistedNodes(raw json.RawMessage, listed map[string]bool) []NodeItem {
	var summary []struct {
		Node         string `json:"node"`
		ContextCount int    `json:"context_count"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &summary) != nil {
		return nil
	}
	out := []NodeItem{}
	for _, n := range summary {
		slug := strings.TrimSpace(n.Node)
		if slug == "" || listed[slug] || n.ContextCount <= 0 {
			continue
		}
		listed[slug] = true
		out = append(out, NodeItem{ID: slug, Slug: slug, Name: nodeName(slug), Kind: "node", SignalCount: n.ContextCount})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Slug < out[j].Slug })
	return out
}

// nodeName is a slug as a name: "inbox" is "Inbox", "sales-ops" "Sales ops".
func nodeName(slug string) string {
	n := strings.NewReplacer("-", " ", "_", " ").Replace(slug)
	if n == "" {
		return slug
	}
	return strings.ToUpper(n[:1]) + n[1:]
}

// NodeFiles is GET /brain/nodes/:slug/files.
func (s *Service) NodeFiles(ctx context.Context, slug string) ([]FileItem, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" || len(slug) > 200 {
		return nil, platform.BadRequest("invalid_slug", "That node slug isn't valid.")
	}
	if _, err := s.requireLive(ctx); err != nil {
		return nil, err
	}
	api, ws, err := s.conn(ctx)
	if err != nil {
		return nil, oeFail(err)
	}
	c, cancel := context.WithTimeout(ctx, CallTimeout)
	files, err := api.NodeFiles(c, ws, slug)
	cancel()
	s.meterOE(ctx, "node_files", 1)
	if err != nil {
		return nil, oeFail(err)
	}
	return convertFiles(files), nil
}

func convertFiles(in []oe.FileNode) []FileItem {
	out := make([]FileItem, 0, len(in))
	for _, f := range in {
		item := FileItem{Name: f.Name, Path: f.Path, IsDir: f.IsDir, Size: f.Size}
		if len(f.Children) > 0 {
			item.Children = convertFiles(f.Children)
		}
		out = append(out, item)
	}
	return out
}

// StatsFor is GET /brain/stats: live counts, the snapshot's while the
// brain is unreachable, and null for any read that failed (never 0).
func (s *Service) StatsFor(ctx context.Context) (Stats, State, error) {
	r, err := s.read(ctx)
	if err != nil {
		return Stats{}, State{}, err
	}
	if r.state.State == StateNone {
		return Stats{}, r.state, platform.NotConfigured("The brain (OptimalEngine)", SetupOE)
	}
	return r.stats, r.state, nil
}
