package brain_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type stateBody struct {
	State       string   `json:"state"`
	AgeS        *int64   `json:"age_s"`
	KeywordOnly bool     `json:"keyword_only"`
	Degraded    []string `json:"degraded"`
	Error       *string  `json:"error"`
}

func (e *env) state(tn tenant) stateBody {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/state", &tn.member, tn.ws, nil)
	want(e.t, r, http.StatusOK)
	var b stateBody
	r.json(e.t, &b)
	return b
}

// M07-B02: the §3.5 state model, one case per row.
func TestOEStateResolution(t *testing.T) {
	cases := []struct {
		name      string
		opts      []opt
		setup     func(e *env, tn tenant)
		state     string
		keyword   bool
		errorPart string
	}{
		{name: "ok", setup: func(e *env, tn tenant) { e.seed(tn, 2, "inbox") }, state: brain.StateLive},
		{name: "error with fresh snapshot", setup: func(e *env, tn tenant) {
			e.seed(tn, 3, "inbox")
			if s := e.state(tn); s.State != brain.StateLive {
				t.Fatalf("first read %s (%s)", s.State, str(s.Error))
			}
			e.fake.Set(fakes.ScenarioError)
			e.advance(brain.ViewTTL + time.Second)
		}, state: brain.StateSnapshot, errorPart: "fake service error"},
		{name: "error with 25 h snapshot", setup: func(e *env, tn tenant) {
			e.seed(tn, 3, "inbox")
			_ = e.state(tn)
			e.fake.Set(fakes.ScenarioError)
			e.advance(25 * time.Hour)
		}, state: brain.StateDown, errorPart: "fake service error"},
		{name: "error with zero-signal snapshot", setup: func(e *env, tn tenant) {
			_ = e.oeWS(tn)
			if s := e.state(tn); s.State != brain.StateLive {
				t.Fatalf("first read %s (%s)", s.State, str(s.Error))
			}
			e.fake.Set(fakes.ScenarioError)
			e.advance(brain.ViewTTL + time.Second)
		}, state: brain.StateDown},
		{name: "no link", opts: []opt{noOE}, state: brain.StateNone},
		{name: "embedder down", setup: func(e *env, tn tenant) {
			e.seed(tn, 1, "inbox")
			e.fake.SetMode(oe.ModeEmbedderDown)
		}, state: brain.StateLive, keyword: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newEnv(t, c.opts...)
			tn := e.tenant("state")
			if c.setup != nil {
				c.setup(e, tn)
			}
			s := e.state(tn)
			if s.State != c.state || s.KeywordOnly != c.keyword {
				t.Fatalf("state %s keyword_only %v (error %s), want %s %v", s.State, s.KeywordOnly, str(s.Error), c.state, c.keyword)
			}
			if c.keyword && (len(s.Degraded) == 0 || !strings.Contains(strings.Join(s.Degraded, ","), "embedder")) {
				t.Fatalf("degraded %v", s.Degraded)
			}
			if c.errorPart != "" && (s.Error == nil || !strings.Contains(*s.Error, c.errorPart)) {
				t.Fatalf("error %v, want it to contain %q", s.Error, c.errorPart)
			}
			switch s.State {
			case brain.StateSnapshot:
				if s.AgeS == nil || *s.AgeS < int64(brain.ViewTTL.Seconds()) {
					t.Fatalf("snapshot age %v", s.AgeS)
				}
			case brain.StateLive:
				if s.AgeS == nil {
					t.Fatal("live without age")
				}
			case brain.StateDown, brain.StateNone:
				if s.AgeS != nil {
					t.Fatalf("%s with an age %d", s.State, *s.AgeS)
				}
			}
			// The graph meta carries the same state.
			if p := e.graph(tn); p.Meta.OE.State != c.state {
				t.Fatalf("graph meta state %s, want %s", p.Meta.OE.State, c.state)
			}
		})
	}
}

// M07-B02: after a failed probe the state is reused for 10 s, then OE is
// asked again; a good read is reused for the 60 s view TTL.
func TestReprobeAfter10s(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("reprobe")
	_ = e.oeWS(tn)
	health := func() int { return e.fake.Calls("/api/health") }
	if s := e.state(tn); s.State != brain.StateLive {
		t.Fatalf("state %s (%s)", s.State, str(s.Error))
	}
	n := health()
	e.advance(30 * time.Second)
	_ = e.state(tn)
	if health() != n {
		t.Fatal("a live read inside the 60 s TTL probed again")
	}
	e.fake.Set(fakes.ScenarioError)
	e.advance(31 * time.Second)
	if s := e.state(tn); s.State != brain.StateDown {
		t.Fatalf("state %s, want down", s.State)
	}
	n = e.fake.Calls("/api/version")
	e.advance(5 * time.Second)
	for i := 0; i < 5; i++ {
		_ = e.state(tn)
	}
	if e.fake.Calls("/api/version") != n {
		t.Fatal("re-probed inside 10 s of a failed probe")
	}
	e.fake.Set(fakes.ScenarioOK)
	e.advance(6 * time.Second)
	if s := e.state(tn); s.State != brain.StateLive {
		t.Fatalf("after 10 s the brain should be re-probed and live, got %s", s.State)
	}
	if e.fake.Calls("/api/version") != n+1 {
		t.Fatalf("version read %d times after the wait, want one more", e.fake.Calls("/api/version")-n)
	}
}

// M07-B02: a per-call read that fails stays null in stats, never 0.
func TestFailedReadIsNull(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("nullread")
	e.seed(tn, 2, "inbox")
	e.fake.FailRoute("/api/stats", 500)
	r := e.do(http.MethodGet, api+"/brain/stats", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var st map[string]*int64
	r.json(t, &st)
	for _, k := range []string{"signals", "contexts", "entities", "edges", "memories"} {
		v, ok := st[k]
		if !ok || v != nil {
			t.Fatalf("%s = %v after a failed stats read, want null", k, v)
		}
	}
	if st["claims_pending"] == nil || *st["claims_pending"] != 2 {
		t.Fatalf("claims_pending %v, want 2 (its read worked)", st["claims_pending"])
	}
	if p := e.graph(tn); p.Meta.Stats["signals"] != nil || p.Meta.OE.State != brain.StateLive {
		t.Fatalf("graph meta stats %v state %s", p.Meta.Stats, p.Meta.OE.State)
	}
	// Once the read works again, the counts are real.
	e.fake.FailRoute("/api/stats", 0)
	e.advance(brain.ViewTTL + time.Second)
	r = e.do(http.MethodGet, api+"/brain/stats", &tn.member, tn.ws, nil)
	r.json(t, &st)
	if st["signals"] == nil || *st["signals"] != 2 {
		t.Fatalf("signals %v, want 2", st["signals"])
	}
	// Not set up is a 503 with the Set up link, not zeros.
	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("nullread-none")
	r = e2.do(http.MethodGet, api+"/brain/stats", &tn2.member, tn2.ws, nil)
	wantErr(t, r, http.StatusServiceUnavailable, "not_configured")
	if !strings.Contains(string(r.body), brain.SetupOE) {
		t.Fatalf("no Set up link: %s", r.body)
	}
}

// M07 §6.2: version drift. An engine on another major, or one that refuses
// the client with 426 client_incompatible, resolves to down with the reason.
func TestClientIncompatibleIsDown(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("drift")
	e.seed(tn, 1, "inbox")
	e.fake.SetVersion("1.0.0")
	s := e.state(tn)
	if s.State != brain.StateDown || s.Error == nil || !strings.Contains(*s.Error, "not compatible") {
		t.Fatalf("state %s error %s", s.State, str(s.Error))
	}
	tn2 := e.tenant("drift426")
	e.fake.SetVersion(oe.ClientVersion)
	_ = e.oeWS(tn2)
	e.fake.FailRoute("/api/version", http.StatusUpgradeRequired)
	s = e.state(tn2)
	if s.State != brain.StateDown || s.Error == nil || !strings.Contains(*s.Error, "upgrade the client") {
		t.Fatalf("426: state %s error %v", s.State, s.Error)
	}
	if !oe.Compatible("0.4.2") || oe.Compatible("1.0.0") || oe.Compatible("") {
		t.Fatal("Compatible: same major only")
	}
}

// The resolver reads the real local engine with its scoped key (auth on).
func TestStateAgainstLiveOE(t *testing.T) {
	e := newEnv(t, liveOE(t))
	tn := e.tenant("live state")
	ws := e.oeWS(tn)
	if !strings.HasPrefix(ws, "default:fos-") {
		t.Fatalf("OE workspace %q", ws)
	}
	s := e.state(tn)
	if s.State != brain.StateLive {
		t.Fatalf("live OE state %s (%v)", s.State, s.Error)
	}
	st, _, err := e.s.StatsFor(scope(tn.ws, tn.member, platform.RoleMember))
	if err != nil || st.Signals == nil {
		t.Fatalf("live stats %+v %v", st, err)
	}
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}
