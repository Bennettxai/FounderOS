package burn

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

// PassEvery is the incremental pass's interval; ReadEvery is the most often
// opening Usage reads again.
const (
	PassEvery = 5 * time.Minute
	ReadEvery = time.Minute
)

// Service is burn on one install.
type Service struct {
	d     *platform.Deps
	Store *Store
	// Reporters mints and revokes reporter tokens (compute's machine tokens).
	Reporters Reporters
	// Now is the clock (tests set it).
	Now func() time.Time

	mu       sync.Mutex
	env      Env
	reader   *Reader
	local    localState
	passMu   sync.Mutex
	lastPass time.Time
	started  bool
	pushes   map[string]time.Time
}

// localState is the last local pass, for Sources checked. It holds no path.
type localState struct {
	ws         uuid.UUID
	pass       *Pass
	err        string
	backfilled bool
}

type svcKey struct{}

// From returns burn's service on d (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	return nil
}

// Attach creates burn's service on d from the process environment and
// registers the GladOS usage import (W04-11, W09-63).
func Attach(d *platform.Deps) *Service {
	if s := From(d); s != nil {
		return s
	}
	s := &Service{d: d, Store: &Store{d: d}, Now: d.Now, pushes: map[string]time.Time{}}
	s.Reporters = computeReporters{d: d}
	s.SetEnv(LoadEnv(os.Getenv))
	d.Provide(svcKey{}, s)
	importglados.Register("usage", ImportGladOS)
	return s
}

// SetEnv replaces the environment (tests) and resets the local reader.
func (s *Service) SetEnv(e Env) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.env = e
	s.reader = NewReader(e.Sources)
	s.reader.Now = s.now
	s.local = localState{}
	s.lastPass = time.Time{}
	for _, p := range e.Problems {
		if s.d != nil && s.d.Log != nil {
			s.d.Log.Warn("fos burn: " + p)
		}
	}
}

// Env is the current environment.
func (s *Service) Env() Env {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.env
}

// Reader is the local reader (tests).
func (s *Service) Reader() *Reader {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reader
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// ---- local reading (W04 §3.2) ----

// LocalReason says why this host's transcripts aren't read ("" when they are).
func (s *Service) LocalReason() string {
	e := s.Env()
	switch {
	case !e.OperatorMode:
		return "This server isn't on this Mac in local operator mode, so it reads no local transcripts. Machines push their readings instead."
	case e.Off:
		return "FOS_USAGE_SOURCES is off, so this Mac's transcripts aren't read."
	case len(e.Sources) == 0:
		return "FOS_USAGE_SOURCES names no folder to read."
	}
	return ""
}

// LocalWorkspace is the one workspace local readings attach to:
// FOS_USAGE_WORKSPACE, else the install operator's oldest workspace that
// isn't a demo. Never a demo workspace.
func (s *Service) LocalWorkspace(ctx context.Context) (uuid.UUID, bool, error) {
	if s.LocalReason() != "" || s.d.DB == nil {
		return uuid.Nil, false, nil
	}
	e := s.Env()
	var cands []uuid.UUID
	if e.Workspace != "" {
		id, err := uuid.Parse(e.Workspace)
		if err != nil {
			return uuid.Nil, false, nil
		}
		cands = []uuid.UUID{id}
	} else {
		rows, err := s.d.DB.Query(ctx, `SELECT id FROM workspaces w WHERE fos_is_operator(w.owner_id) ORDER BY w.created_at, w.id`)
		if err != nil {
			return uuid.Nil, false, err
		}
		cands, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return uuid.Nil, false, err
		}
	}
	for _, ws := range cands {
		var exists, demo bool
		err := s.d.Tx(platform.JobScope(ctx, ws, "burn.local"), func(ctx context.Context, tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspaces WHERE id = $1)`, ws).Scan(&exists); err != nil {
				return err
			}
			var err error
			demo, err = IsDemo(ctx, tx, ws)
			return err
		})
		if err != nil {
			return uuid.Nil, false, err
		}
		if exists && !demo {
			return ws, true, nil
		}
	}
	return uuid.Nil, false, nil
}

// ReadLocal runs one pass over this host's folders and folds it into the
// local workspace. It returns false when local reading is off.
func (s *Service) ReadLocal(ctx context.Context) (bool, error) {
	ws, ok, err := s.LocalWorkspace(ctx)
	if err != nil || !ok {
		return false, err
	}
	s.passMu.Lock()
	defer s.passMu.Unlock()
	jctx := platform.JobScope(ctx, ws, "burn.local")
	var loc *time.Location
	if err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		loc = workspaceLoc(ctx, tx)
		return nil
	}); err != nil {
		return true, err
	}
	r := s.Reader()
	p := r.Pass(loc)
	e := s.Env()
	key := MachineKey{Source: SourceLocal, Name: e.Machine}
	src := p.Sources
	_, _, err = s.Store.Fold(jctx, key, &src, p.Rows, p.ReadAt)
	if err == nil && p.CoveredFrom != "" {
		err = s.Store.Cover(jctx, key, p.CoveredFrom)
	}
	if err == nil {
		for plan, ws := range p.Windows {
			if err = s.Store.SetLimits(jctx, key, plan, ws, p.ReadAt); err != nil {
				break
			}
		}
	}
	s.mu.Lock()
	s.local = localState{ws: ws, pass: &p, backfilled: true}
	if err != nil {
		s.local.err = "The last local read couldn't be saved."
	}
	s.lastPass = s.now()
	s.mu.Unlock()
	if err != nil {
		s.d.Log.Warn("fos burn: local fold failed", "err", err)
		_ = s.Store.MarkError(jctx, key, &src, p.ReadAt, "The last local read couldn't be saved.")
	}
	return true, err
}

// MaybeRead runs a local pass when the last one is over a minute old and
// the backfill is done (opening Usage, W04 §3.1). It never waits behind a
// running pass.
func (s *Service) MaybeRead(ctx context.Context, ws uuid.UUID) {
	s.mu.Lock()
	due := s.local.backfilled && s.local.ws == ws && s.now().Sub(s.lastPass) >= ReadEvery
	s.mu.Unlock()
	if !due {
		return
	}
	if !s.passMu.TryLock() {
		return
	}
	s.passMu.Unlock()
	if _, err := s.ReadLocal(ctx); err != nil {
		s.d.Log.Warn("fos burn: local read", "err", err)
	}
}

// Start runs the backfill once in the background, then a pass every five
// minutes, until ctx ends.
func (s *Service) Start(ctx context.Context) {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return
	}
	s.started = true
	s.mu.Unlock()
	go func() {
		if _, err := s.ReadLocal(ctx); err != nil {
			s.d.Log.Warn("fos burn: backfill", "err", err)
		}
		t := time.NewTicker(PassEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if _, err := s.ReadLocal(ctx); err != nil {
					s.d.Log.Warn("fos burn: pass", "err", err)
				}
			}
		}
	}()
}

// ---- reads ----

func (s *Service) today(loc *time.Location) Day { return DayIn(s.now(), loc) }

// Year is GET /usage/burn/year.
func (s *Service) Year(ctx context.Context, end string) (Year, error) {
	var out Year
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		loc := workspaceLoc(ctx, tx)
		today := s.today(loc)
		if end == "" || end > today {
			end = today
		}
		if _, ok := ParseDay(end); !ok {
			return platform.BadRequest("invalid_end", "end is a date, YYYY-MM-DD.")
		}
		y, err := s.yearTx(ctx, tx, end)
		out = y
		return err
	})
	return out, err
}

func (s *Service) yearTx(ctx context.Context, tx pgx.Tx, end Day) (Year, error) {
	start := YearStart(end)
	ms, err := loadMachines(ctx, tx, s.now())
	if err != nil {
		return Year{}, err
	}
	rows, err := loadDayTotals(ctx, tx, start, end)
	if err != nil {
		return Year{}, err
	}
	byDay := map[Day]int64{}
	plans := map[string]bool{}
	for _, r := range dedupe(rows) {
		byDay[r.Day] += r.Burn
		if r.Burn > 0 {
			plans[r.Plan] = true
		}
	}
	var covered *Day
	var readAt *time.Time
	for _, m := range ms {
		if m.CoveredFrom != nil && (covered == nil || *m.CoveredFrom < *covered) {
			c := *m.CoveredFrom
			covered = &c
		}
		if m.LastReadAt != nil && (readAt == nil || m.LastReadAt.After(*readAt)) {
			t := *m.LastReadAt
			readAt = &t
		}
		if m.Sources.Claude {
			plans[PlanClaude] = true
		}
		if m.Sources.Codex {
			plans[PlanCodex] = true
		}
	}
	g := BuildYear(end, covered, byDay)
	y := Year{End: end, Start: start, WeekStart: "monday", Days: g.Days, Thresholds: g.Thresholds, Stats: g.Stats,
		Machines: len(ms), Plans: sortedPlans(plans), ReadAt: readAt}
	switch {
	case len(ms) == 0:
		y.State = StateNotConfigured
	case g.Stats.ActiveDays == 0:
		y.State = StateEmpty
	default:
		y.State = StateReady
	}
	y.Footnote = Footnote(y.Plans, len(ms))
	return y, nil
}

// ParseWindow reads ?window=7d|30d.
func ParseWindow(w string) (int, error) {
	switch w {
	case "", "7d":
		return 7, nil
	case "30d":
		return 30, nil
	}
	return 0, platform.BadRequest("invalid_window", "window is 7d or 30d.")
}

// Summary is GET /usage/burn.
func (s *Service) Summary(ctx context.Context, window string) (Summary, error) {
	n, err := ParseWindow(window)
	if err != nil {
		return Summary{}, err
	}
	var out Summary
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		loc := workspaceLoc(ctx, tx)
		now := s.now()
		to := DayIn(now, loc)
		from := AddDays(to, -(n - 1))
		ms, err := loadMachines(ctx, tx, now)
		if err != nil {
			return err
		}
		rows, err := loadRows(ctx, tx, from, to)
		if err != nil {
			return err
		}
		limits, err := loadLimits(ctx, tx, now)
		if err != nil {
			return err
		}
		out = BuildSummary(fmt.Sprintf("%dd", n), from, to, ms, dedupe(rows), limits)
		return nil
	})
	return out, err
}

// BuildSummary is the pure summary over deduped rows (W04-13).
func BuildSummary(window string, from, to Day, ms []machineRow, rows []rawRow, limits []Limit) Summary {
	out := Summary{Window: window, From: from, To: to, Series: []SeriesPoint{}, ByPlanDaily: []PlanDay{}, ByLane: []LaneBurn{},
		ByModel: []ModelBurn{}, Limits: limits, Plans: []PlanCard{}}
	if out.Limits == nil {
		out.Limits = []Limit{}
	}
	reported := map[string]bool{}
	planMachines := map[string]map[string]bool{}
	var readAt *time.Time
	for _, m := range ms {
		if m.Sources.Claude {
			reported[PlanClaude] = true
		}
		if m.Sources.Codex {
			reported[PlanCodex] = true
		}
		if m.LastReadAt != nil && (readAt == nil || m.LastReadAt.After(*readAt)) {
			t := *m.LastReadAt
			readAt = &t
		}
	}
	out.ReadAt = readAt
	perDay := map[Day]int64{}
	perPlanDay := map[string]map[Day]int64{PlanClaude: {}, PlanCodex: {}}
	perLane := map[string]int64{}
	type mk struct{ plan, model string }
	perModel := map[mk]int64{}
	perMachine := map[string]int64{}
	machinesSeen := map[string]bool{}
	var total int64
	for _, r := range rows {
		reported[r.Plan] = true
		perDay[r.Day] += r.Burn
		perPlanDay[r.Plan][r.Day] += r.Burn
		perLane[r.Lane] += r.Burn
		model := r.Model
		if model == "" {
			model = r.Plan
		}
		perModel[mk{r.Plan, model}] += r.Burn
		perMachine[r.machine] += r.Burn
		machinesSeen[strings.ToLower(r.machine)] = true
		if planMachines[r.Plan] == nil {
			planMachines[r.Plan] = map[string]bool{}
		}
		planMachines[r.Plan][strings.ToLower(r.machine)] = true
		total += r.Burn
	}
	out.Machines = len(machinesSeen)
	anyReported := len(ms) > 0
	for d := from; d <= to; d = AddDays(d, 1) {
		p := SeriesPoint{Day: d}
		if anyReported {
			v := perDay[d]
			p.Burn = &v
		}
		out.Series = append(out.Series, p)
		pd := PlanDay{Day: d}
		if reported[PlanClaude] {
			v := perPlanDay[PlanClaude][d]
			pd.Claude = &v
		}
		if reported[PlanCodex] {
			v := perPlanDay[PlanCodex][d]
			pd.Codex = &v
		}
		out.ByPlanDaily = append(out.ByPlanDaily, pd)
	}
	if anyReported {
		out.Total = &total
		t := perDay[to]
		out.Today = &t
		for _, l := range parse.Lanes {
			if l == parse.LaneUnknown && perLane[l] == 0 {
				continue
			}
			out.ByLane = append(out.ByLane, LaneBurn{Lane: l, Label: parse.LaneLabel[l], Burn: perLane[l]})
		}
	}
	for k, b := range perModel {
		if b <= 0 {
			continue
		}
		m := ModelBurn{Plan: k.plan, Model: k.model, Burn: b}
		if total > 0 {
			v := float64(int(float64(b)/float64(total)*1000+0.5)) / 10
			m.SharePct = &v
		}
		out.ByModel = append(out.ByModel, m)
	}
	sort.Slice(out.ByModel, func(i, j int) bool {
		if out.ByModel[i].Burn != out.ByModel[j].Burn {
			return out.ByModel[i].Burn > out.ByModel[j].Burn
		}
		return out.ByModel[i].Model < out.ByModel[j].Model
	})
	var top string
	var topBurn int64
	for name, b := range perMachine {
		if b > topBurn || (b == topBurn && name < top) {
			top, topBurn = name, b
		}
	}
	if topBurn > 0 {
		out.TopMachine = &top
	}
	for _, p := range Plans {
		c := PlanCard{Plan: p, Label: PlanLabel[p], Reported: reported[p], Machines: len(planMachines[p]), Sparkline: []*int64{}}
		if c.Reported {
			var sum int64
			for d := from; d <= to; d = AddDays(d, 1) {
				v := perPlanDay[p][d]
				sum += v
				c.Sparkline = append(c.Sparkline, &v)
			}
			c.Burn = &sum
			t := perPlanDay[p][to]
			c.Today = &t
		} else {
			for d := from; d <= to; d = AddDays(d, 1) {
				c.Sparkline = append(c.Sparkline, nil)
			}
		}
		out.Plans = append(out.Plans, c)
	}
	switch {
	case len(ms) == 0:
		out.State = StateNotConfigured
	case total == 0:
		out.State = StateEmpty
	default:
		out.State = StateReady
	}
	return out
}

// Raw is GET /usage/burn/raw: every stored row of the last days days.
func (s *Service) Raw(ctx context.Context, days int) ([]Row, error) {
	if days <= 0 {
		days = KeepDays
	}
	if days > KeepDays {
		return nil, platform.BadRequest("invalid_days", fmt.Sprintf("days is 1 to %d.", KeepDays))
	}
	out := []Row{}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		loc := workspaceLoc(ctx, tx)
		to := s.today(loc)
		rows, err := loadRows(ctx, tx, AddDays(to, -(days-1)), to)
		if err != nil {
			return err
		}
		for _, r := range rows {
			out = append(out, r.Row)
		}
		return nil
	})
	return out, err
}

// Sources is GET /usage/burn/sources: what was checked, never a path.
func (s *Service) Sources(ctx context.Context) (Sources, error) {
	sc, _ := platform.ScopeFrom(ctx)
	out := Sources{Machines: []MachineInfo{}, Reporters: []Reporter{}}
	out.Local = s.localInfo(ctx, sc.WorkspaceID)
	var ms []machineRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ms, err = loadMachines(ctx, tx, s.now())
		return err
	})
	if err != nil {
		return out, err
	}
	pushes := map[uuid.UUID]*time.Time{}
	for _, m := range ms {
		out.Machines = append(out.Machines, m.MachineInfo)
		if m.machineID != nil && m.LastReadAt != nil {
			if cur := pushes[*m.machineID]; cur == nil || m.LastReadAt.After(*cur) {
				t := *m.LastReadAt
				pushes[*m.machineID] = &t
			}
		}
	}
	reps, err := s.Reporters.List(ctx)
	var pe *platform.Error
	switch {
	case err == nil:
		out.ReportersState = StateReady
		for _, r := range reps {
			r.LastPushAt = pushes[r.ID]
			r.Stale = r.LastPushAt == nil || s.now().Sub(*r.LastPushAt) > StaleAfter
			out.Reporters = append(out.Reporters, r)
		}
	case errors.As(err, &pe) && pe.Code == "not_configured":
		// Only a server without Compute's machine registry lands here; the
		// usage_reporter role itself is always there since CR11.
		out.ReportersState, out.ReportersNote = StateNotConfigured, pe.Message
	default:
		return out, err
	}
	return out, nil
}

func (s *Service) localInfo(ctx context.Context, ws uuid.UUID) LocalInfo {
	info := LocalInfo{Claude: "off", Codex: "off"}
	if reason := s.LocalReason(); reason != "" {
		info.Reason = reason
		return info
	}
	lws, ok, err := s.LocalWorkspace(ctx)
	if err != nil || !ok || lws != ws {
		info.Reason = "This server reads its own Mac's transcripts into one workspace, and it isn't this one."
		return info
	}
	info.Enabled = true
	s.mu.Lock()
	st := s.local
	e := s.env
	s.mu.Unlock()
	for _, src := range e.Sources {
		state := "not_found"
		if st.pass != nil && st.pass.Found[src.Plan] {
			state = "found"
		}
		if st.pass == nil {
			state = "not_read"
		}
		if src.Plan == PlanClaude {
			info.Claude = state
		} else {
			info.Codex = state
		}
	}
	if st.pass != nil {
		t := st.pass.ReadAt
		info.ReadAt = &t
		info.ClaudeFiles = st.pass.Files[PlanClaude]
		info.CodexFiles = st.pass.Files[PlanCodex]
		info.UnknownLines = st.pass.Unknown
		if st.pass.Understood != nil {
			d := st.pass.Understood.UTC().Format(dayLayout)
			info.LastUnderstood = &d
		}
	}
	if st.err != "" {
		info.Reason = st.err
	}
	return info
}
