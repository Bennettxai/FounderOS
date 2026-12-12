package funnel

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fakes"
)

var testNow = time.Date(2026, 11, 23, 15, 0, 0, 0, time.UTC)

func TestDecayFactor(t *testing.T) {
	for _, c := range []struct {
		days  float64
		stage Stage
		want  float64
	}{
		{0, StageEngaged, 0}, {21, StageEngaged, 0}, {55.5, StageEngaged, 0.5}, {90, StageEngaged, 1}, {200, StageOptedIn, 1},
		{90, StageConverted, 0}, {55.5, StageConverted, 0}, {55.5, StageFirstTouch, 0.5},
	} {
		if got := DecayFactor(c.days, c.stage); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("DecayFactor(%v, %s) = %v, want %v", c.days, c.stage, got, c.want)
		}
	}
}

func TestJourneyMeta(t *testing.T) {
	for _, c := range []struct {
		stage Stage
		days  int
		want  State
	}{
		{StageFirstTouch, 30, StateActive},  // first touch never stalls
		{StageFirstTouch, 91, StateDecayed}, // but it still decays
		{StageEngaged, 7, StateActive},
		{StageEngaged, 8, StateStalled},
		{StageOptedIn, 90, StateStalled},
		{StageOptedIn, 91, StateDecayed},
		{StageConverted, 400, StateConverted},
	} {
		if got := JourneyMeta(c.stage, c.days); got != c.want {
			t.Errorf("JourneyMeta(%s, %d) = %s, want %s", c.stage, c.days, got, c.want)
		}
	}
	if d := DaysQuiet("2026-11-21", "2026-11-01", testNow); d != 2 {
		t.Errorf("DaysQuiet = %d, want 2", d)
	}
	if d := DaysQuiet("", "2026-11-01T22:00:00Z", testNow); d != 22 {
		t.Errorf("DaysQuiet from created = %d, want 22", d)
	}
}

func jr(id string, stage Stage, days int, likelihood *int) Journey {
	j := Journey{ID: id, Stage: stage, DaysQuiet: days, Likelihood: likelihood}
	j.State = JourneyMeta(stage, days)
	j.Decay = DecayFactor(float64(days), stage)
	return j
}

func ids(js []Journey) []string {
	out := []string{}
	for _, j := range js {
		out = append(out, j.ID)
	}
	return out
}

func TestAttentionQueue(t *testing.T) {
	js := []Journey{
		jr("p1", StageOptedIn, 3, ip(80)),
		jr("p2", StageEngaged, 1, ip(70)),
		jr("p3", StageOptedIn, 1, ip(95)),
		jr("p4", StageFirstTouch, 20, ip(90)), // first touch, quiet 20: active, decay 0
		jr("p5", StageNurtured, 5, ip(75)),    // fifth push: capped
		jr("cold", StageOptedIn, 2, ip(69)),   // under 70
		jr("unscored", StageOptedIn, 1, nil),  // Not scored never pushes
		jr("stall", StageOptedIn, 9, ip(99)),  // stalled is not active
		jr("fade", StageFirstTouch, 30, ip(100)),
		jr("s1", StageEngaged, 40, ip(60)),
		jr("s2", StageEngaged, 60, ip(60)),
		jr("s3", StageOptedIn, 25, ip(90)),
		jr("s4", StageNurtured, 22, nil),
		jr("won", StageConverted, 50, ip(100)),
		jr("gone", StageEngaged, 120, ip(100)),
	}
	push, save := AttentionQueue(js)
	if got, want := ids(push), []string{"p3", "p2", "p1", "p5"}; !equal(got, want) {
		t.Errorf("push = %v, want %v (days quiet ascending, then likelihood descending, cap 4)", got, want)
	}
	// A fading hot lead (first touch, 30 days, likelihood 100) is a save, not a push.
	if got, want := ids(save), []string{"fade", "s3", "s2", "s1"}; !equal(got, want) {
		t.Errorf("save = %v, want %v (likelihood descending, then days quiet descending, cap 4)", got, want)
	}
	for _, j := range append(push, save...) {
		if j.ID == "won" || j.ID == "gone" || j.ID == "unscored" {
			t.Errorf("%s must not be in a queue", j.ID)
		}
	}
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestPositionRule(t *testing.T) {
	want := []Stage{StageFirstTouch, StageEngaged, StageNurtured, StageOptedIn, StageOptedIn}
	for i, w := range want {
		if got := PositionStage(i, 5, "Stage"); got != w {
			t.Errorf("PositionStage(%d, 5) = %s, want %s", i, got, w)
		}
	}
	if got := PositionStage(4, 5, "Nurture 2 Weeks"); got != StageNurtured {
		t.Errorf("a nurture stage last = %s, want nurtured", got)
	}
	if got := PositionStage(0, 1, "Inbox"); got != StageFirstTouch {
		t.Errorf("a one-stage pipeline = %s, want first_touch", got)
	}
	raw := loadGHL(t)
	res := MapGHL(raw, mapConfig{}, testNow)
	byID := map[string]Journey{}
	for _, j := range res.Journeys {
		byID[j.ID] = j
	}
	if j := byID["gohighlevel:op6"]; j.Stage != StageConverted {
		t.Errorf("won at stage 2 = %s, want converted regardless of stage", j.Stage)
	}
}

func TestLikelihood(t *testing.T) {
	all := func(string) bool { return true }
	none := func(string) bool { return false }
	if l, _ := Likelihood(AttioDefaultFields, all); l == nil || *l != 100 {
		t.Errorf("all Attio fields = %v, want 100", l)
	}
	if l, _ := Likelihood(AttioDefaultFields, none); l == nil || *l != 20 {
		t.Errorf("no fields filled = %v, want 20", l)
	}
	if l, _ := Likelihood(nil, all); l != nil {
		t.Errorf("unmapped = %v, want nil (Not scored)", *l)
	}
	if l, _ := Likelihood([]LikelihoodField{{"a", 60}, {"b", 60}}, all); *l != 100 {
		t.Errorf("capped = %d, want 100", *l)
	}
	for _, c := range []struct {
		l    *int
		want string
	}{{ip(70), "hot"}, {ip(69), "warm"}, {ip(40), "warm"}, {ip(39), "cold"}} {
		if r := Relationship(c.l); r == nil || *r != c.want {
			t.Errorf("Relationship(%d) = %v, want %s", *c.l, r, c.want)
		}
	}
	if Relationship(nil) != nil {
		t.Error("an unscored journey has no relationship")
	}
}

// ---- fixtures ----

func fixture(t *testing.T, name string, v any) {
	t.Helper()
	if err := fakes.LoadFixture(os.DirFS("testdata"), name, v); err != nil {
		t.Fatal(err)
	}
}

func rawFixture(t *testing.T, name string) json.RawMessage {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	fixture(t, name, nil)
	return b
}

func loadAttio(t *testing.T) AttioRaw {
	var st attioStatuses
	var deals attioPage
	var people struct {
		Data []attioPerson `json:"data"`
	}
	var companies struct {
		Data []attioCompany `json:"data"`
	}
	fixture(t, "attio_statuses.json", &st)
	fixture(t, "attio_deals.json", &deals)
	fixture(t, "attio_people.json", &people)
	fixture(t, "attio_companies.json", &companies)
	raw := AttioRaw{Deals: deals.Data, People: map[string]AttioContact{}, Companies: map[string]string{}}
	for _, s := range st.Data {
		if !s.IsArchived {
			raw.Statuses = append(raw.Statuses, s.Title)
		}
	}
	for _, p := range people.Data {
		c := AttioContact{Person: p.Values.Name[0].FullName}
		if len(p.Values.Emails) > 0 {
			c.Email = p.Values.Emails[0].Email
		}
		if len(p.Values.JobTitle) > 0 {
			c.Role = p.Values.JobTitle[0].Value
		}
		raw.People[p.ID.RecordID] = c
	}
	for _, c := range companies.Data {
		raw.Companies[c.ID.RecordID] = c.Values.Name[0].Value
	}
	return raw
}

func loadGHL(t *testing.T) GHLRaw {
	var pipes struct {
		Pipelines []GHLPipeline `json:"pipelines"`
	}
	var opps struct {
		Opportunities []GHLOpportunity `json:"opportunities"`
	}
	fixture(t, "ghl_pipelines.json", &pipes)
	fixture(t, "ghl_opportunities.json", &opps)
	return GHLRaw{LocationID: "loc_1", Pipelines: pipes.Pipelines, Opportunities: opps.Opportunities}
}

func TestAttioMap(t *testing.T) {
	res := MapAttio(loadAttio(t), mapConfig{fields: AttioDefaultFields}, testNow)
	if res.Total != 8 || res.Excluded != 1 || res.Skipped != 1 || len(res.Journeys) != 6 {
		t.Fatalf("total %d excluded %d skipped %d journeys %d, want 8, 1 (Closed Lost), 1 (unknown stage), 6", res.Total, res.Excluded, res.Skipped, len(res.Journeys))
	}
	by := map[string]Journey{}
	for _, j := range res.Journeys {
		by[j.ID] = j
	}
	a1 := by["attio:rec_a1"]
	if a1.Stage != StageOptedIn || a1.State != StateActive || a1.DaysQuiet != 3 || *a1.Likelihood != 100 || *a1.Relationship != "hot" {
		t.Errorf("rec_a1 = %s %s %d %v, want opted_in active 3 days 100 hot", a1.Stage, a1.State, a1.DaysQuiet, *a1.Likelihood)
	}
	if a1.Person == nil || *a1.Person != "Dana Whitfield" || *a1.Company != "Northwind Traders" || *a1.Email != "dana@northwind.example" || *a1.CRMURL == "" {
		t.Errorf("rec_a1 contact join: %+v", a1)
	}
	if len(a1.Touches) != 4 || a1.Touches[0].Label != "Deal created in Attio" || a1.Touches[3].Label != "Attio stage: Proposal Sent" || a1.Touches[3].At != "2026-11-20" || a1.Touches[0].At != "2026-10-01" {
		t.Errorf("rec_a1 touches: %+v", a1.Touches)
	}
	// Pilot Running is not in the default map: position rule on Attio's
	// order (index 4 of 11 = 0.4: nurtured). The EUR value is kept as EUR.
	a2 := by["attio:rec_a2"]
	if a2.Stage != StageNurtured || a2.ExternalStage != "Pilot Running" {
		t.Errorf("rec_a2 = %s, want nurtured by the position rule", a2.Stage)
	}
	if a2.Value == nil || a2.Value.Currency != "EUR" || a2.Value.Amount != 9000 {
		t.Errorf("rec_a2 value = %+v, want 9000 EUR, never converted", a2.Value)
	}
	if *a2.Likelihood != 50 { // 20 + timeline (via timeline_2) 15 + a value above 0 (any currency) 15
		t.Errorf("rec_a2 likelihood = %d, want 50", *a2.Likelihood)
	}
	if a5 := by["attio:rec_a5"]; a5.Stage != StageConverted || a5.State != StateConverted || a5.Touches[4].Channel != ChannelCheckout {
		t.Errorf("rec_a5 = %+v, want converted through checkout", a5)
	}
	if a6 := by["attio:rec_a6"]; a6.State != StateDecayed {
		t.Errorf("rec_a6 quiet since July = %s, want decayed", a6.State)
	}
	if a8 := by["attio:rec_a8"]; a8.Name != "Unnamed deal" || a8.Stage != StageNurtured || *a8.Likelihood != 20 {
		t.Errorf("rec_a8 = %+v, want an unnamed nurtured deal at 20 (an empty field isn't filled)", a8)
	}
	// A saved map wins over the default map and the position rule.
	res = MapAttio(loadAttio(t), mapConfig{maps: map[string]Stage{"Pilot Running": StageOptedIn, "Proposal Sent": StageExcluded}}, testNow)
	for _, j := range res.Journeys {
		if j.ID == "attio:rec_a2" && j.Stage != StageOptedIn {
			t.Errorf("saved map: rec_a2 = %s, want opted_in", j.Stage)
		}
		if j.ID == "attio:rec_a1" {
			t.Error("Proposal Sent mapped to excluded must leave the funnel")
		}
		if j.Likelihood != nil {
			t.Errorf("%s: no fields mapped must be Not scored", j.ID)
		}
	}
	if res.Excluded != 2 {
		t.Errorf("excluded = %d, want 2", res.Excluded)
	}
}

func TestGHLMap(t *testing.T) {
	res := MapGHL(loadGHL(t), mapConfig{}, testNow)
	if res.Total != 10 || res.Excluded != 2 || res.Skipped != 1 || len(res.Journeys) != 7 {
		t.Fatalf("total %d excluded %d skipped %d journeys %d, want 10, 2 (lost, abandoned), 1 (unknown pipeline), 7", res.Total, res.Excluded, res.Skipped, len(res.Journeys))
	}
	by := map[string]Journey{}
	for _, j := range res.Journeys {
		by[j.ID] = j
	}
	for id, want := range map[string]Stage{"op1": StageFirstTouch, "op2": StageEngaged, "op3": StageNurtured, "op4": StageOptedIn, "op5": StageNurtured, "op6": StageConverted, "op10": StageFirstTouch} {
		if got := by["gohighlevel:"+id].Stage; got != want {
			t.Errorf("%s = %s, want %s", id, got, want)
		}
	}
	op1 := by["gohighlevel:op1"]
	if op1.Touches[0].Label != "Opportunity created in GoHighLevel, via Instagram DM, ig, dm; GoHighLevel stage: New Opt-in" {
		t.Errorf("op1 label = %q (timestamps in attributions are dropped)", op1.Touches[0].Label)
	}
	if op1.Name != "Jamie Fox" || *op1.CRMURL != "https://app.gohighlevel.com/v2/location/loc_1/contacts/detail/ct1" {
		t.Errorf("op1 = %q %v", op1.Name, op1.CRMURL)
	}
	if op1.Likelihood != nil || op1.Relationship != nil {
		t.Error("GoHighLevel maps no likelihood fields by default: Not scored")
	}
	if op2 := by["gohighlevel:op2"]; op2.LastTouchAt != "2026-11-19" || op2.State != StateActive {
		t.Errorf("op2 last touch %s state %s, want the stage change date and active", op2.LastTouchAt, op2.State)
	}
	if op4 := by["gohighlevel:op4"]; op4.State != StateStalled || op4.Decay == 0 {
		t.Errorf("op4 = %s decay %v, want stalled and fading", op4.State, op4.Decay)
	}
	// Mapped fields score GHL journeys too: a custom field and the value.
	res = MapGHL(loadGHL(t), mapConfig{fields: []LikelihoodField{{"cf_budget", 30}, {"value", 20}}}, testNow)
	for _, j := range res.Journeys {
		switch j.ID {
		case "gohighlevel:op10":
			if *j.Likelihood != 50 {
				t.Errorf("op10 = %d, want 50", *j.Likelihood)
			}
		case "gohighlevel:op2":
			if *j.Likelihood != 40 {
				t.Errorf("op2 = %d, want 40", *j.Likelihood)
			}
		}
	}
}
