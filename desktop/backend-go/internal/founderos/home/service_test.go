package home

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Service tests on fakes (no database): concurrency, budgets, isolation,
// ?sections, sample mode, role and Not configured rules.

type fakes struct {
	calls atomic.Int64

	approvals    []contract.Approval
	blocked      []contract.BlockedTask
	failing      []contract.FailingMachine
	running      contract.Running
	period       contract.Period
	team         contract.TeamCounts
	setup        contract.SetupSummary
	conns        map[string]contract.ConnState
	actions      []contract.QuickAction
	panicOn      string
	sleepOn      string
	errOn        string
	basics       contract.Basics
	doneTasks    []contract.Finished
	renders      []contract.Render
	deliverables []contract.Deliverable
}

func (f *fakes) hit(name string) error {
	f.calls.Add(1)
	if f.panicOn == name {
		panic("boom in " + name)
	}
	if f.sleepOn == name {
		time.Sleep(2 * time.Second)
	}
	if f.errOn == name {
		return errors.New(name + " is down")
	}
	return nil
}

func (f *fakes) PendingFor(ctx context.Context, limit int) ([]contract.Approval, int, error) {
	return f.approvals, len(f.approvals), f.hit("approvals")
}
func (f *fakes) BlockedOnPeople(ctx context.Context, limit int) ([]contract.BlockedTask, int, error) {
	return f.blocked, len(f.blocked), f.hit("tasks")
}
func (f *fakes) DoneSince(ctx context.Context, t time.Time, limit int) ([]contract.Finished, int, error) {
	return f.doneTasks, len(f.doneTasks), f.hit("done")
}
func (f *fakes) FinishedSince(ctx context.Context, t time.Time, limit int) ([]contract.Finished, int, int, error) {
	return nil, 0, 0, f.hit("runs")
}
func (f *fakes) Latest(ctx context.Context, limit int) ([]contract.Deliverable, error) {
	return f.deliverables, f.hit("deliverables")
}
func (f *fakes) Failing(ctx context.Context) ([]contract.FailingMachine, error) {
	return f.failing, f.hit("failing")
}
func (f *fakes) Running(ctx context.Context) (contract.Running, error) {
	return f.running, f.hit("computers")
}
func (f *fakes) CurrentPeriod(ctx context.Context) (contract.Period, error) {
	return f.period, f.hit("spend")
}
func (f *fakes) TeamCounts(ctx context.Context) (contract.TeamCounts, error) {
	return f.team, f.hit("team")
}
func (f *fakes) Quick(ctx context.Context) ([]contract.QuickAction, error) {
	return f.actions, f.hit("actions")
}
func (f *fakes) Summary(ctx context.Context) (contract.SetupSummary, error) {
	return f.setup, f.hit("checklist")
}
func (f *fakes) Basics(ctx context.Context) (contract.Basics, error) {
	return f.basics, f.hit("profile")
}
func (f *fakes) Status(ctx context.Context, slug string) (contract.ConnState, error) {
	if c, ok := f.conns[slug]; ok {
		return c, nil
	}
	return contract.ConnState{State: "not_set_up"}, nil
}

type fakeRenders struct{ f *fakes }

func (r fakeRenders) FinishedSince(ctx context.Context, t time.Time, limit int) ([]contract.Render, int, int, error) {
	return nil, 0, 0, r.f.hit("renders")
}
func (r fakeRenders) Latest(ctx context.Context, limit int) ([]contract.Render, error) {
	return r.f.renders, r.f.hit("renders")
}

func newFakeService(t *testing.T, f *fakes) *Service {
	t.Helper()
	cfg := platform.ConfigFrom(func(string) string { return "" })
	d := platform.NewDeps(cfg, nil, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	d.Now = func() time.Time { return t0 }
	if f.conns == nil {
		f.conns = map[string]contract.ConnState{"miosa": live, "stripe": live, "llm": live}
	}
	Provide(d, Provider{Approvals: f, Connections: f})
	Provide(d, Provider{Module: "agents", Tasks: f, Runs: f, Deliverables: f, Team: f, Actions: f})
	Provide(d, Provider{Module: "compute", Compute: f})
	Provide(d, Provider{Module: "studio", Renders: fakeRenders{f}})
	Provide(d, Provider{Module: "usage", Usage: f})
	Provide(d, Provider{Module: "settings", Setup: f, Profile: f})
	s := From(d)
	return s
}

func scoped(role platform.Role) context.Context {
	return platform.WithScope(context.Background(), platform.Scope{WorkspaceID: uuid.New(), Actor: platform.ActorUser, UserID: "u-1", Role: role})
}

func TestHomeSectionIsolation(t *testing.T) {
	f := &fakes{panicOn: "spend", sleepOn: "computers", setup: contract.SetupSummary{RequiredOpen: 2, Total: 5},
		approvals: []contract.Approval{{ID: "a", ActionClass: "write", CreatedAt: t0.Add(-time.Hour), ExpiresAt: t0.Add(48 * time.Hour)}},
		team:      contract.TeamCounts{Departments: 2, Agents: 3}}
	s := newFakeService(t, f)
	// The answer never waits for the 2 s provider: 800 ms budget plus 50 ms
	// grace. Under FOS_PERF_STRICT=1 (serial perf pass) it must be under 1 s;
	// a loaded parallel run only has to beat the sleeper.
	ceiling := 1800 * time.Millisecond
	if os.Getenv("FOS_PERF_STRICT") == "1" {
		ceiling = time.Second
	}
	start := time.Now()
	p := s.Get(scoped(platform.RoleOwner), Options{Ref: "fos_testref1"})
	if el := time.Since(start); el > ceiling {
		t.Fatalf("took %s with a 2 s provider, want under %s", el, ceiling)
	}
	if got := p.Sections[SecSpend]; got.State != StateError || got.Error == nil || got.Error.Ref != "fos_testref1.spend" {
		t.Fatalf("panicking spend: %+v", got)
	}
	if got := p.Sections[SecComputers]; got.State != StateTimeout || got.Error == nil || got.Error.Message != "Took too long." {
		t.Fatalf("sleeping computers: %+v", got)
	}
	for _, name := range []string{SecNeedsYou, SecTeam, SecChecklist} {
		if st := p.Sections[name].State; st != StateReady {
			t.Errorf("%s is %s, want ready", name, st)
		}
	}
	// An error (not a panic) is the section's error with the real message.
	f2 := &fakes{errOn: "team"}
	p2 := newFakeService(t, f2).Get(scoped(platform.RoleOwner), Options{})
	if got := p2.Sections[SecTeam]; got.State != StateError || got.Error.Message != "team could not be read: team is down" {
		t.Fatalf("team error %+v", got.Error)
	}
	// The status line carries only ready clauses: needs you, not spend.
	if len(p.StatusLine) != 1 || p.StatusLine[0] != "1 needs you" {
		t.Fatalf("status line %v", p.StatusLine)
	}
}

func TestHomeSectionsFilter(t *testing.T) {
	f := &fakes{}
	s := newFakeService(t, f)
	p := s.Get(scoped(platform.RoleOwner), Options{Sections: map[string]bool{SecNeedsYou: true, SecSpend: true}})
	if len(p.Sections) != 2 {
		t.Fatalf("sections %v", keys(p.Sections))
	}
	if _, ok := p.Sections[SecNeedsYou]; !ok {
		t.Fatal("needs_you missing")
	}
	if _, err := ParseSections("needs_you,bogus"); err == nil {
		t.Fatal("an unknown section passed")
	}
	if m, err := ParseSections(" needs_you , team "); err != nil || !m[SecTeam] || !m[SecNeedsYou] {
		t.Fatalf("parse %v %v", m, err)
	}
}

func keys(m map[string]Section) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestHomeSampleNeverWritten(t *testing.T) {
	f := &fakes{}
	s := newFakeService(t, f)
	p := s.Get(scoped(platform.RoleOwner), Options{Sample: true})
	if !p.Sample || len(p.Sections) != len(Sections) {
		t.Fatalf("sample %v sections %d", p.Sample, len(p.Sections))
	}
	if n := f.calls.Load(); n != 0 {
		t.Fatalf("sample mode called providers %d times", n)
	}
	qa := p.Sections[SecQuickActions].Data.(QuickActions)
	for _, a := range qa.Actions {
		if a.Enabled || a.DisabledReason == nil || *a.DisabledReason != "Sample data" {
			t.Fatalf("sample action %+v", a)
		}
	}
	for name, sec := range p.Sections {
		if sec.Source != "sample" {
			t.Errorf("%s source %q", name, sec.Source)
		}
	}
}

func TestSpendOmittedForMember(t *testing.T) {
	f := &fakes{setup: contract.SetupSummary{RequiredOpen: 1}}
	s := newFakeService(t, f)
	p := s.Get(scoped(platform.RoleMember), Options{})
	if _, ok := p.Sections[SecSpend]; ok {
		t.Fatal("a member got spend")
	}
	if _, ok := p.Sections[SecChecklist]; ok {
		t.Fatal("a member got the checklist")
	}
	if _, ok := s.Get(scoped(platform.RoleManager), Options{}).Sections[SecSpend]; !ok {
		t.Fatal("a manager has no spend")
	}
	if _, ok := s.Get(scoped(platform.RoleManager), Options{}).Sections[SecChecklist]; ok {
		t.Fatal("a manager got the checklist (admin and up)")
	}
}

func TestComputersNotConfigured(t *testing.T) {
	f := &fakes{conns: map[string]contract.ConnState{"miosa": notSet}}
	p := newFakeService(t, f).Get(scoped(platform.RoleOwner), Options{})
	c := p.Sections[SecComputers]
	if c.State != StateNotConfigured || c.Setup == nil || c.Setup.Slug != "miosa" || c.Setup.Href != "/connections#miosa" {
		t.Fatalf("computers %+v", c)
	}
	// Connected, nothing running: empty.
	f2 := &fakes{}
	if st := newFakeService(t, f2).Get(scoped(platform.RoleOwner), Options{}).Sections[SecComputers].State; st != StateEmpty {
		t.Fatalf("no machines: %s", st)
	}
}

func TestOwnMacWithoutCloud(t *testing.T) {
	f := &fakes{conns: map[string]contract.ConnState{"miosa": notSet},
		running: contract.Running{OwnMacRegistered: true, Rows: []contract.Machine{{ID: "mac", Name: "Studio Mac", Kind: "own_machine", State: "running", RunningSince: t0.Add(-time.Hour)}}}}
	c := newFakeService(t, f).Get(scoped(platform.RoleOwner), Options{}).Sections[SecComputers]
	d := c.Data.(Computers)
	if c.State != StateReady || len(d.Rows) != 1 || c.Setup == nil || c.Setup.Slug != "miosa" || d.CloudUsable {
		t.Fatalf("own Mac only: %+v %+v", c, d)
	}
	if d.PerHourCents != nil || d.WithoutRate != 1 {
		t.Fatalf("rate %v without %d", d.PerHourCents, d.WithoutRate)
	}
}

func TestQuickActionDisabledReason(t *testing.T) {
	f := &fakes{actions: []contract.QuickAction{
		{ID: "start_edit", Label: "Start an edit", Href: "/studio", Enabled: true, MinRole: "manager"},
		{ID: "add_agent", Label: "Add an agent", Href: "/agents", Enabled: false, DisabledReason: "Agents need a model key to run.", SetupSlug: "llm", MinRole: "manager"},
		{ID: "make_computer", Label: "Make a computer", Href: "/compute?make=1", Enabled: true, MinRole: "admin"},
	}}
	s := newFakeService(t, f)
	qa := s.Get(scoped(platform.RoleManager), Options{}).Sections[SecQuickActions].Data.(QuickActions)
	if len(qa.Actions) != 2 || qa.Actions[0].ID != "add_agent" || qa.Actions[1].ID != "start_edit" {
		t.Fatalf("manager actions %+v", qa.Actions)
	}
	a := qa.Actions[0]
	if a.Enabled || a.DisabledReason == nil || *a.DisabledReason != "Agents need a model key to run." || a.Setup == nil || a.Setup.Href != "/connections#llm" {
		t.Fatalf("disabled action %+v", a)
	}
	if qa.Actions[1].Setup != nil || qa.Actions[1].DisabledReason != nil {
		t.Fatalf("enabled action carries a reason: %+v", qa.Actions[1])
	}
	owner := s.Get(scoped(platform.RoleOwner), Options{}).Sections[SecQuickActions].Data.(QuickActions)
	if len(owner.Actions) != 3 || owner.Actions[0].ID != "make_computer" {
		t.Fatalf("owner actions %+v", owner.Actions)
	}
	// A member sees no action at all: the card is omitted.
	if _, ok := s.Get(scoped(platform.RoleMember), Options{}).Sections[SecQuickActions]; ok {
		t.Fatal("member got quick actions")
	}
}

func TestChecklistOmittedWhenComplete(t *testing.T) {
	now := t0
	f := &fakes{setup: contract.SetupSummary{Verified: 9, Marked: 2, Total: 11, RequiredOpen: 0, CompletedAt: &now}}
	if _, ok := newFakeService(t, f).Get(scoped(platform.RoleOwner), Options{}).Sections[SecChecklist]; ok {
		t.Fatal("a complete checklist is shown")
	}
	f2 := &fakes{setup: contract.SetupSummary{Verified: 1, Marked: 1, Open: 2, Total: 4, RequiredOpen: 1, Steps: []contract.Step{
		{ID: "a", Title: "A", Required: true, Status: "open", SetupSlug: "llm"}, {ID: "b", Title: "B", Status: "verified", SetupSlug: "llm"},
		{ID: "c", Title: "C", Kind: "manual", Status: "marked"}, {ID: "d", Title: "D", Status: "open"},
	}}}
	c := newFakeService(t, f2).Get(scoped(platform.RoleOwner), Options{}).Sections[SecChecklist]
	d := c.Data.(Checklist)
	if c.State != StateReady || len(d.Steps) != 4 || d.Total != 4 || d.RequiredOpen != 1 || d.SetupHref != "/settings/setup" {
		t.Fatalf("checklist %+v", d)
	}
	if d.Steps[0].Setup == nil || d.Steps[0].Setup.Href != "/connections#llm" || d.Steps[1].Setup != nil || d.Steps[2].Status != "marked" {
		t.Fatalf("steps %+v", d.Steps)
	}
}

func TestEmptyStates(t *testing.T) {
	f := &fakes{}
	p := newFakeService(t, f).Get(scoped(platform.RoleOwner), Options{})
	for _, name := range []string{SecNeedsYou, SecDoneToday, SecSpend, SecComputers, SecTeam, SecOutputs} {
		if st := p.Sections[name].State; st != StateEmpty {
			t.Errorf("%s on a blank install is %s, want empty", name, st)
		}
	}
	if len(p.StatusLine) != 0 {
		t.Fatalf("status line on a blank install %v", p.StatusLine)
	}
}

func TestHeaderTimezone(t *testing.T) {
	f := &fakes{basics: contract.Basics{WorkspaceName: "Northwind", UserName: "Brody Glanville"}}
	s := newFakeService(t, f)
	p := s.Get(scoped(platform.RoleOwner), Options{ClientTZ: "Asia/Tokyo"})
	// 15:00 UTC is midnight in Tokyo: the evening greeting and the client's zone.
	if p.Workspace.Timezone != "Asia/Tokyo" || p.Workspace.TZSource != "client" || p.Greeting.Name != "Brody" || p.Greeting.PartOfDay != "evening" {
		t.Fatalf("header %+v %+v", p.Workspace, p.Greeting)
	}
	f.basics.Timezone = "America/New_York"
	p = s.Get(scoped(platform.RoleOwner), Options{ClientTZ: "Asia/Tokyo"})
	if p.Workspace.Timezone != "America/New_York" || p.Workspace.TZSource != "profile" || p.Greeting.PartOfDay != "morning" || p.Workspace.Name != "Northwind" {
		t.Fatalf("profile zone %+v %+v", p.Workspace, p.Greeting)
	}
}
