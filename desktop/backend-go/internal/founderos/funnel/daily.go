package funnel

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// fos-funnel-daily (§6.3, M04-B08): at 00:10 UTC, for each workspace, every
// live source's stage-by-lane counts (and the USD converted value) land in
// fos_funnel_daily. A source that isn't live (not set up, a fake, failing)
// writes nothing, so the gap stays a gap. No names, emails or record ids.

// DailyJob is the job's name (activity actor).
const DailyJob = "fos-funnel-daily"

type dailyRow struct {
	Day        string `json:"day"`
	Source     string `json:"source"`
	Stage      Stage  `json:"stage"`
	Lane       string `json:"lane"`
	Count      int    `json:"count"`
	ValueCents *int64 `json:"converted_value_cents"`
}

// DailyCounts is one source's rows for a day (pure): every stage by every
// lane, decayed journeys left out, the USD value of converted journeys
// (other currencies are never converted, so they add nothing).
func DailyCounts(js []Journey, source, day string) []dailyRow {
	type k struct {
		st   Stage
		lane string
	}
	counts, cents, hasUSD := map[k]int{}, map[k]int64{}, map[k]bool{}
	for _, j := range js {
		if j.State == StateDecayed || j.Source != source {
			continue
		}
		key := k{j.Stage, j.Lane}
		counts[key]++
		if j.Stage == StageConverted && j.Value != nil && j.Value.Currency == "USD" {
			cents[key] += int64(j.Value.Amount*100 + 0.5)
			hasUSD[key] = true
		}
	}
	var rows []dailyRow
	for _, st := range Stages {
		for _, lane := range Lanes {
			key := k{st, lane}
			r := dailyRow{Day: day, Source: source, Stage: st, Lane: lane, Count: counts[key]}
			if hasUSD[key] {
				v := cents[key]
				r.ValueCents = &v
			}
			rows = append(rows, r)
		}
	}
	return rows
}

// DailyOnce writes today's rows for the workspace in ctx's scope. It reads
// each source fresh (not from the cache) and skips any that isn't live.
func (s *Service) DailyOnce(ctx context.Context) (written int, err error) {
	if s.d.DB == nil {
		return 0, platform.NotConfigured("The database", "")
	}
	cfg, err := s.mapConfigs(ctx, false)
	if err != nil {
		return 0, err
	}
	day := s.now().UTC().Format("2006-01-02")
	var rows []dailyRow
	var wrote []string
	for _, slug := range CRMSources {
		src, err := s.resolve(ctx, slug)
		if err != nil {
			return 0, err
		}
		if src.c == nil || src.status.Fake {
			continue // not live: the gap stays a gap
		}
		var res SourceResult
		switch slug {
		case SourceAttio:
			raw, err := pullAttio(ctx, src.c)
			if err != nil {
				continue
			}
			res = MapAttio(raw, cfg[slug], s.now())
		case SourceGHL:
			raw, err := pullGHL(ctx, src.c)
			if err != nil {
				continue
			}
			res = MapGHL(raw, cfg[slug], s.now())
		}
		rows = append(rows, DailyCounts(res.Journeys, slug, day)...)
		wrote = append(wrote, slug)
	}
	if len(rows) == 0 {
		return 0, nil
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := upsertDaily(ctx, tx, rows); err != nil {
			return err
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicFunnel, Type: "daily.written",
			SubjectKind: "funnel_daily", SubjectID: day, Summary: "Funnel counts recorded for " + day + ".",
			Data: map[string]any{"day": day, "sources": wrote, "rows": len(rows)}})
		return err
	})
	if err != nil {
		return 0, err
	}
	return len(rows), nil
}

// DailyAll runs DailyOnce for every workspace, each in its own job scope.
func (s *Service) DailyAll(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.d.Log.Warn("funnel daily: list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if _, err := s.DailyOnce(platform.JobScope(ctx, ws, DailyJob)); err != nil {
			s.d.Log.Warn("funnel daily", "workspace", ws, "err", err)
		}
	}
}

// untilDaily is the wait until the next 00:10 UTC.
func untilDaily(now time.Time) time.Duration {
	now = now.UTC()
	next := time.Date(now.Year(), now.Month(), now.Day(), 0, 10, 0, 0, time.UTC)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return next.Sub(now)
}

// Start runs fos-funnel-daily at 00:10 UTC until ctx ends.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	go func() {
		t := time.NewTimer(untilDaily(s.now()))
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.DailyAll(ctx)
				t.Reset(untilDaily(s.now()))
			}
		}
	}()
}

// dailyRows are the recorded rows (the sample world's own when sampling).
func (s *Service) dailyRows(ctx context.Context, sample bool) ([]dailyRow, error) {
	if sample {
		return sampleDaily(s.now()), nil
	}
	if s.d.DB == nil {
		return nil, nil
	}
	var rows []dailyRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = loadDaily(ctx, tx, s.now().UTC().AddDate(-2, 0, 0))
		return err
	})
	return rows, err
}

// ---- trend and deltas (pure) ----

// TrendPoint is one bucket's stage counts (the bucket's last recorded day).
type TrendPoint struct {
	At     string        `json:"at"`
	Counts map[Stage]int `json:"counts"`
}

// Trend is the stage counts per week or month from fos_funnel_daily;
// Recorded is false before the first daily row ("Not recorded").
type Trend struct {
	Grain    string       `json:"grain"`
	Recorded bool         `json:"recorded"`
	Points   []TrendPoint `json:"points"`
}

func bucketStart(day time.Time, grain string) time.Time {
	if grain == "monthly" {
		return time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, time.UTC)
	}
	return day.AddDate(0, 0, -((int(day.Weekday()) + 6) % 7)) // Monday
}

// snapshot sums one day's rows by stage for the lane filter.
type snapshot map[Stage]int

func snapshots(rows []dailyRow, lane string) map[string]snapshot {
	out := map[string]snapshot{}
	for _, r := range rows {
		if lane != "" && lane != "all" && r.Lane != lane {
			continue
		}
		sn := out[r.Day]
		if sn == nil {
			sn = snapshot{}
			out[r.Day] = sn
		}
		sn[r.Stage] += r.Count
	}
	return out
}

// BuildTrend buckets the period's daily snapshots by grain.
func BuildTrend(rows []dailyRow, p OverviewParams, today string) Trend {
	t := Trend{Grain: p.Grain, Points: []TrendPoint{}}
	if t.Grain == "" {
		t.Grain = "weekly"
	}
	snaps := snapshots(rows, p.Lane)
	if len(snaps) == 0 {
		return t
	}
	t.Recorded = true
	end := parseDay(today)
	start := time.Time{}
	if d := periodDays[p.Period]; d > 0 {
		start = end.AddDate(0, 0, -d)
	}
	last := map[string]string{} // bucket -> latest day in it
	for day := range snaps {
		dt := parseDay(day)
		if dt.IsZero() || dt.Before(start) || dt.After(end) {
			continue
		}
		b := bucketStart(dt, t.Grain).Format("2006-01-02")
		if day > last[b] {
			last[b] = day
		}
	}
	for b, day := range last {
		counts := map[Stage]int{}
		for _, st := range Stages {
			counts[st] = snaps[day][st]
		}
		t.Points = append(t.Points, TrendPoint{At: b, Counts: counts})
	}
	sortPoints(t.Points)
	return t
}

func sortPoints(ps []TrendPoint) {
	for i := 1; i < len(ps); i++ {
		for j := i; j > 0 && ps[j].At < ps[j-1].At; j-- {
			ps[j], ps[j-1] = ps[j-1], ps[j]
		}
	}
}

// snapshotAt is the latest snapshot on or up to 3 days before day.
func snapshotAt(snaps map[string]snapshot, day time.Time) (snapshot, bool) {
	for i := 0; i <= 3; i++ {
		if sn, ok := snaps[day.AddDate(0, 0, -i).Format("2006-01-02")]; ok {
			return sn, true
		}
	}
	return nil, false
}

func activeOf(sn snapshot) int {
	n := 0
	for _, st := range Stages[:4] {
		n += sn[st]
	}
	return n
}

// Deltas compare the stats with the compare window from daily snapshots:
// active against the snapshot at the window's end; converted against the
// conversions recorded inside the window (converted at its end less at its
// start). Without both snapshots a delta is "Not recorded".
func Deltas(rows []dailyRow, st Stats, p OverviewParams, today string) map[string]Delta {
	out := map[string]Delta{"active": {}, "converted": {}}
	if p.Compare == "none" || p.Compare == "" {
		return out
	}
	days := periodDays[p.Period]
	end := parseDay(today)
	var ws, we time.Time
	switch p.Compare {
	case "previous":
		if days == 0 {
			return out
		}
		we, ws = end.AddDate(0, 0, -days), end.AddDate(0, 0, -2*days)
	case "year":
		if days == 0 {
			days = 365
		}
		we, ws = end.AddDate(-1, 0, 0), end.AddDate(-1, 0, -days)
	default:
		return out
	}
	snaps := snapshots(rows, p.Lane)
	if e, ok := snapshotAt(snaps, we); ok {
		v := st.Active - activeOf(e)
		out["active"] = Delta{Value: &v, Recorded: true}
		if s0, ok := snapshotAt(snaps, ws); ok {
			v := st.Converted - (e[StageConverted] - s0[StageConverted])
			out["converted"] = Delta{Value: &v, Recorded: true}
		}
	}
	return out
}
