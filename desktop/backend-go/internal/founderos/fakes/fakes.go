// Package fakes is the §6.13 fake framework. FOS_FAKES=llm,miosa,cintel,
// zernio,apify,oe,stripe,worker,drive swaps Go fakes in behind the same
// interfaces the real clients satisfy. M04 Funnel adds attio, gohighlevel
// and trakyo: source fakes behind its own clients (funnel.Fake).
//
// Every fake has:
//   - a scenario switch (ok, slow, error, not_configured), read from
//     FOS_FAKE_SCENARIO_<NAME> or FOS_FAKE_SCENARIO (default ok), and settable
//     in tests with Set;
//   - fixtures recorded from the research shapes (each fixture file carries
//     a "_fixture" object saying where its shape came from and whether it
//     was verified against the live service);
//   - an honest health line: a fake never reports live (§6.13). Its state
//     describes the real connection (key_saved when the real key is present
//     but unused, not_set_up when it isn't), with fake=true.
//
// Clients with a real HTTP API (oe, miosa) implement their fake as an
// http.Handler, so the real client code runs against it unchanged. Zernio,
// Apify, Stripe and the Studio worker get a Service here that their module
// embeds and extends; the module replaces the health entry with its live
// check when it starts (Studio for Zernio and Apify, Usage for Stripe).
package fakes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Scenario is a fake's behaviour switch.
type Scenario string

const (
	ScenarioOK            Scenario = "ok"
	ScenarioSlow          Scenario = "slow"
	ScenarioError         Scenario = "error"
	ScenarioNotConfigured Scenario = "not_configured"
	// ScenarioRateLimited answers 429 with Retry-After (M04's source fakes;
	// Apply returns the 429 for any other fake).
	ScenarioRateLimited Scenario = "rate_limited"
)

// Valid reports whether s is a known scenario.
func (s Scenario) Valid() bool {
	switch s {
	case ScenarioOK, ScenarioSlow, ScenarioError, ScenarioNotConfigured, ScenarioRateLimited:
		return true
	}
	return false
}

// ScenarioFor reads FOS_FAKE_SCENARIO_<NAME>, then FOS_FAKE_SCENARIO.
func ScenarioFor(getenv func(string) string, name string) Scenario {
	if getenv == nil {
		getenv = os.Getenv
	}
	for _, k := range []string{"FOS_FAKE_SCENARIO_" + strings.ToUpper(name), "FOS_FAKE_SCENARIO"} {
		if v := Scenario(strings.ToLower(strings.TrimSpace(getenv(k)))); v.Valid() {
			return v
		}
	}
	return ScenarioOK
}

// ErrFake is the error a fake returns in the error scenario.
var ErrFake = errors.New("fake service error (scenario error)")

// Switch holds a scenario. Its zero value is ok with a 2 s slow delay.
type Switch struct {
	mu        sync.RWMutex
	scenario  Scenario
	SlowDelay time.Duration
}

// NewSwitch starts at s.
func NewSwitch(s Scenario) *Switch { return &Switch{scenario: s} }

// Set changes the scenario.
func (w *Switch) Set(s Scenario) {
	w.mu.Lock()
	w.scenario = s
	w.mu.Unlock()
}

// Get returns the scenario.
func (w *Switch) Get() Scenario {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if w.scenario == "" {
		return ScenarioOK
	}
	return w.scenario
}

// Apply runs the scenario before a fake call: slow waits (honouring ctx),
// error returns a 502 upstream_failed, not_configured a 503.
func (w *Switch) Apply(ctx context.Context, label string) error {
	switch w.Get() {
	case ScenarioSlow:
		d := w.SlowDelay
		if d <= 0 {
			d = 2 * time.Second
		}
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	case ScenarioError:
		return platform.UpstreamFailed(label+" (fake)", ErrFake)
	case ScenarioNotConfigured:
		return platform.NotConfigured(label, "")
	case ScenarioRateLimited:
		return platform.RateLimited(label + " (fake) is rate limiting.")
	}
	return nil
}

// Health is the honest health line for a fake. realKey says whether the
// real service's key is present (it isn't used while the fake is on).
func (w *Switch) Health(realKey bool) platform.ServiceHealth {
	h := platform.ServiceHealth{Fake: true, Scenario: string(w.Get())}
	switch w.Get() {
	case ScenarioError:
		h.State, h.Detail = platform.StateError, "A fake is answering, set to fail (scenario error)."
	case ScenarioNotConfigured:
		h.State, h.Detail = platform.StateNotSetUp, "A fake is answering, set to not configured."
	case ScenarioRateLimited:
		h.State, h.Detail = platform.StateError, "A fake is answering, set to rate limit (scenario rate_limited)."
	default:
		h.State = platform.StateNotSetUp
		if realKey {
			h.State = platform.StateKeySaved
		}
		h.Detail = "A fake is answering; the real service isn't called."
	}
	return h
}

// Call is one recorded fake call.
type Call struct {
	Op   string
	Args any
	At   time.Time
}

// Service is the base every fake embeds: the scenario switch, a call log and
// fixtures. Modules extend it with their own methods.
type Service struct {
	*Switch
	Name     string // the FOS_FAKES name, e.g. "apify"
	Label    string // e.g. "Apify"
	Fixtures fs.FS  // optional

	mu    sync.Mutex
	calls []Call
}

// NewService builds a fake base with the scenario from env.
func NewService(name, label string, fixtures fs.FS) *Service {
	return &Service{Switch: NewSwitch(ScenarioFor(nil, name)), Name: name, Label: label, Fixtures: fixtures}
}

// Do records a call and applies the scenario.
func (s *Service) Do(ctx context.Context, op string, args any) error {
	s.mu.Lock()
	s.calls = append(s.calls, Call{Op: op, Args: args, At: time.Now()})
	s.mu.Unlock()
	return s.Apply(ctx, s.Label)
}

// Calls returns the call log.
func (s *Service) Calls() []Call {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Call(nil), s.calls...)
}

// Fixture decodes the named fixture into v.
func (s *Service) Fixture(name string, v any) error { return LoadFixture(s.Fixtures, name, v) }

// FixtureMeta is the "_fixture" object every fixture file carries.
type FixtureMeta struct {
	Source   string `json:"source"`
	Verified bool   `json:"verified"`
	Note     string `json:"note,omitempty"`
}

// LoadFixture reads name (a .json file in fsys) into v. The file must carry
// a "_fixture" object, so an unmarked shape can't slip in.
func LoadFixture(fsys fs.FS, name string, v any) error {
	if fsys == nil {
		return fmt.Errorf("fixture %s: no fixtures", name)
	}
	b, err := fs.ReadFile(fsys, name)
	if err != nil {
		return fmt.Errorf("fixture %s: %w", name, err)
	}
	var meta struct {
		Fixture *FixtureMeta `json:"_fixture"`
	}
	if err := json.Unmarshal(b, &meta); err != nil {
		return fmt.Errorf("fixture %s: %w", name, err)
	}
	if meta.Fixture == nil || meta.Fixture.Source == "" {
		return fmt.Errorf("fixture %s: missing _fixture source marker", name)
	}
	if v == nil {
		return nil
	}
	return json.Unmarshal(b, v)
}

// ---- the services whose modules aren't built yet ----

// Each of these is the contract the real client will satisfy. The module
// that builds the real client adds its methods to the interface and to the
// fake (which embeds *Service).

// Zernio posts to social accounts (M02 Studio posting). Real key: ZERNIO_API_KEY.
type Zernio interface {
	Health(ctx context.Context) platform.ServiceHealth
}

// Apify runs scrapers for Content Lab (M03). Its key lives in the CINTEL service env.
type Apify interface {
	Health(ctx context.Context) platform.ServiceHealth
}

// Stripe is billing (M11, upstream stripe_service.go). Real key: STRIPE_SECRET_KEY.
type Stripe interface {
	Health(ctx context.Context) platform.ServiceHealth
}

// Worker is a Studio worker machine (M02, M06). The fake walks a job through
// every phase once M02 adds the protocol.
type Worker interface {
	Health(ctx context.Context) platform.ServiceHealth
}

// Simple is a fake for a service that, for now, only reports health.
type Simple struct {
	*Service
	realKey bool
}

// Health reports the fake's honest state.
func (f *Simple) Health(context.Context) platform.ServiceHealth { return f.Switch.Health(f.realKey) }

// NewSimple builds one; realKey says whether the real key is present.
func NewSimple(name, label string, realKey bool) *Simple {
	return &Simple{Service: NewService(name, label, nil), realKey: realKey}
}

// NotConfigured is the stand-in when neither the fake nor the real client is on.
type NotConfigured struct {
	Label, Detail string
}

// Health reports not_set_up.
func (n NotConfigured) Health(context.Context) platform.ServiceHealth {
	return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: n.Detail}
}

// KeyOnly is the stand-in when the real key is present but the module that
// checks it hasn't started (or is switched out of this build): key_saved,
// never live.
type KeyOnly struct {
	Label, Detail string
}

// Health reports key_saved.
func (k KeyOnly) Health(context.Context) platform.ServiceHealth {
	return platform.ServiceHealth{State: platform.StateKeySaved, Detail: k.Detail}
}

// HealthChecker is anything with a Health method.
type HealthChecker interface {
	Health(ctx context.Context) platform.ServiceHealth
}

type extKey struct{ name string }

// Placeholders registers zernio, apify, stripe and worker on d: a fake when
// FOS_FAKES names it, key_saved when its real key is present, else
// not_set_up. Their modules replace these when they build the real client
// (platform.Services.Register replaces by slug; Provide replaces the value).
func Placeholders(d *platform.Deps, getenv func(string) string) {
	if getenv == nil {
		getenv = os.Getenv
	}
	for _, p := range []struct{ name, label, env string }{
		{"zernio", "Zernio", "ZERNIO_API_KEY"},
		{"apify", "Apify", "APIFY_TOKEN"},
		{"stripe", "Stripe", "STRIPE_SECRET_KEY"},
		{"worker", "Studio workers", ""},
	} {
		key := p.env != "" && strings.TrimSpace(getenv(p.env)) != ""
		var c HealthChecker
		switch {
		case d.Clients.InstallFake(p.name):
			c = NewSimple(p.name, p.label, key)
		case key:
			c = KeyOnly{Label: p.label, Detail: p.env + " is set; it's checked when its module starts."}
		case p.name == "worker":
			c = NotConfigured{Label: p.label, Detail: "No worker machine has registered yet."}
		default:
			c = NotConfigured{Label: p.label, Detail: p.env + " is not set."}
		}
		d.Provide(extKey{p.name}, c)
		d.Services.Register(p.name, p.label, c.Health)
	}
}

// From returns the client Placeholders attached for name (zernio, apify,
// stripe, worker), or nil.
func From(d *platform.Deps, name string) HealthChecker {
	if d == nil {
		return nil
	}
	v, ok := d.Lookup(extKey{name})
	if !ok {
		return nil
	}
	c, _ := v.(HealthChecker)
	return c
}
