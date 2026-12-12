package funnel

import (
	"encoding/json"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The stage model (§6.2), ported from GladOS lib/funnel.ts (numbers and
// behaviour only). Everything here is pure: journeys come in, journeys and
// counts go out.
const (
	// StallDays: a journey past first touch and not converted, quiet more
	// than this many days, is stalled.
	StallDays = 7
	// DecayFadeStart: quiet up to here is neutral; it then fades linearly.
	DecayFadeStart = 21
	// DecayDays: quiet past this is decayed (the Archive).
	DecayDays = 90
	// AttentionCap: each attention queue shows at most this many.
	AttentionCap = 4
	// PushLikelihood: Push now needs at least this likelihood.
	PushLikelihood = 70
	// BaseLikelihood is the floor every scored journey starts from.
	BaseLikelihood = 20
)

// DecayFactor is 0 for a converted journey, else clamp((days - 21) / (90 -
// 21), 0, 1): neutral for three quiet weeks, then fading until it archives.
func DecayFactor(days float64, stage Stage) float64 {
	if stage == StageConverted {
		return 0
	}
	return math.Min(1, math.Max(0, (days-DecayFadeStart)/(DecayDays-DecayFadeStart)))
}

// DaysQuiet is the whole days from the last touch (else the created date) to
// now, in UTC. Dates are YYYY-MM-DD (or RFC 3339; the date part is used).
func DaysQuiet(lastAt, createdAt string, now time.Time) int {
	day := lastAt
	if day == "" {
		day = createdAt
	}
	t, err := time.Parse("2006-01-02", dateOnly(day))
	if err != nil {
		return 0
	}
	d := int(math.Floor(now.UTC().Sub(t).Hours() / 24))
	return max(0, d)
}

// JourneyMeta is a journey's state after days quiet: converted stays
// converted; past 90 days it is decayed; past 7 days and beyond first touch
// it is stalled; otherwise active. First touch never stalls but still decays.
func JourneyMeta(stage Stage, days int) State {
	switch {
	case stage == StageConverted:
		return StateConverted
	case days > DecayDays:
		return StateDecayed
	case stage != StageFirstTouch && days > StallDays:
		return StateStalled
	default:
		return StateActive
	}
}

func likelihoodOf(j Journey) int {
	if j.Likelihood == nil {
		return -1
	}
	return *j.Likelihood
}

// AttentionQueue splits what to act on today (§6.2):
//   - Push now: active, not converted, likelihood at least 70, decay exactly
//     0; freshest first, then likelihood; at most 4.
//   - Save now: not decayed, not converted, decay above 0; likelihood first,
//     then the quietest; at most 4.
//
// A fading hot lead is a save, not a push. A journey with no likelihood
// ("Not scored") never enters Push now.
func AttentionQueue(js []Journey) (push, save []Journey) {
	push, save = AttentionFull(js)
	if len(push) > AttentionCap {
		push = push[:AttentionCap]
	}
	if len(save) > AttentionCap {
		save = save[:AttentionCap]
	}
	return push, save
}

// AttentionFull is both queues under the same rule and order, uncapped: the
// Push now and Save now tabs page through them (W11-06).
func AttentionFull(js []Journey) (push, save []Journey) {
	for _, j := range js {
		if j.Stage == StageConverted || j.State == StateDecayed {
			continue
		}
		if j.State == StateActive && j.Likelihood != nil && *j.Likelihood >= PushLikelihood && j.Decay == 0 {
			push = append(push, j)
		}
		if j.Decay > 0 {
			save = append(save, j)
		}
	}
	sort.SliceStable(push, func(a, b int) bool {
		if push[a].DaysQuiet != push[b].DaysQuiet {
			return push[a].DaysQuiet < push[b].DaysQuiet
		}
		return likelihoodOf(push[a]) > likelihoodOf(push[b])
	})
	sort.SliceStable(save, func(a, b int) bool {
		if la, lb := likelihoodOf(save[a]), likelihoodOf(save[b]); la != lb {
			return la > lb
		}
		return save[a].DaysQuiet > save[b].DaysQuiet
	})
	return push, save
}

var nurtureName = regexp.MustCompile(`(?i)nurtur`)

// PositionStage is the position rule (GoHighLevel, unmapped Attio): a stage
// name matching /nurtur/i is nurtured; otherwise the first stage is first
// touch, then by fraction = index / (count - 1): under 0.4 engaged, under
// 0.75 nurtured, else opted in. A won deal is converted regardless (the
// caller checks that first).
func PositionStage(index, count int, name string) Stage {
	if nurtureName.MatchString(name) {
		return StageNurtured
	}
	frac := 0.0
	if count > 1 {
		frac = float64(index) / float64(count-1)
	}
	switch {
	case frac <= 0:
		return StageFirstTouch
	case frac < 0.4:
		return StageEngaged
	case frac < 0.75:
		return StageNurtured
	default:
		return StageOptedIn
	}
}

// AttioDefaultMap is the default Attio stage map (§6.2). Closed Lost is
// excluded; names not here fall back to the position rule on Attio's own
// status order.
var AttioDefaultMap = map[string]Stage{
	"New Lead":            StageFirstTouch,
	"Contacted":           StageEngaged,
	"Nurture":             StageNurtured,
	"Discovery":           StageOptedIn,
	"Technical Scoping":   StageOptedIn,
	"Generating Proposal": StageOptedIn,
	"Proposal Sent":       StageOptedIn,
	"Onboarding":          StageConverted,
	"Closed Won":          StageConverted,
	"Closed Lost":         StageExcluded,
}

// AttioDefaultFields are Attio's default likelihood fields (§6.2). "value" is
// the deal value above 0; timeline counts either timeline attribute.
var AttioDefaultFields = []LikelihoodField{
	{Field: "budget_range", Weight: 20},
	{Field: "pain_points", Weight: 20},
	{Field: "timeline", Weight: 15},
	{Field: "project_description", Weight: 10},
	{Field: "value", Weight: 15},
}

// Likelihood is 20 plus the weights of the mapped fields that are filled,
// capped at 100; nil (Not scored) when no field is mapped.
func Likelihood(fields []LikelihoodField, filled func(field string) bool) (*int, []string) {
	if len(fields) == 0 {
		return nil, nil
	}
	score := BaseLikelihood
	var hit []string
	for _, f := range fields {
		if f.Weight > 0 && filled(f.Field) {
			score += f.Weight
			hit = append(hit, f.Field)
		}
	}
	score = min(score, 100)
	return &score, hit
}

// Relationship is hot at 70 or more, warm at 40 or more, else cold; nil when
// the journey isn't scored.
func Relationship(l *int) *string {
	if l == nil {
		return nil
	}
	r := "cold"
	switch {
	case *l >= 70:
		r = "hot"
	case *l >= 40:
		r = "warm"
	}
	return &r
}

// laneOf keys a journey's lane off its first touch's channel.
func laneOf(channel string) string {
	switch channel {
	case ChannelOrganic:
		return LaneOrganic
	case ChannelAds:
		return LaneAds
	default:
		return LaneCRM
	}
}

// draft is a CRM record mapped to a stage, before the shared finish.
type draft struct {
	source, recordID, name string
	extStage               string
	stage                  Stage
	won                    bool
	createdAt, stageSince  string // YYYY-MM-DD
	value                  *Money
	person, company, role  string
	email, phone, linkedin string
	crmURL                 string
	created                string // first touch label
	via                    []string
	likelihood             *int
	filled                 []string
}

// finish builds the journey: one touch per stage reached (created date at
// the start, the stage-entry date at the end, so stall is quiet time in the
// current stage), then days quiet, decay and state at now.
func finish(d draft, now time.Time) Journey {
	hub := d.stage.Index()
	srcName := SourceName(d.source)
	touches := make([]Touch, 0, hub+1)
	for i := 0; i <= hub; i++ {
		t := Touch{Seq: i + 1, Stage: Stages[i], Channel: ChannelCRM, Source: d.source, At: d.createdAt}
		switch {
		case i == hub:
			t.Label = srcName + " stage: " + d.extStage
			if d.won && d.stage == StageConverted && !strings.EqualFold(d.extStage, "won") {
				t.Label += " (won)"
			}
			t.At = d.stageSince
			if d.stage == StageConverted {
				t.Channel = ChannelCheckout
			}
			if i == 0 && d.created != "" {
				t.Label = d.created + "; " + t.Label
			}
		case i == 0:
			t.Label = d.created
		default:
			t.Label = "Progressed to " + StageLabels[Stages[i]]
		}
		touches = append(touches, t)
	}
	j := Journey{
		ID: d.source + ":" + d.recordID, Source: d.source, Name: d.name, Stage: d.stage, ExternalStage: d.extStage,
		Likelihood: d.likelihood, Relationship: Relationship(d.likelihood), Value: d.value,
		Person: opt(d.person), Company: opt(d.company), Role: opt(d.role), Email: opt(d.email), Phone: opt(d.phone),
		LinkedIn: opt(d.linkedin), CRMURL: opt(d.crmURL), CreatedAt: d.createdAt, Touches: touches, filled: d.filled,
	}
	return refresh(j, now)
}

// refresh recomputes the derived fields from the touches at now.
func refresh(j Journey, now time.Time) Journey {
	last := ""
	if n := len(j.Touches); n > 0 {
		last = j.Touches[n-1].At
		j.FirstChannel = j.Touches[0].Channel
	}
	j.LastTouchAt = last
	if j.LastTouchAt == "" {
		j.LastTouchAt = j.CreatedAt
	}
	j.Lane = laneOf(j.FirstChannel)
	j.DaysQuiet = DaysQuiet(last, j.CreatedAt, now)
	j.State = JourneyMeta(j.Stage, j.DaysQuiet)
	j.Decay = math.Round(DecayFactor(float64(j.DaysQuiet), j.Stage)*1000) / 1000
	return j
}

func opt(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

func dateOnly(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 10 {
		return s[:10]
	}
	return s
}

// parseDay is a YYYY-MM-DD date at 00:00 UTC (zero time when invalid).
func parseDay(s string) time.Time {
	t, _ := time.Parse("2006-01-02", dateOnly(s))
	return t
}

func validDate(s string) bool {
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// sortFreshest orders journeys by their last touch, newest first, then id.
func sortFreshest(js []Journey) {
	sort.SliceStable(js, func(a, b int) bool {
		if js[a].LastTouchAt != js[b].LastTouchAt {
			return js[a].LastTouchAt > js[b].LastTouchAt
		}
		return js[a].ID < js[b].ID
	})
}

// AttentionReason is the one line a queue item carries ("likelihood 80, 2
// days quiet").
func AttentionReason(j Journey) string {
	days := "1 day quiet"
	if j.DaysQuiet != 1 {
		days = itoa(j.DaysQuiet) + " days quiet"
	}
	if j.Likelihood == nil {
		return "not scored, " + days
	}
	return "likelihood " + itoa(*j.Likelihood) + ", " + days
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

// optText is a JSON string field that tells absent, null and a value apart
// (PATCH: null clears an optional field).
type optText struct {
	Set   bool
	Value *string
}

func (o *optText) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	o.Value = &s
	return nil
}

func (o optText) MarshalJSON() ([]byte, error) {
	if o.Value == nil {
		return []byte("null"), nil
	}
	return json.Marshal(*o.Value)
}
