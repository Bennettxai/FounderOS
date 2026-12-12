package brain

import (
	"context"
	"net"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Engine kinds (W06-22).
const (
	EngineFake     = "fake"
	EngineDev      = "dev"
	EngineBundled  = "bundled"
	EngineExternal = "external"
)

// probeWindowSize is how many health checks the median covers.
const probeWindowSize = 20

// EngineInfo says which engine this server talks to.
type EngineInfo struct {
	Kind    string  `json:"kind"`
	Version *string `json:"version"`
}

// ProbeInfo is the health-check latency over the last 20 probes.
type ProbeInfo struct {
	LatencyMSP50 *int       `json:"latency_ms_p50"`
	LastAt       *time.Time `json:"last_at"`
}

// StateDetail is GET /brain/state: the §3.5 state plus W06-22's additive
// engine and probe fields.
type StateDetail struct {
	State
	Engine *EngineInfo `json:"engine"`
	Probe  ProbeInfo   `json:"probe"`
}

type probeWindow struct {
	ms   []int // the last probeWindowSize, oldest first
	last time.Time
}

// recordProbe adds one health check's latency to the workspace's window.
func (s *Service) recordProbe(ctx context.Context, d time.Duration) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	ms := int(d.Round(time.Millisecond) / time.Millisecond)
	if ms < 0 {
		ms = 0
	}
	s.res.mu.Lock()
	defer s.res.mu.Unlock()
	w := s.res.probes[sc.WorkspaceID]
	if w == nil {
		w = &probeWindow{}
		s.res.probes[sc.WorkspaceID] = w
	}
	w.ms = append(w.ms, ms)
	if len(w.ms) > probeWindowSize {
		w.ms = append([]int(nil), w.ms[len(w.ms)-probeWindowSize:]...)
	}
	w.last = s.d.Now().UTC()
}

// probeInfo is the workspace's window: the median (the lower middle value
// when the count is even) and when the last probe finished.
func (s *Service) probeInfo(ctx context.Context) ProbeInfo {
	sc, _ := platform.ScopeFrom(ctx)
	s.res.mu.Lock()
	defer s.res.mu.Unlock()
	w := s.res.probes[sc.WorkspaceID]
	if w == nil || len(w.ms) == 0 {
		return ProbeInfo{}
	}
	xs := append([]int(nil), w.ms...)
	sort.Ints(xs)
	p50 := xs[(len(xs)-1)/2]
	last := w.last
	return ProbeInfo{LatencyMSP50: &p50, LastAt: &last}
}

// engineKind names the engine: the fake; the packaged app's bundled engine
// (its local server runs with FOUNDEROS_ENABLE_LOCAL_BACKEND=1 and gets the
// engine on loopback); any other loopback engine (the dev stack's :4200);
// else an external one.
func engineKind(rawURL string, fake, bundled bool) string {
	if fake {
		return EngineFake
	}
	loopback := false
	if u, err := url.Parse(strings.TrimSpace(rawURL)); err == nil {
		h := u.Hostname()
		if strings.EqualFold(h, "localhost") {
			loopback = true
		} else if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
			loopback = true
		}
	}
	switch {
	case loopback && bundled:
		return EngineBundled
	case loopback:
		return EngineDev
	default:
		return EngineExternal
	}
}

// engine is the install's engine identity; nil when none is set up.
func (s *Service) engine(ctx context.Context, r *reading) *EngineInfo {
	o := oe.From(s.d)
	if o == nil || !o.ConfiguredFor(ctx) {
		return nil
	}
	info := &EngineInfo{Kind: engineKind(s.d.Config.OE.URL, o.FakeOE != nil, s.cfg.Bundled)}
	v := ""
	if r != nil {
		v = r.version
		if v == "" {
			v = releaseVersion(r.state.Release)
		}
	}
	if v != "" {
		info.Version = &v
	}
	return info
}

// StateDetail is GET /brain/state.
func (s *Service) StateDetail(ctx context.Context) (StateDetail, error) {
	r, err := s.read(ctx)
	if err != nil {
		return StateDetail{}, err
	}
	return StateDetail{State: r.state, Engine: s.engine(ctx, r), Probe: s.probeInfo(ctx)}, nil
}
