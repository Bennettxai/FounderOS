package skills_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M08-B07: the OE indexing job (§6.4).

func TestIndexOnCreate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("index")
	var bodies []map[string]any
	e.fake.SetObserver(func(r *http.Request, body []byte) {
		if r.URL.Path == "/api/ingest" {
			var m map[string]any
			_ = json.Unmarshal(body, &m)
			bodies = append(bodies, m)
		}
	})
	sk := e.create(tn, "indexed-skill", "Index me.", "Ops", "Admin")
	got := e.get(tn, sk.Slug)
	if got.OE.State != "indexed" || got.OE.IndexedSHA == nil || *got.OE.IndexedSHA != sk.CurrentSHA || got.OE.SignalID == nil || got.OEState != "indexed" {
		t.Fatalf("oe %+v", got.OE)
	}
	if len(bodies) != 1 || bodies[0]["title"] != "Skill: indexed-skill" || bodies[0]["source_id"] != "fos-skill:indexed-skill@"+sk.CurrentSHA[:12] || bodies[0]["text"] != sk.Body {
		t.Fatalf("ingest bodies %v", bodies)
	}
	if e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'oe' AND module = 'skills' AND cost_cents IS NULL`, tn.ws) != 1 {
		t.Fatal("no oe usage row with a null cost")
	}
	// A new version is indexed under its own source_id; the old one stays.
	r := e.putBody(tn, sk.Slug, skillDoc("indexed-skill", "Version two."), sk.CurrentSHA)
	want(t, r, http.StatusOK)
	v2 := e.get(tn, sk.Slug)
	if len(bodies) != 2 || bodies[1]["source_id"] != "fos-skill:indexed-skill@"+v2.CurrentSHA[:12] || *v2.OE.IndexedSHA != v2.CurrentSHA {
		t.Fatalf("v2 index %v %+v", bodies, v2.OE)
	}
	// Reindex sends it again.
	want(t, e.do(http.MethodPost, api+"/skills/"+sk.Slug+"/reindex", &tn.manager, tn.ws, nil), http.StatusAccepted)
	if len(bodies) != 3 {
		t.Fatalf("reindex sent %d", len(bodies))
	}
}

func TestIndexRetries(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("retry")
	e.fake.FailRoute("/api/ingest", 500)
	sk := e.create(tn, "flaky", "Fails at first.", "Ops", "Admin")
	got := e.get(tn, sk.Slug)
	if got.OE.State != "failed" || got.OE.Error == nil || *got.OE.Error == "" || got.OE.Attempts != 1 || got.OE.RetryAt == nil {
		t.Fatalf("first failure %+v", got.OE)
	}
	if d := got.OE.RetryAt.Sub(e.now); d != time.Minute {
		t.Fatalf("first retry in %s, want 1m", d)
	}
	sweep := func() {
		e.s.SweepIndex(platform.WithScope(context.Background(), platform.Scope{WorkspaceID: tn.ws, Actor: platform.ActorSystem, ActorID: "test"}))
	}
	sweep() // not due yet
	if e.get(tn, sk.Slug).OE.Attempts != 1 {
		t.Fatal("retried before its time")
	}
	for i, wait := range []time.Duration{time.Minute, 5 * time.Minute} {
		e.advance(wait)
		sweep()
		g := e.get(tn, sk.Slug)
		if g.OE.Attempts != i+2 || g.OE.State != "failed" {
			t.Fatalf("after %s: %+v", wait, g.OE)
		}
	}
	g := e.get(tn, sk.Slug)
	if d := g.OE.RetryAt.Sub(e.now); d != 30*time.Minute {
		t.Fatalf("third retry in %s, want 30m", d)
	}
	e.advance(30 * time.Minute)
	sweep()
	g = e.get(tn, sk.Slug)
	if g.OE.Attempts != 4 || g.OE.State != "failed" || g.OE.RetryAt != nil {
		t.Fatalf("after the last retry: %+v", g.OE)
	}
	e.advance(time.Hour)
	sweep()
	if e.get(tn, sk.Slug).OE.Attempts != 4 {
		t.Fatal("retried after the last retry")
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'skills.index_failed'`, tn.ws) != 4 {
		t.Fatal("each failure isn't in the activity log")
	}
	// Reindex after the engine recovers.
	e.fake.FailRoute("/api/ingest", 0)
	want(t, e.do(http.MethodPost, api+"/skills/"+sk.Slug+"/reindex", &tn.manager, tn.ws, nil), http.StatusAccepted)
	if g := e.get(tn, sk.Slug); g.OE.State != "indexed" || g.OE.Error != nil {
		t.Fatalf("after reindex %+v", g.OE)
	}
}

func TestIndexNotConfigured(t *testing.T) {
	e := newEnv(t, noOE)
	tn := e.tenant("nooe")
	sk := e.create(tn, "no-brain", "No brain yet.", "Ops", "Admin")
	if sk.OE.State != "not_configured" || sk.OEState != "not_configured" {
		t.Fatalf("oe %+v", sk.OE)
	}
	r := e.do(http.MethodPost, api+"/skills/"+sk.Slug+"/reindex", &tn.manager, tn.ws, nil)
	want(t, r, http.StatusServiceUnavailable)
	if code, _ := r.errBody(t); code != "not_configured" || !strings.Contains(string(r.body), "/connections#optimalengine") {
		t.Fatalf("reindex %s", r.body)
	}
	// The skills graph says the brain isn't set up and has no brain count.
	var p struct {
		Meta struct {
			OE    struct{ State string } `json:"oe"`
			Stats map[string]*int64      `json:"stats"`
		} `json:"meta"`
	}
	e.do(http.MethodGet, api+"/graph?view=skills", &tn.member, tn.ws, nil).json(t, &p)
	if p.Meta.OE.State != "none" || p.Meta.Stats["brain_skills"] != nil || p.Meta.Stats["skills"] == nil || *p.Meta.Stats["skills"] != 1 {
		t.Fatalf("meta %+v", p.Meta)
	}
}
