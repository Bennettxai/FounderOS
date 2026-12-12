package home

import (
	"fmt"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
)

// SamplePayload is /?sample=1 (§3.5): invented fixtures for every card,
// marked sample, every action disabled. It reads and writes nothing.
func SamplePayload(now time.Time, opts Options) Payload {
	now = now.UTC()
	ago := func(d time.Duration) time.Time { return now.Add(-d) }
	f := func(v float64) *float64 { return &v }
	i := func(v int64) *int64 { return &v }
	s := func(v string) *string { return &v }
	reason := "Sample data"
	since := LocalMidnight(now, time.UTC)

	needs := MergeNeedsYou(NeedsInput{
		Approvals: []contract.Approval{
			{ID: "sample-approval-1", ActionClass: "spend", Summary: "Render v2 of the launch reel", EstimateCents: f(140),
				RequestedBy: contract.Actor{Kind: "agent", ID: "sample-agent-1", Name: "Editor"}, CreatedAt: ago(3 * time.Hour), ExpiresAt: now.Add(48 * time.Hour)},
			{ID: "sample-approval-2", ActionClass: "send", Summary: "Send the weekly update email",
				RequestedBy: contract.Actor{Kind: "agent", ID: "sample-agent-2", Name: "Writer"}, CreatedAt: ago(26 * time.Hour), ExpiresAt: now.Add(40 * time.Hour)},
		},
		ApprovalsTotal: 2,
		Tasks: []contract.BlockedTask{{ID: "sample-task-1", Title: "Pick a thumbnail for the tour video", Priority: "normal",
			Owner: contract.Actor{Kind: "agent", ID: "sample-agent-1", Name: "Editor"}, BlockedSince: ago(5 * time.Hour)}},
		TasksTotal: 1,
		TasksHref:  "/agents?tab=tasks",
	}, now)

	done := MergeDoneToday(DoneInput{
		Tasks:         []contract.Finished{{ID: "sample-done-1", Title: "Draft the FAQ page", OK: true, At: ago(40 * time.Minute)}},
		Runs:          []contract.Finished{{ID: "sample-run-1", Title: "Researcher summarised 12 competitor posts", OK: true, At: ago(2 * time.Hour)}},
		Renders:       []contract.Render{{ID: "sample-render-1", Title: "Launch reel v1", OK: false, Status: "failed", At: ago(90 * time.Minute)}},
		RendersFailed: 1, Since: since,
	}, now)

	spend := SpendFrom(contract.Period{Start: time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC), End: time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC),
		TZ: "UTC", KnownCents: 4120, UnpricedEvents: 3,
		ByKind:  []contract.KindSpend{{Kind: "llm", Label: "Models", Cents: f(2650)}, {Kind: "compute", Label: "Compute", Cents: f(1470)}},
		Budget:  &contract.Budget{CapCents: 20000, AlertPct: 80, UsedPct: f(20.6), Level: "ok"},
		Credits: contract.Credits{State: "live", Balance: f(812), HoursLeft: f(64)},
		Billing: &contract.Billing{State: "live", NextInvoiceCents: i(4900), NextInvoiceAt: func() *time.Time { t := now.AddDate(0, 0, 9); return &t }()},
	}, contract.ConnState{Usable: true}, contract.ConnState{Usable: true}, func(slug string) string { return "/connections#" + slug })

	comps := ComputersFrom(contract.Running{OwnMacRegistered: true, Rows: []contract.Machine{
		{ID: "sample-computer-1", Name: "Render box", Kind: "miosa_computer", Size: s("Large"), State: "running", CostPerHourCents: f(85), RunningSince: ago(2 * time.Hour),
			AssignedTo: &contract.Actor{Kind: "agent", ID: "sample-agent-1", Name: "Editor"}},
		{ID: "sample-computer-2", Name: "Studio Mac", Kind: "own_machine", State: "running", RunningSince: ago(6 * time.Hour)},
	}}, true)

	outputs := Outputs{Rows: MergeOutputs([]contract.Render{
		{ID: "sample-render-2", Title: "Tour video v3", Status: "Review", OK: true, At: ago(25 * time.Minute), Aspect: "16:9"},
		{ID: "sample-render-3", Title: "Launch reel v2", Status: "Review", OK: true, At: ago(3 * time.Hour), Aspect: "9:16"},
	}, []contract.Deliverable{{ID: "sample-deliverable-1", Title: "Competitor teardown", AgentName: "Researcher", Status: "pending", At: ago(4 * time.Hour)}}, now)}

	actions := QuickActions{Actions: []QuickAction{
		{ID: "make_computer", Label: "Make a computer", Href: "/compute?make=1", DisabledReason: &reason},
		{ID: "add_agent", Label: "Add an agent", Href: "/agents", DisabledReason: &reason},
		{ID: "start_edit", Label: "Start an edit", Href: "/studio", DisabledReason: &reason},
	}}

	check := Checklist{Verified: 5, Marked: 1, Open: 5, Total: 11, RequiredOpen: 3, SetupHref: "/settings/setup", Steps: []Step{}}
	for n, st := range []struct {
		title, status, kind string
		required            bool
		slug                string
	}{
		{"Secrets are encrypted", "verified", "auto", true, ""}, {"Storage is writable", "verified", "auto", true, ""},
		{"OptimalEngine is linked", "verified", "auto", true, ""}, {"Your business profile", "verified", "auto", true, ""},
		{"Departments", "verified", "auto", true, ""}, {"Back up your keys", "marked", "manual", false, ""},
		{"Add a model key", "open", "auto", true, "llm"}, {"Invite a teammate", "open", "auto", true, ""},
		{"Read the security notes", "open", "manual", true, ""}, {"Connect Google Drive", "open", "auto", false, ""},
		{"Make a computer", "open", "auto", false, "miosa"},
	} {
		v := Step{ID: fmt.Sprintf("sample-step-%d", n+1), Title: st.title, Kind: st.kind, Status: st.status, Required: st.required}
		if st.slug != "" {
			v.Setup = &Setup{Slug: st.slug, Href: "/connections#" + st.slug}
		}
		check.Steps = append(check.Steps, v)
	}

	all := map[string]Section{
		SecNeedsYou:     {State: StateReady, Data: needs},
		SecDoneToday:    {State: StateReady, Data: done},
		SecSpend:        {State: StateReady, Data: spend},
		SecComputers:    {State: StateReady, Data: comps},
		SecTeam:         {State: StateReady, Data: Team{Departments: 3, Agents: 7, People: 2, Running: 2, GraphHref: "/agents"}},
		SecOutputs:      {State: StateReady, Data: outputs},
		SecQuickActions: {State: StateReady, Data: actions},
		SecChecklist:    {State: StateReady, Data: check},
	}
	for k, v := range sampleW04(now) {
		all[k] = v
	}
	secs := map[string]Section{}
	for name, sec := range all {
		if opts.Sections != nil && !opts.Sections[name] {
			continue
		}
		sec.Source = "sample"
		sec.AsOf = now
		secs[name] = sec
	}
	return Payload{
		AsOf: now, Sample: true,
		Workspace:   WorkspaceInfo{Name: "Sample workspace", Timezone: "UTC", TZSource: "utc", LocalDate: now.Format("2006-01-02")},
		Greeting:    Greeting{Name: "", PartOfDay: PartOfDay(now)},
		StatusLine:  StatusLine(secs),
		StatusPills: []StatusPill{{Kind: "health", Text: "All nominal", Tone: "ok"}, {Kind: "inbound", Text: "22 inbound today", Tone: "ok"}, {Kind: "agents", Text: "5/7 agents live", Tone: "ok"}},
		Sections:    secs,
	}
}
