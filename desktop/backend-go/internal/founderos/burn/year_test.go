package burn

import (
	"testing"
	"time"
)

// 2026-11-25 is a Wednesday.
const today = "2026-11-25"

func dayPtr(d Day) *Day { return &d }

// W04-12: 53 Monday-first weeks ending this week, with no future days.
func TestYearGrid53x7(t *testing.T) {
	g := BuildYear(today, dayPtr("2025-01-01"), map[Day]int64{today: 10})
	start := YearStart(today)
	st, _ := ParseDay(start)
	if st.Weekday() != time.Monday {
		t.Fatalf("the grid starts on %s, a %s; rows are Monday first", start, st.Weekday())
	}
	// 52 full weeks plus Monday to Wednesday of this week.
	if len(g.Days) != 52*7+3 {
		t.Fatalf("days = %d, want %d", len(g.Days), 52*7+3)
	}
	if g.Days[0].Day != start || g.Days[len(g.Days)-1].Day != today {
		t.Fatalf("span %s to %s", g.Days[0].Day, g.Days[len(g.Days)-1].Day)
	}
	if AddDays(start, Weeks*7-1) < today {
		t.Fatal("the last column isn't this week")
	}
}

// W04-12: an unrecorded day is null (hollow), a recorded quiet day is 0.
func TestUnrecordedVsZero(t *testing.T) {
	g := BuildYear(today, dayPtr("2026-11-20"), map[Day]int64{"2026-11-21": 500})
	for _, c := range g.Days {
		switch {
		case c.Day < "2026-11-20":
			if c.Burn != nil || c.Level != nil {
				t.Fatalf("%s is before any record and must be null, got %v", c.Day, *c.Burn)
			}
		case c.Day == "2026-11-21":
			if c.Burn == nil || *c.Burn != 500 {
				t.Fatalf("%s burn", c.Day)
			}
		default:
			if c.Burn == nil || *c.Burn != 0 || *c.Level != 0 {
				t.Fatalf("%s is recorded with no burn: want 0 at level 0", c.Day)
			}
		}
	}
	// Nothing recorded at all: every day null, the stats' total null.
	g = BuildYear(today, nil, map[Day]int64{})
	for _, c := range g.Days {
		if c.Burn != nil {
			t.Fatal("a fresh install reads as a year of zero use")
		}
	}
	if g.Stats.LastYearTokens != nil || g.Thresholds != nil {
		t.Fatal("no history must leave the total and thresholds null")
	}
}

// W04-12: levels 1 to 4 are the quartiles of the active days.
func TestQuartileLevels(t *testing.T) {
	by := map[Day]int64{}
	for i := 1; i <= 8; i++ {
		by[AddDays(today, -i)] = int64(i * 100)
	}
	g := BuildYear(today, dayPtr(AddDays(today, -30)), by)
	if g.Thresholds == nil || *g.Thresholds != [3]int64{200, 400, 600} {
		t.Fatalf("thresholds = %v, want 200, 400, 600", g.Thresholds)
	}
	want := map[int64]int{100: 1, 200: 1, 300: 2, 400: 2, 500: 3, 600: 3, 700: 4, 800: 4}
	for _, c := range g.Days {
		if c.Burn != nil && *c.Burn > 0 && *c.Level != want[*c.Burn] {
			t.Fatalf("%d is level %d, want %d", *c.Burn, *c.Level, want[*c.Burn])
		}
	}
}

// W04-12: current streak ends today, or yesterday when today has none yet.
func TestStreaks(t *testing.T) {
	by := map[Day]int64{
		AddDays(today, -1): 5, AddDays(today, -2): 5, AddDays(today, -3): 5,
		AddDays(today, -10): 1, AddDays(today, -11): 1, AddDays(today, -12): 1, AddDays(today, -13): 1, AddDays(today, -14): 1,
	}
	g := BuildYear(today, dayPtr(AddDays(today, -60)), by)
	if g.Stats.CurrentStreak != 3 || g.Stats.LongestStreak != 5 {
		t.Fatalf("streaks %d and %d, want 3 (to yesterday) and 5", g.Stats.CurrentStreak, g.Stats.LongestStreak)
	}
	by[today] = 9
	g = BuildYear(today, dayPtr(AddDays(today, -60)), by)
	if g.Stats.CurrentStreak != 4 {
		t.Fatalf("with today: %d, want 4", g.Stats.CurrentStreak)
	}
	delete(by, today)
	delete(by, AddDays(today, -1))
	g = BuildYear(today, dayPtr(AddDays(today, -60)), by)
	if g.Stats.CurrentStreak != 0 {
		t.Fatalf("a gap yesterday ends the streak: %d", g.Stats.CurrentStreak)
	}
	if g.Stats.ActiveDays != 7 {
		t.Fatalf("active days %d, want 7", g.Stats.ActiveDays)
	}
}

// W04-12: the busiest day and the total.
func TestBusiestDay(t *testing.T) {
	g := BuildYear(today, dayPtr("2026-01-01"), map[Day]int64{"2026-02-19": 12_700_000, "2026-03-01": 4, "2024-01-01": 99_000_000_000})
	if g.Stats.Busiest == nil || g.Stats.Busiest.Day != "2026-02-19" || g.Stats.Busiest.Burn != 12_700_000 {
		t.Fatalf("busiest = %+v (a day outside the window doesn't count)", g.Stats.Busiest)
	}
	if *g.Stats.LastYearTokens != 12_700_004 {
		t.Fatalf("total = %d", *g.Stats.LastYearTokens)
	}
	if Short(1_534_000_000) != "1.5B" || Short(48_200_000) != "48.2M" || Short(753_000) != "753K" || Short(950) != "950" || Short(2_000_000) != "2M" {
		t.Fatal("short numbers")
	}
}

// W04-12: days after today are left out, even with burn on them.
func TestNoFutureDays(t *testing.T) {
	g := BuildYear(today, dayPtr("2026-01-01"), map[Day]int64{AddDays(today, 1): 77, AddDays(today, 3): 77})
	for _, c := range g.Days {
		if c.Day > today {
			t.Fatalf("future day %s in the grid", c.Day)
		}
	}
	if g.Stats.ActiveDays != 0 {
		t.Fatal("future burn counted")
	}
	if Footnote([]string{PlanClaude, PlanCodex}, 2) != "Claude Code and Codex on 2 machines. Input, output and cache writes." {
		t.Fatal(Footnote([]string{PlanClaude, PlanCodex}, 2))
	}
}
