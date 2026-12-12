package home

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// The providers (§4.2). Each one reads its module through that module's own
// read API, the same service call its documented GET route makes
// (docs/founderos/openapi.yaml), never its tables, and only when the viewer
// passes that route's gate: the route is registered, its module is on and
// the viewer's role is at least its minimum. Hrefs are the modules' own
// routes. They live in this package (not as home_source.go files in each
// module) because those packages belong to their own builders.

const apiBase = platform.PrefixSession

// readable reports whether the viewer may call method path (a full path
// under /api/v1/fos) right now.
func readable(ctx context.Context, d *platform.Deps, method, path string) bool {
	ri, ok := d.Routes.Lookup(method, apiBase+path)
	if !ok {
		return false
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !sc.Role.AtLeast(ri.MinRole) {
		return false
	}
	on, err := d.ModuleEnabled(ctx, ri.Module)
	return err == nil && on
}

// routeRole is a route's minimum role ("" when it isn't registered).
func routeRole(d *platform.Deps, method, path string) string {
	if ri, ok := d.Routes.Lookup(method, apiBase+path); ok {
		return ri.MinRole.String()
	}
	return ""
}

// attachProviders registers Home's providers for every module on d.
func attachProviders(d *platform.Deps) {
	Provide(d, Provider{Module: "", Approvals: approvalsSource{d}, Connections: connSource{d}})
	ag := agentsSource{d}
	Provide(d, Provider{Module: "agents", Tasks: ag, Runs: ag, Deliverables: ag, Team: teamSource{d}, Actions: agentActions{d}})
	cs := computeSource{d}
	Provide(d, Provider{Module: "compute", Compute: cs, Actions: computeActions{d}})
	st := studioSource{d}
	Provide(d, Provider{Module: "studio", Renders: st, Brief: st, Actions: studioActions{d}})
	Provide(d, Provider{Module: "usage", Usage: usageSource{d}})
	Provide(d, Provider{Module: "settings", Setup: setupSource{d}, Profile: profileSource{d}})
	// W04: each module's own home_source_w04.go adapter (W04 §6).
	Provide(d, Provider{Module: "", ConnSummary: connSummary{d}})
	Provide(d, Provider{Module: "funnel", Business: funnel.HomeBusiness(d)})
	Provide(d, Provider{Module: "contentlab", Audience: contentlab.HomeAudience(d)})
	Provide(d, Provider{Module: "brain", Brain: brain.HomeBrain(d)})
	Provide(d, Provider{Module: "agents", AgentsLive: agents.HomeAgents(d)})
	Provide(d, Provider{Module: "usage", Burn: burn.HomeBurn(d), UsageMonth: usage.HomeUsageMonth(d)})
}

func uuidOf(s string) (uuid.UUID, bool) {
	id, err := uuid.Parse(s)
	return id, err == nil
}

// ---- platform approvals (X13) ----

type approvalsSource struct{ d *platform.Deps }

func (a approvalsSource) PendingFor(ctx context.Context, limit int) ([]contract.Approval, int, error) {
	if !readable(ctx, a.d, "GET", "/approvals") {
		return nil, 0, nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	// Direct-thread approvals stay private: PendingFor applies M05's rule.
	items, total, err := a.d.Approvals.PendingFor(ctx, sc.Role, limit)
	if err != nil {
		return nil, 0, err
	}
	names := actorNames{d: a.d}
	out := make([]contract.Approval, 0, len(items))
	for _, ap := range items {
		id := ""
		if ap.RequestedBy.ID != nil {
			id = *ap.RequestedBy.ID
		}
		href := ""
		if ap.Href != nil {
			href = *ap.Href
		}
		out = append(out, contract.Approval{ID: ap.ID.String(), Kind: ap.Kind, ActionClass: string(ap.ActionClass), Summary: ap.Summary,
			EstimateCents: ap.EstimateCents, RequestedBy: names.actor(ctx, string(ap.RequestedBy.Kind), id), CreatedAt: ap.CreatedAt,
			ExpiresAt: ap.ExpiresAt, MinRole: ap.MinRole, CanDecide: ap.CanDecide, Href: href})
	}
	return out, total, nil
}

// actorNames resolves who asked, through M05 (agents) and M12 (members).
type actorNames struct {
	d       *platform.Deps
	members map[string]string
	agents  map[string]string
}

func (n *actorNames) actor(ctx context.Context, kind, id string) contract.Actor {
	a := contract.Actor{Kind: kind, ID: id}
	switch kind {
	case string(platform.ActorAgent):
		if n.agents == nil {
			n.agents = map[string]string{}
		}
		if v, ok := n.agents[id]; ok {
			a.Name = v
		} else if uid, ok := uuidOf(id); ok {
			if ag, err := agents.From(n.d).GetAgent(ctx, uid); err == nil {
				a.Name = ag.Name
			}
			n.agents[id] = a.Name
		}
		if a.Name == "" {
			a.Name = "An agent"
		}
	case string(platform.ActorUser):
		if n.members == nil {
			n.members = map[string]string{}
			if ms, err := settings.From(n.d).ListMembers(ctx); err == nil {
				for _, m := range ms {
					n.members[m.UserID] = m.Name
				}
			}
		}
		a.Name = n.members[id]
		if a.Name == "" {
			a.Name = "A member"
		}
	default:
		a.Name = "FounderOS"
	}
	return a
}

// ---- M10 connections ----

type connSource struct{ d *platform.Deps }

func (c connSource) Status(ctx context.Context, slug string) (contract.ConnState, error) {
	st, err := connections.From(c.d).Status(ctx, slug)
	if err != nil {
		return contract.ConnState{}, err
	}
	return contract.ConnState{State: string(st.State), Usable: st.Usable, Href: st.Href}, nil
}

// connSummary is M10's board summary (GET /connections's summary).
type connSummary struct{ d *platform.Deps }

func (c connSummary) Counts(ctx context.Context) (contract.ConnCounts, error) {
	s, err := connections.From(c.d).SummaryOf(ctx)
	if err != nil {
		return contract.ConnCounts{}, err
	}
	return contract.ConnCounts{Live: s.Live, Total: s.Connectable, Errors: s.Error}, nil
}

// ---- M05 agents ----

type agentsSource struct{ d *platform.Deps }

func agentHref(id uuid.UUID) string { return "/agents?agent=" + id.String() }

func runHref(agent, run uuid.UUID) string {
	return fmt.Sprintf("/agents?agent=%s&sheet_tab=runs&run=%s", agent, run)
}

// pages reads up to max rows of a cursor list.
func pages[T any](max int, fetch func(platform.Page) ([]T, *string, error)) ([]T, bool, error) {
	var out []T
	p := platform.Page{Limit: 200}
	for len(out) < max {
		items, next, err := fetch(p)
		if err != nil {
			return nil, false, err
		}
		out = append(out, items...)
		if next == nil {
			return out, false, nil
		}
		p.Cursor = *next
	}
	return out, true, nil
}

const listCap = 1000

func (a agentsSource) BlockedOnPeople(ctx context.Context, limit int) ([]contract.BlockedTask, int, error) {
	if !readable(ctx, a.d, "GET", "/agents/tasks") {
		return nil, 0, nil
	}
	s := agents.From(a.d)
	tasks, _, err := pages(listCap, func(p platform.Page) ([]agents.Task, *string, error) {
		return s.ListTasks(ctx, agents.TaskFilter{Status: "blocked"}, p)
	})
	if err != nil {
		return nil, 0, err
	}
	names := actorNames{d: a.d}
	sort.SliceStable(tasks, func(i, j int) bool { return tasks[i].StatusAt.Before(tasks[j].StatusAt) })
	out := []contract.BlockedTask{}
	for _, t := range tasks {
		if len(out) == listCap {
			break
		}
		owner := contract.Actor{Kind: "agent", Name: "An agent"}
		if t.Agent != nil {
			owner = contract.Actor{Kind: "agent", ID: t.Agent.ID.String(), Name: t.Agent.Name}
		} else if t.AssigneeUserID != nil {
			owner = names.actor(ctx, "user", *t.AssigneeUserID)
		}
		out = append(out, contract.BlockedTask{ID: t.ID.String(), Title: t.Title, Priority: t.Priority, Owner: owner,
			BlockedSince: t.StatusAt, Href: "/agents?tab=tasks"})
	}
	// Every blocked task is returned: the merge ranks them by priority and
	// wait across sources and cuts to its own limit.
	_ = limit
	return out, len(tasks), nil
}

func (a agentsSource) DoneSince(ctx context.Context, since time.Time, limit int) ([]contract.Finished, int, error) {
	if !readable(ctx, a.d, "GET", "/agents/tasks") {
		return nil, 0, nil
	}
	s := agents.From(a.d)
	tasks, _, err := pages(listCap, func(p platform.Page) ([]agents.Task, *string, error) {
		return s.ListTasks(ctx, agents.TaskFilter{Status: "done"}, p)
	})
	if err != nil {
		return nil, 0, err
	}
	var done []contract.Finished
	for _, t := range tasks {
		if t.StatusAt.Before(since) {
			continue
		}
		done = append(done, contract.Finished{ID: t.ID.String(), Title: t.Title, OK: true, At: t.StatusAt, Href: "/agents?tab=tasks"})
	}
	sort.SliceStable(done, func(i, j int) bool { return done[i].At.After(done[j].At) })
	total := len(done)
	if len(done) > limit {
		done = done[:limit]
	}
	return done, total, nil
}

func (a agentsSource) FinishedSince(ctx context.Context, since time.Time, limit int) ([]contract.Finished, int, int, error) {
	if !readable(ctx, a.d, "GET", "/agents/activity") {
		return nil, 0, 0, nil
	}
	s := agents.From(a.d)
	var rows []contract.Finished
	total, failed := 0, 0
	p := platform.Page{Limit: 200}
	for {
		items, next, err := s.Activity(ctx, nil, p)
		if err != nil {
			return nil, 0, 0, err
		}
		older := false
		for _, it := range items {
			if it.At.Before(since) {
				older = true
				break
			}
			if it.Kind != "run" || it.OK == nil {
				continue // still running, or not a run
			}
			total++
			if !*it.OK {
				failed++
			}
			if len(rows) < limit {
				href := ""
				if it.AgentID != nil && it.RunID != nil {
					href = runHref(*it.AgentID, *it.RunID)
				}
				rows = append(rows, contract.Finished{ID: it.ID, Title: it.Summary, OK: *it.OK, At: it.At, Href: href})
			}
		}
		if older || next == nil || total >= listCap {
			break
		}
		p.Cursor = *next
	}
	return rows, total, failed, nil
}

func (a agentsSource) Latest(ctx context.Context, limit int) ([]contract.Deliverable, error) {
	if !readable(ctx, a.d, "GET", "/agents/deliverables") {
		return nil, nil
	}
	items, err := agents.From(a.d).Deliverables(ctx, "all", limit)
	if err != nil {
		return nil, err
	}
	out := make([]contract.Deliverable, 0, len(items))
	for _, it := range items {
		out = append(out, contract.Deliverable{ID: it.ID.String(), Title: it.Title, AgentName: it.Agent.Name, Status: it.Status,
			At: it.CreatedAt, Href: "/agents?tab=review"})
	}
	return out, nil
}

type agentActions struct{ d *platform.Deps }

func (a agentActions) Quick(ctx context.Context) ([]contract.QuickAction, error) {
	role := routeRole(a.d, "POST", "/agents")
	if role == "" {
		return nil, nil
	}
	q := contract.QuickAction{ID: "add_agent", Label: "Add an agent", Href: "/agents", Enabled: true, MinRole: role}
	if st, err := connections.From(a.d).Status(ctx, "llm"); err != nil || !st.Usable {
		q.Enabled, q.DisabledReason, q.SetupSlug = false, "Agents need a model key to run.", "llm"
	}
	return []contract.QuickAction{q}, nil
}

// ---- M06 compute ----

type computeSource struct{ d *platform.Deps }

func computerHref(id uuid.UUID) string { return "/compute/" + id.String() }

func (c computeSource) all(ctx context.Context, f compute.Filter) ([]compute.Computer, error) {
	s := compute.From(c.d)
	if s == nil {
		return nil, nil
	}
	items, _, err := pages(listCap, func(p platform.Page) ([]compute.Computer, *string, error) {
		f.Limit, f.Cursor = p.Limit, p.Cursor
		res, err := s.List(ctx, f)
		return res.Items, res.NextCursor, err
	})
	return items, err
}

func (c computeSource) Failing(ctx context.Context) ([]contract.FailingMachine, error) {
	if !readable(ctx, c.d, "GET", "/compute/computers") {
		return nil, nil
	}
	items, err := c.all(ctx, compute.Filter{Status: compute.StatusError})
	if err != nil {
		return nil, err
	}
	out := []contract.FailingMachine{}
	for _, m := range items {
		reason := m.StatusText
		if m.StatusReason != nil && *m.StatusReason != "" {
			reason = *m.StatusReason
		}
		out = append(out, contract.FailingMachine{ID: m.ID.String(), Name: m.Name, Kind: string(m.Kind), Reason: reason,
			FailedSince: m.StatusAt, Href: computerHref(m.ID)})
	}
	return out, nil
}

func (c computeSource) Running(ctx context.Context) (contract.Running, error) {
	out := contract.Running{Rows: []contract.Machine{}}
	if !readable(ctx, c.d, "GET", "/compute/computers") || !readable(ctx, c.d, "GET", "/compute/summary") {
		return out, nil
	}
	s := compute.From(c.d)
	if s == nil {
		return out, nil
	}
	var items []compute.Computer
	var sum compute.Summary
	if err := parallel(func() error {
		var err error
		items, err = c.all(ctx, compute.Filter{Status: compute.StatusRunning})
		return err
	}, func() error {
		var err error
		sum, err = s.Summary(ctx)
		return err
	}); err != nil {
		return out, err
	}
	out.OwnMacRegistered = sum.MacsTotal > 0
	for _, m := range items {
		row := contract.Machine{ID: m.ID.String(), Name: m.Name, Kind: string(m.Kind), Size: m.Size, State: string(m.Status),
			CostPerHourCents: m.Rate.CentsPerHour, RunningSince: m.StatusAt, Href: computerHref(m.ID)}
		if m.Assigned != nil && m.Assigned.Kind != compute.AssignNone {
			id := ""
			if m.Assigned.ID != nil {
				id = *m.Assigned.ID
			}
			row.AssignedTo = &contract.Actor{Kind: string(m.Assigned.Kind), ID: id, Name: m.Assigned.Label}
		}
		out.Rows = append(out.Rows, row)
	}
	return out, nil
}

type computeActions struct{ d *platform.Deps }

func (c computeActions) Quick(ctx context.Context) ([]contract.QuickAction, error) {
	role := routeRole(c.d, "POST", "/compute/computers")
	if role == "" {
		return nil, nil
	}
	q := contract.QuickAction{ID: "make_computer", Label: "Make a computer", Href: "/compute?make=1", Enabled: true, MinRole: role}
	if st, err := connections.From(c.d).Status(ctx, "miosa"); err != nil || !st.Usable {
		q.Enabled, q.DisabledReason, q.SetupSlug = false, "Cloud computers need FounderOS Compute.", "miosa"
	}
	return []contract.QuickAction{q}, nil
}

// ---- M02 studio ----

type studioSource struct{ d *platform.Deps }

func editHref(id string) string { return "/studio/videos/" + id }

func aspectOf(format string) string {
	switch format {
	case "long-form", "ad-16x9":
		return "16:9"
	}
	return "9:16"
}

type versionEvent struct {
	EditID  string `json:"edit_id"`
	Version int    `json:"version"`
}

// Latest is Studio's newest renders: the version.created events in the
// activity log (§6.11), one per edit, each read back through Studio's own
// edit detail (GET /studio/edits/:id), which signs the poster and applies
// Studio's visibility rule. An edit the viewer can't open is skipped; a
// storage failure drops the thumbnail, never the row.
func (s studioSource) Latest(ctx context.Context, limit int) ([]contract.Render, error) {
	if !readable(ctx, s.d, "GET", "/studio/edits/:id") {
		return nil, nil
	}
	var acts []activityRow
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		acts, err = studioActivity(ctx, tx, []string{"version.created"}, time.Time{}, 60)
		return err
	}); err != nil {
		return nil, err
	}
	out := []contract.Render{}
	seen := map[string]bool{}
	for _, a := range acts {
		if len(out) == limit {
			break
		}
		var ev versionEvent
		_ = json.Unmarshal(a.Data, &ev)
		if ev.EditID == "" && a.SubjectID != nil {
			ev.EditID = *a.SubjectID
		}
		if seen[ev.EditID] {
			continue
		}
		seen[ev.EditID] = true
		r, ok, err := s.render(ctx, ev, a.At)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, r)
		}
	}
	return out, nil
}

func (s studioSource) render(ctx context.Context, ev versionEvent, at time.Time) (contract.Render, bool, error) {
	id, ok := uuidOf(ev.EditID)
	if !ok {
		return contract.Render{}, false, nil
	}
	det, err := studio.From(s.d).EditDetail(ctx, id)
	if err != nil {
		if pe := platform.AsError(err); pe.Status == 404 || pe.Status == 403 {
			return contract.Render{}, false, nil
		}
		return contract.Render{}, false, err
	}
	r := contract.Render{ID: ev.EditID + ":" + fmt.Sprint(ev.Version), Title: fmt.Sprintf("%s v%d", det.Edit.Name, ev.Version),
		Status: det.Edit.DisplayStage, OK: true, At: at, Aspect: aspectOf(det.Edit.Format), Href: editHref(ev.EditID)}
	if r.Status == "" {
		r.Status = det.Edit.Stage
	}
	for _, v := range det.Versions {
		if v.Number == ev.Version {
			r.ThumbURL = v.PosterURL
		}
	}
	return r, true, nil
}

func (s studioSource) FinishedSince(ctx context.Context, since time.Time, limit int) ([]contract.Render, int, int, error) {
	if !readable(ctx, s.d, "GET", "/studio/edits/:id") {
		return nil, 0, 0, nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	types := []string{"version.created", "job.failed"}
	var acts []activityRow
	var counts map[string]int
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if acts, err = studioActivity(ctx, tx, types, since, 200); err != nil {
			return err
		}
		counts, err = countStudioActivity(ctx, tx, types, since)
		return err
	}); err != nil {
		return nil, 0, 0, err
	}
	manager := sc.Role.AtLeast(platform.RoleManager)
	rows := []contract.Render{}
	total, failed := counts["version.created"]+counts["job.failed"], counts["job.failed"]
	if !manager {
		// Members see only edits Studio lets them open; failed jobs carry no
		// edit to check, so they are left out for members.
		total, failed = 0, 0
	}
	for _, a := range acts {
		switch a.Type {
		case "version.created":
			var ev versionEvent
			_ = json.Unmarshal(a.Data, &ev)
			if ev.EditID == "" && a.SubjectID != nil {
				ev.EditID = *a.SubjectID
			}
			if !manager || len(rows) < limit {
				r, ok, err := s.render(ctx, ev, a.At)
				if err != nil {
					return nil, 0, 0, err
				}
				if !ok {
					continue
				}
				if !manager {
					total++
				}
				if len(rows) < limit {
					rows = append(rows, r)
				}
			}
		case "job.failed":
			if !manager || len(rows) >= limit {
				continue
			}
			title := "A render failed"
			if a.Summary != nil {
				title = *a.Summary
			}
			id := ""
			if a.SubjectID != nil {
				id = *a.SubjectID
			}
			rows = append(rows, contract.Render{ID: id, Title: title, Status: "failed", OK: false, At: a.At, Href: "/studio/queue"})
		}
	}
	return rows, total, failed, nil
}

func (s studioSource) NeedsYou(ctx context.Context) (contract.Brief, error) {
	if !readable(ctx, s.d, "GET", "/studio/brief") {
		return contract.Brief{}, nil
	}
	b, err := studio.From(s.d).Brief(ctx)
	if err != nil {
		return contract.Brief{}, err
	}
	out := contract.Brief{Href: "/studio"}
	for _, l := range b.Lines {
		out.Lines = append(out.Lines, contract.BriefLine{Key: l.Key, Count: l.Count})
	}
	return out, nil
}

type studioActions struct{ d *platform.Deps }

func (s studioActions) Quick(ctx context.Context) ([]contract.QuickAction, error) {
	role := routeRole(s.d, "POST", "/studio/threads")
	if role == "" {
		return nil, nil
	}
	q := contract.QuickAction{ID: "start_edit", Label: "Start an edit", Href: "/studio", Enabled: true, MinRole: role}
	if st, err := connections.From(s.d).Status(ctx, "llm"); err != nil || !st.Usable {
		q.Enabled, q.DisabledReason, q.SetupSlug = false, "The Studio chat needs a model key to run.", "llm"
	}
	return []contract.QuickAction{q}, nil
}

// ---- M11 usage ----

type usageSource struct{ d *platform.Deps }

func (u usageSource) CurrentPeriod(ctx context.Context) (contract.Period, error) {
	if !readable(ctx, u.d, "GET", "/usage/owner") {
		return contract.Period{}, platform.Forbidden("forbidden", "Spend is for managers and up.")
	}
	s := usage.From(u.d)
	sc, _ := platform.ScopeFrom(ctx)
	var owner usage.Owner
	var sum usage.Summary
	var budgets []usage.BudgetStatus
	var bill *usage.BillingView
	p, err := s.ParsePeriod(ctx, "month", "")
	if err != nil {
		return contract.Period{}, err
	}
	fns := []func() error{
		func() error { var err error; owner, err = s.Owner(ctx); return err },
		func() error { var err error; sum, err = s.Summary(ctx, p); return err },
		func() error { var err error; budgets, err = s.ListBudgets(ctx); return err },
	}
	if sc.Role.AtLeast(platform.RoleAdmin) && readable(ctx, u.d, "GET", "/usage/billing") {
		fns = append(fns, func() error {
			b, err := s.Billing(ctx)
			if err == nil {
				bill = &b
			}
			return err
		})
	}
	if err := parallel(fns...); err != nil {
		return contract.Period{}, err
	}
	spent := owner.Month.Spent
	out := contract.Period{Start: owner.Month.Start, End: owner.Month.End, TZ: owner.Month.TZ, KnownCents: spent.KnownCents,
		AllUnpriced: spent.Cents == nil && spent.UnknownCount > 0, UnpricedEvents: spent.UnknownCount}
	for _, k := range sum.ByKind {
		out.ByKind = append(out.ByKind, contract.KindSpend{Kind: k.Kind, Label: k.Label, Cents: k.Cents})
	}
	for _, b := range budgets {
		if b.ScopeKind == "workspace" {
			out.Budget = &contract.Budget{CapCents: b.CapCents, AlertPct: b.AlertPct, HardStop: b.HardStop, UsedPct: b.Pct, Level: string(b.Level)}
			break
		}
	}
	cr := owner.Credits
	out.Credits = contract.Credits{State: cr.State, Balance: cr.BalanceCredits, HoursLeft: cr.HoursLeft}
	if cr.State == "error" {
		out.Credits.Error = "Credits could not be read from FounderOS Compute."
	}
	if owner.Billing != nil {
		b := &contract.Billing{State: owner.Billing.State}
		if b.State == "error" {
			b.Error = "Billing could not be read from Stripe."
		}
		if bill != nil && bill.Price != nil && (bill.Status == "active" || bill.Status == "trialing") {
			b.NextInvoiceCents, b.NextInvoiceAt = bill.Price.Amount, bill.CurrentPeriodEnd
		}
		out.Billing = b
	}
	return out, nil
}

// ---- M12 settings ----

type setupSource struct{ d *platform.Deps }

func (s setupSource) Summary(ctx context.Context) (contract.SetupSummary, error) {
	if !readable(ctx, s.d, "GET", "/settings/setup") {
		return contract.SetupSummary{}, platform.Forbidden("forbidden", "The checklist is for admins and up.")
	}
	st, err := settings.From(s.d).GetSetup(ctx)
	if err != nil {
		return contract.SetupSummary{}, err
	}
	out := contract.SetupSummary{Verified: st.Totals.Verified, Marked: st.Totals.Marked, Open: st.Totals.Open, Total: st.Totals.Total,
		RequiredOpen: st.Totals.RequiredOpen, CompletedAt: st.CompletedAt}
	if st.Regressed {
		out.CompletedAt = nil
	}
	for _, p := range st.Phases {
		for _, v := range p.Steps {
			step := contract.Step{ID: v.ID, Title: v.Title, Detail: v.Detail, Kind: v.Kind, Status: v.Status, Required: v.Required}
			if v.SetupSlug != nil {
				step.SetupSlug = *v.SetupSlug
			}
			if v.Href != nil {
				step.Href = *v.Href
			}
			out.Steps = append(out.Steps, step)
		}
	}
	return out, nil
}

type profileSource struct{ d *platform.Deps }

func (p profileSource) Basics(ctx context.Context) (contract.Basics, error) {
	var out contract.Basics
	sc, _ := platform.ScopeFrom(ctx)
	s := settings.From(p.d)
	err := parallel(func() error {
		prof, err := s.GetProfile(ctx)
		if err != nil {
			return err
		}
		out.WorkspaceName = prof.Name
		if prof.Timezone != nil {
			out.Timezone = strings.TrimSpace(*prof.Timezone)
		}
		return nil
	}, func() error {
		ms, err := s.ListMembers(ctx)
		if err != nil {
			return err
		}
		for _, m := range ms {
			if m.UserID == sc.UserID {
				out.UserName = m.Name
			}
		}
		return nil
	})
	return out, err
}

// ---- the team view (graph view=team) ----

type teamSource struct{ d *platform.Deps }

func (t teamSource) TeamCounts(ctx context.Context) (contract.TeamCounts, error) {
	p, err := graph.From(t.d).Get(ctx, ViewTeam)
	if err != nil {
		if errors.Is(err, platform.ErrNoScope) {
			return contract.TeamCounts{}, err
		}
		return contract.TeamCounts{}, err
	}
	return CountTeam(p), nil
}

// CountTeam counts departments, agents, people (distinct users) and
// running agents in a team payload.
func CountTeam(p graph.Payload) contract.TeamCounts {
	var c contract.TeamCounts
	people := map[string]bool{}
	for _, n := range p.Nodes {
		switch n.Kind {
		case graph.KindDepartment:
			c.Departments++
		case graph.KindAgent:
			c.Agents++
			if n.Status == agents.StatusRunning {
				c.Running++
			}
		case graph.KindPerson:
			if u, ok := n.Data["user_id"].(string); ok {
				people[u] = true
			}
		}
	}
	c.People = len(people)
	return c
}
