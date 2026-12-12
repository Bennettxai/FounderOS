package platform

// The per-scope client resolver (W12 §3.2, W01-SEC-10b, master §12 CR10).
//
// Each outbound service registers once, at boot, with its real client and
// its fake. Every call site resolves at call time, from the scope:
//
//	clients.Resolve(ctx, "miosa") // a demo scope: the fake, always
//	                              // else FOS_FAKES names it: the fake
//	                              // else: the real client
//
// FOS_FAKES keeps its meaning as the install-wide test switch. A slug with no
// fake fails the boot (Check), and so does OutboundClient with a slug that
// isn't listed here. This file is the only place that reads FOS_FAKES
// (TestNoBootTimeFakeSwitch); modules carry no demo logic of their own.

import (
	"context"
	"fmt"
	"sort"
	"sync"
)

// ServiceSlugs are every outbound service FounderOS talks to. Each has a fake.
//
// fetch (the Brain's URL reader) and connections (the Connections module's
// key checks) are outbound too, so they are listed beside the spec's slugs.
var ServiceSlugs = []string{
	"llm", "oe", "miosa", "cintel", "zernio", "apify", "stripe", "worker", "drive",
	"attio", "gohighlevel", "trakyo", "email", "fetch", "connections",
	"webpush",  // W14: Web Push to Apple's and Google's push services; a demo scope never pushes
	"terminal", // W13: this Mac's shell (Electron's PTY); a demo scope gets the scripted fake (W12-29)
}

// KnownSlug reports whether slug is in ServiceSlugs.
func KnownSlug(slug string) bool {
	for _, s := range ServiceSlugs {
		if s == slug {
			return true
		}
	}
	return false
}

// Fake reports whether FOS_FAKES names the fake (the install-wide test
// switch). Call sites never ask this: they ask Clients.UseFake with their
// scope, which is also true in a demo workspace.
func (c Config) Fake(name string) bool { return c.Fakes[name] }

// AnyFake reports whether any install-wide fake is on.
func (c Config) AnyFake() bool { return len(c.Fakes) > 0 }

// ClientSpec is one service's pair. Real may be nil when the real client is
// built elsewhere (or needs a workspace key at call time); Fake never is.
type ClientSpec struct {
	Real func() any
	Fake func() any
}

type clientEntry struct {
	spec             ClientSpec
	realOnce, fkOnce sync.Once
	real, fake       any
}

// Clients is the registry on Deps.
type Clients struct {
	d       *Deps
	mu      sync.RWMutex
	entries map[string]*clientEntry
}

func newClients(d *Deps) *Clients { return &Clients{d: d, entries: map[string]*clientEntry{}} }

// Register adds slug's pair (a second Register replaces it). An unknown slug
// or a missing fake is an error; boot code treats it as fatal.
func (c *Clients) Register(slug string, spec ClientSpec) error {
	if !KnownSlug(slug) {
		return fmt.Errorf("founderos: client %q is not a registered service slug", slug)
	}
	if spec.Fake == nil {
		return fmt.Errorf("founderos: client %q has no fake; every outbound service needs one", slug)
	}
	c.mu.Lock()
	c.entries[slug] = &clientEntry{spec: spec}
	c.mu.Unlock()
	return nil
}

// MustRegister is Register that panics (boot wiring).
func (c *Clients) MustRegister(slug string, spec ClientSpec) {
	if err := c.Register(slug, spec); err != nil {
		panic(err)
	}
}

// UseFake reports whether ctx's calls to slug go to the fake: always in a
// demo scope, else when FOS_FAKES names slug.
func (c *Clients) UseFake(ctx context.Context, slug string) bool {
	if c == nil {
		return true
	}
	if c.d.InDemo(ctx) {
		return true
	}
	return c.d.Config.Fake(slug)
}

// InstallFake reports whether FOS_FAKES names slug: the install-wide switch,
// for boot wiring that builds a fake only tests need (never per call).
func (c *Clients) InstallFake(slug string) bool {
	if c == nil {
		return false
	}
	return c.d.Config.Fake(slug)
}

// AnyInstallFake reports whether any install-wide fake is on.
func (c *Clients) AnyInstallFake() bool { return c != nil && c.d.Config.AnyFake() }

// InstallFakes lists the install-wide fakes that are on, in KnownFakes order.
func (c *Clients) InstallFakes() []string {
	out := []string{}
	if c == nil {
		return out
	}
	for _, f := range KnownFakes {
		if c.d.Config.Fake(f) {
			out = append(out, f)
		}
	}
	return out
}

// Resolve returns slug's client for ctx: the fake or the real one (each built
// once, on first use). It returns nil for an unregistered slug, or a real
// client the spec leaves to its module.
func (c *Clients) Resolve(ctx context.Context, slug string) any {
	if c == nil {
		return nil
	}
	c.mu.RLock()
	e := c.entries[slug]
	c.mu.RUnlock()
	if e == nil {
		return nil
	}
	if c.UseFake(ctx, slug) {
		e.fkOnce.Do(func() { e.fake = e.spec.Fake() })
		return e.fake
	}
	if e.spec.Real == nil {
		return nil
	}
	e.realOnce.Do(func() { e.real = e.spec.Real() })
	return e.real
}

// FakeOf returns slug's fake (built once), whatever the scope.
func (c *Clients) FakeOf(slug string) any {
	c.mu.RLock()
	e := c.entries[slug]
	c.mu.RUnlock()
	if e == nil {
		return nil
	}
	e.fkOnce.Do(func() { e.fake = e.spec.Fake() })
	return e.fake
}

// Registered lists the registered slugs, sorted.
func (c *Clients) Registered() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]string, 0, len(c.entries))
	for s := range c.entries {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

// Check fails when a listed slug never registered: the boot's last step.
func (c *Clients) Check() error {
	c.mu.RLock()
	defer c.mu.RUnlock()
	var missing []string
	for _, s := range ServiceSlugs {
		if _, ok := c.entries[s]; !ok {
			missing = append(missing, s)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("founderos: services with no registered client and fake: %v", missing)
	}
	return nil
}
