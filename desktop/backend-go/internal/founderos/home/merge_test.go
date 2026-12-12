package home

import (
	"fmt"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/home/contract"
)

// Table tests for the pure merge rules (§4.2), ported from the behaviour of
// GladOS lib/home-today.ts: priority rank, longest wait, limits, the
// midnight boundary and the caption wording.

var t0 = time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)

func fp(v float64) *float64 { return &v }

func TestNeedsYouOrder(t *testing.T) {
	in := NeedsInput{
		Approvals: []contract.Approval{
			{ID: "a-normal-old", ActionClass: "write", Summary: "write old", CreatedAt: t0.Add(-30 * time.Hour), ExpiresAt: t0.Add(40 * time.Hour)},
			{ID: "a-spend-new", ActionClass: "spend", Summary: "spend new", CreatedAt: t0.Add(-1 * time.Hour), ExpiresAt: t0.Add(70 * time.Hour)},
		},
		Tasks: []contract.BlockedTask{
			{ID: "t-high", Title: "high task", Priority: "high", BlockedSince: t0.Add(-2 * time.Hour)},
			{ID: "t-low", Title: "low task", Priority: "low", BlockedSince: t0.Add(-90 * time.Hour)},
			{ID: "t-normal-same", Title: "normal same wait", Priority: "normal", BlockedSince: t0.Add(-30 * time.Hour)},
		},
		Machines: []contract.FailingMachine{{ID: "m-1", Name: "Render box", Kind: "miosa_computer", Reason: "Crashed", FailedSince: t0.Add(-2 * time.Hour)}},
	}
	got := MergeNeedsYou(in, t0)
	var ids []string
	for _, r := range got.Rows {
		ids = append(ids, r.ID)
	}
	// high first by longest wait (machine and task tie on wait: machine wins
	// the kind tie-break), then the spend approval; then normal by wait
	// (approval before task on a tie); low is the sixth and is cut.
	want := []string{"m-1", "t-high", "a-spend-new", "a-normal-old", "t-normal-same"}
	if fmt.Sprint(ids) != fmt.Sprint(want) {
		t.Fatalf("order %v, want %v", ids, want)
	}
	if got.Total != 6 {
		t.Fatalf("total %d, want 6", got.Total)
	}
	if got.Rows[0].Age != "2 h" || got.Rows[3].Age != "30 h" {
		t.Fatalf("ages %q %q", got.Rows[0].Age, got.Rows[3].Age)
	}
}

func TestNeedsYouApprovalPriority(t *testing.T) {
	cases := []struct {
		class  string
		expiry time.Duration
		want   string
	}{
		{"destroy", 70 * time.Hour, "high"},
		{"spend", 70 * time.Hour, "high"},
		{"write", 11 * time.Hour, "high"},
		{"write", 12 * time.Hour, "high"},
		{"write", 13 * time.Hour, "normal"},
		{"send", 50 * time.Hour, "normal"},
	}
	for _, c := range cases {
		a := contract.Approval{ActionClass: c.class, ExpiresAt: t0.Add(c.expiry)}
		if got := ApprovalPriority(a, t0); got != c.want {
			t.Errorf("%s expiring in %s: %s, want %s", c.class, c.expiry, got, c.want)
		}
	}
	// Only a decidable approval offers Approve and Reject.
	got := MergeNeedsYou(NeedsInput{Approvals: []contract.Approval{
		{ID: "mine", ActionClass: "write", CreatedAt: t0.Add(-time.Hour), ExpiresAt: t0.Add(48 * time.Hour)},
		{ID: "decide", ActionClass: "write", CanDecide: true, CreatedAt: t0.Add(-2 * time.Hour), ExpiresAt: t0.Add(48 * time.Hour)},
	}}, t0)
	if len(got.Rows[0].Actions) != 2 || len(got.Rows[1].Actions) != 0 {
		t.Fatalf("actions %v / %v", got.Rows[0].Actions, got.Rows[1].Actions)
	}
}

func TestNeedsYouTotalNotSlice(t *testing.T) {
	var aps []contract.Approval
	for i := 0; i < 5; i++ {
		aps = append(aps, contract.Approval{ID: fmt.Sprintf("a%d", i), ActionClass: "write", CreatedAt: t0.Add(-time.Duration(i) * time.Hour), ExpiresAt: t0.Add(48 * time.Hour)})
	}
	got := MergeNeedsYou(NeedsInput{Approvals: aps, ApprovalsTotal: 23, ApprovalsHref: "/x", TasksTotal: 4, Tasks: []contract.BlockedTask{{ID: "t", Priority: "normal", BlockedSince: t0}}, TasksHref: "/agents?tab=tasks"}, t0)
	if len(got.Rows) != NeedsYouLimit {
		t.Fatalf("rows %d", len(got.Rows))
	}
	if got.Total != 27 {
		t.Fatalf("total %d, want 27 (23 approvals + 4 tasks), not the 5 shown", got.Total)
	}
	if len(got.ViewAll) != 2 || got.ViewAll[0].Total != 23 || got.ViewAll[1].Total != 4 {
		t.Fatalf("view all %+v", got.ViewAll)
	}
}

func TestDoneTodayWorkspaceMidnight(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	now := time.Date(2026, 11, 23, 3, 30, 0, 0, time.UTC) // 22:30 on the 22nd in New York
	since := LocalMidnight(now, ny)
	if want := time.Date(2026, 11, 22, 5, 0, 0, 0, time.UTC); !since.Equal(want) {
		t.Fatalf("midnight %s, want %s", since.UTC(), want)
	}
	tokyo, _ := time.LoadLocation("Asia/Tokyo")
	if want := time.Date(2026, 11, 22, 15, 0, 0, 0, time.UTC); !LocalMidnight(now, tokyo).Equal(want) {
		t.Fatalf("tokyo midnight %s", LocalMidnight(now, tokyo).UTC())
	}
	d := MergeDoneToday(DoneInput{
		Tasks:   []contract.Finished{{ID: "t1", Title: "t1", OK: true, At: now.Add(-time.Hour)}, {ID: "t2", Title: "t2", OK: true, At: now.Add(-3 * time.Hour)}},
		Runs:    []contract.Finished{{ID: "r1", Title: "r1", OK: false, At: now.Add(-2 * time.Hour)}, {ID: "r2", Title: "r2", OK: true, At: now.Add(-10 * time.Minute)}},
		Renders: []contract.Render{{ID: "v1", Title: "v1", OK: false, At: now.Add(-4 * time.Hour)}}, RunsFailed: 1, RendersFailed: 1, Since: since,
	}, now)
	if d.Count != 5 || d.Failed != 2 || len(d.Rows) != 3 {
		t.Fatalf("count %d failed %d rows %d", d.Count, d.Failed, len(d.Rows))
	}
	if d.Rows[0].ID != "r2" || d.Rows[1].ID != "t1" || d.Rows[2].ID != "r1" {
		t.Fatalf("not newest first: %+v", d.Rows)
	}
}

func TestDoneTodayDST(t *testing.T) {
	lon, _ := time.LoadLocation("Europe/London")
	// 2026-03-29: clocks go forward at 01:00 GMT. At 12:00 BST (11:00 UTC)
	// local midnight is 00:00 GMT, the same instant as 00:00 UTC, and the
	// day is 23 hours long.
	now := time.Date(2026, 3, 29, 11, 0, 0, 0, time.UTC)
	since := LocalMidnight(now, lon)
	if want := time.Date(2026, 3, 29, 0, 0, 0, 0, time.UTC); !since.Equal(want) {
		t.Fatalf("midnight %s, want %s", since.UTC(), want)
	}
	// The next day starts at 23:00 UTC on the 29th (00:00 BST).
	next := LocalMidnight(time.Date(2026, 3, 29, 23, 30, 0, 0, time.UTC), lon)
	if want := time.Date(2026, 3, 29, 23, 0, 0, 0, time.UTC); !next.Equal(want) {
		t.Fatalf("next midnight %s, want %s", next.UTC(), want)
	}
	// In autumn (2026-10-25) the day is 25 hours: midnight is 23:00 UTC the day before.
	autumn := LocalMidnight(time.Date(2026, 10, 25, 20, 0, 0, 0, time.UTC), lon)
	if want := time.Date(2026, 10, 24, 23, 0, 0, 0, time.UTC); !autumn.Equal(want) {
		t.Fatalf("autumn midnight %s, want %s", autumn.UTC(), want)
	}
}

func TestDoneTodayCaption(t *testing.T) {
	cases := []struct {
		t, r, v int
		zone    string
		want    string
	}{
		{2, 1, 1, "", "2 tasks · 1 run · 1 render since midnight"},
		{2, 1, 0, "", "2 tasks · 1 run since midnight"},
		{1, 0, 0, "", "1 task since midnight"},
		{0, 3, 2, "", "3 runs · 2 renders since midnight"},
		{0, 0, 0, "", ""},
		{1, 1, 0, "Europe/London", "1 task · 1 run since midnight (Europe/London)"},
	}
	for _, c := range cases {
		if got := Caption(c.t, c.r, c.v, c.zone); got != c.want {
			t.Errorf("Caption(%d,%d,%d,%q) = %q, want %q", c.t, c.r, c.v, c.zone, got, c.want)
		}
	}
}

var live = contract.ConnState{State: "live", Usable: true}
var notSet = contract.ConnState{State: "not_set_up"}

func href(slug string) string { return "/connections#" + slug }

func TestSpendUnpricedNeverZero(t *testing.T) {
	p := contract.Period{KnownCents: 4120, UnpricedEvents: 14, ByKind: []contract.KindSpend{{Kind: "llm", Cents: fp(4120)}, {Kind: "apify", Cents: nil}}}
	s := SpendFrom(p, live, live, href)
	if s.KnownCents == nil || *s.KnownCents != 4120 {
		t.Fatalf("known %v", s.KnownCents)
	}
	if s.UnpricedEvents != 14 {
		t.Fatalf("unpriced %d", s.UnpricedEvents)
	}
	if s.ByKind[1].Cents != nil {
		t.Fatal("an unpriced kind became a number")
	}
	// No events at all is a real $0.00 (and the card's empty state).
	empty := contract.Period{}
	if e := SpendFrom(empty, live, live, href); e.KnownCents == nil || *e.KnownCents != 0 || !SpendEmpty(empty) {
		t.Fatalf("no events: %v", e.KnownCents)
	}
	if SpendEmpty(p) {
		t.Fatal("a period with spend is empty")
	}
}

func TestSpendAllUnpricedIsNull(t *testing.T) {
	p := contract.Period{AllUnpriced: true, UnpricedEvents: 3}
	s := SpendFrom(p, live, live, href)
	if s.KnownCents != nil {
		t.Fatalf("every event unpriced gave %v, want null", *s.KnownCents)
	}
	secs := map[string]Section{SecSpend: {State: StateReady, Data: s}}
	if line := StatusLine(secs); len(line) != 0 {
		t.Fatalf("status line %v from an unknown spend", line)
	}
}

func TestCreditsNotConfigured(t *testing.T) {
	s := SpendFrom(contract.Period{Credits: contract.Credits{State: "live", Balance: fp(12)}}, notSet, live, href)
	if s.CreditsState != StateNotConfigured || s.CreditsSetup == nil || s.CreditsSetup.Href != "/connections#miosa" || s.Credits != nil {
		t.Fatalf("credits %+v setup %+v", s.CreditsState, s.CreditsSetup)
	}
	ok := SpendFrom(contract.Period{Credits: contract.Credits{State: "fake", Balance: fp(12)}}, live, live, href)
	if ok.CreditsState != StateReady || ok.Credits == nil || *ok.Credits.Balance != 12 {
		t.Fatalf("credits ready: %+v", ok)
	}
	bad := SpendFrom(contract.Period{Credits: contract.Credits{State: "error", Error: "boom"}}, live, live, href)
	if bad.CreditsState != StateError || bad.CreditsError == nil || bad.Credits != nil {
		t.Fatalf("credits error: %+v", bad)
	}
}

func TestBillingNotConfigured(t *testing.T) {
	amt := int64(4900)
	p := contract.Period{Billing: &contract.Billing{State: "live", NextInvoiceCents: &amt}}
	s := SpendFrom(p, live, notSet, href)
	if s.BillingState == nil || *s.BillingState != StateNotConfigured || s.BillingSetup == nil || s.BillingSetup.Href != "/connections#stripe" || s.Billing != nil {
		t.Fatalf("billing %+v", s)
	}
	ready := SpendFrom(p, live, live, href)
	if ready.BillingState == nil || *ready.BillingState != StateReady || ready.Billing == nil || *ready.Billing.NextInvoiceCents != 4900 {
		t.Fatalf("billing ready %+v", ready)
	}
	// Below admin there is no billing at all: no state, no stat.
	none := SpendFrom(contract.Period{}, live, live, href)
	if none.BillingState != nil || none.Billing != nil {
		t.Fatalf("billing for a manager: %+v", none)
	}
}

func TestBudgetStates(t *testing.T) {
	for _, c := range []struct {
		level string
		hard  bool
		want  string
	}{{"ok", true, "under"}, {"alert", true, "alert"}, {"over", false, "over"}, {"over", true, "hard_stop"}} {
		if got := BudgetState(contract.Budget{Level: c.level, HardStop: c.hard}); got != c.want {
			t.Errorf("%s/%v: %s, want %s", c.level, c.hard, got, c.want)
		}
	}
}

func TestRateNullIsAbsent(t *testing.T) {
	c := ComputersFrom(contract.Running{Rows: []contract.Machine{{ID: "m", Name: "Mac", Kind: "own_machine", State: "running"}}}, true)
	if c.PerHourCents != nil {
		t.Fatalf("per hour %v from no known rate, want null", *c.PerHourCents)
	}
	if c.Rows[0].CostPerHourCents != nil || c.WithoutRate != 1 {
		t.Fatalf("row rate %v without %d", c.Rows[0].CostPerHourCents, c.WithoutRate)
	}
}

func TestPerHourKnownOnly(t *testing.T) {
	c := ComputersFrom(contract.Running{Rows: []contract.Machine{
		{ID: "a", CostPerHourCents: fp(85)}, {ID: "b", CostPerHourCents: fp(25)}, {ID: "c"},
	}}, true)
	if c.PerHourCents == nil || *c.PerHourCents != 110 || c.WithoutRate != 1 {
		t.Fatalf("per hour %v without %d", c.PerHourCents, c.WithoutRate)
	}
}

func TestOutputsMergedNewestFirst(t *testing.T) {
	var rs []contract.Render
	for i := 0; i < 4; i++ {
		rs = append(rs, contract.Render{ID: fmt.Sprintf("r%d", i), At: t0.Add(-time.Duration(2*i) * time.Hour)})
	}
	ds := []contract.Deliverable{{ID: "d0", At: t0.Add(-1 * time.Hour)}, {ID: "d1", At: t0.Add(-3 * time.Hour)}, {ID: "d2", At: t0.Add(-30 * time.Hour)}}
	got := MergeOutputs(rs, ds, t0)
	var ids []string
	for _, o := range got {
		ids = append(ids, o.ID)
	}
	if want := []string{"r0", "d0", "r1", "d1", "r2", "r3"}; fmt.Sprint(ids) != fmt.Sprint(want) {
		t.Fatalf("outputs %v, want %v", ids, want)
	}
	if got[0].Module != "studio" || got[1].Module != "agents" || got[0].Aspect != "9:16" {
		t.Fatalf("module/aspect %+v", got[:2])
	}
}

func TestStatusLineReadyClausesOnly(t *testing.T) {
	needs := NeedsYou{Total: 3}
	comps := Computers{Rows: []ComputerRow{{ID: "a"}, {ID: "b"}}}
	spend := SpendPeriod{KnownCents: fp(4120)}
	all := map[string]Section{
		SecNeedsYou:  {State: StateReady, Data: needs},
		SecComputers: {State: StateReady, Data: comps},
		SecSpend:     {State: StateReady, Data: spend},
	}
	if got := fmt.Sprint(StatusLine(all)); got != "[3 need you 2 computers running $41.20 this month]" {
		t.Fatalf("status line %s", got)
	}
	all[SecComputers] = Section{State: StateError}
	all[SecSpend] = Section{State: StateTimeout}
	if got := fmt.Sprint(StatusLine(all)); got != "[3 need you]" {
		t.Fatalf("with errors: %s", got)
	}
	delete(all, SecNeedsYou)
	if got := StatusLine(all); len(got) != 0 {
		t.Fatalf("nothing ready: %v", got)
	}
	one := map[string]Section{SecNeedsYou: {State: StateReady, Data: NeedsYou{Total: 1}}, SecComputers: {State: StateReady, Data: Computers{Rows: []ComputerRow{{}}}}}
	if got := fmt.Sprint(StatusLine(one)); got != "[1 needs you 1 computer running]" {
		t.Fatalf("singular: %s", got)
	}
}

func TestDollars(t *testing.T) {
	for c, want := range map[float64]string{0: "$0.00", 4120: "$41.20", 123456789: "$1,234,567.89", 99.5: "$1.00"} {
		if got := Dollars(c); got != want {
			t.Errorf("Dollars(%v) = %s, want %s", c, got, want)
		}
	}
}
