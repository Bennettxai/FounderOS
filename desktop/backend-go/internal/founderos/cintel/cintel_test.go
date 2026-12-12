package cintel

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"gopkg.in/yaml.v3"
)

func cfgWith(m map[string]string) platform.Config {
	return platform.ConfigFrom(func(k string) string { return m[k] })
}

func TestFakeEnsureWorkspaceIsIdempotent(t *testing.T) {
	cfg := cfgWith(map[string]string{"FOS_FAKES": "cintel"})
	d := platform.NewDeps(cfg, nil, nil, nil)
	Attach(d, New(cfg))
	sc, ok := From(d).(*Scoped)
	if !ok || !sc.Fake() {
		t.Fatalf("fake not selected: %T", From(d))
	}
	f, c := sc.TheFake(), Client(sc)
	ws := uuid.New()
	a, err := c.EnsureWorkspace(context.Background(), ws)
	if err != nil || a.Slug != "fos-"+ws.String() {
		t.Fatalf("ensure %+v %v", a, err)
	}
	if _, err := uuid.Parse(a.ID); err != nil {
		t.Fatalf("the fork needs a uuid workspace id, got %q", a.ID)
	}
	b, _ := c.EnsureWorkspace(context.Background(), ws)
	if a != b || len(f.Calls()) != 2 {
		t.Fatalf("second ensure %+v calls %d", b, len(f.Calls()))
	}
	if h := c.Health(context.Background()); h.State == platform.StateLive || !h.Fake {
		t.Fatalf("a fake never shows live: %+v", h)
	}
	f.Set(fakes.ScenarioError)
	var pe *platform.Error
	if _, err := c.EnsureWorkspace(context.Background(), ws); !errors.As(err, &pe) || pe.Status != 502 {
		t.Fatalf("error scenario %v", err)
	}
}

func TestNotConfiguredWithoutURLAndKey(t *testing.T) {
	c := New(cfgWith(nil))
	var pe *platform.Error
	if _, err := c.EnsureWorkspace(context.Background(), uuid.New()); !errors.As(err, &pe) || pe.Status != 503 || pe.Setup != "/connections#contentlab" {
		t.Fatalf("ensure %v", err)
	}
	if _, err := c.Do(context.Background(), Call{Method: "GET", Path: "/internal/v1/sources"}); !errors.As(err, &pe) || pe.Status != 503 {
		t.Fatalf("do %v", err)
	}
	if h := c.Health(context.Background()); h.State != platform.StateNotSetUp {
		t.Fatalf("health %+v", h)
	}
	if _, ok := New(cfgWith(map[string]string{"CINTEL_URL": "http://127.0.0.1:3001", "CINTEL_INTERNAL_KEY": "k"})).(*HTTPClient); !ok {
		t.Fatal("URL and key select the real client")
	}
}

const testKey = "internal-key-0123456789abcdef0123456789"

func TestClientSendsHeadersAndPassesForkErrors(t *testing.T) {
	var got http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		switch r.URL.Path {
		case "/internal/v1/sources":
			w.WriteHeader(409)
			_, _ = io.WriteString(w, `{"error":{"code":"exists","message":"me on instagram is already a source.","ref":"x"}}`)
		case "/internal/v1/pages/today":
			_, _ = io.WriteString(w, `{"page":"today"}`)
		default:
			w.WriteHeader(500)
			_, _ = io.WriteString(w, `{"error":{"code":"database_error","message":"The Content Lab database refused the request.","ref":"y"}}`)
		}
	}))
	defer srv.Close()
	c := NewHTTP(srv.URL, testKey, nil)
	fos := uuid.New()
	res, err := c.Do(context.Background(), Call{Method: "GET", Path: "/internal/v1/pages/today", Acting: "11111111-1111-4111-8111-111111111111", FOS: fos, Ref: "r1"})
	if err != nil || res.Status != 200 || string(res.Body) != `{"page":"today"}` {
		t.Fatalf("page %v %d %s", err, res.Status, res.Body)
	}
	if got.Get("X-Internal-Key") != testKey || got.Get("X-FOS-Workspace") != fos.String() || got.Get("X-Acting-Workspace") == "" || got.Get("X-Request-Id") != "r1" {
		t.Fatalf("headers %v", got)
	}
	res, err = c.Do(context.Background(), Call{Method: "POST", Path: "/internal/v1/sources", Body: map[string]string{"handle": "me"}})
	var pe *platform.Error
	if err != nil || !errors.As(Decode(res, nil), &pe) || pe.Status != 409 || pe.Code != "exists" {
		t.Fatalf("409 passes through: %v %v", err, Decode(res, nil))
	}
	if _, err := c.Do(context.Background(), Call{Method: "GET", Path: "/internal/v1/runs"}); !errors.As(err, &pe) || pe.Status != 502 || !strings.Contains(pe.Message, "database refused") {
		t.Fatalf("5xx is 502 with the fork's error: %v", err)
	}
}

func TestClientRefusedConnectionIs502(t *testing.T) {
	c := NewHTTP("http://127.0.0.1:1", testKey, nil)
	var pe *platform.Error
	if _, err := c.Do(context.Background(), Call{Method: "GET", Path: "/internal/v1/sources"}); !errors.As(err, &pe) || pe.Status != 502 {
		t.Fatalf("refused %v", err)
	}
	if h := c.Health(context.Background()); h.State != platform.StateError || h.Detail != "Content Lab service is not running." {
		t.Fatalf("health %+v", h)
	}
}

// X30: a key echoed in an upstream error never reaches the caller.
func TestClientRedactsEchoedKeys(t *testing.T) {
	apifyKey := "apify_api_WORKSPACE_SECRET_9876"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.WriteHeader(422)
		_, _ = io.WriteString(w, `{"error":{"code":"refused","message":"bad key `+r.Header.Get("X-Internal-Key")+` and body `+string(b)+`","ref":"z"}}`)
	}))
	defer srv.Close()
	c := NewHTTP(srv.URL, testKey, nil)
	res, err := c.Do(context.Background(), Call{Method: "POST", Path: "/internal/v1/runs", Body: map[string]any{"credentials": map[string]string{"apify_token": apifyKey}}, Secrets: []string{apifyKey}})
	if err != nil {
		t.Fatal(err)
	}
	all := string(res.Body) + Decode(res, nil).Error()
	if strings.Contains(all, testKey) || strings.Contains(all, apifyKey) {
		t.Fatalf("a secret leaked: %s", all)
	}
	if !strings.Contains(all, "[redacted]") {
		t.Fatalf("expected redaction marks: %s", all)
	}
}

func TestClientAllowList(t *testing.T) {
	hit := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer srv.Close()
	c := NewHTTP(srv.URL, testKey, nil)
	for _, bad := range []Call{
		{Method: "GET", Path: "/api/v1/scrape"},
		{Method: "POST", Path: "/internal/v1/pages/today"},
		{Method: "GET", Path: "/internal/v1/sheets/post/../../health"},
		{Method: "GET", Path: "/internal/v1/sheets/post/%2e%2e"},
		{Method: "GET", Path: "/internal/v1/pages/today/extra"},
		{Method: "DELETE", Path: "/internal/v1/usage"},
	} {
		if _, err := c.Do(context.Background(), bad); err != ErrNotAllowed {
			t.Fatalf("%s %s: %v", bad.Method, bad.Path, err)
		}
	}
	if hit {
		t.Fatal("an unlisted path reached the service")
	}
}

func repoRoot(t *testing.T) string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..")
}

func contract(t *testing.T) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(repoRoot(t), "services", "content-lab", "openapi.internal.yaml"))
	if err != nil {
		t.Fatalf("read contract: %v", err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func TestRoutesMatchContract(t *testing.T) {
	doc := contract(t)
	var want []string
	for p, ops := range doc["paths"].(map[string]any) {
		for m := range ops.(map[string]any) {
			want = append(want, strings.ToUpper(m)+" "+p)
		}
	}
	got := append([]string(nil), Routes...)
	sort.Strings(want)
	sort.Strings(got)
	if strings.Join(want, "\n") != strings.Join(got, "\n") {
		t.Fatalf("Routes differ from openapi.internal.yaml:\nwant\n%s\ngot\n%s", strings.Join(want, "\n"), strings.Join(got, "\n"))
	}
}

func TestFakeFixturesMatchContract(t *testing.T) {
	doc := contract(t)
	schemas := doc["components"].(map[string]any)["schemas"].(map[string]any)
	check := func(name string, raw json.RawMessage, where string) {
		var v any
		if err := json.Unmarshal(raw, &v); err != nil {
			t.Fatalf("%s: %v", where, err)
		}
		if errs := Validate(schemas[name], v, "$"); len(errs) > 0 {
			t.Fatalf("%s does not match %s: %s", where, name, strings.Join(errs[:min(5, len(errs))], "; "))
		}
	}
	for _, name := range Worlds {
		w, err := LoadWorld(name)
		if err != nil {
			t.Fatal(err)
		}
		if len(w.Pages) != 6 {
			t.Fatalf("%s has %d pages", name, len(w.Pages))
		}
		for p, raw := range w.Pages {
			check("PageView", raw, name+"/pages/"+p)
		}
		for k, byID := range w.Sheets {
			for id, raw := range byID {
				check("SheetView", raw, name+"/sheets/"+k+"/"+id)
			}
		}
		check("AskView", w.Ask, name+"/ask")
		check("SetupView", w.Setup, name+"/setup")
	}
	// A wrong shape is caught (the validator is not a no-op).
	if errs := Validate(schemas["Num"], map[string]any{"value": "1.4x", "n": 3}, "$"); len(errs) == 0 {
		t.Fatal("validator accepted a bad Num")
	}
}

func TestFakeServesWorldsAndState(t *testing.T) {
	f := NewFake(false)
	ctx := context.Background()
	ws, fos := "11111111-1111-4111-8111-111111111111", uuid.New()
	res, err := f.Do(ctx, Call{Method: "GET", Path: "/internal/v1/pages/today", Acting: ws, FOS: fos})
	if err != nil || !strings.Contains(string(res.Body), `"text":"1.4x"`) {
		t.Fatalf("today on full: %v", err)
	}
	f.SetWorld("thin")
	res, _ = f.Do(ctx, Call{Method: "GET", Path: "/internal/v1/pages/today", Acting: ws, FOS: fos})
	if !strings.Contains(string(res.Body), `"mode":{"state":"thin"`) {
		t.Fatalf("thin world: %.200s", res.Body)
	}
	if res, _ := f.Do(ctx, Call{Method: "POST", Path: "/internal/v1/runs", Acting: ws, Body: map[string]any{"fos_run_id": uuid.NewString(), "line": "apify.sync", "kind": "sync", "max_usd": 3}}); res.Status != 409 {
		t.Fatalf("no reservation: %d", res.Status)
	}
	run, _ := f.Do(ctx, Call{Method: "POST", Path: "/internal/v1/runs", Acting: ws, Body: map[string]any{"fos_run_id": uuid.NewString(), "line": "apify.sync", "kind": "sync", "max_usd": 3, "reservation_id": uuid.NewString()}})
	var started struct {
		RunID string `json:"run_id"`
	}
	_ = json.Unmarshal(run.Body, &started)
	var states []string
	for i := 0; i < 3; i++ {
		r, _ := f.Do(ctx, Call{Method: "GET", Path: "/internal/v1/runs/" + started.RunID, Acting: ws})
		var p struct{ State string }
		_ = json.Unmarshal(r.Body, &p)
		states = append(states, p.State)
	}
	if strings.Join(states, ",") != "running,done,done" {
		t.Fatalf("progress %v", states)
	}
	u, _ := f.Do(ctx, Call{Method: "GET", Path: "/internal/v1/usage", Acting: ws})
	if !strings.Contains(string(u.Body), `"cost_usd":0`) {
		t.Fatalf("zero-cost usage row: %s", u.Body)
	}
	f.Set(fakes.ScenarioNotConfigured)
	var pe *platform.Error
	if _, err := f.Do(ctx, Call{Method: "GET", Path: "/internal/v1/setup", Acting: ws}); !errors.As(err, &pe) || pe.Status != 503 {
		t.Fatalf("not_configured scenario: %v", err)
	}
}
