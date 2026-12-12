package miosa

import (
	"context"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
)

// M06-B02: the client methods against their pinned fixtures.
func TestClientFixtures(t *testing.T) {
	names, _ := fs.Glob(Fixtures(), "fixtures/*.json")
	want := []string{"computer.json", "computers_list.json", "sandbox.json", "sandboxes_list.json", "sandbox_usage.json", "embed.json",
		"stream_token.json", "exec_result.json", "files_list.json", "credits_balance.json", "credits_usage.json", "usage_sessions.json"}
	have := map[string]bool{}
	for _, n := range names {
		have[strings.TrimPrefix(n, "fixtures/")] = true
	}
	for _, w := range want {
		if !have[w] {
			t.Errorf("fixture %s missing", w)
		}
	}
	c, _ := overHTTP(t)
	ctx := context.Background()
	ws := uuid.New()
	sb, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: ws, Name: "fx", Size: "small", TimeoutSec: 3600}, "")
	if err != nil {
		t.Fatal(err)
	}
	if u, err := c.SandboxUsage(ctx, sb.ID); err != nil || u.BillingRateCentsHour == nil {
		t.Fatalf("usage %+v %v", u, err)
	}
	if err := c.SandboxWriteFile(ctx, sb.ID, "/workspace/a.txt", []byte("hi")); err != nil {
		t.Fatal(err)
	}
	if files, err := c.SandboxListFiles(ctx, sb.ID, "/workspace"); err != nil || len(files) != 1 || files[0].Name != "a.txt" {
		t.Fatalf("sandbox files %+v %v", files, err)
	}
	if b, err := c.SandboxReadFile(ctx, sb.ID, "/workspace/a.txt"); err != nil || string(b) != "hi" {
		t.Fatalf("sandbox read %q %v", b, err)
	}
}

// M06-B02: lists accept the live {total, computers} shape and SDK 2.0.6 {data}.
func TestListBothShapes(t *testing.T) {
	c, f := overHTTP(t)
	ctx := context.Background()
	if _, err := c.CreateComputer(ctx, CreateComputerInput{WorkspaceID: uuid.New(), Name: "shape"}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: uuid.New(), Name: "shape"}, ""); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"", ModeListDataShape} {
		f.SetMode(mode)
		comps, err := c.ListComputers(ctx)
		if err != nil || len(comps) != 1 {
			t.Fatalf("%q computers %v %v", mode, comps, err)
		}
		sbs, err := c.ListSandboxes(ctx)
		if err != nil || len(sbs) != 1 {
			t.Fatalf("%q sandboxes %v %v", mode, sbs, err)
		}
	}
}

// M06-B02: 429 and 5xx retry three times, honouring Retry-After.
func TestRetryAfter(t *testing.T) {
	var n atomic.Int32
	var gaps []time.Duration
	last := time.Now()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		now := time.Now()
		gaps = append(gaps, now.Sub(last))
		last = now
		if n.Add(1) < 3 {
			w.Header().Set("Retry-After", "1")
			writeJSON(w, 429, map[string]any{"error": map[string]string{"code": "rate_limited", "message": "slow down"}})
			return
		}
		writeJSON(w, 200, map[string]any{"balance": 1})
	}))
	defer srv.Close()
	c := NewREST(Options{BaseURL: srv.URL, APIKey: "k", Backoff: time.Millisecond})
	start := time.Now()
	if _, err := c.CreditsBalance(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n.Load() != 3 || time.Since(start) < 2*time.Second {
		t.Fatalf("%d tries in %s: Retry-After not honoured", n.Load(), time.Since(start))
	}
	// Four tries at most (three retries), then the 429 is the answer.
	n.Store(-100)
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		writeJSON(w, 503, map[string]any{"error": "down"})
	}))
	defer srv2.Close()
	n.Store(0)
	c2 := NewREST(Options{BaseURL: srv2.URL, APIKey: "k", Backoff: time.Millisecond})
	if _, err := c2.GetComputer(context.Background(), "x"); status(t, err) != 502 || n.Load() != 4 {
		t.Fatalf("503: %d tries, %v", n.Load(), err)
	}
	_ = gaps
}

// M06-B02: provider words reach the UI as "FounderOS Compute" (X02); host
// names and URLs keep the vendor name.
func TestScrubVendorName(t *testing.T) {
	cases := map[string]string{
		"MIOSA refused: not enough credits":                   "FounderOS Compute refused: not enough credits",
		"miosa failed: MIOSA HTTP 502 (request req_1)":        "FounderOS Compute failed: FounderOS Compute HTTP 502 (request req_1)",
		"open https://fos-editor.computer.miosa.ai/embed?t=1": "open https://fos-editor.computer.miosa.ai/embed?t=1",
		"The Miosa computer stopped":                          "The FounderOS Compute computer stopped",
		"set FOS_MIOSA_API_KEY":                               "set FOS_MIOSA_API_KEY",
		"MIOSA Compute is down":                               "FounderOS Compute is down",
		"nothing to change":                                   "nothing to change",
	}
	for in, want := range cases {
		if got := ScrubVendor(in); got != want {
			t.Errorf("ScrubVendor(%q) = %q, want %q", in, got, want)
		}
	}
}

// M06-B03: one subtest per fake scenario (§6.8).
func TestFakeScenarios(t *testing.T) {
	ctx := context.Background()
	setup := func(t *testing.T) (*REST, *Fake, Computer, Sandbox) {
		f := NewFake() // in-process: the scenario switch runs in its transport
		c := f.Client()
		comp, err := c.CreateComputer(ctx, CreateComputerInput{WorkspaceID: uuid.New(), Name: "scen", Size: "small"}, "")
		if err != nil {
			t.Fatal(err)
		}
		sb, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: uuid.New(), Name: "scen"}, "")
		if err != nil {
			t.Fatal(err)
		}
		return c, f, comp, sb
	}
	t.Run("ok", func(t *testing.T) {
		c, f, comp, _ := setup(t)
		clock := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
		f.Now = func() time.Time { return clock }
		for i := 0; i < 2; i++ {
			got, _ := c.GetComputer(ctx, comp.ID)
			if got.Status != "provisioning" {
				t.Fatalf("tick %d: %s", i, got.Status)
			}
		}
		if got, _ := c.GetComputer(ctx, comp.ID); got.Status != "active" {
			t.Fatalf("after 3 ticks %s", got.Status)
		}
		clock = clock.Add(90 * time.Minute)
		page, _ := c.UsageSessions(ctx, comp.ID, "", 10)
		var credits float64
		for _, s := range page.Sessions {
			if s.ComputerID == comp.ID && s.CreditsUsed != nil {
				credits = *s.CreditsUsed
			}
		}
		if credits != 12 { // small: 8 credits/h for 1.5 h
			t.Fatalf("session credits %v", credits)
		}
		if r, _ := c.Exec(ctx, comp.ID, "false", 5); r.ExitCode != 1 {
			t.Fatalf("false exit %d", r.ExitCode)
		}
		f.DesktopBase = "http://127.0.0.1:8801"
		if e, _ := c.ComputerEmbed(ctx, comp.ID); !strings.HasPrefix(e.URL, "http://127.0.0.1:8801/api/v1/fos-fake/miosa/desktop/") {
			t.Fatalf("embed %s", e.URL)
		}
	})
	t.Run("slow", func(t *testing.T) {
		c, f, _, _ := setup(t)
		f.Set(fakes.ScenarioSlow)
		f.SlowDelay = time.Second
		tctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
		defer cancel()
		if _, err := c.CreditsBalance(tctx); err == nil {
			t.Fatal("slow ignored the deadline")
		}
	})
	t.Run("error", func(t *testing.T) {
		c, f, _, _ := setup(t)
		f.Set(fakes.ScenarioError)
		if _, err := c.ListComputers(ctx); status(t, err) != 502 {
			t.Fatalf("error: %v", err)
		}
	})
	t.Run("not_configured", func(t *testing.T) {
		c, f, _, _ := setup(t)
		f.Set(fakes.ScenarioNotConfigured)
		if _, err := c.ListComputers(ctx); status(t, err) != 503 {
			t.Fatalf("not configured: %v", err)
		}
	})
	t.Run(ModeNoRate, func(t *testing.T) {
		c, f, _, sb := setup(t)
		f.SetMode(ModeNoRate)
		if u, _ := c.SandboxUsage(ctx, sb.ID); u.BillingRateCentsHour != nil {
			t.Fatal("no_rate reported a rate")
		}
	})
	t.Run(ModeCreditsLow, func(t *testing.T) {
		c, f, comp, sb := setup(t)
		f.SetMode(ModeCreditsLow)
		_ = c.StopComputer(ctx, comp.ID)
		if err := c.StartComputer(ctx, comp.ID, ""); status(t, err) != 422 {
			t.Fatalf("start: %v", err)
		}
		_ = c.PauseSandbox(ctx, sb.ID)
		if err := c.ResumeSandbox(ctx, sb.ID, ""); status(t, err) != 422 {
			t.Fatalf("resume: %v", err)
		}
		if _, err := c.CreateSandbox(ctx, CreateSandboxInput{WorkspaceID: uuid.New(), Name: "x"}, ""); status(t, err) != 422 {
			t.Fatalf("create: %v", err)
		}
	})
	t.Run(ModeResizeRestart, func(t *testing.T) {
		c, f, _, sb := setup(t)
		f.SetMode(ModeResizeRestart)
		if _, err := c.ResizeSandbox(ctx, sb.ID, 4, 8192, ""); status(t, err) != 422 {
			t.Fatalf("resize without restart: %v", err)
		}
	})
	t.Run(ModeEmbedBadHost, func(t *testing.T) {
		c, f, comp, _ := setup(t)
		f.SetMode(ModeEmbedBadHost)
		if e, _ := c.ComputerEmbed(ctx, comp.ID); !strings.Contains(e.URL, "evil.example") {
			t.Fatalf("embed %s", e.URL)
		}
	})
	t.Run(ModeListDataShape, func(t *testing.T) {
		c, f, _, _ := setup(t)
		f.SetMode(ModeListDataShape)
		if l, err := c.ListComputers(ctx); err != nil || len(l) != 1 {
			t.Fatalf("data shape %v %v", l, err)
		}
	})
	t.Run(ModeGone, func(t *testing.T) {
		c, f, comp, _ := setup(t)
		f.SetMode(ModeGone)
		if l, _ := c.ListComputers(ctx); len(l) != 0 {
			t.Fatal("gone still lists")
		}
		if _, err := c.GetComputer(ctx, comp.ID); status(t, err) != 404 {
			t.Fatalf("gone get: %v", err)
		}
	})
}
