package burn

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// dayLayout is a Day's format.
const dayLayout = "2006-01-02"

// ParseDay reads "2006-01-02".
func ParseDay(s string) (time.Time, bool) {
	t, err := time.Parse(dayLayout, s)
	return t, err == nil
}

// AddDays steps a day key on the calendar (UTC, so DST never skips a day).
func AddDays(d Day, n int) Day {
	t, ok := ParseDay(d)
	if !ok {
		return d
	}
	return t.AddDate(0, 0, n).Format(dayLayout)
}

// DayIn is t's calendar day in loc.
func DayIn(t time.Time, loc *time.Location) Day {
	if loc == nil {
		loc = time.UTC
	}
	return t.In(loc).Format(dayLayout)
}

// mondayIndex is 0 for Monday to 6 for Sunday.
func mondayIndex(d Day) int {
	t, _ := ParseDay(d)
	return (int(t.Weekday()) + 6) % 7
}

// YearStart is the grid's first day: the Monday Weeks-1 weeks before the
// week holding end (Monday-first rows, W04 Q6).
func YearStart(end Day) Day {
	return AddDays(end, -mondayIndex(end)-(Weeks-1)*7)
}

func quantile(sorted []int64, q float64) int64 {
	if len(sorted) == 0 {
		return 0
	}
	i := int(float64(len(sorted))*q+0.999999999) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

// Grid is the pure year model behind BuildYear.
type Grid struct {
	Days       []YearDay
	Thresholds *[3]int64
	Stats      YearStats
}

// BuildYear lays a year of daily burn on the 53 × 7 grid ending in end's
// week (W04 §3.3). coveredFrom is the earliest day any machine has a record
// for: a day before it is unrecorded (burn and level null, drawn hollow),
// never 0. A recorded day with no burn is level 0; levels 1 to 4 are the
// quartiles of the active days' burn in the window. Days after end are left
// out.
func BuildYear(end Day, coveredFrom *Day, byDay map[Day]int64) Grid {
	start := YearStart(end)
	var active []int64
	for d, b := range byDay {
		if b > 0 && d >= start && d <= end {
			active = append(active, b)
		}
	}
	sort.Slice(active, func(i, j int) bool { return active[i] < active[j] })
	var g Grid
	var th [3]int64
	if len(active) > 0 {
		th = [3]int64{quantile(active, 0.25), quantile(active, 0.5), quantile(active, 0.75)}
		g.Thresholds = &th
	}
	level := func(b int64) int {
		switch {
		case b <= 0:
			return 0
		case b <= th[0]:
			return 1
		case b <= th[1]:
			return 2
		case b <= th[2]:
			return 3
		}
		return 4
	}
	var total int64
	recordedAny := false
	run, longest := 0, 0
	for d := start; d <= end; d = AddDays(d, 1) {
		b, has := byDay[d]
		recorded := has || (coveredFrom != nil && d >= *coveredFrom)
		cell := YearDay{Day: d}
		if recorded {
			recordedAny = true
			v := b
			if v < 0 {
				v = 0
			}
			l := level(v)
			cell.Burn, cell.Level = &v, &l
			total += v
		}
		g.Days = append(g.Days, cell)
		if recorded && b > 0 {
			run++
			if run > longest {
				longest = run
			}
		} else {
			run = 0
		}
		if b > 0 && (g.Stats.Busiest == nil || b > g.Stats.Busiest.Burn) {
			g.Stats.Busiest = &Busiest{Day: d, Burn: b}
		}
	}
	if recordedAny {
		g.Stats.LastYearTokens = &total
	}
	g.Stats.ActiveDays = len(active)
	g.Stats.LongestStreak = longest
	cur := end
	if byDay[cur] <= 0 {
		cur = AddDays(end, -1)
	}
	for cur >= start && byDay[cur] > 0 {
		g.Stats.CurrentStreak++
		cur = AddDays(cur, -1)
	}
	return g
}

// Short is a token count shown short: 950, 48.2K, 1.5M, 2.1B.
func Short(n int64) string {
	f := float64(n)
	switch {
	case n >= 1_000_000_000:
		return trim1(f/1e9) + "B"
	case n >= 1_000_000:
		return trim1(f/1e6) + "M"
	case n >= 1_000:
		return trim1(f/1e3) + "K"
	}
	return fmt.Sprintf("%d", n)
}

func trim1(f float64) string {
	s := fmt.Sprintf("%.1f", f)
	return strings.TrimSuffix(s, ".0")
}

// Footnote is built from real sources only: "Claude Code and Codex on 2
// machines. Input, output and cache writes." The client adds "Read 2 min
// ago" from read_at, so it stays current.
func Footnote(plans []string, machines int) string {
	if len(plans) == 0 || machines == 0 {
		return "No machine has reported yet. Input, output and cache writes."
	}
	names := make([]string, 0, len(plans))
	for _, p := range plans {
		names = append(names, PlanLabel[p])
	}
	on := "on 1 machine"
	if machines != 1 {
		on = fmt.Sprintf("on %d machines", machines)
	}
	return strings.Join(names, " and ") + " " + on + ". Input, output and cache writes."
}

// GridState is the year's state, for callers that hold it as any (Home).
func (y Year) GridState() string { return y.State }
