package graph_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func init() { gin.SetMode(gin.TestMode) }

type env struct {
	d      *platform.Deps
	engine *gin.Engine
	ws     uuid.UUID
	owner  fostest.User
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	owner := fostest.NewUser(t, pool, "graph-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "graph")
	return &env{d: d, engine: e, ws: ws, owner: owner}
}

func (e *env) ctx() context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: e.ws, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner})
}

func (e *env) get(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.AddCookie(e.owner.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w
}

func node(id, kind string) graph.Node {
	return graph.Node{ID: id, Kind: kind, Label: id, Status: "idle", Data: map[string]any{}}
}

func okPayload() graph.Payload {
	return graph.Payload{
		Nodes: []graph.Node{node("core", graph.KindCore), node("department:a", graph.KindDepartment)},
		Edges: []graph.Edge{{Source: "core", Target: "department:a", Kind: graph.EdgePillar}},
	}
}

// M07-B03: an unknown view is a 400 unknown_view.
func TestUnknownView400(t *testing.T) {
	e := newEnv(t)
	for _, q := range []string{"/api/v1/fos/graph?view=nope", "/api/v1/fos/graph"} {
		w := e.get(t, q)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"unknown_view"`) {
			t.Fatalf("%s: %d %s", q, w.Code, w.Body)
		}
	}
	// A registered view answers 200 with the payload and its meta.
	graph.RegisterView(e.d, graph.View{Name: "test_ok", Build: func(context.Context, graph.Input) (graph.Payload, error) { return okPayload(), nil }})
	w := e.get(t, "/api/v1/fos/graph?view=test_ok")
	if w.Code != http.StatusOK {
		t.Fatalf("test_ok: %d %s", w.Code, w.Body)
	}
	var p graph.Payload
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.Meta.View != "test_ok" || p.Meta.ContentKey == "" || p.Meta.Counts[graph.KindCore] != 1 || len(p.Edges) != 1 {
		t.Fatalf("meta %+v", p.Meta)
	}
}

// M07-B03: concurrent callers share one build.
func TestSingleFlight(t *testing.T) {
	e := newEnv(t)
	var builds atomic.Int32
	release := make(chan struct{})
	graph.RegisterView(e.d, graph.View{Name: "test_sf", Build: func(context.Context, graph.Input) (graph.Payload, error) {
		builds.Add(1)
		<-release
		return okPayload(), nil
	}})
	s := graph.From(e.d)
	var wg sync.WaitGroup
	errs := make(chan error, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.Get(e.ctx(), "test_sf")
			errs <- err
		}()
	}
	time.Sleep(150 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := builds.Load(); n != 1 {
		t.Fatalf("12 concurrent callers built %d times, want 1", n)
	}
	// A cache hit doesn't build again.
	if _, err := s.Get(e.ctx(), "test_sf"); err != nil || builds.Load() != 1 {
		t.Fatalf("hit rebuilt: %d %v", builds.Load(), err)
	}
}

// M07-B03: an event on one of the view's topics makes the org part stale;
// events on other topics don't.
func TestInvalidatedByTopic(t *testing.T) {
	e := newEnv(t)
	var builds atomic.Int32
	graph.RegisterView(e.d, graph.View{Name: "test_topics", Topics: []platform.Topic{platform.TopicAgents, platform.TopicSkills},
		Build: func(_ context.Context, in graph.Input) (graph.Payload, error) {
			builds.Add(1)
			return okPayload(), nil
		}})
	s := graph.From(e.d)
	get := func() {
		t.Helper()
		if _, err := s.Get(e.ctx(), "test_topics"); err != nil {
			t.Fatal(err)
		}
	}
	record := func(topic platform.Topic) {
		t.Helper()
		if _, err := e.d.Activity.Record(e.ctx(), e.d.DB, platform.Entry{Topic: topic, Type: "test.changed", Summary: "test"}); err != nil {
			t.Fatal(err)
		}
	}
	get()
	get()
	if builds.Load() != 1 {
		t.Fatalf("builds %d, want 1", builds.Load())
	}
	record(platform.TopicUsage)
	get()
	if builds.Load() != 1 {
		t.Fatalf("a usage event rebuilt the view (%d builds)", builds.Load())
	}
	record(platform.TopicAgents)
	get()
	if builds.Load() != 2 {
		t.Fatalf("an agents event didn't rebuild the view (%d builds)", builds.Load())
	}
	record(platform.TopicSkills)
	get()
	if builds.Load() != 3 {
		t.Fatalf("a skills event didn't rebuild the view (%d builds)", builds.Load())
	}
	// A TTL expires the payload too.
	graph.RegisterView(e.d, graph.View{Name: "test_ttl", TTL: time.Minute, Build: func(context.Context, graph.Input) (graph.Payload, error) {
		builds.Add(1)
		return okPayload(), nil
	}})
	base := time.Now()
	e.d.Now = func() time.Time { return base }
	_, _ = s.Get(e.ctx(), "test_ttl")
	n := builds.Load()
	e.d.Now = func() time.Time { return base.Add(59 * time.Second) }
	_, _ = s.Get(e.ctx(), "test_ttl")
	if builds.Load() != n {
		t.Fatal("rebuilt inside the TTL")
	}
	e.d.Now = func() time.Time { return base.Add(61 * time.Second) }
	_, _ = s.Get(e.ctx(), "test_ttl")
	if builds.Load() != n+1 {
		t.Fatal("not rebuilt after the TTL")
	}
}

// M07-B03: validation (§6.3): ids unique, every edge lands, §7.4 kinds only.
func TestValidateEdgesLand(t *testing.T) {
	if err := graph.Validate(okPayload()); err != nil {
		t.Fatalf("a good payload failed: %v", err)
	}
	cases := map[string]func(p *graph.Payload){
		"edge to a missing node": func(p *graph.Payload) {
			p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: "agent:ghost", Kind: graph.EdgeMemberOf})
		},
		"edge from a missing node": func(p *graph.Payload) {
			p.Edges = append(p.Edges, graph.Edge{Source: "kp:ghost", Target: "core", Kind: graph.EdgeRelated})
		},
		"duplicate id":  func(p *graph.Payload) { p.Nodes = append(p.Nodes, node("core", graph.KindCore)) },
		"bad node kind": func(p *graph.Payload) { p.Nodes = append(p.Nodes, node("x", "machine")) },
		"bad edge kind": func(p *graph.Payload) {
			p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: "department:a", Kind: "sop"})
		},
		"missing parent": func(p *graph.Payload) {
			n := node("agent:a", graph.KindAgent)
			n.ParentID = graph.Ptr("department:zz")
			p.Nodes = append(p.Nodes, n)
		},
		"node without id": func(p *graph.Payload) { p.Nodes = append(p.Nodes, node("", graph.KindTool)) },
	}
	for name, mut := range cases {
		p := okPayload()
		mut(&p)
		if err := graph.Validate(p); err == nil {
			t.Errorf("%s: validation passed", name)
		}
	}
}

// M07-B03: a build that fails validation is logged and the last good
// payload is served.
func TestServesLastGoodOnInvalid(t *testing.T) {
	e := newEnv(t)
	var builds atomic.Int32
	graph.RegisterView(e.d, graph.View{Name: "test_lastgood", Build: func(context.Context, graph.Input) (graph.Payload, error) {
		if builds.Add(1) == 1 {
			return okPayload(), nil
		}
		p := okPayload()
		p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: "nowhere", Kind: graph.EdgePillar})
		return p, nil
	}})
	s := graph.From(e.d)
	first, err := s.Get(e.ctx(), "test_lastgood")
	if err != nil {
		t.Fatal(err)
	}
	s.Invalidate(e.ws, "test_lastgood")
	second, err := s.Get(e.ctx(), "test_lastgood")
	if err != nil {
		t.Fatalf("an invalid rebuild failed the request instead of serving the last good payload: %v", err)
	}
	if builds.Load() != 2 {
		t.Fatalf("builds %d, want 2", builds.Load())
	}
	if second.Meta.ContentKey != first.Meta.ContentKey || len(second.Edges) != 1 {
		t.Fatalf("served %d edges (key %s), want the last good payload (key %s)", len(second.Edges), second.Meta.ContentKey, first.Meta.ContentKey)
	}
	// With no last good payload, an invalid build is an error.
	graph.RegisterView(e.d, graph.View{Name: "test_bad", Build: func(context.Context, graph.Input) (graph.Payload, error) {
		p := okPayload()
		p.Nodes = append(p.Nodes, node("core", graph.KindCore))
		return p, nil
	}})
	if _, err := s.Get(e.ctx(), "test_bad"); err == nil {
		t.Fatal("an invalid first build was served")
	}
}

// Contributors run after the builder, in registration order, through the
// same validation (M08 adds the skill ring this way).
func TestContributorsRunInOrder(t *testing.T) {
	e := newEnv(t)
	var order []string
	graph.RegisterContributor(e.d, "test_contrib", func(_ context.Context, _ graph.Input, p *graph.Payload) error {
		order = append(order, "first")
		p.Nodes = append(p.Nodes, node("skill:a@x", graph.KindSkill))
		return nil
	})
	graph.RegisterView(e.d, graph.View{Name: "test_contrib", Build: func(context.Context, graph.Input) (graph.Payload, error) { return okPayload(), nil }})
	graph.RegisterContributor(e.d, "test_contrib", func(_ context.Context, _ graph.Input, p *graph.Payload) error {
		order = append(order, "second")
		p.Edges = append(p.Edges, graph.Edge{Source: "department:a", Target: "skill:a@x", Kind: graph.EdgeUsesSkill})
		return nil
	})
	p, err := graph.From(e.d).Get(e.ctx(), "test_contrib")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(order, ",") != "first,second" || p.Meta.Counts[graph.KindSkill] != 1 {
		t.Fatalf("order %v counts %v", order, p.Meta.Counts)
	}
}
