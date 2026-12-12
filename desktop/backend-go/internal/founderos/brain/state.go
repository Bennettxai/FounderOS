package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Knowledge is the distilled OE part of the knowledge view (§6.3): every
// folder, at most 120 pages, the links between kept pages. It is what a
// snapshot stores.
type Knowledge struct {
	Host           string        `json:"host"`
	Folders        []KFolder     `json:"folders"`
	Pages          []KPage       `json:"pages"`
	Edges          []KEdge       `json:"edges"`
	Caps           graph.CapsHit `json:"caps"`
	LatestModified string        `json:"latest_modified"`
	TotalPages     int           `json:"total_pages"`
	// FolderCounts is contexts per folder slug over the whole read (W06), so
	// a snapshot still knows each department's file count.
	FolderCounts map[string]int `json:"folder_counts,omitempty"`
}

// KFolder is one OE workspace node.
type KFolder struct {
	Slug        string  `json:"slug"`
	Name        string  `json:"name"`
	Kind        string  `json:"kind"`
	ParentSlug  *string `json:"parent_slug"`
	SignalCount int     `json:"signal_count"`
}

// KPage is one OE context.
type KPage struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	URI        string `json:"uri"`
	Genre      string `json:"genre"`
	Abstract   string `json:"abstract"`
	ModifiedAt string `json:"modified_at"`
	Node       string `json:"node"`
	Links      int    `json:"links"`
	Words      int    `json:"words"`
}

// KEdge is one link between kept pages: related (shared entity) or cites.
type KEdge struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Kind   string `json:"kind"`
	Entity string `json:"entity,omitempty"`
}

// reading is one resolved OE state for a workspace.
type reading struct {
	state    State
	stats    Stats
	know     *Knowledge
	corpus   *corpus // W06: the whole read (nil with no read)
	version  string  // the engine's version from its last answer
	live     bool
	at       time.Time // when the read it uses was made
	probedAt time.Time // when OE was last asked
}

// resolver caches one reading per workspace (§6.2): a good read for the 60 s
// view TTL; after a failed probe, the same answer for 10 s.
type resolver struct {
	mu       sync.Mutex
	readings map[uuid.UUID]*reading
	flights  map[uuid.UUID]*flight
	probes   map[uuid.UUID]*probeWindow // W06-22: health-check latency per workspace
	seen     map[uuid.UUID]map[string]bool
}

type flight struct {
	done chan struct{}
	r    *reading
}

func newResolver() *resolver {
	return &resolver{readings: map[uuid.UUID]*reading{}, flights: map[uuid.UUID]*flight{}, probes: map[uuid.UUID]*probeWindow{},
		seen: map[uuid.UUID]map[string]bool{}}
}

// forget drops the workspace's cached reading (after an ingest).
func (s *Service) forget(ws uuid.UUID) {
	s.res.mu.Lock()
	delete(s.res.readings, ws)
	s.res.mu.Unlock()
}

// oeConfigured reports whether an engine is set up for the install.
func (s *Service) oeConfigured(ctx context.Context) bool {
	o := oe.From(s.d)
	return o != nil && o.ConfiguredFor(ctx)
}

// conn is the workspace's scoped OE client.
func (s *Service) conn(ctx context.Context) (oe.API, string, error) {
	l := links.From(s.d)
	if l == nil {
		return nil, "", platform.NotConfigured("OptimalEngine", SetupOE)
	}
	api, ws, err := l.OE(ctx)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "not_configured" {
			pe2 := *pe
			pe2.Setup = SetupOE
			return nil, "", &pe2
		}
		return nil, "", err
	}
	return api, ws, nil
}

// State is the workspace's OE state (§3.5).
func (s *Service) State(ctx context.Context) (State, error) {
	r, err := s.read(ctx)
	if err != nil {
		return State{}, err
	}
	return r.state, nil
}

// read returns the workspace's reading, probing OE when the cached one is
// due (single flight per workspace).
func (s *Service) read(ctx context.Context) (*reading, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	if !s.oeConfigured(ctx) {
		return &reading{state: State{State: StateNone, Degraded: []string{}, Warnings: []string{}, Release: json.RawMessage("null")}}, nil
	}
	now := s.d.Now()
	s.res.mu.Lock()
	if r := s.res.readings[sc.WorkspaceID]; r != nil {
		fresh := (r.live && now.Sub(r.probedAt) < ViewTTL) || (!r.live && now.Sub(r.probedAt) < ReprobeAfter)
		if fresh {
			s.res.mu.Unlock()
			return s.aged(r, now), nil
		}
	}
	if f := s.res.flights[sc.WorkspaceID]; f != nil {
		s.res.mu.Unlock()
		select {
		case <-f.done:
			return s.aged(f.r, s.d.Now()), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	f := &flight{done: make(chan struct{})}
	s.res.flights[sc.WorkspaceID] = f
	s.res.mu.Unlock()

	r := s.probe(context.WithoutCancel(ctx))
	s.res.mu.Lock()
	s.res.readings[sc.WorkspaceID] = r
	delete(s.res.flights, sc.WorkspaceID)
	s.res.mu.Unlock()
	f.r = r
	close(f.done)
	return s.aged(r, s.d.Now()), nil
}

// aged returns r with age_s as of now.
func (s *Service) aged(r *reading, now time.Time) *reading {
	cp := *r
	if !r.at.IsZero() && (r.state.State == StateLive || r.state.State == StateSnapshot) {
		age := int64(now.Sub(r.at).Seconds())
		if age < 0 {
			age = 0
		}
		cp.state.AgeS = &age
		at := r.at.UTC()
		cp.state.CapturedAt = &at
	}
	return &cp
}

// probe asks OE (§6.2): version, health with the key, then the reads. A good
// read writes the snapshot and is live; a failure falls back to a usable
// snapshot, else down.
func (s *Service) probe(ctx context.Context) *reading {
	now := s.d.Now()
	api, ws, err := s.conn(ctx)
	if err != nil {
		return s.fallback(ctx, now, err)
	}
	calls := 0
	cctx, cancel := context.WithTimeout(ctx, CallTimeout)
	ver, verr := api.Version(cctx)
	cancel()
	calls++
	version := ""
	if verr == nil {
		version = ver.Version
	}
	if verr != nil {
		if pe := platform.AsError(verr); pe.Code == "client_incompatible" {
			return s.fallback(ctx, now, verr)
		}
		// An engine without /api/version still answers health; the reads decide.
	} else if !oe.Compatible(ver.Version) {
		return s.fallback(ctx, now, &platform.Error{Status: 502, Code: "client_incompatible",
			Message: fmt.Sprintf("OptimalEngine %s is not compatible with this FounderOS (built for %s); update one of them.", ver.Version, oe.ClientVersion)})
	}
	cctx, cancel = context.WithTimeout(ctx, CallTimeout)
	started := s.d.Now()
	h, err := api.Health(cctx)
	cancel()
	calls++
	s.recordProbe(ctx, s.d.Now().Sub(started))
	if err != nil {
		return s.fallback(ctx, now, err)
	}
	if h.Status == "down" {
		return s.fallback(ctx, now, fmt.Errorf("OptimalEngine reports down: %s", strings.TrimSpace(string(h.Checks))))
	}
	st := State{State: StateLive, Degraded: stringList(h.Degraded), Warnings: stringList(h.Warnings), Release: h.Release}
	if len(st.Release) == 0 {
		st.Release = json.RawMessage("null")
	}
	for _, d := range st.Degraded {
		if strings.Contains(strings.ToLower(d), "embedder") {
			st.KeywordOnly = true
		}
	}

	// The reads, in parallel, 5 s each.
	var (
		wg               sync.WaitGroup
		nodes            []oe.Node
		g                oe.Graph
		stats            oe.Stats
		claims           oe.ClaimReview
		nErr, gErr       error
		statsErr, clmErr error
	)
	run := func(f func(context.Context)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c, cancel := context.WithTimeout(ctx, CallTimeout)
			defer cancel()
			f(c)
		}()
	}
	run(func(c context.Context) { nodes, nErr = api.Workspace(c, ws) })
	run(func(c context.Context) { g, gErr = api.Graph(c, ws, 0, 0) })
	run(func(c context.Context) { stats, statsErr = api.Stats(c, ws) })
	run(func(c context.Context) { claims, clmErr = api.ClaimReview(c, ws) })
	wg.Wait()
	calls += 4
	if nErr != nil {
		return s.fallback(ctx, now, nErr)
	}
	if gErr != nil {
		return s.fallback(ctx, now, gErr)
	}
	know, all, err := distil(nodes, g)
	if err != nil {
		return s.fallback(ctx, now, err)
	}
	know.Host = s.host()
	if version == "" {
		version = releaseVersion(st.Release)
	}
	r := &reading{state: st, know: know, corpus: all, version: version, live: true, at: now, probedAt: now}
	if statsErr == nil {
		r.stats.Signals, r.stats.Contexts, r.stats.Entities = stats.Signals, stats.Contexts, stats.Entities
		r.stats.Edges, r.stats.Memories = stats.Edges, stats.Memories
	} else {
		s.d.Log.Info("fos brain: stats read failed", "err", statsErr)
	}
	if clmErr == nil {
		p := claims.Pending()
		r.stats.ClaimsPending = &p
	} else {
		s.d.Log.Info("fos brain: claim review read failed", "err", clmErr)
	}
	s.meterOE(ctx, "state", calls)
	if err := s.saveSnapshot(ctx, h.Status, r); err != nil {
		s.d.Log.Warn("fos brain: snapshot write failed", "err", err)
	}
	s.learnedDiff(ctx, all)
	s.nodeDiff(ctx, all) // 2.2 B-58: node.* or graph.changed (events_b.go)
	return r
}

// fallback is a failed live read: a usable snapshot (§3.5), else down with
// the real error.
func (s *Service) fallback(ctx context.Context, now time.Time, cause error) *reading {
	msg := errorText(cause)
	snap, err := s.loadSnapshot(ctx)
	if err != nil {
		s.d.Log.Warn("fos brain: snapshot read failed", "err", err)
	}
	if snap != nil && now.Sub(snap.at) < SnapshotMaxAge && snap.signals != nil && *snap.signals > 0 {
		r := &reading{state: State{State: StateSnapshot, Degraded: snap.degraded, Warnings: snap.warnings, Release: snap.release, Error: &msg},
			stats: snap.stats, know: snap.know, corpus: corpusFromSnapshot(snap.know), version: releaseVersion(snap.release), at: snap.at, probedAt: now}
		return r
	}
	return &reading{state: State{State: StateDown, Degraded: []string{}, Warnings: []string{}, Release: json.RawMessage("null"), Error: &msg}, probedAt: now}
}

// errorText is the real error a person sees.
func errorText(err error) string {
	if err == nil {
		return ""
	}
	var pe *platform.Error
	if errors.As(err, &pe) {
		return pe.Message
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "OptimalEngine didn't answer within 5 s."
	}
	return err.Error()
}

// host is the OE host for the content key.
func (s *Service) host() string {
	u, err := url.Parse(s.d.Config.OE.URL)
	if err != nil || u.Host == "" {
		if o := oe.From(s.d); o != nil && o.FakeOE != nil {
			return "oe.fake"
		}
		return s.d.Config.OE.URL
	}
	return u.Host
}

// stringList reads a JSON list of strings (or of anything, as text).
func stringList(raw json.RawMessage) []string {
	out := []string{}
	if len(raw) == 0 {
		return out
	}
	var xs []any
	if json.Unmarshal(raw, &xs) == nil {
		for _, x := range xs {
			switch v := x.(type) {
			case string:
				out = append(out, v)
			default:
				b, _ := json.Marshal(v)
				out = append(out, string(b))
			}
		}
		return out
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) == nil {
		for k := range m {
			out = append(out, k)
		}
		sort.Strings(out)
	}
	return out
}

// OE's /api/graph shapes (research/05 §1.6, router.ex fetch_visual_edges).
type oeContext struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Node       string `json:"node"`
	Genre      string `json:"genre"`
	L0Abstract string `json:"l0_abstract"`
	URI        string `json:"uri"`
	ModifiedAt string `json:"modified_at"`
}

type oeEdge struct {
	Source   string   `json:"source"`
	Target   string   `json:"target"`
	Relation string   `json:"relation"`
	Entities []string `json:"entities"`
}

// distil builds Knowledge from the node forest and the graph (§6.3): caps
// 5,000 contexts, 20,000 edges and 200 entities (flagged), every folder,
// at most 120 pages by degree, then word count, then id. It also returns
// the whole read as a corpus (W06-16), which the brain views use.
func distil(nodes []oe.Node, g oe.Graph) (*Knowledge, *corpus, error) {
	var ctxs []oeContext
	if len(g.Contexts) > 0 {
		if err := json.Unmarshal(g.Contexts, &ctxs); err != nil {
			return nil, nil, platform.UpstreamFailed("OptimalEngine", fmt.Errorf("decode /api/graph contexts: %w", err))
		}
	}
	var edges []oeEdge
	if len(g.Edges) > 0 {
		if err := json.Unmarshal(g.Edges, &edges); err != nil {
			return nil, nil, platform.UpstreamFailed("OptimalEngine", fmt.Errorf("decode /api/graph edges: %w", err))
		}
	}
	var ents []json.RawMessage
	_ = json.Unmarshal(g.Entities, &ents)
	k := &Knowledge{Folders: []KFolder{}, Pages: []KPage{}, Edges: []KEdge{}}
	if len(ctxs) > CapContexts {
		ctxs, k.Caps.Contexts = ctxs[:CapContexts], true
	}
	if len(edges) > CapEdges {
		edges, k.Caps.Edges = edges[:CapEdges], true
	}
	k.Caps.Entities = len(ents) > CapEntities
	k.TotalPages = len(ctxs)

	byID := make(map[string]*oeContext, len(ctxs))
	for i := range ctxs {
		c := &ctxs[i]
		if c.ID == "" || byID[c.ID] != nil {
			continue
		}
		byID[c.ID] = c
		if c.ModifiedAt > k.LatestModified {
			k.LatestModified = c.ModifiedAt
		}
	}
	degree := map[string]int{}
	type pair struct{ a, b string }
	links := map[pair]KEdge{}
	for _, e := range edges {
		if byID[e.Source] == nil || byID[e.Target] == nil || e.Source == e.Target {
			continue
		}
		a, b := e.Source, e.Target
		if b < a {
			a, b = b, a
		}
		if _, dup := links[pair{a, b}]; dup {
			continue
		}
		kind := graph.EdgeRelated
		rel := strings.ToLower(e.Relation)
		if rel == "cross_ref" || strings.Contains(rel, "link") || strings.Contains(rel, "cite") || strings.Contains(rel, "ref") {
			kind = graph.EdgeCites
		}
		ke := KEdge{Source: e.Source, Target: e.Target, Kind: kind}
		if kind == graph.EdgeRelated && len(e.Entities) > 0 {
			ke.Entity = e.Entities[0]
		}
		links[pair{a, b}] = ke
		degree[e.Source]++
		degree[e.Target]++
	}
	pages := make([]KPage, 0, len(byID))
	for _, c := range byID {
		pages = append(pages, KPage{
			ID: c.ID, Title: c.Title, URI: c.URI, Genre: c.Genre, Abstract: c.L0Abstract, ModifiedAt: c.ModifiedAt,
			Node: c.Node, Links: degree[c.ID], Words: len(strings.Fields(c.Title + " " + c.L0Abstract)),
		})
	}
	sort.Slice(pages, func(i, j int) bool {
		a, b := pages[i], pages[j]
		if a.Links != b.Links {
			return a.Links > b.Links
		}
		if a.Words != b.Words {
			return a.Words > b.Words
		}
		return a.ID < b.ID
	})
	all := &corpus{pages: newCPages(pages), edges: make([]KEdge, 0, len(links)), folderCounts: map[string]int{}, total: k.TotalPages, complete: true}
	for _, p := range pages {
		all.folderCounts[p.Node]++
	}
	for _, e := range links {
		all.edges = append(all.edges, e)
	}
	sortEdges(all.edges)
	k.FolderCounts = all.folderCounts
	if len(pages) > DistilPages {
		pages = pages[:DistilPages]
	}
	kept := map[string]bool{}
	for _, p := range pages {
		kept[p.ID] = true
	}
	k.Pages = pages
	for _, e := range links {
		if kept[e.Source] && kept[e.Target] {
			k.Edges = append(k.Edges, e)
		}
	}
	sortEdges(k.Edges)

	// Folders: the forest, keyed by slug (contexts name their node by slug),
	// plus a folder for any node a kept page names that the forest lacks.
	idSlug := map[string]string{}
	for _, n := range nodes {
		idSlug[n.ID] = n.Slug
	}
	seen := map[string]bool{}
	for _, n := range nodes {
		if n.Slug == "" || seen[n.Slug] {
			continue
		}
		seen[n.Slug] = true
		f := KFolder{Slug: n.Slug, Name: n.Name, Kind: n.Kind, SignalCount: n.SignalCount}
		if f.Name == "" {
			f.Name = n.Slug
		}
		if n.ParentID != nil {
			if ps, ok := idSlug[*n.ParentID]; ok && ps != n.Slug {
				f.ParentSlug = &ps
			}
		}
		k.Folders = append(k.Folders, f)
	}
	for _, p := range pages {
		if p.Node != "" && !seen[p.Node] {
			seen[p.Node] = true
			k.Folders = append(k.Folders, KFolder{Slug: p.Node, Name: p.Node, Kind: "node"})
		}
	}
	// The corpus has a folder for every page's node, not only the kept ones.
	all.folders = append([]KFolder(nil), k.Folders...)
	for _, p := range all.pages {
		if p.Node != "" && !seen[p.Node] {
			seen[p.Node] = true
			all.folders = append(all.folders, KFolder{Slug: p.Node, Name: p.Node, Kind: "node"})
		}
	}
	return k, all, nil
}

func sortEdges(es []KEdge) {
	sort.Slice(es, func(i, j int) bool {
		if es[i].Source != es[j].Source {
			return es[i].Source < es[j].Source
		}
		return es[i].Target < es[j].Target
	})
}

// releaseVersion is the version in OE's release object, if it names one.
func releaseVersion(rel json.RawMessage) string {
	var r struct {
		Version string `json:"version"`
	}
	if len(rel) > 0 && json.Unmarshal(rel, &r) == nil {
		return r.Version
	}
	return ""
}
