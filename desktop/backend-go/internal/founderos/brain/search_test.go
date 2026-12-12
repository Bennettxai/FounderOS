package brain_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
)

type searchBody struct {
	Query   string `json:"query"`
	Results []struct {
		URI         string   `json:"uri"`
		Title       string   `json:"title"`
		L0Abstract  string   `json:"l0_abstract"`
		Score       *float64 `json:"score"`
		WorkspaceID string   `json:"workspace_id"`
		Inherited   bool     `json:"inherited"`
	} `json:"results"`
	Total           int  `json:"total"`
	KeywordOnly     bool `json:"keyword_only"`
	InheritedHidden int  `json:"inherited_hidden"`
}

func (e *env) search(tn tenant, q string, extra string) (resp, searchBody) {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/search?q="+url.QueryEscape(q)+extra, &tn.member, tn.ws, nil)
	var b searchBody
	if r.code == http.StatusOK {
		r.json(e.t, &b)
	}
	return r, b
}

// M07-B05: hits come back as citations (research/05 §1.10).
func TestSearchCitationShape(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cite")
	e.seed(tn, 3, "inbox")
	r, b := e.search(tn, "growth retainer", "&limit=2")
	want(t, r, http.StatusOK)
	if b.Query != "growth retainer" || len(b.Results) != 2 || b.Total < 2 {
		t.Fatalf("search %+v", b)
	}
	ws := e.oeWS(tn)
	for _, h := range b.Results {
		if !strings.HasPrefix(h.URI, "optimal://") || h.Title == "" || h.L0Abstract == "" || h.Score == nil || h.WorkspaceID != ws || h.Inherited {
			t.Fatalf("citation %+v", h)
		}
	}
	if !strings.Contains(string(r.body), `"l0_abstract"`) || !strings.Contains(string(r.body), `"inherited":false`) {
		t.Fatalf("citation keys: %s", r.body)
	}
	// The limit is 1 to 25.
	r, _ = e.search(tn, "x", "&limit=26")
	wantErr(t, r, http.StatusBadRequest, "invalid_limit")
	// The embedder down: keyword search, and hybrid is never requested.
	e.fake.SetMode(oe.ModeEmbedderDown)
	e.advance(brain.ViewTTL)
	_, b = e.search(tn, "growth", "")
	if !b.KeywordOnly {
		t.Fatal("keyword_only not reported with the embedder down")
	}
}

// M07-B05: inherited hits (org sections) are dropped and counted.
func TestInheritedHidden(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("inherit")
	e.seed(tn, 1, "inbox")
	ws := e.oeWS(tn)
	e.fake.SeedInherited(ws, "Org pricing", "The org-wide growth retainer policy.")
	e.fake.SeedInherited(ws, "Org rules", "Another growth retainer rule from the org.")
	r, b := e.search(tn, "growth retainer", "")
	want(t, r, http.StatusOK)
	if len(b.Results) != 1 || b.InheritedHidden != 2 {
		t.Fatalf("results %d inherited_hidden %d", len(b.Results), b.InheritedHidden)
	}
	for _, h := range b.Results {
		if h.Inherited {
			t.Fatal("an inherited hit was shown")
		}
	}
}

// M07-B05: an empty query answers nothing and never calls OE.
func TestEmptyQueryNoCall(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("emptyq")
	e.seed(tn, 2, "inbox")
	before := e.fake.Calls("/api/search")
	for _, q := range []string{"", "   "} {
		r, b := e.search(tn, q, "")
		want(t, r, http.StatusOK)
		if len(b.Results) != 0 || b.Total != 0 {
			t.Fatalf("empty query answered %+v", b)
		}
	}
	if e.fake.Calls("/api/search") != before {
		t.Fatal("an empty query called OE")
	}
	// No brain at all: still no call, and search is 503 with the Set up link.
	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("emptyq-none")
	r, _ := e2.search(tn2, "pricing", "")
	wantErr(t, r, http.StatusServiceUnavailable, "not_configured")
	if !strings.Contains(string(r.body), brain.SetupOE) {
		t.Fatalf("no Set up link: %s", r.body)
	}
}

// M07-B05: read reports the tier OE served, honestly.
func TestReadReportsServedTier(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("tier")
	e.seed(tn, 1, "inbox")
	_, b := e.search(tn, "growth", "")
	uri := b.Results[0].URI
	read := func(tier string) (resp, map[string]any) {
		r := e.do(http.MethodGet, api+"/brain/read?uri="+url.QueryEscape(uri)+"&tier="+tier, &tn.member, tn.ws, nil)
		var m map[string]any
		if r.code == http.StatusOK {
			r.json(t, &m)
		}
		return r, m
	}
	r, m := read("l1")
	want(t, r, http.StatusOK)
	if m["requested_tier"] != "l1" || m["served_tier"] != "full" {
		t.Fatalf("l1 read served %v requested %v; OE fell back to full and it must say so", m["served_tier"], m["requested_tier"])
	}
	r, m = read("l0")
	if m["served_tier"] != "l0" || m["content"] == "" || m["node"] != "inbox" || m["genre"] == nil || m["modified_at"] == nil {
		t.Fatalf("l0 read %v", m)
	}
	r, m = read("")
	if m["requested_tier"] != "full" || m["served_tier"] != "full" || !strings.Contains(m["content"].(string), "growth retainer") {
		t.Fatalf("default read %v", m)
	}
	r, _ = read("l9")
	wantErr(t, r, http.StatusBadRequest, "invalid_tier")
	r = e.do(http.MethodGet, api+"/brain/read?uri="+url.QueryEscape("optimal://nope/x.md"), &tn.member, tn.ws, nil)
	want(t, r, http.StatusNotFound)
}

// M07-B05: OE 503 busy is retried once after its Retry-After.
func TestBusyRetriedOnce(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("busy")
	e.seed(tn, 2, "inbox")
	_, _ = e.search(tn, "growth", "")
	before := e.fake.Calls("/api/search")
	e.fake.BusyOnce("/api/search", 1)
	r, b := e.search(tn, "growth", "")
	want(t, r, http.StatusOK)
	if len(b.Results) == 0 || e.fake.Calls("/api/search")-before != 2 {
		t.Fatalf("busy once: %d calls, %d results", e.fake.Calls("/api/search")-before, len(b.Results))
	}
	// Busy twice: one retry only, then the real error.
	before = e.fake.Calls("/api/search")
	e.fake.BusyOnce("/api/search", 2)
	r, _ = e.search(tn, "growth", "")
	wantErr(t, r, http.StatusBadGateway, "oe_failed")
	if e.fake.Calls("/api/search")-before != 2 {
		t.Fatalf("busy twice: %d calls, want 2", e.fake.Calls("/api/search")-before)
	}
	// OE down: search answers 502 with the reason, never an empty list.
	e.fake.Set(fakes.ScenarioError)
	e.advance(brain.ViewTTL + 1)
	r, _ = e.search(tn, "growth", "")
	wantErr(t, r, http.StatusBadGateway, "oe_failed")
}

// Search against the real local engine.
func TestSearchAgainstLiveOE(t *testing.T) {
	e := newEnv(t, liveOE(t))
	tn := e.tenant("live search")
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Zephyr pricing", "text": "Zephyr is the codename for the enterprise growth retainer at 9000 a month."})
	want(t, r, http.StatusCreated)
	r, b := e.search(tn, "Zephyr", "")
	want(t, r, http.StatusOK)
	if len(b.Results) == 0 || !strings.Contains(b.Results[0].Title, "Zephyr") || b.Results[0].Inherited {
		t.Fatalf("live search %+v", b)
	}
	rr := e.do(http.MethodGet, api+"/brain/read?tier=full&uri="+url.QueryEscape(b.Results[0].URI), &tn.member, tn.ws, nil)
	want(t, rr, http.StatusOK)
	if !strings.Contains(string(rr.body), "9000") || !strings.Contains(string(rr.body), `"served_tier":"full"`) {
		t.Fatalf("live read %s", rr.body)
	}
}
