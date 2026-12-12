package platform

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestSystemReportsFakesAndNeverLiveForAFake(t *testing.T) {
	e := newEnv(t)
	e.d.Config.Fakes = map[string]bool{"llm": true, "miosa": true, "bogus": true}
	var calls atomic.Int32
	e.d.Services.Register("miosa", "MIOSA", func(context.Context) ServiceHealth {
		calls.Add(1)
		return ServiceHealth{State: StateLive, Fake: true, Scenario: "ok"}
	})
	e.d.Services.Register("oe", "OptimalEngine", func(context.Context) ServiceHealth {
		return ServiceHealth{State: StateNotSetUp, Detail: "OPTIMAL_ENGINE_URL is not set."}
	})
	tn := e.tenant("system")
	r := e.do(http.MethodGet, "/api/v1/fos/system", &tn.member, tn.ws, nil, nil)
	if r.code != 200 {
		t.Fatalf("status %d %s", r.code, r.body)
	}
	var st SystemStatus
	r.json(t, &st)
	if !st.FakesOn || len(st.Fakes) != 2 || st.Fakes[0] != "llm" || st.Fakes[1] != "miosa" {
		t.Fatalf("fakes %+v", st.Fakes)
	}
	if st.LiveSpend.Allowed {
		t.Fatal("live spend allowed by default")
	}
	got := map[string]ServiceHealth{}
	for _, s := range st.Services {
		got[s.Service] = s
	}
	if m := got["miosa"]; m.State != StateKeySaved || !m.Fake || m.Setup != "/connections#miosa" {
		t.Fatalf("miosa %+v", m)
	}
	if o := got["oe"]; o.State != StateNotSetUp || o.Setup != "/connections#oe" || o.Label != "OptimalEngine" {
		t.Fatalf("oe %+v", o)
	}
	// Cached for 30 s; fresh=1 re-runs.
	e.do(http.MethodGet, "/api/v1/fos/system", &tn.member, tn.ws, nil, nil)
	if calls.Load() != 1 {
		t.Fatalf("checks ran %d times, want 1 (cached)", calls.Load())
	}
	e.do(http.MethodGet, "/api/v1/fos/system?fresh=1", &tn.member, tn.ws, nil, nil)
	if calls.Load() != 2 {
		t.Fatalf("fresh did not re-run: %d", calls.Load())
	}
}

func TestWorkspaceHookRunsOncePerWorkspace(t *testing.T) {
	e := newEnv(t)
	var runs atomic.Int32
	var seenWS atomic.Value
	e.d.OnWorkspaceSeen("test.hook", func(ctx context.Context, ws uuid.UUID) {
		s, ok := ScopeFrom(ctx)
		if !ok || s.WorkspaceID != ws || s.Actor != ActorSystem {
			t.Errorf("hook scope %+v", s)
		}
		seenWS.Store(ws)
		runs.Add(1)
	})
	tn := e.tenant("hook")
	for i := 0; i < 3; i++ {
		e.do(http.MethodGet, "/api/v1/fos/system", &tn.member, tn.ws, nil, nil)
	}
	e.d.WaitBackground()
	if runs.Load() != 1 || seenWS.Load() != tn.ws {
		t.Fatalf("hook ran %d times", runs.Load())
	}
	e.d.ForgetWorkspace(tn.ws)
	e.do(http.MethodGet, "/api/v1/fos/system", &tn.member, tn.ws, nil, nil)
	e.d.WaitBackground()
	if runs.Load() != 2 {
		t.Fatalf("after forget: %d", runs.Load())
	}
}
