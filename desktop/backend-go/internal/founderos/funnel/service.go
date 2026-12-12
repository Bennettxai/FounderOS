package funnel

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Service is M04's backend. It stores no journeys: the CRMs and Trakyo are
// read live through the read cache; Postgres holds the settings, the lead
// magnets register and the daily counts.
type Service struct {
	d         *platform.Deps
	cache     *readCache
	hc        *http.Client
	env       func(string) string
	fakes     map[string]*Fake // FOS_FAKES (install-wide)
	demoFakes map[string]*Fake // what a demo workspace's sources read

	mu       sync.RWMutex
	bases    map[string]string // base URL overrides (tests point them at fixture servers)
	observed map[string]string // ws|slug -> last observed chip state
	bg       sync.WaitGroup
}

type depKey struct{}

// Attach builds the service on d (founderos.Build calls it).
func Attach(d *platform.Deps) *Service {
	s := &Service{d: d, hc: platform.OutboundClient("attio", ReadTimeout+2*time.Second), env: os.Getenv,
		fakes: map[string]*Fake{}, demoFakes: map[string]*Fake{}, bases: map[string]string{}, observed: map[string]string{}}
	s.cache = newReadCache(s.now, d.Redis, &s.bg)
	for _, slug := range []string{SourceAttio, SourceGHL, SourceTrakyo} {
		slug := slug
		// A demo workspace always reads its own fake (W12 §3.2); FOS_FAKES
		// keeps the install-wide one.
		df := NewFake(slug, s.now)
		s.demoFakes[slug] = df
		d.Clients.MustRegister(slug, platform.ClientSpec{Fake: func() any { return df }})
		if d.Clients.InstallFake(slug) {
			f := NewFake(slug, s.now)
			s.fakes[slug] = f
			label := SourceName(slug)
			d.Services.Register(slug, label, func(ctx context.Context) platform.ServiceHealth {
				return f.Health(s.realKey(slug))
			})
		}
	}
	d.Provide(depKey{}, s)
	s.registerKinds()
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

func (s *Service) now() time.Time { return s.d.Now() }

// Wait blocks until background refreshes finish (tests, shutdown).
func (s *Service) Wait() { s.bg.Wait() }

// SetBase points a source at another base URL (tests).
func (s *Service) SetBase(slug, base string) {
	s.mu.Lock()
	s.bases[slug] = base
	s.mu.Unlock()
}

// SetEnv replaces the env lookup (tests): TRAKYO_BASE_URL.
func (s *Service) SetEnv(getenv func(string) string) { s.env = getenv }

// FakeFor returns the source fake (nil when FOS_FAKES doesn't name it).
func (s *Service) FakeFor(slug string) *Fake { return s.fakes[slug] }

// DemoFake is the source fake a demo workspace reads (W12).
func (s *Service) DemoFake(slug string) *Fake { return s.demoFakes[slug] }

// FetchCount is how many real pulls a cache key has had (tests).
func (s *Service) FetchCount(ws uuid.UUID, slug, params string) int {
	for k, n := range s.cache.snapshotCounts() {
		if strings.HasPrefix(k, ws.String()+"|"+slug+"|") && strings.HasSuffix(k, "|"+params) {
			return n
		}
	}
	return 0
}

func (c *readCache) snapshotCounts() map[string]int {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]int, len(c.fetches))
	for k, v := range c.fetches {
		out[k] = v
	}
	return out
}

func (s *Service) realKey(slug string) bool {
	switch slug {
	case SourceAttio:
		return strings.TrimSpace(s.env("ATTIO_API_KEY")) != ""
	case SourceGHL:
		return strings.TrimSpace(s.env("GHL_API_KEY")) != ""
	case SourceTrakyo:
		return strings.TrimSpace(s.env("TRAKYO_API_KEY")) != ""
	}
	return false
}

func (s *Service) base(slug string) string {
	s.mu.RLock()
	b := s.bases[slug]
	s.mu.RUnlock()
	if b != "" {
		return b
	}
	switch slug {
	case SourceAttio:
		return AttioBase
	case SourceGHL:
		return GHLBase
	default:
		if v := strings.TrimSpace(s.env("TRAKYO_BASE_URL")); v != "" {
			return v
		}
		return TrakyoBase
	}
}

// source is one source resolved for this workspace: its chip, and the
// client when it can be read.
type source struct {
	status SourceStatus
	c      *client
	sample bool
}

// sampleSource reads the sample world through the real client.
func (s *Service) sampleSource(slug string, st SourceStatus) source {
	base := "http://sample.invalid"
	if slug == SourceTrakyo {
		base += "/v1"
	}
	return source{status: st, sample: true, c: &client{slug: slug, base: base, key: "sample", location: "sample-location",
		hc: platform.InProcessClient(handlerTransport{h: sampleHandler(slug, s.now)}, 0), tag: "sample"}}
}

// resolve is a source's chip (M10's honest state, or the fake's) and its
// client when it is usable: the fake when FOS_FAKES names it, else the
// workspace secret (or install env) when M10 says the entry is usable.
func (s *Service) resolve(ctx context.Context, slug string) (source, error) {
	st := SourceStatus{Slug: slug, Name: SourceName(slug), State: string(connections.StateNotSetUp), Setup: connections.SetupHref(slug)}
	if s.d.InDemo(ctx) {
		// The demo workspace's sources: its own fakes, shown as live
		// connections (W12 §3.13).
		f, _ := s.d.Clients.Resolve(ctx, slug).(*Fake)
		if f == nil {
			return source{status: st}, nil
		}
		st.State, st.Usable, st.Setup = string(connections.StateLive), true, ""
		base := "http://127.0.0.1/funnel"
		if slug == SourceTrakyo {
			base += "/v1"
		}
		return source{status: st, c: &client{slug: slug, base: base, key: "workspace", location: "pinecrest",
			hc: platform.InProcessClient(handlerTransport{h: f}, 0), tag: "live"}}, nil
	}
	if f := s.fakes[slug]; f != nil {
		h := f.Health(s.realKey(slug))
		st.State, st.Fake = string(h.State), true
		if !f.configured() {
			return source{status: st}, nil
		}
		base := "http://fake.invalid"
		if slug == SourceTrakyo {
			base += "/v1"
		}
		st.Usable = true
		return source{status: st, c: &client{slug: slug, base: base, key: "fake", location: "sample-location",
			hc: platform.InProcessClient(handlerTransport{h: f}, 0), tag: "fake"}}, nil
	}
	conn := connections.From(s.d)
	info, err := conn.Status(ctx, slug)
	if err != nil {
		return source{status: st}, err
	}
	st.State, st.CheckedAt = string(info.State), info.CheckedAt
	if info.State == connections.StateError && info.Detail != "" {
		d := info.Detail
		st.Error = &d
	}
	if !info.Usable {
		return source{status: st}, nil
	}
	c := &client{slug: slug, base: s.base(slug), hc: s.hc}
	reveal := func(field string, required bool) (string, bool) {
		v, err := conn.Credential(ctx, slug, field)
		if err != nil {
			return "", !required
		}
		return v.Reveal(), true
	}
	var ok bool
	switch slug {
	case SourceAttio:
		c.key, ok = reveal("ATTIO_API_KEY", true)
	case SourceGHL:
		if c.key, ok = reveal("GHL_API_KEY", true); ok {
			c.location, ok = reveal("GHL_LOCATION_ID", true)
		}
	case SourceTrakyo:
		if c.key, ok = reveal("TRAKYO_API_KEY", true); ok {
			c.account, _ = reveal("TRAKYO_ACCOUNT_ID", false)
		}
	}
	if !ok || c.key == "" {
		return source{status: st}, nil
	}
	c.tag = credTag(c.base, c.key, c.location, c.account)
	st.Usable = true
	return source{status: st, c: c}, nil
}

func cacheKey(ctx context.Context, slug, tag, params string) string {
	sc, _ := platform.ScopeFrom(ctx)
	return sc.WorkspaceID.String() + "|" + slug + "|" + tag + "|" + params
}

// failed marks a chip Error with the read's real error.
func failed(st *SourceStatus, err error) {
	st.State = string(connections.StateError)
	msg := apiError(err).Message
	st.Error = &msg
}

// observe emits sources.state_changed when a chip's state differs from the
// last one this server saw for the workspace (the first read sets the
// baseline). Sample reads don't count.
func (s *Service) observe(ctx context.Context, sts []SourceStatus) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || s.d.DB == nil {
		return
	}
	for _, st := range sts {
		key := sc.WorkspaceID.String() + "|" + st.Slug
		s.mu.Lock()
		prev, seen := s.observed[key]
		s.observed[key] = st.State
		s.mu.Unlock()
		if !seen || prev == st.State {
			continue
		}
		summary := st.Name + " is now " + stateLabel(st.State) + "."
		data := map[string]any{"slug": st.Slug, "from": prev, "to": st.State}
		if st.Error != nil {
			data["error"] = *st.Error
		}
		if _, err := s.d.Activity.Record(context.WithoutCancel(ctx), s.d.DB, platform.Entry{Topic: platform.TopicFunnel,
			Type: "sources.state_changed", SubjectKind: "funnel_source", SubjectID: st.Slug, Summary: summary, Data: data}); err != nil {
			s.d.Log.Warn("funnel: sources.state_changed", "err", err)
		}
	}
}

func stateLabel(s string) string {
	switch s {
	case "live":
		return "Live"
	case "key_saved":
		return "Key saved"
	case "error":
		return "Error"
	default:
		return "Not set up"
	}
}

// Refresh busts the workspace's read cache (POST /funnel/refresh).
func (s *Service) Refresh(ctx context.Context) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return platform.ErrNoScope
	}
	s.cache.bust(ctx, sc.WorkspaceID.String())
	return nil
}

// Status is every source chip (GET /funnel/status), and the header tabs'
// counts once a CRM is live: null without one, and null when the CRM read
// fails (the views say why).
func (s *Service) Status(ctx context.Context, sample bool) (Status, error) {
	// A demo workspace's sources are its world: no preview of other data
	// there (W12 §3.13, "no Preview with sample data").
	out := Status{SampleAvailable: !s.d.InDemo(ctx), Sample: sample}
	crm := false
	for _, slug := range []string{SourceAttio, SourceGHL, SourceTrakyo} {
		src, err := s.resolve(ctx, slug)
		if err != nil {
			return out, err
		}
		if src.c != nil && slug != SourceTrakyo {
			crm = true
		}
		out.Sources = append(out.Sources, src.status)
	}
	if !crm && !sample {
		return out, nil
	}
	w, err := s.world(ctx, sample)
	if err != nil {
		return out, nil
	}
	out.Counts = CountsOf(w.journeys)
	return out, nil
}

// CountsOf is the tabs' counts from a world's journeys (pure): Push now and
// Save now in full, the journeys that haven't decayed, and the archive.
func CountsOf(js []Journey) StatusCounts {
	var live []Journey
	archived := 0
	for _, j := range js {
		if j.State == StateDecayed {
			archived++
			continue
		}
		live = append(live, j)
	}
	push, save := AttentionFull(live)
	return StatusCounts{PushNow: ip(len(push)), SaveNow: ip(len(save)), Journeys: ip(len(live)), Archive: ip(archived)}
}

// errNotFound is a journey or lead that isn't in the workspace's sources.
var errNotFound = errors.New("not found")
