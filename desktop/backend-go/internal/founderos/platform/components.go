package platform

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"
)

// Components (M09 §6.2) replace GladOS's hand-listed stores, daemons and
// hosts: every machine, store and daemon of this install registers itself
// on Services when it starts, so nothing that did not start is ever drawn.
// They are separate from the connection-health list behind GET /fos/system
// (Register/Check): a component is a running part of FounderOS, a service
// entry is an integration's honest state.

// ComponentKind is what a component is.
type ComponentKind string

const (
	ComponentMachine ComponentKind = "machine" // this install's host
	ComponentStore   ComponentKind = "store"
	ComponentDaemon  ComponentKind = "daemon"
)

// Where a component runs: this install's host, the cloud, or an M06
// computer id.
const (
	WhereInstall = "install"
	WhereCloud   = "cloud"
)

// ComponentState is a Blueprint status (M09 §5.1).
type ComponentState string

const (
	ComponentLive       ComponentState = "live"
	ComponentConfigured ComponentState = "configured" // present, not yet proven
	ComponentError      ComponentState = "error"
	ComponentNotSetUp   ComponentState = "not_set_up"
	ComponentOff        ComponentState = "off"
)

// ComponentHealth is one check's answer. Reason is always a plain sentence.
type ComponentHealth struct {
	State  ComponentState
	Reason string
	Fake   bool // a fake never reports live (§6.13)
}

// ComponentCheck checks one component. It must return quickly and honestly.
type ComponentCheck func(ctx context.Context) ComponentHealth

// Component is one registered machine, store or daemon. Relations are
// declared at registration: Reads and Writes name store slugs, Uses names
// M10 connector slugs.
type Component struct {
	Slug   string
	Kind   ComponentKind
	Label  string
	Where  string // WhereInstall, WhereCloud or an M06 computer id
	Reads  []string
	Writes []string
	Uses   []string
	Facts  map[string]string // never a secret
	// Interval is how often a daemon is expected to run (0: on demand).
	Interval time.Duration
	// Health checks the component; nil means live while it is registered
	// (the install machine is live while the API answers).
	Health ComponentCheck
}

// ComponentStatus is a component with its current health.
type ComponentStatus struct {
	Slug      string            `json:"slug"`
	Kind      ComponentKind     `json:"kind"`
	Label     string            `json:"label"`
	Where     string            `json:"where"`
	Reads     []string          `json:"reads"`
	Writes    []string          `json:"writes"`
	Uses      []string          `json:"uses"`
	Facts     map[string]string `json:"facts"`
	State     ComponentState    `json:"state"`
	Reason    string            `json:"reason"`
	Fake      bool              `json:"fake"`
	CheckedAt time.Time         `json:"checked_at"`
}

// ComponentTimeout is each check's budget; ComponentTTL how long an answer
// is reused (§6.2).
const (
	ComponentTimeout = 1500 * time.Millisecond
	ComponentTTL     = 30 * time.Second
)

type beat struct {
	at     time.Time
	ok     bool
	detail string
}

type componentRegistry struct {
	mu      sync.Mutex
	list    []Component
	cache   map[string]ComponentStatus
	beats   map[string]beat
	timeout time.Duration // 0: ComponentTimeout (tests shorten it)
}

// RegisterComponent adds (or replaces, by slug) a component. Call it from
// the code path that started the component, never ahead of it.
func (s *Services) RegisterComponent(c Component) {
	if c.Slug == "" || c.Label == "" {
		panic("founderos: a component needs a slug and a label")
	}
	r := &s.comp
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cache != nil {
		delete(r.cache, c.Slug)
	}
	for i, x := range r.list {
		if x.Slug == c.Slug {
			r.list[i] = c
			return
		}
	}
	r.list = append(r.list, c)
}

// UnregisterComponent removes a component that stopped.
func (s *Services) UnregisterComponent(slug string) {
	r := &s.comp
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, x := range r.list {
		if x.Slug == slug {
			r.list = append(r.list[:i], r.list[i+1:]...)
			break
		}
	}
	delete(r.cache, slug)
}

// SetComponentTimeout changes the per-check budget (tests).
func (s *Services) SetComponentTimeout(d time.Duration) {
	s.comp.mu.Lock()
	s.comp.timeout = d
	s.comp.cache = nil
	s.comp.mu.Unlock()
}

// Beat records a daemon's run or heartbeat: ok false is a failed run with
// its real error in detail.
func (s *Services) Beat(slug string, ok bool, detail string) {
	r := &s.comp
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.beats == nil {
		r.beats = map[string]beat{}
	}
	r.beats[slug] = beat{at: s.now(), ok: ok, detail: detail}
	delete(r.cache, slug)
}

// BeatHealth is a daemon check read from Beat: never beat is configured,
// a failed last run is error, a beat within 2 x interval is live (any beat
// for an on-demand daemon), an older one is error.
func (s *Services) BeatHealth(slug string, interval time.Duration) ComponentCheck {
	return func(context.Context) ComponentHealth {
		s.comp.mu.Lock()
		b, ok := s.comp.beats[slug]
		s.comp.mu.Unlock()
		return HealthFromRun(s.now(), interval, b.at, ok, b.ok, b.detail)
	}
}

// HealthFromRun maps a daemon's last run to a state (M09 §6.2): registered
// and never run is configured; last run failed is error; last run ok within
// 2 x interval is live; older is error.
func HealthFromRun(now time.Time, interval time.Duration, at time.Time, ran, ok bool, detail string) ComponentHealth {
	switch {
	case !ran:
		return ComponentHealth{State: ComponentConfigured, Reason: "Started; no run reported yet."}
	case !ok:
		reason := "The last run failed."
		if detail != "" {
			reason = "The last run failed: " + detail
		}
		return ComponentHealth{State: ComponentError, Reason: reason}
	case interval > 0 && now.Sub(at) > 2*interval:
		return ComponentHealth{State: ComponentError, Reason: fmt.Sprintf("The last run was %s ago; it should run every %s.", age(now.Sub(at)), age(interval))}
	}
	return ComponentHealth{State: ComponentLive, Reason: fmt.Sprintf("Last ran %s ago.", age(now.Sub(at)))}
}

func age(d time.Duration) string {
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%d s", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h", int(d.Hours()))
	}
	return fmt.Sprintf("%d days", int(d.Hours()/24))
}

// ServiceComponentHealth maps a §6.7 service state to a component state:
// live stays live, key_saved is configured (present, not proven), error is
// error, not_set_up is not_set_up. A fake is never live.
func ServiceComponentHealth(h ServiceHealth) ComponentHealth {
	out := ComponentHealth{Reason: h.Detail, Fake: h.Fake}
	switch h.State {
	case StateLive:
		out.State = ComponentLive
	case StateKeySaved:
		out.State = ComponentConfigured
	case StateError:
		out.State = ComponentError
	default:
		out.State = ComponentNotSetUp
	}
	if out.Fake && out.State == ComponentLive {
		out.State = ComponentConfigured
	}
	if out.Reason == "" {
		out.Reason = map[ComponentState]string{
			ComponentLive: "Answered its health check.", ComponentConfigured: "Present; not verified.",
			ComponentError: "Its health check failed.", ComponentNotSetUp: "Not set up.",
		}[out.State]
	}
	return out
}

var kindOrder = map[ComponentKind]int{ComponentMachine: 0, ComponentStore: 1, ComponentDaemon: 2}

// Components runs every check (in parallel, each within ComponentTimeout,
// each answer reused for ComponentTTL unless fresh) and returns machines,
// then stores, then daemons, each by label. A check that times out is
// error, "No answer in 1.5 s".
func (s *Services) Components(ctx context.Context, fresh bool) []ComponentStatus {
	r := &s.comp
	r.mu.Lock()
	list := append([]Component(nil), r.list...)
	timeout := r.timeout
	if timeout <= 0 {
		timeout = ComponentTimeout
	}
	now := s.now()
	out := make([]ComponentStatus, len(list))
	var todo []int
	for i, c := range list {
		if st, ok := r.cache[c.Slug]; ok && !fresh && now.Sub(st.CheckedAt) < ComponentTTL {
			out[i] = st
			continue
		}
		todo = append(todo, i)
	}
	r.mu.Unlock()

	var wg sync.WaitGroup
	for _, i := range todo {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			c := list[i]
			h := ComponentHealth{State: ComponentLive, Reason: "Running: the API answers from it."}
			if c.Health != nil {
				cctx, cancel := context.WithTimeout(ctx, timeout)
				done := make(chan ComponentHealth, 1)
				go func() {
					defer func() {
						if p := recover(); p != nil {
							done <- ComponentHealth{State: ComponentError, Reason: fmt.Sprintf("Its health check panicked: %v", p)}
						}
					}()
					done <- c.Health(cctx)
				}()
				select {
				case h = <-done:
				case <-cctx.Done():
					h = ComponentHealth{State: ComponentError, Reason: fmt.Sprintf("No answer in %s s.", trimSeconds(timeout))}
				}
				cancel()
			}
			if h.State == "" {
				h.State = ComponentNotSetUp
			}
			if h.Fake && h.State == ComponentLive {
				h.State = ComponentConfigured
			}
			out[i] = ComponentStatus{
				Slug: c.Slug, Kind: c.Kind, Label: c.Label, Where: c.Where,
				Reads: nonNilStrings(c.Reads), Writes: nonNilStrings(c.Writes), Uses: nonNilStrings(c.Uses), Facts: copyFacts(c.Facts),
				State: h.State, Reason: h.Reason, Fake: h.Fake, CheckedAt: s.now(),
			}
		}(i)
	}
	wg.Wait()

	r.mu.Lock()
	if r.cache == nil {
		r.cache = map[string]ComponentStatus{}
	}
	for _, i := range todo {
		r.cache[out[i].Slug] = out[i]
	}
	r.mu.Unlock()
	sort.SliceStable(out, func(i, j int) bool {
		if kindOrder[out[i].Kind] != kindOrder[out[j].Kind] {
			return kindOrder[out[i].Kind] < kindOrder[out[j].Kind]
		}
		if out[i].Label != out[j].Label {
			return out[i].Label < out[j].Label
		}
		return out[i].Slug < out[j].Slug
	})
	if s.demo != nil && s.demo(ctx) {
		// The demo workspace never shows this Mac's own name (W12: privacy
		// when showing clients); its install machine reads as the
		// business's server.
		for k := range out {
			if out[k].Kind == ComponentMachine && out[k].Where == WhereInstall {
				out[k].Label = "Pinecrest server"
				f := map[string]string{}
				for fk, fv := range out[k].Facts {
					if fk != "hostname" {
						f[fk] = fv
					}
				}
				out[k].Facts = f
			}
		}
	}
	return out
}

func trimSeconds(d time.Duration) string {
	s := fmt.Sprintf("%.1f", d.Seconds())
	if len(s) > 2 && s[len(s)-2:] == ".0" {
		s = s[:len(s)-2]
	}
	return s
}

func nonNilStrings(v []string) []string {
	if v == nil {
		return []string{}
	}
	return append([]string(nil), v...)
}

func copyFacts(m map[string]string) map[string]string {
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// HealthOf is a component check that runs the service entry slug's own
// health check (its §6.7 state mapped by ServiceComponentHealth), so a
// component and its connection never disagree.
func (s *Services) HealthOf(slug string) ComponentCheck {
	return func(ctx context.Context) ComponentHealth {
		s.mu.Lock()
		var fn HealthFunc
		for _, e := range s.entries {
			if e.slug == slug {
				fn = e.fn
			}
		}
		s.mu.Unlock()
		if fn == nil {
			return ComponentHealth{State: ComponentNotSetUp, Reason: "No health check is registered for it."}
		}
		return ServiceComponentHealth(fn(ctx))
	}
}

// ComponentSlugs lists the registered components' slugs.
func (s *Services) ComponentSlugs() []string {
	s.comp.mu.Lock()
	defer s.comp.mu.Unlock()
	out := make([]string, len(s.comp.list))
	for i, c := range s.comp.list {
		out[i] = c.Slug
	}
	return out
}
