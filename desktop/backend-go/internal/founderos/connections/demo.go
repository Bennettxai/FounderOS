package connections

// The demo workspace's Connections (W12 §3.13 and §3.4): the services the
// world's business uses show Live with their account labels, a service
// connected while filming joins them (kept in the demo fake state), and the
// rest read Available. Nothing here calls a provider: checks, key saves and
// OAuth all complete in this process. Real workspaces never reach this file
// (every entry point asks platform's InDemo first).

import (
	"context"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// demoFake is the fake-state name for services connected in a demo workspace.
const demoFake = "connections"

// LabelAvailable is the demo workspace's word for a service it doesn't use.
const LabelAvailable = "Available"

// SetDemoAccounts installs the world's connected services (slug to account
// label) for demo workspaces.
func (s *Service) SetDemoAccounts(fn func(ctx context.Context) map[string]string) {
	s.mu.Lock()
	s.demoAccounts = fn
	s.mu.Unlock()
}

func (s *Service) inDemo(ctx context.Context) bool { return s.d.InDemo(ctx) }

// demoConnected is every service the demo workspace shows Live: the world's,
// plus any connected since.
func (s *Service) demoConnected(ctx context.Context) map[string]string {
	out := map[string]string{}
	s.mu.RLock()
	fn := s.demoAccounts
	s.mu.RUnlock()
	if fn != nil {
		for k, v := range fn(ctx) {
			out[k] = v
		}
	}
	if extra, err := s.d.DemoStateList(ctx, demoFake); err == nil {
		for k, raw := range extra {
			label := strings.Trim(string(raw), `"`)
			if label == "" || label == "null" {
				delete(out, k)
				continue
			}
			out[k] = label
		}
	}
	return out
}

// demoView rewrites one entry the way the demo workspace shows it.
func (s *Service) demoView(v *EntryView, connected map[string]string, now time.Time) {
	v.Fake = false
	if label, ok := connected[v.Slug]; ok {
		v.State, v.Label, v.Tone, v.Usable, v.Detail, v.SetupHref = StateLive, StateLive.Label(), StateLive.Tone(), true, label, ""
		at := now
		v.CheckedAt = &at
		src := SourceWorkspace
		v.Source = &src
		for i := range v.Capabilities {
			v.Capabilities[i].State = StateLive
			v.Capabilities[i].Detail = ""
		}
		if v.ConnectedMembers != nil {
			one := 1
			v.ConnectedMembers = &one
		}
		return
	}
	v.Label, v.Tone, v.Usable, v.Detail = LabelAvailable, StateNotSetUp.Tone(), false, ""
	for i := range v.Capabilities {
		v.Capabilities[i].Detail = ""
	}
}

func (s *Service) demoList(ctx context.Context, out *List) {
	connected := s.demoConnected(ctx)
	now := s.now()
	// The board lists the services the business uses; the rest of the
	// catalogue stays reachable by search and slug (Get), as Available.
	kept := out.Items[:0]
	for i := range out.Items {
		s.demoView(&out.Items[i], connected, now)
		if _, ok := connected[out.Items[i].Slug]; ok {
			kept = append(kept, out.Items[i])
		}
	}
	out.Items = kept
	sm := Summary{Fakes: []string{}}
	for i := range catalogue {
		e := &catalogue[i]
		if !e.Connectable() {
			continue
		}
		sm.Connectable++
		if _, ok := connected[e.Slug]; ok {
			sm.Live++
		}
	}
	out.Summary = sm
}

// demoConnect marks slug connected for the demo workspace, with an account
// label made from the workspace's business (the world's label for it, if any).
func (s *Service) demoConnect(ctx context.Context, e *Entry) error {
	label := "Connected"
	s.mu.RLock()
	fn := s.demoAccounts
	s.mu.RUnlock()
	if fn != nil {
		if l, ok := fn(ctx)[e.Slug]; ok && l != "" {
			label = l
		} else if l, ok := fn(ctx)["_default"]; ok && l != "" {
			label = l
		}
	}
	return s.d.DemoStatePut(ctx, demoFake, e.Slug, label)
}

// demoTest is a check in the demo workspace: it answers at once, never
// calling the service.
func (s *Service) demoTest(ctx context.Context, e *Entry) TestResult {
	connected := s.demoConnected(ctx)
	now := s.now()
	ms := 180 + int(now.UnixNano()%240)
	if label, ok := connected[e.Slug]; ok {
		return TestResult{State: StateLive, OK: true, LatencyMS: &ms, Detail: label, CheckedAt: &now, Capabilities: []CapabilityView{}}
	}
	return TestResult{State: StateNotSetUp, OK: false, Detail: "Connect " + e.Name + " first.", CheckedAt: &now, Capabilities: []CapabilityView{}}
}

// demoStatus is Status in the demo workspace.
func (s *Service) demoStatus(ctx context.Context, e *Entry) StatusInfo {
	connected := s.demoConnected(ctx)
	if label, ok := connected[e.Slug]; ok {
		now := s.now()
		return StatusInfo{State: StateLive, Usable: true, Detail: label, CheckedAt: &now}
	}
	return StatusInfo{State: StateNotSetUp, Href: SetupHref(e.Slug)}
}

var _ = platform.ErrNotDemo
