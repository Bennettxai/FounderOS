package canvas

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain/fetch"
)

// repoRoot is the FounderOS-2.0 checkout this file sits in.
func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", ".."))
}

// C-85: the Go copy of K2 is byte-identical to contracts/canvas/kinds.json.
func TestKindsInSync(t *testing.T) {
	want, err := os.ReadFile(filepath.Join(repoRoot(t), "contracts", "canvas", "kinds.json"))
	if err != nil {
		t.Fatalf("read the contract: %v", err)
	}
	if !bytes.Equal(want, KindsJSON()) {
		t.Fatal("internal/founderos/canvas/kinds.json differs from contracts/canvas/kinds.json: copy the contract over it")
	}
}

// C-32: the compiled-in budgets are the P0 sweep's (web/src/canvas/lod/budgets.json).
func TestBudgetsMatchWeb(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "web", "src", "canvas", "lod", "budgets.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Budgets Budgets `json:"budgets"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if f.Budgets != MeasuredBudgets {
		t.Fatalf("MeasuredBudgets %+v differ from budgets.json %+v", MeasuredBudgets, f.Budgets)
	}
}

// C-32: FOS_CANVAS_BUDGETS overrides the measured budgets for tests; an
// invalid value is ignored and logged once.
func TestCanvasConfigBudgetsOverride(t *testing.T) {
	var logs bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logs, nil))
	env := func(v string) func(string) string {
		return func(k string) string {
			if k == EnvBudgets {
				return v
			}
			return ""
		}
	}
	c := LoadConfig(env(""), log)
	if c.Budgets != MeasuredBudgets || c.Overridden || c.MaxWindows != 250 {
		t.Fatalf("unset: %+v", c)
	}
	c = LoadConfig(env(`{"iframe":2,"iframe_mounted":4,"webgl":4}`), log)
	want := MeasuredBudgets
	want.Iframe, want.IframeMounted, want.WebGL = 2, 4, 4
	if !c.Overridden || c.Budgets != want {
		t.Fatalf("override: got %+v", c)
	}
	if logs.Len() != 0 {
		t.Fatalf("a valid override logged: %s", logs.String())
	}
	for _, bad := range []string{`nope`, `{}`, `{"iframe":-1}`, `{"iframe":65}`, `{"iframe":1.5}`, `{"native":2}`, `{"gpu":3}`, `{"iframe":12,"iframe_mounted":4}`} {
		logs.Reset()
		c = LoadConfig(env(bad), log)
		if c.Overridden || c.Budgets != MeasuredBudgets {
			t.Errorf("%s: accepted (%+v)", bad, c.Budgets)
		}
		if n := strings.Count(logs.String(), EnvBudgets); n != 1 {
			t.Errorf("%s: logged %d times, want once", bad, n)
		}
	}
}

// ---- free-slot placement (C-17's Go half) ----

type placeCase struct {
	Name    string `json:"name"`
	Camera  Camera `json:"camera"`
	Stage   Stage  `json:"stage"`
	Visible []Rect `json:"visible"`
	Size    WH     `json:"size"`
	Want    Rect   `json:"want"`
}

type placeFile struct {
	Comment string      `json:"$comment"`
	Cases   []placeCase `json:"cases"`
}

func placeCasesPath(t *testing.T) string {
	return filepath.Join(repoRoot(t), "web", "tests", "fixtures", "canvas", "place-cases.json")
}

// generatedPlaceCases are the inputs; Want comes from Place. Regenerate the
// fixture with FOS_UPDATE_PLACE_CASES=1 (and check the TS side agrees).
func generatedPlaceCases() []placeCase {
	grid := func(n int, w, h, gap float64) []Rect {
		var out []Rect
		for i := 0; i < n; i++ {
			out = append(out, Rect{X: float64(i%5)*(w+gap) - 400, Y: float64(i/5)*(h+gap) - 300, W: w, H: h})
		}
		return out
	}
	cases := []placeCase{
		{Name: "empty at origin", Camera: Camera{Zoom: 1}, Stage: Stage{W: 1440, H: 852}, Size: WH{W: 440, H: 600}},
		{Name: "empty, panned and zoomed out", Camera: Camera{X: -320, Y: 180, Zoom: 0.5}, Stage: Stage{W: 1440, H: 852}, Size: WH{W: 1024, H: 720}},
		{Name: "centre taken", Camera: Camera{Zoom: 1}, Stage: Stage{W: 1440, H: 852}, Visible: []Rect{{X: 400, Y: 0, W: 640, H: 600}}, Size: WH{W: 400, H: 480}},
		{Name: "touching edges allowed", Camera: Camera{Zoom: 1}, Stage: Stage{W: 1440, H: 852}, Visible: []Rect{{X: 0, Y: 0, W: 500, H: 378}}, Size: WH{W: 200, H: 120}},
		{Name: "crowded grid", Camera: Camera{X: 100, Y: 50, Zoom: 0.75}, Stage: Stage{W: 1280, H: 752}, Visible: grid(25, 360, 240, 8), Size: WH{W: 360, H: 240}},
		{Name: "zoomed in", Camera: Camera{X: -2000, Y: -1500, Zoom: 2}, Stage: Stage{W: 1440, H: 852}, Visible: []Rect{{X: 1100, Y: 800, W: 300, H: 200}}, Size: WH{W: 320, H: 360}},
		{Name: "negative halves round up", Camera: Camera{X: 13, Y: 7, Zoom: 1}, Stage: Stage{W: 1441, H: 853}, Size: WH{W: 441, H: 601}},
		{Name: "tiny stage", Camera: Camera{Zoom: 1}, Stage: Stage{W: 600, H: 400}, Visible: []Rect{{X: -100, Y: -100, W: 800, H: 400}}, Size: WH{W: 480, H: 270}},
	}
	for i := range cases {
		cases[i].Want = Place(cases[i].Camera, cases[i].Stage, cases[i].Visible, cases[i].Size)
	}
	return cases
}

// TestPlaceNewMatchesClient (C-17): Go's Place gives the rect the fixture
// records, the same file web/src/canvas/arrange/place.test.ts checks
// placeNew against.
func TestPlaceNewMatchesClient(t *testing.T) {
	path := placeCasesPath(t)
	if os.Getenv("FOS_UPDATE_PLACE_CASES") == "1" {
		b, _ := json.MarshalIndent(placeFile{
			Comment: "C-17: free-slot placement cases. Each want is the rect web/src/canvas/arrange/place.ts (placeNew) and Go's canvas.Place both return for camera (stage = world*zoom + (x, y)), stage, visible and size. Generated by FOS_UPDATE_PLACE_CASES=1 go test ./internal/founderos/canvas -run TestPlaceNewMatchesClient.",
			Cases:   generatedPlaceCases(),
		}, "", "  ")
		if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var f placeFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Cases) < 8 {
		t.Fatalf("want at least 8 cases, got %d", len(f.Cases))
	}
	for _, c := range f.Cases {
		got := Place(c.Camera, c.Stage, c.Visible, c.Size)
		if got != c.Want {
			t.Errorf("%s: got %+v, want %+v", c.Name, got, c.Want)
		}
		for _, v := range c.Visible {
			if got.overlaps(v) && got != Place(c.Camera, c.Stage, nil, c.Size) {
				t.Errorf("%s: %+v overlaps %+v", c.Name, got, v)
			}
		}
	}
}

// ---- layouts ----

func win(id string, r Rect, state string, locked bool) Window {
	return Window{ID: uuid.MustParse(id), Rect: r, State: state, Locked: locked, Z: "a0"}
}

func TestApplyLayoutOpsPure(t *testing.T) {
	a := "01900000-0000-7000-8000-00000000000a"
	b := "01900000-0000-7000-8000-00000000000b"
	c := "01900000-0000-7000-8000-00000000000c"
	lk := "01900000-0000-7000-8000-00000000000d"
	gone := "01900000-0000-7000-8000-00000000000e"
	live := []Window{
		win(a, Rect{X: 0, Y: 0, W: 400, H: 300}, "normal", false),
		win(b, Rect{X: 900, Y: 900, W: 400, H: 300}, "normal", false),
		win(c, Rect{X: 50, Y: 50, W: 300, H: 200}, "normal", false),
		win(lk, Rect{X: 5, Y: 5, W: 300, H: 200}, "normal", true),
	}
	l := Layout{Windows: []LayoutWindow{
		{WindowID: uuid.MustParse(a), Rect: Rect{X: 100, Y: 100, W: 400, H: 300}, State: "normal", Z: "a0"},
		{WindowID: uuid.MustParse(b), Rect: Rect{X: 600, Y: 100, W: 400, H: 300}, State: "minimized", Z: "a0"},
		{WindowID: uuid.MustParse(gone), Rect: Rect{X: 0, Y: 0, W: 400, H: 300}, State: "normal", Z: "a0"},
		{WindowID: uuid.MustParse(lk), Rect: Rect{X: 2000, Y: 2000, W: 300, H: 200}, State: "normal", Z: "a0"},
	}}
	ops := ApplyLayoutOps(l, live)
	type op struct {
		K  string         `json:"k"`
		ID string         `json:"id"`
		P  map[string]any `json:"p"`
	}
	got := map[string]op{}
	for _, raw := range ops {
		var o op
		if err := json.Unmarshal(raw, &o); err != nil {
			t.Fatal(err)
		}
		if o.K != "win.set" {
			t.Fatalf("only win.set ops, got %s", o.K)
		}
		got[o.ID] = o
	}
	if len(got) != 3 {
		t.Fatalf("want ops for a, b and c only (the missing and the locked window skipped), got %v", got)
	}
	if _, ok := got[lk]; ok {
		t.Fatal("a locked window moved")
	}
	if got[b].P["state"] != "minimized" {
		t.Fatalf("b's state: %v", got[b].P)
	}
	r := got[c].P["rect"].(map[string]any)
	// Unnamed: packed right of the layout's box (100..1000), 24 apart.
	if r["x"].(float64) != 1024 || r["y"].(float64) != 100 {
		t.Fatalf("c packed at %v, want x 1024, y 100", r)
	}
	if again := ApplyLayoutOps(l, live); len(again) != len(ops) || string(again[0]) != string(ops[0]) {
		t.Fatal("not deterministic")
	}
}

// ---- the embed check (C-50) ----

func newEmbedService() *Service {
	s := &Service{Now: time.Now, embed: newEmbedChecker()}
	return s
}

func allowLoopback(ip net.IP) error {
	if ip != nil && ip.IsLoopback() {
		return nil
	}
	return fetch.Public(ip)
}

func TestEmbedCheckXFO(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/deny":
			w.Header().Set("X-Frame-Options", "DENY")
		case "/same":
			w.Header().Set("X-Frame-Options", "sameorigin")
		}
		_, _ = w.Write([]byte("<html></html>"))
	}))
	defer srv.Close()
	s := newEmbedService()
	s.SetEmbedPolicyForTest(allowLoopback)
	ctx := context.Background()
	for path, want := range map[string]EmbedResult{
		"/open": {Embeddable: EmbedYes},
		"/deny": {Embeddable: EmbedNo, Reason: "x_frame_options"},
		"/same": {Embeddable: EmbedNo, Reason: "x_frame_options"},
	} {
		s.SetEmbedPolicyForTest(allowLoopback) // clears the per-origin cache
		got, err := s.EmbedCheck(ctx, srv.URL+path)
		if err != nil || got != want {
			t.Errorf("%s: got %+v %v, want %+v", path, got, err, want)
		}
	}
}

func TestEmbedCheckFrameAncestors(t *testing.T) {
	cases := map[string]EmbedResult{
		"frame-ancestors 'none'":                     {Embeddable: EmbedNo, Reason: "frame_ancestors"},
		"default-src 'self'; frame-ancestors 'self'": {Embeddable: EmbedNo, Reason: "frame_ancestors"},
		"frame-ancestors https://partner.example":    {Embeddable: EmbedNo, Reason: "frame_ancestors"},
		"frame-ancestors *":                          {Embeddable: EmbedYes},
		"script-src 'self'":                          {Embeddable: EmbedYes},
	}
	for csp, want := range cases {
		h := http.Header{}
		h.Set("Content-Security-Policy", csp)
		if got := judgeFrameHeaders(h); got != want {
			t.Errorf("%q: got %+v, want %+v", csp, got, want)
		}
	}
	// CSP wins over X-Frame-Options, as browsers apply it.
	h := http.Header{}
	h.Set("Content-Security-Policy", "frame-ancestors *")
	h.Set("X-Frame-Options", "DENY")
	if got := judgeFrameHeaders(h); got.Embeddable != EmbedYes {
		t.Errorf("CSP * with XFO DENY: %+v", got)
	}
	// Through the network too.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
	}))
	defer srv.Close()
	s := newEmbedService()
	s.SetEmbedPolicyForTest(allowLoopback)
	got, err := s.EmbedCheck(context.Background(), srv.URL)
	if err != nil || got.Embeddable != EmbedNo {
		t.Fatalf("got %+v %v", got, err)
	}
}

func TestEmbedCheckSSRFGuard(t *testing.T) {
	hit := 0
	inner := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit++ }))
	defer inner.Close()
	s := newEmbedService() // production policy: fetch.Public
	ctx := context.Background()
	for _, u := range []string{
		inner.URL,                                     // loopback literal
		"http://169.254.169.254/latest/",              // the metadata service
		"http://10.0.0.1/",                            // RFC 1918
		"http://[::1]:1/",                             // IPv6 loopback
		"http://[::ffff:127.0.0.1]/",                  // IPv4-mapped loopback
		"http://localhost:" + portOf(inner.URL) + "/", // a name that resolves to loopback (dial-time check)
	} {
		got, err := s.EmbedCheck(ctx, u)
		if err != nil || got.Embeddable != EmbedUnknown || got.Reason != "private_address" {
			t.Errorf("%s: got %+v %v, want unknown private_address", u, got, err)
		}
	}
	if hit != 0 {
		t.Fatalf("the guard let %d requests reach a loopback server", hit)
	}
	// A public-looking hop that redirects to a private address is refused at the redirect.
	redir := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/", http.StatusFound)
	}))
	defer redir.Close()
	s2 := newEmbedService()
	s2.SetEmbedPolicyForTest(allowLoopback)
	got, _ := s2.EmbedCheck(ctx, redir.URL)
	if got.Embeddable != EmbedUnknown || got.Reason != "private_address" {
		t.Fatalf("redirect to the metadata service: %+v", got)
	}
	// Schemes other than http and https are refused outright.
	for _, u := range []string{"javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "http://user:pw@example.com/", "not a url"} {
		if _, err := s.EmbedCheck(ctx, u); err == nil {
			t.Errorf("%s: accepted", u)
		}
	}
}

func portOf(u string) string {
	i := strings.LastIndex(u, ":")
	return u[i+1:]
}

func TestEmbedCheckCache(t *testing.T) {
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		w.Header().Set("X-Frame-Options", "DENY")
	}))
	defer srv.Close()
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	s := newEmbedService()
	s.Now = func() time.Time { return now }
	s.SetEmbedPolicyForTest(allowLoopback)
	ctx := context.Background()
	for _, p := range []string{"/a", "/b?x=1", "/c"} {
		if got, _ := s.EmbedCheck(ctx, srv.URL+p); got.Embeddable != EmbedNo {
			t.Fatalf("%s: %+v", p, got)
		}
	}
	if n != 1 || s.EmbedFetches() != 1 {
		t.Fatalf("one origin within 10 minutes: %d requests, %d fetches", n, s.EmbedFetches())
	}
	now = now.Add(9*time.Minute + 59*time.Second)
	_, _ = s.EmbedCheck(ctx, srv.URL)
	if n != 1 {
		t.Fatal("refetched inside 10 minutes")
	}
	now = now.Add(2 * time.Second)
	_, _ = s.EmbedCheck(ctx, srv.URL)
	if n != 2 {
		t.Fatalf("not refetched after 10 minutes: %d", n)
	}
}

// ---- board item shapes (C-46) ----

func TestBoardStrokePoints(t *testing.T) {
	pts := make([][2]float64, MaxStrokePoints)
	ok, _ := json.Marshal(map[string]any{"points": pts, "width": 2})
	if err := (ItemInput{Kind: "stroke", Data: ok, Z: "a0"}).validate(); err != nil {
		t.Fatalf("2,000 points refused: %v", err)
	}
	over, _ := json.Marshal(map[string]any{"points": make([][2]float64, MaxStrokePoints+1)})
	if err := (ItemInput{Kind: "stroke", Data: over, Z: "a0"}).validate(); err == nil {
		t.Fatal("2,001 points accepted")
	}
	for _, bad := range []string{`{"points":[]}`, `{"points":[[1]]}`, `{"points":[[1,2e7]]}`, `{"points":"x"}`} {
		if err := (ItemInput{Kind: "stroke", Data: json.RawMessage(bad), Z: "a0"}).validate(); err == nil {
			t.Errorf("%s accepted", bad)
		}
	}
	if err := (ItemInput{Kind: "sticky", Data: json.RawMessage(`{"x":1,"y":2,"w":200,"h":120,"text":"hi"}`), Z: "a0"}).validate(); err != nil {
		t.Errorf("sticky refused: %v", err)
	}
	if err := (ItemInput{Kind: "text", Data: json.RawMessage(`{"x":1,"y":2}`), Z: "a0"}).validate(); err == nil {
		t.Error("text without text accepted")
	}
	if err := (ItemInput{Kind: "shape", Data: json.RawMessage(`{}`), Z: "a0"}).validate(); err == nil {
		t.Error("an unknown kind accepted")
	}
	big := `{"x":1,"y":2,"w":1,"h":1,"text":"` + strings.Repeat("a", maxItemBytes) + `"}`
	if err := (ItemInput{Kind: "sticky", Data: json.RawMessage(big), Z: "a0"}).validate(); err == nil {
		t.Error("data over 16 KB accepted")
	}
}
