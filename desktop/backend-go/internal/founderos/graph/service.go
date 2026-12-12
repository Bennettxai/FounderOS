package graph

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"golang.org/x/sync/singleflight"
)

// Input is what a builder or contributor gets: the workspace (ctx carries
// its scope) and the org version the build answers.
type Input struct {
	View       string
	Workspace  uuid.UUID
	OrgVersion int64
	Deps       *platform.Deps
}

// Builder builds a view's payload. It runs inside the request's workspace
// scope; use d.Tx for Postgres reads.
type Builder func(ctx context.Context, in Input) (Payload, error)

// Contributor adds nodes and edges to a view after its builder runs.
type Contributor func(ctx context.Context, in Input, p *Payload) error

// View is one registered view.
type View struct {
	Name string
	// Module owns the view (fos_modules id): with it switched off the view
	// answers 404, like the module's own routes.
	Module string
	// Topics are the §6.5 topics whose events make the org part stale.
	Topics []platform.Topic
	// TTL is the longest a payload is served (the OE part of knowledge
	// expires after 60 s). 0 keeps it until a topic moves.
	TTL   time.Duration
	Build Builder
}

var viewName = func(s string) bool {
	if s == "" || len(s) > 40 {
		return false
	}
	for _, r := range s {
		if (r < 'a' || r > 'z') && r != '_' {
			return false
		}
	}
	return true
}

// Service is the graph service on a Deps.
type Service struct {
	d *platform.Deps

	mu           sync.RWMutex
	views        map[string]View
	contributors map[string][]Contributor

	cmu   sync.Mutex
	cache map[cacheKey]*entry
	sf    singleflight.Group

	// builds counts builds per view (tests).
	builds map[string]int64
}

type cacheKey struct {
	ws   uuid.UUID
	view string
}

type entry struct {
	payload    Payload
	orgVersion int64
	at         time.Time
	stale      bool // Invalidate was called
}

type depKey struct{}

var regMu sync.Mutex

// From returns d's graph service, creating it on first use so modules can
// register views in any order.
func From(d *platform.Deps) *Service {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(depKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, views: map[string]View{}, contributors: map[string][]Contributor{}, cache: map[cacheKey]*entry{}, builds: map[string]int64{}}
	d.Provide(depKey{}, s)
	return s
}

// RegisterView adds a view. A bad or duplicate name panics at boot.
func RegisterView(d *platform.Deps, v View) {
	s := From(d)
	if !viewName(v.Name) {
		panic(fmt.Sprintf("founderos: graph view name %q must be lowercase letters and underscores", v.Name))
	}
	if v.Build == nil {
		panic("founderos: graph view " + v.Name + " has no builder")
	}
	for _, t := range v.Topics {
		if !t.Valid() {
			panic(fmt.Sprintf("founderos: graph view %s: unknown topic %q", v.Name, t))
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, dup := s.views[v.Name]; dup {
		panic("founderos: graph view " + v.Name + " registered twice")
	}
	s.views[v.Name] = v
}

// RegisterContributor adds c to view (which may be registered later).
// Contributors run in registration order; their output is validated with
// the builder's.
func RegisterContributor(d *platform.Deps, view string, c Contributor) {
	s := From(d)
	s.mu.Lock()
	s.contributors[view] = append(s.contributors[view], c)
	s.mu.Unlock()
}

// Views lists the registered view names.
func (s *Service) Views() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.views))
	for n := range s.views {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// ErrUnknownView is a view nobody registered.
func errUnknownView(name string) error {
	return platform.BadRequest("unknown_view", fmt.Sprintf("There is no graph view %q.", name))
}

// Invalidate drops the cached payloads of ws (every view when view is "").
func (s *Service) Invalidate(ws uuid.UUID, view string) {
	s.cmu.Lock()
	defer s.cmu.Unlock()
	for k, e := range s.cache {
		if k.ws == ws && (view == "" || k.view == view) {
			e.stale = true
		}
	}
}

// Builds reports how many times view was built (tests).
func (s *Service) Builds(view string) int64 {
	s.cmu.Lock()
	defer s.cmu.Unlock()
	return s.builds[view]
}

// Get returns the view's payload for the scope's workspace.
func (s *Service) Get(ctx context.Context, name string) (Payload, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Payload{}, platform.ErrNoScope
	}
	s.mu.RLock()
	v, ok := s.views[name]
	s.mu.RUnlock()
	if !ok {
		return Payload{}, errUnknownView(name)
	}
	if v.Module != "" {
		on, err := s.d.ModuleEnabled(ctx, v.Module)
		if err != nil {
			return Payload{}, err
		}
		if !on {
			return Payload{}, platform.NotFound()
		}
	}
	org, err := s.orgVersion(ctx, v.Topics)
	if err != nil {
		return Payload{}, err
	}
	key := cacheKey{ws: sc.WorkspaceID, view: name}
	now := s.d.Now()
	s.cmu.Lock()
	e := s.cache[key]
	s.cmu.Unlock()
	if e != nil && !e.stale && e.orgVersion == org && (v.TTL <= 0 || now.Sub(e.at) < v.TTL) {
		return e.payload, nil
	}
	sfKey := sc.WorkspaceID.String() + "|" + name + "|" + strconv.FormatInt(org, 10)
	res, err, _ := s.sf.Do(sfKey, func() (any, error) {
		// The build outlives one caller's cancel: other callers wait on it.
		bctx := context.WithoutCancel(ctx)
		p, err := s.build(bctx, v, Input{View: name, Workspace: sc.WorkspaceID, OrgVersion: org, Deps: s.d})
		if err != nil {
			s.d.Log.Warn("fos graph: build failed", "view", name, "workspace", sc.WorkspaceID, "err", err)
			if e != nil {
				return e.payload, nil // the last good payload
			}
			return nil, err
		}
		s.cmu.Lock()
		s.cache[key] = &entry{payload: p, orgVersion: org, at: s.d.Now()}
		s.cmu.Unlock()
		return p, nil
	})
	if err != nil {
		return Payload{}, err
	}
	return res.(Payload), nil
}

// build runs the builder and contributors, validates, and stamps meta.
func (s *Service) build(ctx context.Context, v View, in Input) (Payload, error) {
	s.cmu.Lock()
	s.builds[v.Name]++
	s.cmu.Unlock()
	p, err := v.Build(ctx, in)
	if err != nil {
		return Payload{}, err
	}
	s.mu.RLock()
	cs := append([]Contributor(nil), s.contributors[v.Name]...)
	s.mu.RUnlock()
	for _, c := range cs {
		if err := c(ctx, in, &p); err != nil {
			return Payload{}, fmt.Errorf("contributor: %w", err)
		}
	}
	if err := Validate(p); err != nil {
		return Payload{}, &platform.Error{Status: 500, Code: "invalid_graph", Message: "The graph didn't pass validation.", Cause: err}
	}
	if p.Nodes == nil {
		p.Nodes = []Node{}
	}
	if p.Edges == nil {
		p.Edges = []Edge{}
	}
	p.Meta.View = v.Name
	p.Meta.BuiltAt = s.d.Now().UTC()
	p.Meta.Counts = Counts(p)
	if p.Meta.Stats == nil {
		p.Meta.Stats = map[string]*int64{}
	}
	if p.Meta.Containers == nil {
		p.Meta.Containers = []Container{}
	}
	p.Meta.ContentKey = ContentKey(p)
	return p, nil
}

// Counts is nodes per kind.
func Counts(p Payload) map[string]int {
	out := map[string]int{}
	for _, n := range p.Nodes {
		out[n.Kind]++
	}
	return out
}

// ContentKey hashes what the client lays out: every node's id, kind,
// parent and ring, every edge, and the builder's key parts (OE host, the
// latest modified_at). Statuses and card fields don't change it, so a
// refetch after an agent run keeps the layout and the camera.
func ContentKey(p Payload) string {
	h := sha256.New()
	ids := make([]string, 0, len(p.Nodes))
	for _, n := range p.Nodes {
		parent, ring := "", ""
		if n.ParentID != nil {
			parent = *n.ParentID
		}
		if n.Ring != nil {
			ring = strconv.Itoa(*n.Ring)
		}
		ids = append(ids, n.ID+"\x00"+n.Kind+"\x00"+parent+"\x00"+ring)
	}
	sort.Strings(ids)
	for _, x := range ids {
		h.Write([]byte(x))
		h.Write([]byte{1})
	}
	es := make([]string, 0, len(p.Edges))
	for _, e := range p.Edges {
		es = append(es, e.Source+"\x00"+e.Target+"\x00"+e.Kind)
	}
	sort.Strings(es)
	for _, x := range es {
		h.Write([]byte(x))
		h.Write([]byte{2})
	}
	for _, x := range p.Meta.KeyParts {
		h.Write([]byte(x))
		h.Write([]byte{3})
	}
	return hex.EncodeToString(h.Sum(nil))[:20]
}

// Validate checks the §7.4 rules: ids unique, every edge lands on a node,
// and node and edge kinds come from §7.4.
func Validate(p Payload) error {
	kinds := map[string]bool{}
	for _, k := range NodeKinds {
		kinds[k] = true
	}
	ekinds := map[string]bool{}
	for _, k := range EdgeKinds {
		ekinds[k] = true
	}
	seen := make(map[string]bool, len(p.Nodes))
	var errs []string
	for _, n := range p.Nodes {
		switch {
		case n.ID == "":
			errs = append(errs, "a node has no id")
		case seen[n.ID]:
			errs = append(errs, "duplicate node id "+n.ID)
		}
		seen[n.ID] = true
		if !kinds[n.Kind] {
			errs = append(errs, fmt.Sprintf("node %s has kind %q, which isn't a §7.4 kind", n.ID, n.Kind))
		}
	}
	for _, n := range p.Nodes {
		if n.ParentID != nil && !seen[*n.ParentID] {
			errs = append(errs, fmt.Sprintf("node %s has parent %s, which isn't a node", n.ID, *n.ParentID))
		}
	}
	for _, e := range p.Edges {
		if !ekinds[e.Kind] {
			errs = append(errs, fmt.Sprintf("edge %s->%s has kind %q, which isn't a §7.4 kind", e.Source, e.Target, e.Kind))
		}
		if !seen[e.Source] || !seen[e.Target] {
			errs = append(errs, fmt.Sprintf("edge %s->%s (%s) doesn't land on two nodes", e.Source, e.Target, e.Kind))
		}
	}
	if len(errs) > 0 {
		if len(errs) > 8 {
			errs = append(errs[:8], fmt.Sprintf("and %d more", len(errs)-8))
		}
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

// orgVersion is the newest fos_activity id on topics: every state change
// writes one activity row and emits its §6.5 event, so the id moves exactly
// when an event on those topics does, on every API instance.
func (s *Service) orgVersion(ctx context.Context, topics []platform.Topic) (int64, error) {
	if len(topics) == 0 || s.d.DB == nil {
		return 0, nil
	}
	names := make([]string, len(topics))
	for i, t := range topics {
		names[i] = string(t)
	}
	var v int64
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT coalesce(max(id), 0) FROM fos_activity WHERE topic = ANY($1)`, names).Scan(&v)
	})
	return v, err
}
