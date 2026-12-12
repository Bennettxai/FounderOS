package home

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
)

// The merge rules (§4.2), pure functions, ported from the behaviour of
// GladOS lib/home-today.ts: blocked items first by priority then by the
// longest wait, five shown with the real total; done today from local
// midnight, three shown with a caption of what finished.

// Limits.
const (
	NeedsYouLimit  = 5
	DoneTodayLimit = 3
	OutputsLimit   = 6
	// approvalSoon makes an approval high priority when it expires this soon.
	approvalSoon = 12 * time.Hour
)

var priorityRank = map[string]int{"high": 0, "normal": 1, "low": 2}

// kindRank breaks ties: machine, approval, task.
var kindRank = map[string]int{"machine": 0, "approval": 1, "task": 2}

// ApprovalPriority: high when the class is destroy or spend, or the approval
// expires within 12 h; else normal.
func ApprovalPriority(a contract.Approval, now time.Time) string {
	if a.ActionClass == "destroy" || a.ActionClass == "spend" {
		return "high"
	}
	if !a.ExpiresAt.IsZero() && a.ExpiresAt.Sub(now) <= approvalSoon {
		return "high"
	}
	return "normal"
}

func taskPriority(p string) string {
	if _, ok := priorityRank[p]; ok {
		return p
	}
	return "normal"
}

// Age is a short wait or age: "just now", "5 min", "3 h", "2 d".
func Age(now, t time.Time) string {
	d := now.Sub(t)
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d/time.Minute))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h", int(d/time.Hour))
	default:
		return fmt.Sprintf("%d d", int(d/(24*time.Hour)))
	}
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// NeedsInput is what MergeNeedsYou reads.
type NeedsInput struct {
	Approvals      []contract.Approval
	ApprovalsTotal int
	Tasks          []contract.BlockedTask
	TasksTotal     int
	Machines       []contract.FailingMachine
	Brief          *contract.Brief // Studio's brief, managers and up (a View all line, not rows: Q5)
	ApprovalsHref  string
	TasksHref      string
	MachinesHref   string
}

// MergeNeedsYou orders every row by priority rank, then waiting_since (the
// longest wait first), then kind (machine, approval, task), then id, shows
// five and reports the total of every source (not the length of a slice).
func MergeNeedsYou(in NeedsInput, now time.Time) NeedsYou {
	rows := make([]NeedsRow, 0, len(in.Approvals)+len(in.Tasks)+len(in.Machines))
	for _, a := range in.Approvals {
		r := NeedsRow{Kind: "approval", ID: a.ID, Title: a.Summary, Detail: approvalDetail(a), Priority: ApprovalPriority(a, now),
			WaitingSince: a.CreatedAt, Owner: a.RequestedBy, EstimateCents: a.EstimateCents, Actions: []string{}, Href: strPtr(a.Href)}
		if a.CanDecide {
			r.Actions = []string{"approve", "reject"}
		}
		rows = append(rows, r)
	}
	for _, t := range in.Tasks {
		rows = append(rows, NeedsRow{Kind: "task", ID: t.ID, Title: t.Title, Detail: "Blocked", Priority: taskPriority(t.Priority),
			WaitingSince: t.BlockedSince, Owner: t.Owner, Actions: []string{}, Href: strPtr(t.Href)})
	}
	for _, m := range in.Machines {
		rows = append(rows, NeedsRow{Kind: "machine", ID: m.ID, Title: m.Name, Detail: m.Reason, Priority: "high",
			WaitingSince: m.FailedSince, Owner: contract.Actor{Kind: "system", ID: m.Kind, Name: machineKindLabel(m.Kind)},
			Actions: []string{}, Href: strPtr(m.Href)})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if priorityRank[a.Priority] != priorityRank[b.Priority] {
			return priorityRank[a.Priority] < priorityRank[b.Priority]
		}
		if !a.WaitingSince.Equal(b.WaitingSince) {
			return a.WaitingSince.Before(b.WaitingSince)
		}
		if kindRank[a.Kind] != kindRank[b.Kind] {
			return kindRank[a.Kind] < kindRank[b.Kind]
		}
		return a.ID < b.ID
	})
	total := max(in.ApprovalsTotal, len(in.Approvals)) + max(in.TasksTotal, len(in.Tasks)) + len(in.Machines)
	if len(rows) > NeedsYouLimit {
		rows = rows[:NeedsYouLimit]
	}
	for i := range rows {
		rows[i].Age = Age(now, rows[i].WaitingSince)
	}
	out := NeedsYou{Total: total, Rows: rows, ViewAll: []ViewAll{}}
	add := func(kind, href string, n int) {
		if n > 0 && href != "" {
			out.ViewAll = append(out.ViewAll, ViewAll{Kind: kind, Href: href, Total: n})
		}
	}
	add("approval", in.ApprovalsHref, max(in.ApprovalsTotal, len(in.Approvals)))
	add("task", in.TasksHref, max(in.TasksTotal, len(in.Tasks)))
	add("machine", in.MachinesHref, len(in.Machines))
	if in.Brief != nil {
		n := 0
		for _, l := range in.Brief.Lines {
			n += l.Count
		}
		add("studio", in.Brief.Href, n)
	}
	return out
}

func approvalDetail(a contract.Approval) string {
	switch a.ActionClass {
	case "spend":
		return "Costs money"
	case "destroy":
		return "Deletes something"
	case "send":
		return "Sends on your behalf"
	}
	return "Waiting for a decision"
}

func machineKindLabel(k string) string {
	switch k {
	case "miosa_computer":
		return "Cloud computer"
	case "miosa_sandbox":
		return "Sandbox"
	case "own_machine":
		return "Your Mac"
	}
	return "Computer"
}

// LocalMidnight is the start of now's day in loc (DST-safe: it is built
// from the local date, not by subtracting hours).
func LocalMidnight(now time.Time, loc *time.Location) time.Time {
	l := now.In(loc)
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, loc)
}

func plural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

// Caption is "2 tasks · 1 run · 1 render since midnight", leaving out the
// parts that are zero. zone is named when the workspace has no timezone of
// its own (Q7).
func Caption(tasks, runs, renders int, zone string) string {
	var parts []string
	if tasks > 0 {
		parts = append(parts, plural(tasks, "task", "tasks"))
	}
	if runs > 0 {
		parts = append(parts, plural(runs, "run", "runs"))
	}
	if renders > 0 {
		parts = append(parts, plural(renders, "render", "renders"))
	}
	if len(parts) == 0 {
		return ""
	}
	c := strings.Join(parts, " · ") + " since midnight"
	if zone != "" {
		c += " (" + zone + ")"
	}
	return c
}

// DoneInput is what MergeDoneToday reads (each part already since midnight).
type DoneInput struct {
	Tasks         []contract.Finished
	TasksTotal    int
	Runs          []contract.Finished
	RunsTotal     int
	RunsFailed    int
	Renders       []contract.Render
	RendersTotal  int
	RendersFailed int
	Since         time.Time
	Zone          string // named in the caption when it isn't the workspace's own
}

// MergeDoneToday: rows newest first, three shown. Failed counts runs not ok
// plus renders that failed.
func MergeDoneToday(in DoneInput, now time.Time) DoneToday {
	var rows []DoneRow
	for _, t := range in.Tasks {
		rows = append(rows, DoneRow{Kind: "task", ID: t.ID, Title: t.Title, OK: t.OK, At: t.At, Href: strPtr(t.Href)})
	}
	for _, r := range in.Runs {
		rows = append(rows, DoneRow{Kind: "run", ID: r.ID, Title: r.Title, OK: r.OK, At: r.At, Href: strPtr(r.Href)})
	}
	for _, r := range in.Renders {
		rows = append(rows, DoneRow{Kind: "render", ID: r.ID, Title: r.Title, OK: r.OK, At: r.At, Href: strPtr(r.Href)})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if !rows[i].At.Equal(rows[j].At) {
			return rows[i].At.After(rows[j].At)
		}
		return rows[i].ID < rows[j].ID
	})
	if len(rows) > DoneTodayLimit {
		rows = rows[:DoneTodayLimit]
	}
	for i := range rows {
		rows[i].Age = Age(now, rows[i].At)
	}
	if rows == nil {
		rows = []DoneRow{}
	}
	tasks := max(in.TasksTotal, len(in.Tasks))
	runs := max(in.RunsTotal, len(in.Runs))
	renders := max(in.RendersTotal, len(in.Renders))
	return DoneToday{Count: tasks + runs + renders, Tasks: tasks, Runs: runs, Renders: renders, Failed: in.RunsFailed + in.RendersFailed,
		Since: in.Since, Caption: Caption(tasks, runs, renders, in.Zone), Rows: rows}
}

// BudgetState is Under, Alert, Over or Hard stop.
func BudgetState(b contract.Budget) string {
	switch b.Level {
	case "over":
		if b.HardStop {
			return "hard_stop"
		}
		return "over"
	case "alert":
		return "alert"
	}
	return "under"
}

// SpendFrom builds the spend card. known_cents excludes unpriced events;
// when every event is unpriced it is null ("Not reported"), never 0. The
// credits and billing states come from M10 alone: not usable is Not
// configured with its Set up link.
func SpendFrom(p contract.Period, miosa, stripe contract.ConnState, setup func(string) string) SpendPeriod {
	out := SpendPeriod{PeriodStart: p.Start, PeriodEnd: p.End, TZ: p.TZ, UnpricedEvents: p.UnpricedEvents, ByKind: []KindCents{}}
	if !p.AllUnpriced {
		v := p.KnownCents
		out.KnownCents = &v
	}
	for _, k := range p.ByKind {
		out.ByKind = append(out.ByKind, KindCents(k))
	}
	if p.Budget != nil {
		b := *p.Budget
		out.Budget = &BudgetView{CapCents: b.CapCents, AlertPct: b.AlertPct, HardStop: b.HardStop, UsedPct: b.UsedPct, State: BudgetState(b)}
	}
	switch {
	case !miosa.Usable:
		out.CreditsState = StateNotConfigured
		out.CreditsSetup = &Setup{Slug: "miosa", Href: setup("miosa")}
	case p.Credits.State == "error":
		out.CreditsState = StateError
		out.CreditsError = strPtr(p.Credits.Error)
	case p.Credits.State == "not_set_up":
		out.CreditsState = StateNotConfigured
		out.CreditsSetup = &Setup{Slug: "miosa", Href: setup("miosa")}
	default:
		out.CreditsState = StateReady
		out.Credits = &CreditsView{Balance: p.Credits.Balance, Unit: "credits", HoursLeft: p.Credits.HoursLeft}
	}
	if p.Billing != nil {
		st := StateReady
		switch {
		case !stripe.Usable || p.Billing.State == "not_set_up":
			st = StateNotConfigured
			out.BillingSetup = &Setup{Slug: "stripe", Href: setup("stripe")}
		case p.Billing.State == "error":
			st = StateError
			out.BillingError = strPtr(p.Billing.Error)
		default:
			out.Billing = &BillingView{NextInvoiceCents: p.Billing.NextInvoiceCents, NextInvoiceAt: p.Billing.NextInvoiceAt}
		}
		out.BillingState = &st
	}
	return out
}

// SpendEmpty: no event this period, priced or not.
func SpendEmpty(p contract.Period) bool {
	return !p.AllUnpriced && p.UnpricedEvents == 0 && p.KnownCents == 0 && len(p.ByKind) == 0
}

// ComputersFrom: the per-hour total sums known rates only and reports how
// many machines have none.
func ComputersFrom(r contract.Running, cloudUsable bool) Computers {
	out := Computers{Rows: []ComputerRow{}, CloudUsable: cloudUsable, OwnMacRegistered: r.OwnMacRegistered}
	var sum float64
	known := false
	for _, m := range r.Rows {
		out.Rows = append(out.Rows, ComputerRow{ID: m.ID, Name: m.Name, Kind: m.Kind, Size: m.Size, State: m.State,
			CostPerHourCents: m.CostPerHourCents, RunningSince: m.RunningSince, AssignedTo: m.AssignedTo, Href: strPtr(m.Href)})
		if m.CostPerHourCents != nil {
			sum += *m.CostPerHourCents
			known = true
		} else {
			out.WithoutRate++
		}
	}
	if known {
		out.PerHourCents = &sum
	}
	return out
}

// MergeOutputs: renders and deliverables newest first, six shown.
func MergeOutputs(renders []contract.Render, delivs []contract.Deliverable, now time.Time) []OutputRow {
	rows := []OutputRow{}
	for _, r := range renders {
		aspect := r.Aspect
		if aspect == "" {
			aspect = "9:16"
		}
		rows = append(rows, OutputRow{Kind: "render", ID: r.ID, Title: r.Title, Module: "studio", Status: r.Status, At: r.At,
			ThumbURL: r.ThumbURL, Aspect: aspect, Href: strPtr(r.Href)})
	}
	for _, d := range delivs {
		rows = append(rows, OutputRow{Kind: "deliverable", ID: d.ID, Title: d.Title, Module: "agents", Status: d.Status, At: d.At,
			ThumbURL: d.ThumbURL, Aspect: "16:9", Href: strPtr(d.Href)})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if !rows[i].At.Equal(rows[j].At) {
			return rows[i].At.After(rows[j].At)
		}
		return rows[i].ID < rows[j].ID
	})
	if len(rows) > OutputsLimit {
		rows = rows[:OutputsLimit]
	}
	for i := range rows {
		rows[i].Age = Age(now, rows[i].At)
	}
	return rows
}

// Dollars formats cents as "$41.20".
func Dollars(cents float64) string {
	neg := cents < 0
	if neg {
		cents = -cents
	}
	c := int64(cents + 0.5)
	s := fmt.Sprintf("$%s.%02d", groupThousands(c/100), c%100)
	if neg {
		s = "-" + s
	}
	return s
}

func groupThousands(n int64) string {
	s := fmt.Sprintf("%d", n)
	if len(s) <= 3 {
		return s
	}
	var b strings.Builder
	pre := len(s) % 3
	if pre > 0 {
		b.WriteString(s[:pre])
	}
	for i := pre; i < len(s); i += 3 {
		if b.Len() > 0 {
			b.WriteByte(',')
		}
		b.WriteString(s[i : i+3])
	}
	return b.String()
}

// StatusLine builds the header's clauses from ready sections only: "3 need
// you · 2 computers running · $41.20 this month". A clause is dropped when
// its section isn't ready.
func StatusLine(secs map[string]Section) []string {
	out := []string{}
	if s, ok := secs[SecNeedsYou]; ok && s.State == StateReady {
		if d, ok := s.Data.(NeedsYou); ok && d.Total > 0 {
			if d.Total == 1 {
				out = append(out, "1 needs you")
			} else {
				out = append(out, fmt.Sprintf("%d need you", d.Total))
			}
		}
	}
	if s, ok := secs[SecComputers]; ok && s.State == StateReady {
		if d, ok := s.Data.(Computers); ok && len(d.Rows) > 0 {
			out = append(out, plural(len(d.Rows), "computer", "computers")+" running")
		}
	}
	if s, ok := secs[SecSpend]; ok && s.State == StateReady {
		if d, ok := s.Data.(SpendPeriod); ok && d.KnownCents != nil {
			out = append(out, Dollars(*d.KnownCents)+" this month")
		}
	}
	return out
}

// PartOfDay is morning (5 to 12), afternoon (12 to 18) or evening.
func PartOfDay(local time.Time) string {
	h := local.Hour()
	switch {
	case h >= 5 && h < 12:
		return "morning"
	case h >= 12 && h < 18:
		return "afternoon"
	}
	return "evening"
}
