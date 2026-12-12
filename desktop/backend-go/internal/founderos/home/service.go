package home

import (
	"context"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SectionBudget is each section's own time budget (§5.3).
const SectionBudget = 800 * time.Millisecond

// Service is Home's aggregate (§5).
type Service struct {
	d *platform.Deps
	// Budget is the per-section budget; tests shorten it.
	Budget time.Duration
	// SetupHref resolves a Set up link for a connection slug (M10's
	// connections.SetupHref); swapped in by Attach.
	SetupHref func(slug string) string
}

type svcKey struct{}

// From returns the Home service on d, creating it on first use.
func From(d *platform.Deps) *Service {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, Budget: SectionBudget, SetupHref: func(slug string) string { return "/connections#" + slug }}
	d.Provide(svcKey{}, s)
	return s
}

// Options is one GET /home.
type Options struct {
	Sections map[string]bool // nil: all
	Sample   bool
	ClientTZ string // ?tz= (Q7), used when the workspace has no zone
	Ref      string // the request ref; section errors carry <ref>.<section>
}

// ParseSections reads ?sections=a,b. Unknown names are a 400.
func ParseSections(raw string) (map[string]bool, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	known := map[string]bool{}
	for _, s := range Sections {
		known[s] = true
	}
	out := map[string]bool{}
	for _, p := range strings.Split(raw, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if !known[p] {
			return nil, platform.BadRequest("invalid_section", fmt.Sprintf("There is no Home section %q.", p))
		}
		out[p] = true
	}
	return out, nil
}

// run is one request.
type run struct {
	s       *Service
	src     snapshot
	sc      platform.Scope
	now     time.Time
	off     map[string]bool
	hidden  map[string]bool
	opts    Options
	basics  *future[headerInfo]
	connsMu sync.Mutex
	conns   map[string]contract.ConnState
}

type headerInfo struct {
	basics   contract.Basics
	loc      *time.Location
	tz       string
	tzSource string
}

// future is a value computed once in the background.
type future[T any] struct {
	done chan struct{}
	v    T
}

func goFuture[T any](fn func() T) *future[T] {
	f := &future[T]{done: make(chan struct{})}
	go func() {
		defer close(f.done)
		f.v = fn()
	}()
	return f
}

func (f *future[T]) wait(ctx context.Context) (T, bool) {
	select {
	case <-f.done:
		return f.v, true
	case <-ctx.Done():
		var z T
		return z, false
	}
}

// Get builds the payload. It never fails for a member of the workspace:
// each section carries its own error or timeout (§5.3).
func (s *Service) Get(ctx context.Context, opts Options) Payload {
	if opts.Sample {
		return SamplePayload(s.d.Now(), opts)
	}
	sc, _ := platform.ScopeFrom(ctx)
	r := &run{s: s, src: sourcesOf(s.d).snapshot(), sc: sc, now: s.d.Now().UTC(), opts: opts, conns: map[string]contract.ConnState{}}
	r.off = map[string]bool{}
	if s.d.DB != nil {
		if off, err := s.d.DisabledModules(ctx); err == nil {
			r.off = off
		} else {
			s.d.Log.Warn("fos home: module switches", "err", err)
		}
	}
	r.hidden = map[string]bool{}
	if p, err := s.GetPrefs(ctx); err == nil {
		for _, c := range p.HiddenCards {
			r.hidden[c] = true
		}
	}
	r.basics = goFuture(func() headerInfo { return r.header(ctx) })

	secs := r.sections(ctx)
	hctx, cancel := context.WithTimeout(ctx, r.budget())
	defer cancel()
	hi, ok := r.basics.wait(hctx)
	if !ok {
		hi = r.fallbackHeader()
	}
	local := r.now.In(hi.loc)
	name := firstName(hi.basics.UserName)
	return Payload{
		AsOf:        r.now,
		Workspace:   WorkspaceInfo{Name: hi.basics.WorkspaceName, Timezone: hi.tz, TZSource: hi.tzSource, LocalDate: local.Format("2006-01-02")},
		Greeting:    Greeting{Name: name, PartOfDay: PartOfDay(local)},
		StatusLine:  StatusLine(secs),
		StatusPills: r.pills(ctx, secs),
		Sections:    secs,
	}
}

func (r *run) budget() time.Duration {
	if r.s.Budget > 0 {
		return r.s.Budget
	}
	return SectionBudget
}

func firstName(n string) string {
	n = strings.TrimSpace(n)
	if i := strings.IndexAny(n, " \t"); i > 0 {
		return n[:i]
	}
	return n
}

// on reports whether module is switched on ("" and locked modules always are).
func (r *run) on(module string) bool { return module == "" || !r.off[module] }

func (r *run) wanted(name string) bool { return r.opts.Sections == nil || r.opts.Sections[name] }

// source returns a provider when it exists and its module is on.
func source[T any](r *run, name string) (T, bool) {
	v, module, ok := get[T](r.src, name)
	if !ok || !r.on(module) {
		var z T
		return z, false
	}
	return v, true
}

func (r *run) header(ctx context.Context) headerInfo {
	hi := r.fallbackHeader()
	p, ok := source[contract.Profile](r, SrcProfile)
	if !ok {
		return hi
	}
	b, err := p.Basics(ctx)
	if err != nil {
		r.s.d.Log.Warn("fos home: profile", "err", err)
		return hi
	}
	hi.basics = b
	if b.Timezone != "" {
		if loc, err := time.LoadLocation(b.Timezone); err == nil {
			hi.loc, hi.tz, hi.tzSource = loc, b.Timezone, "profile"
		}
	}
	return hi
}

// fallbackHeader: the client's zone (Q7), else UTC.
func (r *run) fallbackHeader() headerInfo {
	if tz := strings.TrimSpace(r.opts.ClientTZ); tz != "" {
		if loc, err := time.LoadLocation(tz); err == nil && tz != "Local" {
			return headerInfo{loc: loc, tz: tz, tzSource: "client"}
		}
	}
	return headerInfo{loc: time.UTC, tz: "UTC", tzSource: "utc"}
}

// conn is M10's state for slug, read once per request.
func (r *run) conn(ctx context.Context, slug string) contract.ConnState {
	r.connsMu.Lock()
	if c, ok := r.conns[slug]; ok {
		r.connsMu.Unlock()
		return c
	}
	r.connsMu.Unlock()
	st := contract.ConnState{State: "not_set_up", Href: r.s.SetupHref(slug)}
	if c, ok := source[contract.Connections](r, SrcConnections); ok {
		if v, err := c.Status(ctx, slug); err == nil {
			st = v
			if st.Href == "" {
				st.Href = r.s.SetupHref(slug)
			}
		}
	}
	r.connsMu.Lock()
	r.conns[slug] = st
	r.connsMu.Unlock()
	return st
}

func (r *run) setup(slug string) *Setup { return &Setup{Slug: slug, Href: r.s.SetupHref(slug)} }

// sectionFn builds one section; present false omits it.
type sectionFn func(ctx context.Context) (Section, bool, error)

type result struct {
	name    string
	sec     Section
	present bool
}

// sections runs every wanted section concurrently, each with its own
// context and budget. A panic or error becomes that section's error with a
// ref; an overrun becomes timeout.
func (r *run) sections(ctx context.Context) map[string]Section {
	fns := map[string]sectionFn{
		SecNeedsYou: r.needsYou, SecDoneToday: r.doneToday, SecSpend: r.spend, SecComputers: r.computers,
		SecTeam: r.team, SecOutputs: r.outputs, SecQuickActions: r.quickActions, SecChecklist: r.checklist,
		SecRevenue: r.revenue, SecInbound: r.inbound, SecByCategory: r.byCategory, SecKPIs: r.kpis, SecAgents: r.agents,
		SecAgentsLive: r.agentsLive, SecBrain: r.brain, SecAudience: r.audience, SecUsage: r.usage,
	}
	budget := r.budget()
	ch := make(chan result, len(fns))
	pending := map[string]bool{}
	for _, name := range Sections {
		if !r.wanted(name) || (Hideable[name] && r.hidden[name]) {
			continue
		}
		pending[name] = true
		go r.runOne(ctx, name, fns[name], budget, ch)
	}
	out := map[string]Section{}
	timer := time.NewTimer(budget + 50*time.Millisecond)
	defer timer.Stop()
	for len(pending) > 0 {
		select {
		case res := <-ch:
			delete(pending, res.name)
			if res.present {
				out[res.name] = res.sec
			}
		case <-timer.C:
			for name := range pending {
				out[name] = r.timeout(name)
			}
			pending = nil
		}
	}
	return out
}

func (r *run) runOne(parent context.Context, name string, fn sectionFn, budget time.Duration, ch chan<- result) {
	ctx, cancel := context.WithTimeout(parent, budget)
	defer cancel()
	defer func() {
		if p := recover(); p != nil {
			ref := r.ref(name)
			r.s.d.Log.Error("fos home: section panicked", "section", name, "ref", ref, "panic", p, "stack", string(debug.Stack()))
			ch <- result{name: name, present: true, sec: Section{State: StateError, Source: sourceOf(name), AsOf: r.now,
				Error: &SectionError{Code: "internal", Message: "This section failed on our side.", Ref: ref}}}
		}
	}()
	sec, present, err := fn(ctx)
	switch {
	case err != nil && (errors.Is(err, context.DeadlineExceeded) || ctx.Err() == context.DeadlineExceeded):
		ch <- result{name: name, present: true, sec: r.timeout(name)}
	case err != nil:
		ch <- result{name: name, present: true, sec: r.errSection(name, err)}
	default:
		if sec.Source == "" {
			sec.Source = sourceOf(name)
		}
		if sec.AsOf.IsZero() {
			sec.AsOf = r.now
		}
		ch <- result{name: name, sec: sec, present: present}
	}
}

func (r *run) ref(name string) string {
	if r.opts.Ref != "" {
		return r.opts.Ref + "." + name
	}
	return "home." + name
}

func (r *run) timeout(name string) Section {
	return Section{State: StateTimeout, Source: sourceOf(name), AsOf: r.now,
		Error: &SectionError{Code: "timeout", Message: "Took too long.", Ref: r.ref(name)}}
}

func (r *run) errSection(name string, err error) Section {
	e := platform.AsError(err)
	ref := r.ref(name)
	r.s.d.Log.Warn("fos home: section failed", "section", name, "ref", ref, "err", err)
	msg := e.Message
	if e.Status >= 500 && e.Code == "internal" && e.Cause != nil {
		msg = "This section failed: " + e.Cause.Error()
	}
	return Section{State: StateError, Source: sourceOf(name), AsOf: r.now, Error: &SectionError{Code: e.Code, Message: msg, Ref: ref}}
}

// sourceOf names where a section's numbers come from.
func sourceOf(name string) string {
	switch name {
	case SecNeedsYou:
		return "approvals, agents, compute"
	case SecDoneToday:
		return "agents, studio"
	case SecSpend:
		return "usage"
	case SecComputers:
		return "compute"
	case SecTeam:
		return "graph team view"
	case SecOutputs:
		return "studio, agents"
	case SecQuickActions:
		return "compute, agents, studio"
	case SecChecklist:
		return "settings"
	case SecRevenue, SecInbound, SecByCategory:
		return "funnel"
	case SecKPIs:
		return "connections, agents, brain"
	case SecAgents, SecAgentsLive:
		return "agents"
	case SecBrain:
		return "brain"
	case SecAudience:
		return "contentlab"
	case SecUsage:
		return "burn, usage"
	}
	return name
}

// parallel runs fns concurrently and returns the first error.
func parallel(fns ...func() error) error {
	var wg sync.WaitGroup
	errs := make([]error, len(fns))
	for i, fn := range fns {
		if fn == nil {
			continue
		}
		wg.Add(1)
		go func(i int, fn func() error) {
			defer wg.Done()
			defer func() {
				if p := recover(); p != nil {
					errs[i] = fmt.Errorf("panic: %v", p)
				}
			}()
			errs[i] = fn()
		}(i, fn)
	}
	wg.Wait()
	return errors.Join(errs...)
}

// ---- sections ----

func (r *run) needsYou(ctx context.Context) (Section, bool, error) {
	in := NeedsInput{TasksHref: "/agents?tab=tasks", MachinesHref: "/compute"}
	var fns []func() error
	if a, ok := source[contract.Approvals](r, SrcApprovals); ok {
		fns = append(fns, func() error {
			var err error
			in.Approvals, in.ApprovalsTotal, err = a.PendingFor(ctx, NeedsYouLimit)
			return wrap("approvals", err)
		})
	}
	if t, ok := source[contract.Tasks](r, SrcTasks); ok {
		fns = append(fns, func() error {
			var err error
			in.Tasks, in.TasksTotal, err = t.BlockedOnPeople(ctx, NeedsYouLimit)
			return wrap("agents", err)
		})
	}
	if c, ok := source[contract.Compute](r, SrcCompute); ok {
		fns = append(fns, func() error {
			var err error
			in.Machines, err = c.Failing(ctx)
			return wrap("compute", err)
		})
	}
	if b, ok := source[contract.StudioBrief](r, SrcBrief); ok && r.sc.Role.AtLeast(platform.RoleManager) {
		fns = append(fns, func() error {
			br, err := b.NeedsYou(ctx)
			if err == nil {
				in.Brief = &br
			}
			return wrap("studio", err)
		})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	d := MergeNeedsYou(in, r.now)
	st := StateReady
	if d.Total == 0 {
		st = StateEmpty
	}
	return Section{State: st, Data: d}, true, nil
}

// wrap names the source in a section error.
func wrap(source string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return err
	}
	e := platform.AsError(err)
	if e.Code == "internal" {
		return &platform.Error{Status: e.Status, Code: "source_failed", Message: source + " could not be read: " + err.Error(), Cause: err}
	}
	return &platform.Error{Status: e.Status, Code: e.Code, Message: source + ": " + e.Message, Cause: err}
}

func (r *run) doneToday(ctx context.Context) (Section, bool, error) {
	t, okT := source[contract.Tasks](r, SrcTasks)
	ru, okR := source[contract.Runs](r, SrcRuns)
	re, okRe := source[contract.Renders](r, SrcRenders)
	if !okT && !okR && !okRe {
		return Section{}, false, nil
	}
	hi, ok := r.basics.wait(ctx)
	if !ok {
		return Section{}, true, ctx.Err()
	}
	since := LocalMidnight(r.now, hi.loc)
	in := DoneInput{Since: since}
	if hi.tzSource != "profile" {
		in.Zone = hi.tz
	}
	const n = DoneTodayLimit
	var fns []func() error
	if okT {
		fns = append(fns, func() error {
			var err error
			in.Tasks, in.TasksTotal, err = t.DoneSince(ctx, since, n)
			return wrap("agents", err)
		})
	}
	if okR {
		fns = append(fns, func() error {
			var err error
			in.Runs, in.RunsTotal, in.RunsFailed, err = ru.FinishedSince(ctx, since, n)
			return wrap("agents", err)
		})
	}
	if okRe {
		fns = append(fns, func() error {
			var err error
			in.Renders, in.RendersTotal, in.RendersFailed, err = re.FinishedSince(ctx, since, n)
			return wrap("studio", err)
		})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	d := MergeDoneToday(in, r.now)
	st := StateReady
	if d.Count == 0 {
		st = StateEmpty
	}
	return Section{State: st, Data: d}, true, nil
}

func (r *run) spend(ctx context.Context) (Section, bool, error) {
	u, ok := source[contract.Usage](r, SrcUsage)
	if !ok || !r.sc.Role.AtLeast(platform.RoleManager) {
		return Section{}, false, nil
	}
	p, err := u.CurrentPeriod(ctx)
	if err != nil {
		return Section{}, true, wrap("usage", err)
	}
	var miosa, stripe contract.ConnState
	_ = parallel(func() error { miosa = r.conn(ctx, "miosa"); return nil }, func() error { stripe = r.conn(ctx, "stripe"); return nil })
	d := SpendFrom(p, miosa, stripe, r.s.SetupHref)
	st := StateReady
	if SpendEmpty(p) {
		st = StateEmpty
	}
	return Section{State: st, Data: d}, true, nil
}

func (r *run) computers(ctx context.Context) (Section, bool, error) {
	c, ok := source[contract.Compute](r, SrcCompute)
	if !ok {
		return Section{}, false, nil
	}
	var run contract.Running
	var miosa contract.ConnState
	if err := parallel(func() error {
		var err error
		run, err = c.Running(ctx)
		return wrap("compute", err)
	}, func() error { miosa = r.conn(ctx, "miosa"); return nil }); err != nil {
		return Section{}, true, err
	}
	d := ComputersFrom(run, miosa.Usable)
	sec := Section{State: StateReady, Data: d}
	switch {
	case !miosa.Usable && !run.OwnMacRegistered:
		sec.State, sec.Setup = StateNotConfigured, r.setup("miosa")
	case len(d.Rows) == 0:
		sec.State = StateEmpty
	}
	if !miosa.Usable && sec.Setup == nil {
		sec.Setup = r.setup("miosa") // own Mac only: its rows plus a Set up row
	}
	return sec, true, nil
}

func (r *run) team(ctx context.Context) (Section, bool, error) {
	t, ok := source[contract.Team](r, SrcTeam)
	if !ok {
		return Section{}, false, nil
	}
	c, err := t.TeamCounts(ctx)
	if err != nil {
		return Section{}, true, wrap("team", err)
	}
	d := Team{Departments: c.Departments, Agents: c.Agents, People: c.People, Running: c.Running, GraphHref: "/agents"}
	st := StateReady
	if c.Departments == 0 || c.Agents == 0 {
		st = StateEmpty
	}
	return Section{State: st, Data: d}, true, nil
}

// thumbTTL is how long a signed thumbnail lives (§6.14); the client
// refetches outputs when the first one expires.
const thumbTTL = 15 * time.Minute

func (r *run) outputs(ctx context.Context) (Section, bool, error) {
	re, okRe := source[contract.Renders](r, SrcRenders)
	de, okDe := source[contract.Deliverables](r, SrcDeliverables)
	if !okRe && !okDe {
		return Section{}, false, nil
	}
	var renders []contract.Render
	var delivs []contract.Deliverable
	var fns []func() error
	if okRe {
		fns = append(fns, func() error {
			var err error
			renders, err = re.Latest(ctx, OutputsLimit)
			return wrap("studio", err)
		})
	}
	if okDe {
		fns = append(fns, func() error {
			var err error
			delivs, err = de.Latest(ctx, OutputsLimit)
			return wrap("agents", err)
		})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	d := Outputs{Rows: MergeOutputs(renders, delivs, r.now)}
	for _, o := range d.Rows {
		if o.ThumbURL != nil {
			exp := r.now.Add(thumbTTL)
			d.ThumbsExpireAt = &exp
			break
		}
	}
	st := StateReady
	if len(d.Rows) == 0 {
		st = StateEmpty
	}
	return Section{State: st, Data: d}, true, nil
}

var actionOrder = map[string]int{"make_computer": 0, "add_agent": 1, "start_edit": 2}

func (r *run) quickActions(ctx context.Context) (Section, bool, error) {
	var all []QuickAction
	var mu sync.Mutex
	var fns []func() error
	for _, ma := range r.src.actions {
		if !r.on(ma.module) {
			continue
		}
		ma := ma
		fns = append(fns, func() error {
			list, err := ma.a.Quick(ctx)
			if err != nil {
				return wrap(ma.module, err)
			}
			mu.Lock()
			defer mu.Unlock()
			for _, a := range list {
				if a.MinRole != "" && !r.sc.Role.AtLeast(platform.ParseRole(a.MinRole)) {
					continue // below the viewer's role: omitted
				}
				q := QuickAction{ID: a.ID, Label: a.Label, Href: a.Href, Enabled: a.Enabled}
				if !a.Enabled {
					reason := a.DisabledReason
					q.DisabledReason = &reason
				}
				if a.SetupSlug != "" && !a.Enabled {
					q.Setup = r.setup(a.SetupSlug)
				}
				all = append(all, q)
			}
			return nil
		})
	}
	if err := parallel(fns...); err != nil {
		return Section{}, true, err
	}
	if len(all) == 0 {
		return Section{}, false, nil
	}
	sortActions(all)
	return Section{State: StateReady, Data: QuickActions{Actions: all}}, true, nil
}

func sortActions(a []QuickAction) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && actionOrder[a[j].ID] < actionOrder[a[j-1].ID]; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

func (r *run) checklist(ctx context.Context) (Section, bool, error) {
	s, ok := source[contract.Setup](r, SrcSetup)
	if !ok || !r.sc.Role.AtLeast(platform.RoleAdmin) {
		return Section{}, false, nil
	}
	sum, err := s.Summary(ctx)
	if err != nil {
		return Section{}, true, wrap("settings", err)
	}
	if sum.RequiredOpen == 0 {
		return Section{}, false, nil // not shown once complete
	}
	d := Checklist{Verified: sum.Verified, Marked: sum.Marked, Open: sum.Open, Total: sum.Total, RequiredOpen: sum.RequiredOpen,
		Steps: []Step{}, SetupHref: "/settings/setup"}
	for _, st := range sum.Steps {
		v := Step{ID: st.ID, Title: st.Title, Detail: st.Detail, Kind: st.Kind, Status: st.Status, Required: st.Required, Href: strPtr(st.Href)}
		if v.Status == "" {
			v.Status = "open"
		}
		if st.SetupSlug != "" && v.Status == "open" {
			v.Setup = r.setup(st.SetupSlug)
		}
		d.Steps = append(d.Steps, v)
	}
	return Section{State: StateReady, Data: d}, true, nil
}
