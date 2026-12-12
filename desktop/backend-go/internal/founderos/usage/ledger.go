package usage

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The ledger views (M11-B07, B08): summary, breakdown, series, events and
// the LLM token view, over a day, week (from Monday) or calendar month in
// the workspace timezone. Whole UTC hours come from the rollups and any
// other span from the raw events, so every total equals the sum of its
// events. Unknown costs stay null and travel as unknown_count.

// Period is a ?period=&at= window.
type Period struct {
	Kind  string    `json:"kind"`
	At    string    `json:"at"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
	TZ    string    `json:"tz"`
	Label string    `json:"label"`
}

// PeriodKinds are the windows a view takes.
var PeriodKinds = []string{"day", "week", "month"}

// PeriodBounds is the window of kind holding the local date at, in loc.
func PeriodBounds(kind string, at time.Time, loc *time.Location) (time.Time, time.Time) {
	l := at.In(loc)
	day := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, loc)
	switch kind {
	case "day":
		return day, day.AddDate(0, 0, 1)
	case "week":
		off := (int(day.Weekday()) + 6) % 7 // Monday is 0
		start := day.AddDate(0, 0, -off)
		return start, start.AddDate(0, 0, 7)
	}
	start := time.Date(l.Year(), l.Month(), 1, 0, 0, 0, 0, loc)
	return start, start.AddDate(0, 1, 0)
}

func periodLabel(kind string, start, end time.Time) string {
	switch kind {
	case "day":
		return start.Format("Monday 2 January 2006")
	case "week":
		last := end.AddDate(0, 0, -1)
		if start.Month() == last.Month() {
			return fmt.Sprintf("%d to %s", start.Day(), last.Format("2 January 2006"))
		}
		return fmt.Sprintf("%s to %s", start.Format("2 January"), last.Format("2 January 2006"))
	}
	return start.Format("January 2006")
}

// ParsePeriod reads ?period=&at= (at is YYYY-MM-DD in the workspace
// timezone; default today).
func (s *Service) ParsePeriod(ctx context.Context, kind, at string) (Period, error) {
	if kind == "" {
		kind = "month"
	}
	if !contains(PeriodKinds, kind) {
		return Period{}, platform.BadRequest("invalid_period", "period is day, week or month.")
	}
	var loc *time.Location
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		loc = workspaceTZ(ctx, tx)
		return nil
	}); err != nil {
		return Period{}, err
	}
	when := s.now().In(loc)
	if at != "" {
		t, err := time.ParseInLocation("2006-01-02", at, loc)
		if err != nil {
			return Period{}, platform.BadRequest("invalid_at", "at is a date, YYYY-MM-DD.")
		}
		when = t.Add(12 * time.Hour)
	}
	start, end := PeriodBounds(kind, when, loc)
	return Period{Kind: kind, At: when.Format("2006-01-02"), Start: start, End: end, TZ: loc.String(), Label: periodLabel(kind, start, end)}, nil
}

// previous is the window of the same kind just before p.
func (p Period) previous() Period {
	loc := p.Start.Location()
	start, end := PeriodBounds(p.Kind, p.Start.Add(-12*time.Hour), loc)
	return Period{Kind: p.Kind, At: start.Format("2006-01-02"), Start: start, End: end, TZ: p.TZ, Label: periodLabel(p.Kind, start, end)}
}

func contains(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}

// Dimensions a view groups or filters by, and their columns in the union.
var dimColumn = map[string]string{
	"agent": "agent", "computer": "computer", "module": "module", "person": "person",
	"kind": "kind", "provider": "provider", "model": "model",
}

// Filters narrows a view: dimension -> key ("" means the key is absent).
type Filters map[string]string

type agg struct {
	key      *string
	bucket   *time.Time
	known    float64
	knownN   int
	unknownN int
	credits  float64
	hasCred  bool
	qty      float64
	units    []string
	n        int
	tIn      *int64
	tOut     *int64
	tCached  *int64
}

// money is the sums as Money. A window with no events at all has null
// cents and unknown_count 0 ("nothing recorded"): cents is null only when
// every event in it is unknown, which no events vacuously are.
func (a agg) money() Money {
	var cr *float64
	if a.hasCred {
		v := round4(a.credits)
		cr = &v
	}
	m := money(round4(a.known), a.knownN, a.unknownN, cr)
	if a.knownN == 0 {
		m.Cents = nil
	}
	return m
}

// aggregate sums the ledger over [from, to), grouped by dim (or not) and by
// bucket (hour, day, or none, in loc). Rollups cover whole UTC hours when
// both ends sit on one; otherwise raw events carry the whole window, so a
// half-hour timezone's edges are exact.
func aggregate(ctx context.Context, tx pgx.Tx, from, to time.Time, loc *time.Location, dim, bucket string, f Filters) ([]agg, error) {
	aligned := from.UTC().Truncate(time.Hour).Equal(from.UTC()) && to.UTC().Truncate(time.Hour).Equal(to.UTC())
	args := []any{from, to, aligned}
	where := []string{"TRUE"}
	for d, v := range f {
		col, ok := dimColumn[d]
		if !ok {
			continue
		}
		if v == "" {
			where = append(where, col+" IS NULL")
			continue
		}
		args = append(args, v)
		where = append(where, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	group := []string{}
	sel := []string{"NULL::text", "NULL::timestamp"}
	if dim != "" {
		sel[0] = dimColumn[dim]
		group = append(group, dimColumn[dim])
	}
	if bucket == "hour" || bucket == "day" {
		args = append(args, loc.String())
		sel[1] = fmt.Sprintf("date_trunc('%s', at AT TIME ZONE $%d::text)", bucket, len(args))
		group = append(group, "2")
	}
	q := `WITH src AS (
			SELECT hour AS at, kind, module, agent_id::text AS agent, computer_id::text AS computer, user_id AS person, provider, model, unit,
				known_cents::float8 AS known, (event_count - unknown_count) AS known_n, unknown_count AS unknown_n,
				credits::float8 AS credits, quantity::float8 AS qty, event_count AS n, tokens_in, tokens_out, tokens_cached
			FROM fos_usage_rollups WHERE $3 AND hour >= $1 AND hour < $2
			UNION ALL
			SELECT at, kind, module, agent_id::text, computer_id::text, user_id, provider, model, unit,
				coalesce(cost_cents, 0)::float8, (cost_cents IS NOT NULL)::int, (cost_cents IS NULL)::int,
				credits::float8, quantity::float8, 1, tokens_in, tokens_out, tokens_cached
			FROM fos_usage_events WHERE NOT $3 AND at >= $1 AND at < $2
		)
		SELECT ` + sel[0] + `, ` + sel[1] + `, coalesce(sum(known), 0), coalesce(sum(known_n), 0)::int, coalesce(sum(unknown_n), 0)::int,
			coalesce(sum(credits), 0), coalesce(bool_or(credits IS NOT NULL), false), coalesce(sum(qty), 0),
			array_remove(array_agg(DISTINCT unit), NULL), coalesce(sum(n), 0)::int,
			sum(tokens_in)::bigint, sum(tokens_out)::bigint, sum(tokens_cached)::bigint
		FROM src WHERE ` + strings.Join(where, " AND ")
	if len(group) > 0 {
		q += " GROUP BY " + strings.Join(group, ", ")
	}
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []agg
	for rows.Next() {
		var a agg
		var b *time.Time
		if err := rows.Scan(&a.key, &b, &a.known, &a.knownN, &a.unknownN, &a.credits, &a.hasCred, &a.qty, &a.units, &a.n,
			&a.tIn, &a.tOut, &a.tCached); err != nil {
			return nil, err
		}
		if b != nil {
			// date_trunc on a local timestamp: read it back in loc.
			t := time.Date(b.Year(), b.Month(), b.Day(), b.Hour(), 0, 0, 0, loc)
			a.bucket = &t
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// scopeFilters adds the member scope (§5.1: own spend only) to f and says
// which scope the view is in.
func scopeFilters(ctx context.Context, f Filters) (Filters, string) {
	out := Filters{}
	for k, v := range f {
		out[k] = v
	}
	sc, _ := platform.ScopeFrom(ctx)
	if sc.Actor == platform.ActorUser && !sc.Role.AtLeast(platform.RoleManager) {
		out["person"] = sc.UserID
		return out, "you"
	}
	return out, "workspace"
}

// KindLabels name the usage kinds (SPEC §6.12).
var KindLabels = map[string]string{
	"llm": "Models", "compute": "Compute", "apify": "Apify", "stt": "Speech to text",
	"storage": "Storage", "oe": "OptimalEngine", "other": "Other",
}

// ModuleLabels are the §7.3 sidebar names.
var ModuleLabels = map[string]string{
	"home": "Home", "chat": "Chat", "studio": "Studio", "lab": "Content Lab", "contentlab": "Content Lab", "funnel": "Funnel",
	"agents": "Agents", "skills": "Skills", "compute": "Compute", "brain": "Brain", "connections": "Connections",
	"usage": "Usage", "blueprint": "Blueprint", "settings": "Settings",
}

var noKey = map[string]string{
	"agent": "No agent", "computer": "No computer", "module": "No module", "person": "No person",
	"kind": "Other", "provider": "Provider not given", "model": "Model not given",
}

// labeler resolves keys to names at read (§6.2): agents, computers and
// people from their tables, deleted ones as "Deleted agent" or "Deleted
// computer".
type labeler struct {
	agents, computers, people map[string]string
	deleted                   map[string]bool
}

func newLabeler(ctx context.Context, tx pgx.Tx) (*labeler, error) {
	l := &labeler{agents: map[string]string{}, computers: map[string]string{}, people: map[string]string{}, deleted: map[string]bool{}}
	var has bool
	if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_agents') IS NOT NULL`).Scan(&has); err != nil {
		return nil, err
	}
	if has {
		rows, err := tx.Query(ctx, `SELECT id::text, name FROM fos_agents`)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, n string
			if err := rows.Scan(&id, &n); err != nil {
				rows.Close()
				return nil, err
			}
			l.agents[id] = n
		}
		rows.Close()
	}
	rows, err := tx.Query(ctx, `SELECT id::text, name, deleted_at IS NOT NULL FROM fos_computers`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, n string
		var del bool
		if err := rows.Scan(&id, &n, &del); err != nil {
			rows.Close()
			return nil, err
		}
		l.computers[id] = n
		if del {
			l.deleted["computer:"+id] = true
		}
	}
	rows.Close()
	rows, err = tx.Query(ctx, `SELECT u.id, coalesce(nullif(u.name, ''), u.email) FROM "user" u
		WHERE u.id IN (SELECT user_id FROM workspace_members WHERE workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
		   OR u.id IN (SELECT owner_id FROM workspaces WHERE id = nullif(current_setting('app.workspace_id', true), '')::uuid)`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var n *string
		if err := rows.Scan(&id, &n); err != nil {
			rows.Close()
			return nil, err
		}
		if n != nil {
			l.people[id] = *n
		}
	}
	rows.Close()
	return l, nil
}

// label is a key's name and whether its row was deleted.
func (l *labeler) label(dim string, key *string) (string, bool) {
	if key == nil {
		return noKey[dim], false
	}
	k := *key
	switch dim {
	case "agent":
		if n, ok := l.agents[k]; ok {
			return n, false
		}
		return "Deleted agent", true
	case "computer":
		if n, ok := l.computers[k]; ok && !l.deleted["computer:"+k] {
			return n, false
		}
		return "Deleted computer", true
	case "person":
		if n, ok := l.people[k]; ok {
			return n, false
		}
		return "Former member", false
	case "kind":
		if n, ok := KindLabels[k]; ok {
			return n, false
		}
	case "module":
		if n, ok := ModuleLabels[k]; ok {
			return n, false
		}
	}
	return k, false
}

// ---- GET /summary ----

// KindRow is one kind in a summary.
type KindRow struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
	Money
	Quantity *float64 `json:"quantity"`
	Unit     *string  `json:"unit"`
}

// Summary is GET /summary.
type Summary struct {
	Period        Period         `json:"period"`
	Scope         string         `json:"scope"`
	Total         Money          `json:"total"`
	Previous      Money          `json:"previous"`
	ByKind        []KindRow      `json:"by_kind"`
	BudgetsAtRisk []BudgetStatus `json:"budgets_at_risk"`
}

func qtyUnit(a agg) (*float64, *string) {
	if len(a.units) != 1 {
		return nil, nil
	}
	q, u := round4(a.qty), a.units[0]
	return &q, &u
}

// Summary is the period's total, the previous period's, the split by kind
// and the budgets at or over their alert level.
func (s *Service) Summary(ctx context.Context, p Period) (Summary, error) {
	f, scope := scopeFilters(ctx, nil)
	out := Summary{Period: p, Scope: scope, ByKind: []KindRow{}, BudgetsAtRisk: []BudgetStatus{}}
	loc := p.Start.Location()
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tot, err := aggregate(ctx, tx, p.Start, p.End, loc, "", "", f)
		if err != nil {
			return err
		}
		out.Total = tot[0].money()
		prev := p.previous()
		pt, err := aggregate(ctx, tx, prev.Start, prev.End, loc, "", "", f)
		if err != nil {
			return err
		}
		out.Previous = pt[0].money()
		kinds, err := aggregate(ctx, tx, p.Start, p.End, loc, "kind", "", f)
		if err != nil {
			return err
		}
		for _, k := range kinds {
			key := ""
			if k.key != nil {
				key = *k.key
			}
			q, u := qtyUnit(k)
			out.ByKind = append(out.ByKind, KindRow{Kind: key, Label: KindLabels[key], Money: k.money(), Quantity: q, Unit: u})
		}
		sort.Slice(out.ByKind, func(i, j int) bool { return out.ByKind[i].KnownCents > out.ByKind[j].KnownCents })
		return nil
	})
	if err != nil {
		return out, err
	}
	bs, err := s.ListBudgets(ctx)
	if err != nil {
		return out, err
	}
	for _, b := range bs {
		if b.Level != LevelOK {
			out.BudgetsAtRisk = append(out.BudgetsAtRisk, b)
		}
	}
	return out, nil
}

// ---- GET /breakdown ----

// BreakdownRow is one key of a dimension.
type BreakdownRow struct {
	Key     *string `json:"key"`
	Label   string  `json:"label"`
	Deleted bool    `json:"deleted"`
	Money
	SharePct *float64   `json:"share_pct"`
	Quantity *float64   `json:"quantity"`
	Unit     *string    `json:"unit"`
	Daily    []*float64 `json:"daily"`
}

// Breakdown is GET /breakdown.
type Breakdown struct {
	Period Period         `json:"period"`
	Scope  string         `json:"scope"`
	By     string         `json:"by"`
	Bucket string         `json:"bucket"`
	Rows   []BreakdownRow `json:"rows"`
	Total  Money          `json:"total"`
}

// Dims a breakdown takes.
var BreakdownDims = []string{"agent", "computer", "module", "person", "kind", "provider", "model"}

// buckets lists the period's bucket starts: hours for a day, days otherwise.
func buckets(p Period) (string, []time.Time) {
	loc := p.Start.Location()
	var out []time.Time
	if p.Kind == "day" {
		for t := p.Start; t.Before(p.End); t = t.Add(time.Hour) {
			l := t.In(loc)
			out = append(out, time.Date(l.Year(), l.Month(), l.Day(), l.Hour(), 0, 0, 0, loc))
		}
		return "hour", out
	}
	for t := p.Start; t.Before(p.End); t = t.AddDate(0, 0, 1) {
		out = append(out, t)
	}
	return "day", out
}

func bucketKey(t time.Time) string { return t.Format("2006-01-02T15") }

// Breakdown splits the period by one dimension, with each key's share, its
// trend per bucket and its not-reported count.
func (s *Service) Breakdown(ctx context.Context, p Period, by string, filters Filters) (Breakdown, error) {
	if !contains(BreakdownDims, by) {
		return Breakdown{}, platform.BadRequest("invalid_by", "by is agent, computer, module, person, kind, provider or model.")
	}
	f, scope := scopeFilters(ctx, filters)
	bucket, starts := buckets(p)
	out := Breakdown{Period: p, Scope: scope, By: by, Bucket: bucket, Rows: []BreakdownRow{}}
	loc := p.Start.Location()
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tot, err := aggregate(ctx, tx, p.Start, p.End, loc, "", "", f)
		if err != nil {
			return err
		}
		out.Total = tot[0].money()
		rows, err := aggregate(ctx, tx, p.Start, p.End, loc, by, "", f)
		if err != nil {
			return err
		}
		trend, err := aggregate(ctx, tx, p.Start, p.End, loc, by, bucket, f)
		if err != nil {
			return err
		}
		perKey := map[string]map[string]agg{}
		for _, a := range trend {
			k := "\x00"
			if a.key != nil {
				k = *a.key
			}
			if perKey[k] == nil {
				perKey[k] = map[string]agg{}
			}
			if a.bucket != nil {
				perKey[k][bucketKey(*a.bucket)] = a
			}
		}
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		for _, a := range rows {
			label, deleted := l.label(by, a.key)
			m := a.money()
			q, u := qtyUnit(a)
			r := BreakdownRow{Key: a.key, Label: label, Deleted: deleted, Money: m, Quantity: q, Unit: u, Daily: make([]*float64, len(starts))}
			if out.Total.Cents != nil && out.Total.KnownCents > 0 {
				v := round4(m.KnownCents / out.Total.KnownCents * 100)
				r.SharePct = &v
			}
			k := "\x00"
			if a.key != nil {
				k = *a.key
			}
			for i, st := range starts {
				if b, ok := perKey[k][bucketKey(st)]; ok {
					r.Daily[i] = b.money().Cents
				} else {
					zero := 0.0
					r.Daily[i] = &zero
				}
			}
			out.Rows = append(out.Rows, r)
		}
		return nil
	})
	sort.SliceStable(out.Rows, func(i, j int) bool {
		if out.Rows[i].KnownCents != out.Rows[j].KnownCents {
			return out.Rows[i].KnownCents > out.Rows[j].KnownCents
		}
		return out.Rows[i].UnknownCount > out.Rows[j].UnknownCount
	})
	return out, err
}

// ---- GET /series ----

// SeriesBucket is one bucket of a series: cents per key, null when every
// event in it is unknown. A key with no events is absent.
type SeriesBucket struct {
	Start  time.Time           `json:"start"`
	Values map[string]*float64 `json:"values"`
}

// Series is GET /series.
type Series struct {
	Period  Period         `json:"period"`
	Scope   string         `json:"scope"`
	By      string         `json:"by"`
	Bucket  string         `json:"bucket"`
	Keys    []SeriesKey    `json:"keys"`
	Buckets []SeriesBucket `json:"buckets"`
}

// SeriesKey names a series key.
type SeriesKey struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// Series is spend per bucket by kind or module.
func (s *Service) Series(ctx context.Context, p Period, by, bucket string) (Series, error) {
	if by == "" {
		by = "kind"
	}
	if by != "kind" && by != "module" {
		return Series{}, platform.BadRequest("invalid_by", "by is kind or module.")
	}
	defBucket, starts := buckets(p)
	if bucket == "" {
		bucket = defBucket
	}
	if bucket != "hour" && bucket != "day" {
		return Series{}, platform.BadRequest("invalid_bucket", "bucket is hour or day.")
	}
	if bucket != defBucket {
		starts = nil
		loc := p.Start.Location()
		step := func(t time.Time) time.Time { return t.Add(time.Hour) }
		if bucket == "day" {
			step = func(t time.Time) time.Time { return t.AddDate(0, 0, 1) }
		}
		for t := p.Start; t.Before(p.End); t = step(t) {
			l := t.In(loc)
			starts = append(starts, time.Date(l.Year(), l.Month(), l.Day(), l.Hour(), 0, 0, 0, loc))
		}
	}
	f, scope := scopeFilters(ctx, nil)
	out := Series{Period: p, Scope: scope, By: by, Bucket: bucket, Keys: []SeriesKey{}, Buckets: []SeriesBucket{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := aggregate(ctx, tx, p.Start, p.End, p.Start.Location(), by, bucket, f)
		if err != nil {
			return err
		}
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		vals := map[string]map[string]*float64{}
		seen := map[string]bool{}
		for _, a := range rows {
			k := "none"
			if a.key != nil {
				k = *a.key
			}
			if !seen[k] {
				seen[k] = true
				label, _ := l.label(by, a.key)
				out.Keys = append(out.Keys, SeriesKey{Key: k, Label: label})
			}
			if a.bucket == nil {
				continue
			}
			bk := bucketKey(*a.bucket)
			if vals[bk] == nil {
				vals[bk] = map[string]*float64{}
			}
			vals[bk][k] = a.money().Cents
		}
		for _, st := range starts {
			v := vals[bucketKey(st)]
			if v == nil {
				v = map[string]*float64{}
			}
			out.Buckets = append(out.Buckets, SeriesBucket{Start: st, Values: v})
		}
		sort.Slice(out.Keys, func(i, j int) bool { return out.Keys[i].Key < out.Keys[j].Key })
		return nil
	})
	return out, err
}

// ---- GET /events ----

// EventRow is one fos_usage_events row with its names resolved.
type EventRow struct {
	ID           string    `json:"id"`
	At           time.Time `json:"at"`
	Kind         string    `json:"kind"`
	Quantity     float64   `json:"quantity"`
	Unit         string    `json:"unit"`
	CostCents    *float64  `json:"cost_cents"`
	Credits      *float64  `json:"credits"`
	AgentID      *string   `json:"agent_id"`
	ComputerID   *string   `json:"computer_id"`
	Module       *string   `json:"module"`
	UserID       *string   `json:"user_id"`
	JobID        *string   `json:"job_id"`
	Provider     *string   `json:"provider"`
	ProviderRef  *string   `json:"provider_ref"`
	Model        *string   `json:"model"`
	TokensIn     *int64    `json:"tokens_in"`
	TokensOut    *int64    `json:"tokens_out"`
	TokensCached *int64    `json:"tokens_cached"`
	Labels       struct {
		Agent    *string `json:"agent"`
		Computer *string `json:"computer"`
		Person   *string `json:"person"`
		Module   *string `json:"module"`
	} `json:"labels"`
	SourceHref *string `json:"source_href"`
}

// EventPage is GET /events.
type EventPage struct {
	Items      []EventRow `json:"items"`
	NextCursor *string    `json:"next_cursor"`
}

const eventCols = `id::text, at, kind, quantity::float8, unit, cost_cents::float8, credits::float8, agent_id::text, computer_id::text,
	module, user_id, job_id::text, provider, provider_ref, model, tokens_in, tokens_out, tokens_cached`

func eventWhere(p Period, f Filters, args []any) ([]string, []any) {
	args = append(args, p.Start, p.End)
	where := []string{fmt.Sprintf("at >= $%d AND at < $%d", len(args)-1, len(args))}
	cols := map[string]string{"agent": "agent_id::text", "computer": "computer_id::text", "module": "module", "person": "user_id",
		"kind": "kind", "provider": "provider", "model": "model"}
	keys := make([]string, 0, len(f))
	for k := range f {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, d := range keys {
		col, ok := cols[d]
		if !ok {
			continue
		}
		if f[d] == "" {
			where = append(where, col+" IS NULL")
			continue
		}
		args = append(args, f[d])
		where = append(where, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	return where, args
}

func scanEvent(row pgx.Row) (EventRow, error) {
	var e EventRow
	err := row.Scan(&e.ID, &e.At, &e.Kind, &e.Quantity, &e.Unit, &e.CostCents, &e.Credits, &e.AgentID, &e.ComputerID,
		&e.Module, &e.UserID, &e.JobID, &e.Provider, &e.ProviderRef, &e.Model, &e.TokensIn, &e.TokensOut, &e.TokensCached)
	return e, err
}

// Events pages the period's events, newest first, with any dimension filter.
func (s *Service) Events(ctx context.Context, p Period, filters Filters, limit int, cursor string) (EventPage, error) {
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	if limit > platform.MaxLimit {
		limit = platform.MaxLimit
	}
	f, _ := scopeFilters(ctx, filters)
	out := EventPage{Items: []EventRow{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		where, args := eventWhere(p, f, nil)
		if cursor != "" {
			var cur struct {
				At time.Time `json:"t"`
				ID string    `json:"i"`
			}
			if err := platform.DecodeCursor(cursor, &cur); err != nil {
				return platform.BadRequest("invalid_cursor", "The cursor isn't valid.")
			}
			args = append(args, cur.At, cur.ID)
			where = append(where, fmt.Sprintf("(at, id::text) < ($%d, $%d)", len(args)-1, len(args)))
		}
		args = append(args, limit+1)
		rows, err := tx.Query(ctx, `SELECT `+eventCols+` FROM fos_usage_events WHERE `+strings.Join(where, " AND ")+
			fmt.Sprintf(` ORDER BY at DESC, id::text DESC LIMIT $%d`, len(args)), args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			e, err := scanEvent(rows)
			if err != nil {
				rows.Close()
				return err
			}
			out.Items = append(out.Items, e)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(out.Items) > limit {
			last := out.Items[limit-1]
			c := platform.EncodeCursor(map[string]any{"t": last.At, "i": last.ID})
			out.NextCursor = &c
			out.Items = out.Items[:limit]
		}
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		for i := range out.Items {
			e := &out.Items[i]
			if e.AgentID != nil {
				n, _ := l.label("agent", e.AgentID)
				e.Labels.Agent = &n
			}
			if e.ComputerID != nil {
				n, del := l.label("computer", e.ComputerID)
				e.Labels.Computer = &n
				if !del {
					h := "/compute/" + *e.ComputerID
					e.SourceHref = &h
				}
			}
			if e.UserID != nil {
				n, _ := l.label("person", e.UserID)
				e.Labels.Person = &n
			}
			if e.Module != nil {
				n, _ := l.label("module", e.Module)
				e.Labels.Module = &n
			}
			if e.SourceHref == nil && e.AgentID != nil {
				h := "/agents?agent=" + *e.AgentID
				e.SourceHref = &h
			}
		}
		return nil
	})
	return out, err
}

// ---- GET /llm ----

// LLMRow is one model, agent, module or person.
type LLMRow struct {
	Key          *string  `json:"key"`
	Label        string   `json:"label"`
	Calls        int      `json:"calls"`
	TokensIn     *int64   `json:"tokens_in"`
	TokensOut    *int64   `json:"tokens_out"`
	TokensCached *int64   `json:"tokens_cached"`
	Cents        *float64 `json:"cents"`
	KnownCents   float64  `json:"known_cents"`
	UnknownCount int      `json:"unknown_count"`
	SharePct     *float64 `json:"share_pct"`
}

// TokenBucket is the tokens in one bucket.
type TokenBucket struct {
	Start        time.Time `json:"start"`
	TokensIn     *int64    `json:"tokens_in"`
	TokensOut    *int64    `json:"tokens_out"`
	TokensCached *int64    `json:"tokens_cached"`
}

// LLM is GET /llm.
type LLM struct {
	Period         Period        `json:"period"`
	Scope          string        `json:"scope"`
	By             string        `json:"by"`
	Bucket         string        `json:"bucket"`
	Rows           []LLMRow      `json:"rows"`
	Total          Money         `json:"total"`
	UnpricedModels []string      `json:"unpriced_models"`
	Buckets        []TokenBucket `json:"buckets"`
	Note           string        `json:"note"`
}

// StudioTokensNote is the Models screen's note (§6.6).
const StudioTokensNote = "Studio workers use a Claude subscription. Their tokens aren't counted here."

// LLM is token use and cost by model, agent, module or person, with the
// models that have no price ("Price not set").
func (s *Service) LLM(ctx context.Context, p Period, by string) (LLM, error) {
	if by == "" {
		by = "model"
	}
	if by != "model" && by != "agent" && by != "module" && by != "person" {
		return LLM{}, platform.BadRequest("invalid_by", "by is model, agent, module or person.")
	}
	f, scope := scopeFilters(ctx, Filters{"kind": "llm"})
	bucket, starts := buckets(p)
	out := LLM{Period: p, Scope: scope, By: by, Bucket: bucket, Rows: []LLMRow{}, UnpricedModels: []string{}, Buckets: []TokenBucket{}, Note: StudioTokensNote}
	loc := p.Start.Location()
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tot, err := aggregate(ctx, tx, p.Start, p.End, loc, "", "", f)
		if err != nil {
			return err
		}
		out.Total = tot[0].money()
		rows, err := aggregate(ctx, tx, p.Start, p.End, loc, by, "", f)
		if err != nil {
			return err
		}
		l, err := newLabeler(ctx, tx)
		if err != nil {
			return err
		}
		for _, a := range rows {
			label, _ := l.label(by, a.key)
			m := a.money()
			r := LLMRow{Key: a.key, Label: label, Calls: a.n, TokensIn: a.tIn, TokensOut: a.tOut, TokensCached: a.tCached,
				Cents: m.Cents, KnownCents: m.KnownCents, UnknownCount: m.UnknownCount}
			if out.Total.Cents != nil && out.Total.KnownCents > 0 {
				v := round4(m.KnownCents / out.Total.KnownCents * 100)
				r.SharePct = &v
			}
			out.Rows = append(out.Rows, r)
		}
		sort.SliceStable(out.Rows, func(i, j int) bool { return out.Rows[i].Calls > out.Rows[j].Calls })
		models, err := aggregate(ctx, tx, p.Start, p.End, loc, "model", "", f)
		if err != nil {
			return err
		}
		for _, a := range models {
			if a.unknownN > 0 && a.key != nil {
				out.UnpricedModels = append(out.UnpricedModels, *a.key)
			}
		}
		sort.Strings(out.UnpricedModels)
		series, err := aggregate(ctx, tx, p.Start, p.End, loc, "", bucket, f)
		if err != nil {
			return err
		}
		byBucket := map[string]agg{}
		for _, a := range series {
			if a.bucket != nil {
				byBucket[bucketKey(*a.bucket)] = a
			}
		}
		for _, st := range starts {
			a := byBucket[bucketKey(st)]
			out.Buckets = append(out.Buckets, TokenBucket{Start: st, TokensIn: a.tIn, TokensOut: a.tOut, TokensCached: a.tCached})
		}
		return nil
	})
	return out, err
}
