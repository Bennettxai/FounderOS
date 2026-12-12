package oe

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// FakeBootstrapKey is the fake's install key.
const FakeBootstrapKey = "oe_000000000000000000000000_fakebootstrapsecret000000000000"

// Fake is an in-memory OptimalEngine (FOS_FAKES=oe) that behaves like the
// engine with auth required: every request needs a key, minted keys are
// bound to their workspace_scope, and workspaces carry external_id.
type Fake struct {
	*fakes.Switch
	mux *http.ServeMux

	mu         sync.Mutex
	seq        int
	workspaces map[string]*Workspace // by id
	keys       map[string]*fakeKey   // by token
	docs       map[string][]fakeDoc  // by workspace id
	sessions   map[string]string     // workspace + correlation id -> transcript fingerprint
	edges      map[string][]fakeEdge // by workspace id
	mode       Mode
	fail       map[string]int // route path -> HTTP status to answer (tests)
	busy       map[string]int // route path -> remaining 503 busy answers (tests)
	calls      map[string]int // route path -> requests served (tests)
	observer   func(r *http.Request, body []byte)
	version    string
	unlisted   map[string]bool // node slugs /api/workspace leaves out (W06-48)
}

// LeaveOutOfForest makes /api/workspace leave these node slugs out, as the
// real engine does for a node with no row in its nodes table: notes ingested
// without a node land in "inbox", which /api/graph's node summary counts and
// /api/optimal/nodes/inbox/files lists, but the forest doesn't (W06-48).
func (f *Fake) LeaveOutOfForest(slugs ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.unlisted == nil {
		f.unlisted = map[string]bool{}
	}
	for _, s := range slugs {
		f.unlisted[s] = true
	}
}

// Mode is an OE-specific fake scenario on top of the switch (M07 §6.8):
// embedder_down (health degraded with embedder; search lexical only) and
// empty_rag (every rag answers source empty). FOS_FAKE_SCENARIO_OE may name
// either; the switch then stays ok.
type Mode string

const (
	ModeNone         Mode = ""
	ModeEmbedderDown Mode = "embedder_down"
	ModeEmptyRag     Mode = "empty_rag"
)

type fakeEdge struct {
	Source, Target, Relation, Entity string
}

type fakeKey struct {
	id      string
	scope   []string
	revoked bool
}

type fakeDoc struct {
	ID, Title, Text, URI, Node, Genre string
	At                                time.Time
	Inherited                         bool // an org section's hit (search marks it inherited)
}

// NewFake builds an empty engine.
func NewFake() *Fake {
	f := &Fake{
		Switch:     fakes.NewSwitch(fakes.ScenarioFor(nil, "oe")),
		workspaces: map[string]*Workspace{}, keys: map[string]*fakeKey{FakeBootstrapKey: {id: "bootstrap", scope: []string{"*"}}},
		docs: map[string][]fakeDoc{}, sessions: map[string]string{}, edges: map[string][]fakeEdge{},
		fail: map[string]int{}, busy: map[string]int{}, calls: map[string]int{}, version: ClientVersion,
	}
	switch m := Mode(strings.ToLower(strings.TrimSpace(os.Getenv("FOS_FAKE_SCENARIO_OE")))); m {
	case ModeEmbedderDown, ModeEmptyRag:
		f.mode = m
	}
	f.routes()
	return f
}

// SetMode sets the OE-specific scenario (ModeNone clears it).
func (f *Fake) SetMode(m Mode) {
	f.mu.Lock()
	f.mode = m
	f.mu.Unlock()
}

// Mode returns the OE-specific scenario.
func (f *Fake) Mode() Mode {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.mode
}

// FailRoute makes path (e.g. "/api/stats") answer status until cleared with
// status 0 (tests: one read failing while the others work).
func (f *Fake) FailRoute(path string, status int) {
	f.mu.Lock()
	if status == 0 {
		delete(f.fail, path)
	} else {
		f.fail[path] = status
	}
	f.mu.Unlock()
}

// BusyOnce makes path answer 503 busy (Retry-After: 0) the next n times.
func (f *Fake) BusyOnce(path string, n int) {
	f.mu.Lock()
	f.busy[path] = n
	f.mu.Unlock()
}

// SetObserver sees every authenticated request with its body (tests).
func (f *Fake) SetObserver(fn func(r *http.Request, body []byte)) {
	f.mu.Lock()
	f.observer = fn
	f.mu.Unlock()
}

// Calls counts the requests path served, failures included (tests).
func (f *Fake) Calls(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls[path]
}

// SeedInherited adds a context that search reports as inherited from an
// org section (tests: FounderOS hides inherited hits).
func (f *Fake) SeedInherited(ws, title, text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	id := fmt.Sprintf("sig_%04d", f.seq)
	f.docs[ws] = append(f.docs[ws], fakeDoc{ID: id, Title: title, Text: text, URI: "optimal://org/" + id, Node: "org", Genre: "note", At: time.Now().UTC(), Inherited: true})
}

// SetVersion sets what /api/version reports (tests: version drift).
func (f *Fake) SetVersion(v string) {
	f.mu.Lock()
	f.version = v
	f.mu.Unlock()
}

// AddEdge links two contexts of workspace ws: relation shared_entity (with
// the entity name) or cross_ref, as OE's /api/graph reports them.
func (f *Fake) AddEdge(ws, source, target, relation, entity string) {
	f.mu.Lock()
	f.edges[ws] = append(f.edges[ws], fakeEdge{Source: source, Target: target, Relation: relation, Entity: entity})
	f.mu.Unlock()
}

// Seed adds a context to workspace ws without going through /api/ingest
// (tests: large graphs). It returns the signal id.
func (f *Fake) Seed(ws, title, text, node string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	id := fmt.Sprintf("sig_%04d", f.seq)
	if node == "" {
		node = "inbox"
	}
	f.docs[ws] = append(f.docs[ws], fakeDoc{ID: id, Title: title, Text: text, URI: "optimal://" + ws + "/" + node + "/signals/" + id, Node: node, Genre: "note", At: time.Now().UTC()})
	return id
}

// Client returns an install client wired to the fake in-process.
func (f *Fake) Client() *Client {
	c := New("http://oe.fake", FakeBootstrapKey, platform.InProcessClient(fakeTransport{f}, 30*time.Second))
	c.fake = true
	return c
}

// DeleteWorkspace removes a workspace (tests: a deleted link to repair).
func (f *Fake) DeleteWorkspace(id string) {
	f.mu.Lock()
	delete(f.workspaces, id)
	delete(f.docs, id)
	f.mu.Unlock()
}

// RevokeKey revokes a minted key (tests).
func (f *Fake) RevokeKey(token string) {
	f.mu.Lock()
	if k, ok := f.keys[token]; ok {
		k.revoked = true
	}
	f.mu.Unlock()
}

// Workspaces lists the fake's workspaces.
func (f *Fake) Workspaces() []Workspace {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]Workspace, 0, len(f.workspaces))
	for _, w := range f.workspaces {
		out = append(out, *w)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

type fakeTransport struct{ f *Fake }

func (t fakeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if err := t.f.Apply(r.Context(), "OptimalEngine"); err != nil {
		return nil, err
	}
	w := httptest.NewRecorder()
	t.f.ServeHTTP(w, r)
	return w.Result(), nil
}

func jsonOut(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// ServeHTTP authenticates like OE's AuthPlug and WorkspaceAuthPlug.
func (f *Fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if tok == "" || tok == r.Header.Get("Authorization") {
		tok = r.Header.Get("X-API-Key")
	}
	f.mu.Lock()
	k, ok := f.keys[tok]
	f.mu.Unlock()
	switch {
	case tok == "":
		jsonOut(w, 401, map[string]string{"error": "missing_api_key"})
		return
	case !ok:
		jsonOut(w, 401, map[string]string{"error": "invalid_api_key"})
		return
	case k.revoked:
		jsonOut(w, 401, map[string]string{"error": "api_key_revoked"})
		return
	}
	// Workspace scope: the requested workspace (query or body) must be in scope.
	var body map[string]any
	var rawBody []byte
	if r.Body != nil && (r.Method == http.MethodPost || r.Method == http.MethodPatch) {
		rawBody, _ = io.ReadAll(r.Body)
		_ = json.Unmarshal(rawBody, &body)
		r.Body = io.NopCloser(strings.NewReader(string(rawBody)))
	}
	ws := r.URL.Query().Get("workspace")
	if v, ok := body["workspace"].(string); ok && v != "" {
		ws = v
	}
	// Like OE's WorkspaceAuthPlug: workspace routes name a workspace,
	// "default" when none is given. /api/health and /api/version answer any
	// valid key without a workspace (checked against OE fa0668e with a
	// workspace-scoped key, 2026-11-22); with ?workspace= they are scoped.
	global := (r.URL.Path == "/api/health" || r.URL.Path == "/api/version") && ws == ""
	scoped := r.URL.Path != "/api/workspaces" && r.URL.Path != "/api/auth/keys" && !global
	if scoped {
		if ws == "" {
			ws = "default"
		}
		if !inScope(k.scope, ws) {
			jsonOut(w, 403, map[string]string{"error": "workspace_scope_denied"})
			return
		}
	}
	if !scoped && !global && !inScope(k.scope, "*") {
		jsonOut(w, 403, map[string]string{"error": "admin key required"})
		return
	}
	f.mu.Lock()
	obs := f.observer
	f.mu.Unlock()
	if obs != nil {
		obs(r, rawBody)
	}
	f.mu.Lock()
	f.calls[r.URL.Path]++
	failStatus := f.fail[r.URL.Path]
	busy := f.busy[r.URL.Path]
	if busy > 0 {
		f.busy[r.URL.Path] = busy - 1
	}
	f.mu.Unlock()
	switch {
	case busy > 0:
		w.Header().Set("Retry-After", "0")
		jsonOut(w, 503, map[string]string{"error": "busy"})
		return
	case failStatus == http.StatusUpgradeRequired:
		jsonOut(w, failStatus, map[string]string{"error": "client_incompatible", "message": "This client is not compatible with this Engine (fake); upgrade the client."})
		return
	case failStatus != 0:
		jsonOut(w, failStatus, map[string]string{"error": "fake failure on " + r.URL.Path})
		return
	}
	f.mux.ServeHTTP(w, r)
}

func inScope(scope []string, ws string) bool {
	for _, s := range scope {
		if s == "*" || s == ws {
			return true
		}
	}
	return false
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (f *Fake) routes() {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		mode, ver := f.mode, f.version
		f.mu.Unlock()
		release := map[string]any{"version": ver, "application": "optimal_engine", "api_version": "v1", "contract_version": 1}
		if mode == ModeEmbedderDown {
			jsonOut(w, 200, map[string]any{"status": "degraded", "live": true, "ok?": true, "degraded": []string{"embedder"}, "warnings": []string{"embedder unreachable: search is lexical"},
				"checks": map[string]string{"store": ":ok", "embedder": ":down"}, "release": release})
			return
		}
		jsonOut(w, 200, map[string]any{"status": "up", "live": true, "ok?": true, "degraded": []string{}, "warnings": []string{}, "checks": map[string]string{"store": ":ok", "embedder": ":ok"}, "release": release})
	})
	m.HandleFunc("GET /api/version", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		ver := f.version
		f.mu.Unlock()
		jsonOut(w, 200, VersionInfo{Version: ver, APIVersion: "v1", ContractVersion: 1, GitSHA: "fake", Capabilities: []string{"chat_session_commit"}})
	})
	m.HandleFunc("POST /api/workspaces", func(w http.ResponseWriter, r *http.Request) {
		var in CreateWorkspaceInput
		_ = json.NewDecoder(r.Body).Decode(&in)
		if in.Slug == "" || in.Name == "" {
			jsonOut(w, 400, map[string]string{"error": "slug required"})
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		for _, x := range f.workspaces {
			if in.ExternalID != "" && x.ExternalID == in.ExternalID && x.Status == "active" {
				jsonOut(w, 409, map[string]string{"error": "external_id_taken"})
				return
			}
		}
		ws := &Workspace{ID: "default:" + in.Slug, TenantID: "default", Slug: in.Slug, Name: in.Name, Status: "active", ExternalID: in.ExternalID}
		f.workspaces[ws.ID] = ws
		jsonOut(w, 201, ws)
	})
	m.HandleFunc("GET /api/workspaces", func(w http.ResponseWriter, r *http.Request) {
		ext := r.URL.Query().Get("external_id")
		var out []Workspace
		for _, x := range f.Workspaces() {
			if ext == "" || x.ExternalID == ext {
				out = append(out, x)
			}
		}
		if out == nil {
			out = []Workspace{}
		}
		jsonOut(w, 200, map[string]any{"tenant_id": "default", "workspaces": out})
	})
	m.HandleFunc("POST /api/auth/keys", func(w http.ResponseWriter, r *http.Request) {
		var in MintKeyInput
		_ = json.NewDecoder(r.Body).Decode(&in)
		if in.Name == "" {
			jsonOut(w, 400, map[string]string{"error": "name is required"})
			return
		}
		scope := in.WorkspaceScope
		if len(scope) == 0 {
			scope = []string{"*"}
		}
		f.mu.Lock()
		f.seq++
		id := fmt.Sprintf("%024x", f.seq)
		tok := "oe_" + id + "_" + randHex(20)
		f.keys[tok] = &fakeKey{id: id, scope: scope}
		f.mu.Unlock()
		jsonOut(w, 201, MintedKey{ID: id, Key: tok, Prefix: tok[:8]})
	})
	need := func(h func(w http.ResponseWriter, r *http.Request, ws string, body map[string]any)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			if r.Method == http.MethodPost {
				_ = json.NewDecoder(r.Body).Decode(&body)
			}
			ws := r.URL.Query().Get("workspace")
			if v, ok := body["workspace"].(string); ok && v != "" {
				ws = v
			}
			f.mu.Lock()
			_, ok := f.workspaces[ws]
			f.mu.Unlock()
			if !ok {
				jsonOut(w, 404, map[string]string{"error": "workspace not found"})
				return
			}
			h(w, r, ws, body)
		}
	}
	m.HandleFunc("POST /api/ingest", need(func(w http.ResponseWriter, r *http.Request, ws string, body map[string]any) {
		text, _ := body["text"].(string)
		if text == "" {
			jsonOut(w, 400, map[string]string{"error": "text is required"})
			return
		}
		title, _ := body["title"].(string)
		node, _ := body["node"].(string)
		if node == "" {
			node = "inbox"
		}
		f.mu.Lock()
		f.seq++
		id := fmt.Sprintf("sig_%04d", f.seq)
		f.docs[ws] = append(f.docs[ws], fakeDoc{ID: id, Title: title, Text: text, URI: "optimal://" + ws + "/" + node + "/signals/" + id, Node: node, Genre: "note", At: time.Now().UTC()})
		f.mu.Unlock()
		jsonOut(w, 201, IngestResult{OK: true, SignalID: id, Genre: "note", Type: "signal"})
	}))
	m.HandleFunc("POST /api/assets", need(func(w http.ResponseWriter, r *http.Request, ws string, body map[string]any) {
		name, _ := body["filename"].(string)
		b64, _ := body["content_base64"].(string)
		data, err := base64.StdEncoding.DecodeString(b64)
		if name == "" || err != nil {
			jsonOut(w, 400, map[string]string{"error": "filename and content_base64 required"})
			return
		}
		jsonOut(w, 201, map[string]any{"ok": true, "asset_id": "ast_" + randHex(4), "filename": name, "bytes": len(data)})
	}))
	m.HandleFunc("GET /api/search", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		q := strings.ToLower(r.URL.Query().Get("q"))
		hits := []Hit{}
		if q != "" {
			f.mu.Lock()
			for _, d := range f.docs[ws] {
				if strings.Contains(strings.ToLower(d.Text+" "+d.Title), q) {
					score := 1.0
					hits = append(hits, Hit{ID: d.ID, Title: d.Title, Node: d.Node, URI: d.URI, Content: d.Text, L0Abstract: abstract(d.Text), Score: &score, WorkspaceID: ws, SourceWorkspaceID: ws, Inherited: d.Inherited})
				}
			}
			f.mu.Unlock()
		}
		if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 && len(hits) > n {
			hits = hits[:n]
		}
		jsonOut(w, 200, map[string]any{"query": r.URL.Query().Get("q"), "results": hits, "pagination": map[string]int{"total": len(hits)}})
	}))
	m.HandleFunc("GET /api/read", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		uri, id := r.URL.Query().Get("uri"), r.URL.Query().Get("id")
		f.mu.Lock()
		defer f.mu.Unlock()
		tier := orDefault(r.URL.Query().Get("tier"), "l1")
		for _, d := range f.docs[ws] {
			if (uri != "" && d.URI == uri) || (id != "" && d.ID == id) {
				// Like OE: l0 is the abstract; l1 is empty on a short note, so
				// OE serves the full text and says so in served_tier.
				text, served := d.Text, tier
				switch tier {
				case "l0":
					text = abstract(d.Text)
				case "l1":
					served = "full"
				}
				jsonOut(w, 200, map[string]any{"id": d.ID, "uri": d.URI, "title": d.Title, "text": text, "tier": tier, "served_tier": served,
					"node": d.Node, "genre": orDefault(d.Genre, "note"), "modified_at": d.At.Format(time.RFC3339Nano)})
				return
			}
		}
		jsonOut(w, 404, map[string]string{"error": "not found"})
	}))
	rag := func(ws, q string) RagResult {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.mode == ModeEmptyRag {
			return RagResult{Source: "empty", Envelope: Envelope{Body: "", Format: "markdown", Sources: []string{}, Warnings: []any{}}}
		}
		var parts, sources []string
		for _, d := range f.docs[ws] {
			for _, word := range strings.Fields(strings.ToLower(q)) {
				if len(word) > 3 && strings.Contains(strings.ToLower(d.Text), word) {
					parts = append(parts, d.Text+" {{cite: "+d.URI+"}}")
					sources = append(sources, d.URI)
					break
				}
			}
		}
		res := RagResult{Source: "chunks", Envelope: Envelope{Body: strings.Join(parts, "\n\n"), Format: "markdown", Sources: sources, Warnings: []any{}}}
		if len(sources) == 0 {
			res.Source, res.Envelope.Sources = "empty", []string{}
		}
		return res
	}
	m.HandleFunc("POST /api/rag", need(func(w http.ResponseWriter, r *http.Request, ws string, body map[string]any) {
		q, _ := body["query"].(string)
		if q == "" {
			jsonOut(w, 400, map[string]string{"error": "query is required"})
			return
		}
		jsonOut(w, 200, rag(ws, q))
	}))
	m.HandleFunc("GET /api/rag/stream", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		q := r.URL.Query().Get("query")
		if q == "" {
			jsonOut(w, 400, map[string]string{"error": "query is required"})
			return
		}
		res := rag(ws, q)
		w.Header().Set("Content-Type", "text/event-stream")
		send := func(event string, v any) {
			b, _ := json.Marshal(v)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		}
		send("intent", map[string]any{"expanded_query": q, "intent_type": "lookup", "key_entities": []string{}, "node_hints": []string{}})
		chunks := []map[string]any{}
		for _, src := range res.Envelope.Sources {
			chunks = append(chunks, map[string]any{"slug": src, "score": 0.9, "scale": "chunk"})
		}
		send("chunks", chunks)
		send("composing", map[string]bool{"ok": true})
		send("envelope", res.Envelope)
		send("done", map[string]any{"elapsed_ms": 1, "source": res.Source})
	}))
	// The node forest: a root unit plus one node per distinct context node,
	// with signal counts, as OE's flat list with parent_id.
	m.HandleFunc("GET /api/workspace", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		f.mu.Lock()
		counts := map[string]int{}
		var order []string
		for _, d := range f.docs[ws] {
			if _, ok := counts[d.Node]; !ok {
				order = append(order, d.Node)
			}
			counts[d.Node]++
		}
		total := len(f.docs[ws])
		hidden := map[string]bool{}
		for k := range f.unlisted {
			hidden[k] = true
		}
		f.mu.Unlock()
		root := ws + ":root"
		nodes := []Node{{ID: root, Slug: "root", Name: "Company", Kind: "unit", SignalCount: total}}
		for _, slug := range order {
			if hidden[slug] {
				continue
			}
			nodes = append(nodes, Node{ID: ws + ":" + slug, Slug: slug, Name: strings.ToUpper(slug[:1]) + slug[1:], Kind: "unit", ParentID: &root, SignalCount: counts[slug]})
		}
		jsonOut(w, 200, map[string]any{"nodes": nodes})
	}))
	m.HandleFunc("GET /api/graph", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		f.mu.Lock()
		ctxs := []map[string]any{}
		nodeCount := map[string]int{}
		for _, d := range f.docs[ws] {
			ctxs = append(ctxs, map[string]any{"id": d.ID, "title": d.Title, "node": d.Node, "uri": d.URI, "type": "signal", "genre": orDefault(d.Genre, "note"),
				"l0_abstract": abstract(d.Text), "modified_at": d.At.Format(time.RFC3339Nano), "sn_ratio": 0.6})
			nodeCount[d.Node]++
		}
		edges := []map[string]any{}
		ents := map[string]int{}
		for _, e := range f.edges[ws] {
			x := map[string]any{"source": e.Source, "target": e.Target, "relation": e.Relation, "weight": 1.0}
			if e.Entity != "" {
				x["entities"] = []string{e.Entity}
				ents[e.Entity]++
			}
			edges = append(edges, x)
		}
		f.mu.Unlock()
		entities := []map[string]any{}
		for name, n := range ents {
			entities = append(entities, map[string]any{"name": name, "type": "topic", "count": n})
		}
		sort.Slice(entities, func(i, j int) bool { return entities[i]["name"].(string) < entities[j]["name"].(string) })
		nodes := []map[string]any{}
		for n, c := range nodeCount {
			nodes = append(nodes, map[string]any{"node": n, "context_count": c})
		}
		sort.Slice(nodes, func(i, j int) bool { return nodes[i]["node"].(string) < nodes[j]["node"].(string) })
		jsonOut(w, 200, map[string]any{"workspace_id": ws, "contexts": ctxs, "edges": edges, "entities": entities, "nodes": nodes,
			"stats": map[string]int{"context_count": len(ctxs), "edge_count": len(edges), "entity_count": len(entities)}})
	}))
	m.HandleFunc("GET /api/optimal/nodes/{slug}/files", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		slug := r.PathValue("slug")
		f.mu.Lock()
		files := []FileNode{}
		for _, d := range f.docs[ws] {
			if d.Node == slug {
				files = append(files, FileNode{Name: orDefault(d.Title, d.ID), Path: d.URI, Size: int64(len(d.Text))})
			}
		}
		f.mu.Unlock()
		jsonOut(w, 200, map[string]any{"files": files})
	}))
	m.HandleFunc("GET /api/stats", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		f.mu.Lock()
		n, e := len(f.docs[ws]), len(f.edges[ws])
		ents := map[string]bool{}
		for _, x := range f.edges[ws] {
			if x.Entity != "" {
				ents[x.Entity] = true
			}
		}
		f.mu.Unlock()
		jsonOut(w, 200, map[string]any{"workspace_id": ws, "total_signals": n, "total_contexts": n, "total_entities": len(ents), "total_edges": e,
			"total_memories": 0, "total_decisions": 0, "total_skills": 0, "total_resources": 0, "cache_size": 0})
	}))
	m.HandleFunc("GET /api/memory-core/claim-review", need(func(w http.ResponseWriter, r *http.Request, ws string, _ map[string]any) {
		f.mu.Lock()
		n := len(f.docs[ws])
		f.mu.Unlock()
		review := map[string]int{}
		if n > 0 {
			review["unreviewed"] = n
		}
		jsonOut(w, 200, map[string]any{"workspace_id": ws, "count": n, "returned": min(n, 1), "review_counts": review, "lifecycle_counts": map[string]int{}, "claims": []any{}})
	}))
	// Like OE: the session id comes from the correlation id, a retry of the
	// same transcript replays (200), another transcript under the same
	// correlation id is a 409, and the session becomes a readable context.
	m.HandleFunc("POST /api/sessions/commit", need(func(w http.ResponseWriter, r *http.Request, ws string, body map[string]any) {
		corr, _ := body["correlation_id"].(string)
		msgs, _ := body["messages"].([]any)
		if corr == "" || len(msgs) == 0 {
			jsonOut(w, 422, map[string]string{"error": "invalid_session", "detail": "correlation_id and messages are required"})
			return
		}
		title, _ := body["title"].(string)
		fp, _ := json.Marshal([]any{title, msgs})
		sid := "ses_" + corr
		uri := "optimal://" + ws + "/sessions/" + sid
		out := map[string]any{"session_id": sid, "uri": uri, "workspace_id": ws, "correlation_id": corr, "message_count": len(msgs)}
		key := ws + "\x00" + corr
		f.mu.Lock()
		defer f.mu.Unlock()
		if seen, ok := f.sessions[key]; ok {
			if seen != string(fp) {
				jsonOut(w, 409, map[string]string{"error": "idempotency_key_conflict", "session_id": sid})
				return
			}
			out["replayed"] = true
			jsonOut(w, 200, out)
			return
		}
		f.sessions[key] = string(fp)
		var text strings.Builder
		for _, msg := range msgs {
			if mm, ok := msg.(map[string]any); ok {
				fmt.Fprintf(&text, "%v: %v\n", mm["role"], mm["content"])
			}
		}
		f.docs[ws] = append(f.docs[ws], fakeDoc{ID: sid, Title: orDefault(title, "Chat session"), Text: text.String(), URI: uri, Node: "inbox"})
		out["replayed"] = false
		jsonOut(w, 201, out)
	}))
	f.mux = m
}

func abstract(s string) string {
	if len(s) > 120 {
		return s[:120]
	}
	return s
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// ---- wiring ----

type depKey struct{}

// Service is the attached OE. Install is the per-scope client: a demo
// workspace always reaches DemoOE, every other scope the real engine (or
// FakeOE, when FOS_FAKES names oe).
type Service struct {
	Install API
	FakeOE  *Fake // FOS_FAKES=oe: the install-wide fake, else nil
	DemoOE  *Fake // what a demo workspace's Brain reads (W12 §3.10)
	real    API
	cfg     platform.OEConfig
	d       *platform.Deps
}

// NewService builds both clients. Attach puts the per-scope switch over them.
func NewService(cfg platform.Config) *Service {
	s := &Service{DemoOE: NewFake(), cfg: cfg.OE, real: New(cfg.OE.URL, cfg.OE.BootstrapKey, nil)}
	s.Install = s.real
	return s
}

// ConfiguredFor is Configured for ctx's scope: a demo workspace's Brain is
// always its fake, so it is always set up there (W12).
func (s *Service) ConfiguredFor(ctx context.Context) bool {
	if s.d != nil && s.d.InDemo(ctx) {
		return true
	}
	return s.Configured()
}

// Configured reports whether an engine and its key are set (or the fake is on).
func (s *Service) Configured() bool {
	return s.FakeOE != nil || (s.cfg.URL != "" && s.cfg.BootstrapKey != "")
}

// Health is the honest OE state (§6.7). Without an embedder search is
// keyword only (Q3), and the detail says so.
func (s *Service) Health(ctx context.Context) platform.ServiceHealth {
	if s.FakeOE != nil {
		return s.FakeOE.Switch.Health(s.cfg.URL != "" && s.cfg.BootstrapKey != "")
	}
	if s.cfg.URL == "" {
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "OPTIMAL_ENGINE_URL is not set."}
	}
	if s.cfg.BootstrapKey == "" {
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "OPTIMAL_BOOTSTRAP_KEY is not set (OptimalEngine runs with auth on)."}
	}
	h, err := s.Install.Health(ctx)
	if err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: err.Error()}
	}
	detail := "OptimalEngine answered."
	if s.cfg.OllamaURL == "" {
		detail += " Keyword search (no embedder)."
	}
	switch h.Status {
	case "ok", "up", "":
		return platform.ServiceHealth{State: platform.StateLive, Detail: detail}
	case "degraded":
		return platform.ServiceHealth{State: platform.StateLive, Detail: "Degraded: " + string(h.Degraded) + ". " + detail}
	default:
		return platform.ServiceHealth{State: platform.StateError, Detail: "OptimalEngine reports " + h.Status + ": " + string(h.Checks)}
	}
}

// Attach registers the pair with the resolver, puts the per-scope client in
// Install, and the service on d with its health.
func Attach(d *platform.Deps, s *Service) {
	if d.Clients.InstallFake("oe") {
		// FOS_FAKES=oe: the install-wide test switch makes the fake the
		// install's engine too.
		s.FakeOE = s.DemoOE
		s.real = s.FakeOE.Client()
	}
	real, fake := s.real, API(s.DemoOE.Client())
	d.Clients.MustRegister("oe", platform.ClientSpec{Real: func() any { return real }, Fake: func() any { return fake }})
	s.Install = &Scoped{d: d, real: real, fake: fake}
	s.d = d
	d.Provide(depKey{}, s)
	d.Services.Register("oe", "OptimalEngine", s.Health)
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
