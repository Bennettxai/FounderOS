package miosa

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func status(t *testing.T, err error) int {
	t.Helper()
	var pe *platform.Error
	if !errors.As(err, &pe) {
		t.Fatalf("not a platform error: %v", err)
	}
	return pe.Status
}

// overHTTP runs the real client against the fake through a real HTTP server.
func overHTTP(t *testing.T) (*REST, *Fake) {
	f := NewFake()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return NewREST(Options{BaseURL: srv.URL + "/api/v1", APIKey: "msk_test", Backoff: time.Millisecond}), f
}

func TestComputersAgainstFake(t *testing.T) {
	c, f := overHTTP(t)
	ctx := context.Background()
	ws := uuid.New()
	if _, err := c.CreateComputer(ctx, CreateComputerInput{Name: "x"}, ""); err == nil {
		t.Fatal("create without a workspace tag must fail")
	}
	comp, err := c.CreateComputer(ctx, CreateComputerInput{WorkspaceID: ws, Name: "editor", Size: "small"}, "idem-1")
	if err != nil {
		t.Fatal(err)
	}
	if comp.Metadata[WorkspaceTag] != ws.String() || comp.Visibility != DefaultVisibility || comp.TemplateType != "miosa-desktop" || comp.Status != "provisioning" {
		t.Fatalf("created %+v", comp)
	}
	again, err := c.CreateComputer(ctx, CreateComputerInput{WorkspaceID: ws, Name: "editor"}, "idem-1")
	if err != nil || again.ID != comp.ID {
		t.Fatalf("replay made %s (want %s): %v", again.ID, comp.ID, err)
	}
	list, err := c.ListComputers(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list %v %v", list, err)
	}
	if err := c.StartComputer(ctx, comp.ID, ""); err != nil {
		t.Fatal(err)
	}
	got, _ := c.GetComputer(ctx, comp.ID)
	if got.Status != "active" {
		t.Fatalf("status after start %s", got.Status)
	}
	if err := c.StopComputer(ctx, comp.ID); err != nil {
		t.Fatal(err)
	}
	if err := c.RestartComputer(ctx, comp.ID, ""); err != nil {
		t.Fatal(err)
	}
	if r, err := c.ResizeComputer(ctx, comp.ID, "xlarge", ""); err != nil || r.Size != "xl" {
		t.Fatalf("resize %+v %v", r, err)
	}
	if e, err := c.ComputerEmbed(ctx, comp.ID); err != nil || !strings.Contains(e.URL, comp.Slug) {
		t.Fatalf("embed %+v %v", e, err)
	}
	if st, err := c.ComputerStreamToken(ctx, comp.ID); err != nil || st.Token == "" {
		t.Fatalf("stream token %+v %v", st, err)
	}
	if r, err := c.Exec(ctx, comp.ID, "echo hi", 10); err != nil || r.Text() != "hi\n" || r.ExitCode != 0 {
		t.Fatalf("exec %+v %v", r, err)
	}
	if r, err := c.ExecPython(ctx, comp.ID, "print(1)", 10); err != nil || !strings.Contains(r.Text(), "print(1)") {
		t.Fatalf("python %+v %v", r, err)
	}
	if err := c.WriteFile(ctx, comp.ID, "/workspace/in/a.txt", []byte("abc")); err != nil {
		t.Fatal(err)
	}
	if files, err := c.ListFiles(ctx, comp.ID, "/workspace/in"); err != nil || len(files) != 1 || files[0].Size != 3 {
		t.Fatalf("files %+v %v", files, err)
	}
	if b, err := c.ReadFile(ctx, comp.ID, "/workspace/in/a.txt"); err != nil || string(b) != "abc" {
		t.Fatalf("read %q %v", b, err)
	}
	if err := c.DeleteComputer(ctx, comp.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetComputer(ctx, comp.ID); status(t, err) != 404 {
		t.Fatalf("deleted computer: %v", err)
	}

	// Money actions always carry an Idempotency-Key; stop does not need one.
	keyed := map[string]bool{}
	for _, r := range f.Requests {
		parts := strings.Fields(r)
		keyed[parts[0]+" "+lastSeg(parts[1])] = len(parts) == 3
	}
	for _, want := range []string{"POST computers", "POST start", "POST restart", "POST resize"} {
		if !keyed[want] {
			t.Errorf("%s sent no Idempotency-Key (%v)", want, f.Requests)
		}
	}
	if keyed["POST stop"] {
		t.Error("stop should not need a key")
	}
}

func lastSeg(p string) string { return p[strings.LastIndex(p, "/")+1:] }

func TestSandboxesAgainstFake(t *testing.T) {
	c, f := overHTTP(t)
	ctx := context.Background()
	ws := uuid.New()
	if _, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: ws, Name: "r", TimeoutSec: 90000}, ""); status(t, err) != 400 {
		t.Fatalf("over 24 h: %v", err)
	}
	sb, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: ws, Name: "render", TemplateID: "python-3.12", TimeoutSec: 3600}, "")
	if err != nil || sb.Status != "running" || sb.Metadata[WorkspaceTag] != ws.String() {
		t.Fatalf("sandbox %+v %v", sb, err)
	}
	for _, step := range []func() error{
		func() error { return c.PauseSandbox(ctx, sb.ID) },
		func() error { return c.ResumeSandbox(ctx, sb.ID, "") },
		func() error { return c.ExtendSandbox(ctx, sb.ID, 7200, "") },
		func() error { return c.SandboxWriteFile(ctx, sb.ID, "/job/in.json", []byte(`{}`)) },
	} {
		if err := step(); err != nil {
			t.Fatal(err)
		}
	}
	u, err := c.SandboxUsage(ctx, sb.ID)
	if err != nil || u.BillingRateCentsHour == nil || *u.BillingRateCentsHour != 12 || u.PausedRateCentsHour == nil {
		t.Fatalf("usage %+v %v", u, err)
	}
	if _, err := c.ResizeSandbox(ctx, sb.ID, 4, 8192, ""); err != nil {
		t.Fatal(err)
	}
	if r, err := c.SandboxExec(ctx, sb.ID, "echo done", 30); err != nil || r.Text() != "done\n" {
		t.Fatalf("exec %+v %v", r, err)
	}
	if list, err := c.ListSandboxes(ctx); err != nil || len(list) != 1 {
		t.Fatalf("list %v %v", list, err)
	}
	if err := c.DeleteSandbox(ctx, sb.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetSandbox(ctx, sb.ID); status(t, err) != 404 {
		t.Fatalf("deleted sandbox: %v", err)
	}
	var resumeKeyed bool
	for _, r := range f.Requests {
		if strings.HasPrefix(r, "POST /api/v1/sandboxes/"+sb.ID+"/resume ") {
			resumeKeyed = true
		}
	}
	if !resumeKeyed {
		t.Fatalf("resume sent no Idempotency-Key: %v", f.Requests)
	}
}

func TestCreditsUsageAndHostsAgainstFake(t *testing.T) {
	c, _ := overHTTP(t)
	ctx := context.Background()
	b, err := c.CreditsBalance(ctx)
	if err != nil || b.Balance == nil || *b.Balance != 99310 {
		t.Fatalf("balance %+v %v", b, err)
	}
	u, err := c.CreditsUsage(ctx)
	if err != nil || u.TotalCredits == nil || *u.TotalCredits != 1500 {
		t.Fatalf("credits usage %+v %v", u, err)
	}
	tx, err := c.CreditsTransactions(ctx, 1, 50)
	if err != nil || len(tx) != 1 {
		t.Fatalf("transactions %v %v", tx, err)
	}
	s, err := c.UsageSummary(ctx)
	if err != nil || s.TotalCredits == nil {
		t.Fatalf("summary %+v %v", s, err)
	}
	page, err := c.UsageSessions(ctx, "cmp_1", "", 50)
	if err != nil || len(page.Sessions) != 1 || page.Sessions[0].CreditsUsed == nil || page.Sessions[0].EndedAt != nil {
		t.Fatalf("sessions %+v %v", page, err)
	}
	ws := uuid.New()
	h, err := c.RegisterHost(ctx, RegisterHostInput{WorkspaceID: ws, Name: "brody-mac"}, "")
	if err != nil || h.HostKey == nil || h.Labels[WorkspaceTag] != ws.String() {
		t.Fatalf("host %+v %v", h, err)
	}
	hosts, _ := c.ListHosts(ctx)
	if len(hosts) != 1 || hosts[0].HostKey != nil {
		t.Fatalf("hosts list must not repeat the key: %+v", hosts)
	}
	if err := c.DeleteHost(ctx, h.ID); err != nil {
		t.Fatal(err)
	}
	if h := c.Health(ctx); h.State != platform.StateLive {
		t.Fatalf("health %+v", h)
	}
}

func TestRetriesOnlyWhenSafe(t *testing.T) {
	var gets, posts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			if gets.Add(1) < 3 {
				w.Header().Set("Retry-After", "0")
				writeJSON(w, 503, map[string]any{"error": map[string]string{"code": "busy", "message": "try later"}})
				return
			}
			writeJSON(w, 200, map[string]any{"balance": 5})
			return
		}
		posts.Add(1)
		writeJSON(w, 502, map[string]any{"error": "bad gateway"})
	}))
	defer srv.Close()
	c := NewREST(Options{BaseURL: srv.URL, APIKey: "k", Backoff: time.Millisecond})
	ctx := context.Background()
	if b, err := c.CreditsBalance(ctx); err != nil || *b.Balance != 5 || gets.Load() != 3 {
		t.Fatalf("get retried %d: %+v %v", gets.Load(), b, err)
	}
	_, err := c.Exec(ctx, "cmp", "ls", 5)
	if status(t, err) != 502 || posts.Load() != 1 {
		t.Fatalf("exec without a key retried %d times: %v", posts.Load(), err)
	}
	if !strings.Contains(err.Error(), "bad gateway") {
		t.Fatalf("502 lost the real error: %v", err)
	}
	posts.Store(0)
	_ = c.StartComputer(ctx, "cmp", "")
	if posts.Load() != 4 {
		t.Fatalf("keyed start tried %d times, want 4", posts.Load())
	}
}

func TestErrorMapping(t *testing.T) {
	codes := map[int]int{402: 422, 404: 404, 422: 422, 429: 429, 401: 502}
	for from, want := range codes {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, from, map[string]any{"error": map[string]string{"code": "x", "message": "m"}, "request_id": "req_9"})
		}))
		c := NewREST(Options{BaseURL: srv.URL, APIKey: "k", Retries: -1})
		_, err := c.GetComputer(context.Background(), "cmp")
		if got := status(t, err); got != want {
			t.Errorf("MIOSA %d mapped to %d, want %d", from, got, want)
		}
		srv.Close()
	}
}

func TestNotConfiguredAndR5(t *testing.T) {
	cfg := platform.ConfigFrom(func(k string) string {
		return map[string]string{"MIOSA_API_KEY": "msk_upstream_key_must_not_be_read"}[k]
	})
	c, _ := attached(cfg)
	if c.Fake() {
		t.Fatal("fake on without FOS_FAKES")
	}
	if _, err := c.ListComputers(context.Background()); status(t, err) != 503 {
		t.Fatalf("upstream MIOSA_API_KEY was used: %v", err)
	}
	if h := c.Health(context.Background()); h.State != platform.StateNotSetUp {
		t.Fatalf("health %+v", h)
	}
}

func TestFakeSwitchScenarios(t *testing.T) {
	cfg := platform.ConfigFrom(func(k string) string { return map[string]string{"FOS_FAKES": "miosa"}[k] })
	c, f := attached(cfg)
	if !c.Fake() {
		t.Fatal("fake not selected")
	}
	ctx := context.Background()
	if _, err := c.CreditsBalance(ctx); err != nil {
		t.Fatal(err)
	}
	f.Set(fakes.ScenarioError)
	if _, err := c.CreditsBalance(ctx); status(t, err) != 502 {
		t.Fatalf("error scenario: %v", err)
	}
	f.Set(fakes.ScenarioNotConfigured)
	if _, err := c.CreditsBalance(ctx); status(t, err) != 503 {
		t.Fatalf("not_configured scenario: %v", err)
	}
	f.Set(fakes.ScenarioSlow)
	f.SlowDelay = time.Second
	tctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := c.CreditsBalance(tctx); err == nil {
		t.Fatal("slow scenario ignored the deadline")
	}
	f.Set(fakes.ScenarioOK)
	if h := f.Switch.Health(false); h.State == platform.StateLive || !h.Fake {
		t.Fatalf("fake health %+v", h)
	}
}

func TestFixturesAreMarkedAndDecode(t *testing.T) {
	names, _ := fs.Glob(Fixtures(), "fixtures/*.json")
	if len(names) < 10 {
		t.Fatalf("fixtures %v", names)
	}
	for _, n := range names {
		var meta struct {
			Fixture fakes.FixtureMeta `json:"_fixture"`
		}
		if err := fakes.LoadFixture(Fixtures(), n, &meta); err != nil {
			t.Fatal(err)
		}
		if meta.Fixture.Verified {
			t.Errorf("%s claims verified; no live MIOSA call has been made", n)
		}
	}
	// Tolerant list decoding: {computers}, {data} and a bare array.
	for _, raw := range []string{`{"total":1,"computers":[{"id":"a"}]}`, `{"data":[{"id":"a"}]}`, `[{"id":"a"}]`} {
		got, err := many[Computer](json.RawMessage(raw), "computers")
		if err != nil || len(got) != 1 || got[0].ID != "a" {
			t.Errorf("decode %s: %v %v", raw, got, err)
		}
	}
}

// attached is the client modules get: New's pair behind the per-scope
// switch (W12), on fresh Deps.
func attached(cfg platform.Config) (Client, *Fake) {
	d := platform.NewDeps(cfg, nil, nil, nil)
	real, f := New(cfg)
	Attach(d, real, f)
	return From(d), f
}
