package studio

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const liveTestToken = "apify_api_SECRET123"

// fakeApifyAPI answers the four Apify calls Find angles and its health
// check make, and records the run input.
func fakeApifyAPI(t *testing.T, finalStatus string) (*httptest.Server, *atomic.Int32, *map[string]any) {
	t.Helper()
	polls := &atomic.Int32{}
	input := map[string]any{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+liveTestToken || strings.Contains(r.URL.RawQuery, liveTestToken) {
			w.WriteHeader(401)
			// Providers sometimes echo the token they were sent; the client must redact it.
			_, _ = w.Write([]byte(`{"error":{"message":"bad token ` + strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ") + `"}}`))
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/acts/apify~instagram-scraper/runs":
			if r.URL.Query().Get("maxTotalChargeUsd") != "0.25" {
				t.Errorf("charge cap %q", r.URL.Query().Get("maxTotalChargeUsd"))
			}
			_ = json.NewDecoder(r.Body).Decode(&input)
			_, _ = w.Write([]byte(`{"data":{"id":"run1","status":"RUNNING","defaultDatasetId":"ds1"}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/actor-runs/run1":
			st := "RUNNING"
			if polls.Add(1) >= 2 {
				st = finalStatus
			}
			_, _ = w.Write([]byte(`{"data":{"id":"run1","status":"` + st + `","defaultDatasetId":"ds1","usageTotalUsd":0.04}}`))
		case r.Method == http.MethodPost && r.URL.Path == "/actor-runs/run1/abort":
			_, _ = w.Write([]byte(`{"data":{"id":"run1","status":"ABORTED"}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/datasets/ds1/items":
			_, _ = w.Write([]byte(`[{"url":"https://www.instagram.com/p/AAA/","caption":"One  agent\nruns the team"},{"shortCode":"BBB","caption":"no url"},{"caption":"dropped"}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/users/me":
			_, _ = w.Write([]byte(`{"data":{"id":"u1","username":"someone"}}`))
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, polls, &input
}

func testApify(base string) httpApify {
	a := newHTTPApify(liveTestToken)
	a.base, a.poll, a.timeout = base, 5*time.Millisecond, 2*time.Second
	return a
}

func TestApifyLiveSearchInstagram(t *testing.T) {
	srv, polls, input := fakeApifyAPI(t, "SUCCEEDED")
	a := testApify(srv.URL)
	got, err := a.SearchInstagram(context.Background(), "  One agent runs the team  ")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"https://www.instagram.com/p/AAA/ One agent runs the team", "https://www.instagram.com/p/BBB/ no url"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("posts %q", got)
	}
	if (*input)["search"] != "One agent runs the team" || (*input)["resultsType"] != "posts" || polls.Load() < 2 {
		t.Fatalf("input %v polls %d", *input, polls.Load())
	}
	if !a.Live() || !a.Configured() {
		t.Fatal("the live client is live and configured")
	}
}

func TestApifyLiveRunFailureAndTimeout(t *testing.T) {
	srv, _, _ := fakeApifyAPI(t, "FAILED")
	if _, err := testApify(srv.URL).SearchInstagram(context.Background(), "q"); err == nil || !strings.Contains(platform.AsError(err).Message+err.Error(), "failed") {
		t.Fatalf("a failed run is an error: %v", err)
	}
	slow, _, _ := fakeApifyAPI(t, "RUNNING")
	a := testApify(slow.URL)
	a.timeout = 30 * time.Millisecond
	if _, err := a.SearchInstagram(context.Background(), "q"); err == nil {
		t.Fatal("a run that never finishes times out")
	}
}

func TestApifyLiveHealthAndRedaction(t *testing.T) {
	srv, _, _ := fakeApifyAPI(t, "SUCCEEDED")
	if h := testApify(srv.URL).Health(context.Background()); h.State != platform.StateLive {
		t.Fatalf("health %+v", h)
	}
	bad := testApify(srv.URL)
	bad.token = "apify_api_WRONG456"
	h := bad.Health(context.Background())
	if h.State != platform.StateError || strings.Contains(h.Detail, "WRONG456") || !strings.Contains(h.Detail, "401") {
		t.Fatalf("refused token: %+v", h)
	}
	_, err := bad.SearchInstagram(context.Background(), "q")
	if err == nil || strings.Contains(err.Error(), "WRONG456") || strings.Contains(platform.AsError(err).Message, "WRONG456") {
		t.Fatalf("errors never carry the token: %v", err)
	}
}

func TestZernioLiveHealth(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer zk" {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":"unauthorized","message":"invalid key zk-wrong"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"a1","platform":"instagram","username":"x"},{"id":"a2","platform":"facebook","displayName":"y"}],"pagination":{"nextCursor":null,"hasMore":false}}`))
	}))
	defer srv.Close()
	z := httpZernio{key: "zk", base: srv.URL, hc: platform.RedactingClient(&http.Client{Timeout: time.Second})}
	if h := z.Health(context.Background()); h.State != platform.StateLive || h.Detail != "Posts to @x (instagram) and y (facebook)." {
		t.Fatalf("live: %+v", h)
	}
	z.key = "zk-wrong"
	if h := z.Health(context.Background()); h.State != platform.StateError || !strings.Contains(h.Detail, "invalid key") || strings.Contains(h.Detail, "zk-wrong") {
		t.Fatalf("refused: %+v", h)
	}
}

func TestLiveHealthReplacesPlaceholders(t *testing.T) {
	d := platform.NewDeps(platform.ConfigFrom(func(string) string { return "" }), nil, nil, nil)
	calls := 0
	d.Services.Register("apify", "Apify", func(context.Context) platform.ServiceHealth {
		return platform.ServiceHealth{State: platform.StateKeySaved}
	})
	s := &Service{d: d, zernioReal: notConfiguredZernio{}, apifyReal: httpApify{}}
	s.registerLiveHealth()
	c := &cachedHealth{check: func(context.Context) platform.ServiceHealth {
		calls++
		return platform.ServiceHealth{State: platform.StateLive}
	}, now: d.Now}
	d.Services.Register("apify", "Apify", c.get)
	c.get(context.Background())
	c.get(context.Background())
	if calls != 1 {
		t.Fatalf("a health answer is reused for a minute: %d calls", calls)
	}
}
