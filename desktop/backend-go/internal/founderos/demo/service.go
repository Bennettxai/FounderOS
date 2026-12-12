// Package demo is the demo workspace (W12): a second workspace, switched on
// from Settings by a real workspace's owner, that looks and behaves exactly
// like a real business in use and can't touch the real world.
//
// The guarantees live in platform (the immutable flag, the per-scope client
// resolver, the egress guard); this package makes the workspace, writes the
// world into it through each module's own demo seed, keeps it current day by
// day, and tears it down. It only ever opens a scope on a demo workspace:
// every write here, and every module seed it calls, runs under
// platform.JobScope on the demo workspace's id, which RLS and the flag
// triggers hold to that one workspace.
package demo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Env is FOS_DEMO_WORKSPACE: "allow" shows the Settings switch to owners and
// mounts the demo routes; anything else (the default, off) hides both.
const Env = "FOS_DEMO_WORKSPACE"

// State is the switch's state, as GET /settings/demo reports it.
const (
	StateOff         = "off"
	StateGenerating  = "generating"
	StateReady       = "ready"
	StateFailed      = "failed"
	StateTearingDown = "tearing_down"
)

// Seeder writes one module's share of the world into the demo workspace,
// through that module's own store (W12 §3.8). Weight is its share of the
// progress bar.
type Seeder struct {
	Name   string
	Step   string // the progress line while it runs
	Weight int
	Run    func(ctx context.Context, w *world.World) error
}

// Advancer adds one day of activity (W12 §3.12).
type Advancer struct {
	Name string
	Run  func(ctx context.Context, w *world.World, day time.Time) error
}

// TeardownStep removes what a module keeps outside the workspace cascade.
type TeardownStep struct {
	Name string
	Run  func(ctx context.Context, demo uuid.UUID) error
}

// Service is the demo workspace's lifecycle.
type Service struct {
	d       *platform.Deps
	allowed bool
	now     func() time.Time
	getenv  func(string) string

	mu        sync.Mutex
	seeders   []Seeder
	fakes     []Seeder // in-memory fake state, rebuilt from the world at boot
	advancers []Advancer
	teardown  []TeardownStep
	busy      map[uuid.UUID]bool // real workspace -> a create or teardown is running
	stopped   map[uuid.UUID]bool // demo workspaces whose advance is stopped
	worlds    map[uuid.UUID]*world.World
	jobs      sync.WaitGroup
	// Sync runs create, regenerate and teardown in the caller (tests).
	Sync bool
}

type depKey struct{}

// Attach builds the service on d (founderos.Build).
func Attach(d *platform.Deps) *Service {
	if v, ok := d.Lookup(depKey{}); ok {
		return v.(*Service)
	}
	s := &Service{d: d, getenv: os.Getenv, now: func() time.Time { return d.Now() },
		busy: map[uuid.UUID]bool{}, stopped: map[uuid.UUID]bool{}, worlds: map[uuid.UUID]*world.World{}}
	s.allowed = strings.EqualFold(strings.TrimSpace(s.getenv(Env)), "allow")
	d.Provide(depKey{}, s)
	return s
}

// From returns the service on d (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// Allowed reports FOS_DEMO_WORKSPACE=allow.
func (s *Service) Allowed() bool { return s.allowed }

// SetAllowed changes the env switch (tests).
func (s *Service) SetAllowed(on bool) { s.allowed = on }

// AddSeeder appends a module's seed; order is the call order (W12 §3.8).
func (s *Service) AddSeeder(x Seeder) {
	s.mu.Lock()
	s.seeders = append(s.seeders, x)
	s.mu.Unlock()
}

// AddFakeSeeder appends a module's in-memory fake seed: it runs after the
// world is written and again for every demo workspace at boot (W12 §3.6).
func (s *Service) AddFakeSeeder(x Seeder) {
	s.mu.Lock()
	s.fakes = append(s.fakes, x)
	s.mu.Unlock()
}

// SeedFakes rebuilds every in-memory fake from demo's world.
func (s *Service) SeedFakes(ctx context.Context, demo uuid.UUID) error {
	jctx := platform.JobScope(ctx, demo, "demo.seed_fakes")
	w, err := s.World(jctx, demo)
	if err != nil {
		return err
	}
	s.mu.Lock()
	fakes := append([]Seeder(nil), s.fakes...)
	s.mu.Unlock()
	for _, f := range fakes {
		if err := f.Run(jctx, w); err != nil {
			return fmt.Errorf("%s: %w", f.Name, err)
		}
	}
	return nil
}

// AddAdvancer appends a module's daily step.
func (s *Service) AddAdvancer(x Advancer) {
	s.mu.Lock()
	s.advancers = append(s.advancers, x)
	s.mu.Unlock()
}

// AddTeardown appends a module's teardown step.
func (s *Service) AddTeardown(x TeardownStep) {
	s.mu.Lock()
	s.teardown = append(s.teardown, x)
	s.mu.Unlock()
}

// Seeders lists the registered seeds (tests).
func (s *Service) Seeders() []Seeder {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Seeder(nil), s.seeders...)
}

// Wait waits for background creates and teardowns (tests).
func (s *Service) Wait() { s.jobs.Wait() }

// ---- the switch ----

// Status is GET /settings/demo.
type Status struct {
	Available    bool       `json:"available"`
	State        string     `json:"state"`
	Workspace    *Workspace `json:"workspace"`
	Progress     int        `json:"progress"`
	Step         *string    `json:"step"`
	AsOf         *string    `json:"as_of"`
	WorldVersion *int       `json:"world_version"`
	Error        *string    `json:"error"`
}

// Workspace names the demo workspace.
type Workspace struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type link struct {
	demo   uuid.UUID
	owner  string
	status string
}

// errNotHere is every refusal that must look like no such route (404): the
// env is off, the caller isn't the owner, or the scope is a demo workspace.
func errNotHere() error { return platform.NotFound() }

// guard is the routes' rule: mounted only with the env on, refused inside a
// demo workspace, owner only.
func (s *Service) guard(ctx context.Context) (platform.Scope, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !s.allowed {
		return sc, errNotHere()
	}
	if s.d.InDemo(ctx) || sc.Role != platform.RoleOwner || sc.Actor != platform.ActorUser {
		return sc, errNotHere()
	}
	return sc, nil
}

func (s *Service) loadLink(ctx context.Context) (*link, error) {
	var l *link
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var x link
		err := tx.QueryRow(ctx, `SELECT demo_workspace_id, owner_user_id, status FROM fos_demo_links`).Scan(&x.demo, &x.owner, &x.status)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		l = &x
		return nil
	})
	return l, err
}

type stateRow struct {
	worldVersion int
	seed         int64
	asOf         time.Time
	status       string
	progress     int
	step, errMsg *string
	lastAdvance  *time.Time
}

func (s *Service) loadState(ctx context.Context, demo uuid.UUID) (*stateRow, string, error) {
	var st *stateRow
	var name string
	err := s.d.Tx(platform.JobScope(ctx, demo, "demo.generate"), func(ctx context.Context, tx pgx.Tx) error {
		var r stateRow
		err := tx.QueryRow(ctx, `SELECT world_version, seed, as_of, status, progress, step, error, last_advance_day FROM fos_demo_state`).
			Scan(&r.worldVersion, &r.seed, &r.asOf, &r.status, &r.progress, &r.step, &r.errMsg, &r.lastAdvance)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		st = &r
		return tx.QueryRow(ctx, `SELECT coalesce((SELECT name FROM workspaces WHERE id = $1), '')`, demo).Scan(&name)
	})
	return st, name, err
}

// Status reports the switch for the caller's real workspace.
func (s *Service) Status(ctx context.Context) (Status, error) {
	out := Status{Available: s.allowed, State: StateOff}
	// With the install not allowing it, or inside a demo workspace, the
	// switch just isn't there: available false, nothing else (the write
	// routes answer 404). A page that asks gets no error to log.
	if sc, ok := platform.ScopeFrom(ctx); ok && sc.Actor == platform.ActorUser && sc.Role == platform.RoleOwner && (!s.allowed || s.d.InDemo(ctx)) {
		out.Available = false
		return out, nil
	}
	if _, err := s.guard(ctx); err != nil {
		return out, err
	}
	l, err := s.loadLink(ctx)
	if err != nil || l == nil {
		return out, err
	}
	if l.status == "tearing_down" {
		out.State = StateTearingDown
		return out, nil
	}
	st, name, err := s.loadState(ctx, l.demo)
	if err != nil {
		return out, err
	}
	if st == nil && name == "" {
		// The demo workspace is gone (its own Danger zone deleted it): the
		// link is all that's left, so finish the teardown and show off.
		sc, _ := platform.ScopeFrom(ctx)
		if exists, _, ferr := s.flagNow(ctx, l.demo); ferr == nil && !exists {
			if err := s.Teardown(ctx, sc.WorkspaceID, sc.UserID, l.demo); err != nil {
				return out, err
			}
			return out, nil
		}
	}
	if name == "" {
		name = world.BusinessName
	}
	out.Workspace = &Workspace{ID: l.demo, Name: name}
	if st == nil {
		out.State = StateGenerating
		return out, nil
	}
	out.State, out.Progress, out.Step, out.Error = st.status, st.progress, st.step, st.errMsg
	d := st.asOf.Format("2006-01-02")
	out.AsOf, out.WorldVersion = &d, &st.worldVersion
	return out, nil
}

// SetOn is PUT /settings/demo: on makes and fills the demo workspace (202);
// off tears it down (202). A create or teardown already running is 409.
func (s *Service) SetOn(ctx context.Context, on bool) (Status, error) {
	sc, err := s.guard(ctx)
	if err != nil {
		return Status{}, err
	}
	if !s.claim(sc.WorkspaceID) {
		return Status{}, platform.Conflict("busy", "It's still being set up or removed. Try again in a moment.")
	}
	l, err := s.loadLink(ctx)
	if err != nil {
		s.release(sc.WorkspaceID)
		return Status{}, err
	}
	switch {
	case on && l != nil:
		s.release(sc.WorkspaceID)
		return s.Status(ctx)
	case !on && l == nil:
		s.release(sc.WorkspaceID)
		return s.Status(ctx)
	case on:
		demo, err := s.create(ctx, sc)
		if err != nil {
			s.release(sc.WorkspaceID)
			return Status{}, err
		}
		s.background(sc.WorkspaceID, func() { s.generate(demo, sc.WorkspaceID) })
	default:
		if err := s.markTearingDown(ctx); err != nil {
			s.release(sc.WorkspaceID)
			return Status{}, err
		}
		s.background(sc.WorkspaceID, func() {
			if err := s.Teardown(detach(ctx), sc.WorkspaceID, sc.UserID, l.demo); err != nil {
				s.d.Log.Error("demo: teardown stopped; the next boot finishes it", "err", err)
			}
		})
	}
	return s.Status(ctx)
}

// Regenerate is POST /settings/demo/regenerate: teardown, then a fresh world.
func (s *Service) Regenerate(ctx context.Context) (Status, error) {
	sc, err := s.guard(ctx)
	if err != nil {
		return Status{}, err
	}
	if !s.claim(sc.WorkspaceID) {
		return Status{}, platform.Conflict("busy", "It's still being set up or removed. Try again in a moment.")
	}
	l, err := s.loadLink(ctx)
	if err != nil || l == nil {
		s.release(sc.WorkspaceID)
		if err == nil {
			err = platform.Conflict("not_on", "Turn it on first.")
		}
		return Status{}, err
	}
	if err := s.markTearingDown(ctx); err != nil {
		s.release(sc.WorkspaceID)
		return Status{}, err
	}
	s.background(sc.WorkspaceID, func() {
		bctx := detach(ctx)
		if err := s.Teardown(bctx, sc.WorkspaceID, sc.UserID, l.demo); err != nil {
			s.d.Log.Error("demo: regenerate's teardown stopped", "err", err)
			return
		}
		demo, err := s.create(bctx, sc)
		if err != nil {
			s.d.Log.Error("demo: regenerate's create failed", "err", err)
			return
		}
		s.generate(demo, sc.WorkspaceID)
	})
	return s.Status(ctx)
}

func (s *Service) claim(ws uuid.UUID) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[ws] {
		return false
	}
	s.busy[ws] = true
	return true
}

func (s *Service) release(ws uuid.UUID) {
	s.mu.Lock()
	delete(s.busy, ws)
	s.mu.Unlock()
}

func (s *Service) background(ws uuid.UUID, fn func()) {
	run := func() {
		defer s.release(ws)
		fn()
	}
	if s.Sync {
		run()
		return
	}
	s.jobs.Add(1)
	go func() {
		defer s.jobs.Done()
		run()
	}()
}

// detach keeps ctx's scope (and values) but not its cancellation: the work
// outlives the request.
func detach(ctx context.Context) context.Context { return context.WithoutCancel(ctx) }

// seedFor is the world's seed: FOS_DEMO_SEED when set, else random.
func (s *Service) seedFor() int64 {
	if v := strings.TrimSpace(s.getenv("FOS_DEMO_SEED")); v != "" {
		var n int64
		if _, err := fmt.Sscan(v, &n); err == nil && n != 0 {
			return n
		}
	}
	return rand.Int63n(1<<40) + 1
}

// create makes the demo workspace (fos_demo_create, migration 266): the
// workspace, the owner's membership, the immutable flag, the link and the
// state, in one statement in the real workspace's scope.
func (s *Service) create(ctx context.Context, sc platform.Scope) (uuid.UUID, error) {
	seed := s.seedFor()
	asOf := s.now().UTC()
	slug := fmt.Sprintf("pinecrest-%s", strings.ReplaceAll(uuid.NewString(), "-", "")[:8])
	var demo uuid.UUID
	err := s.d.Tx(platform.WithScope(ctx, sc), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT fos_demo_create($1, $2, $3, $4, $5)`, world.BusinessName, slug, world.Version, seed, asOf.Format("2006-01-02")).Scan(&demo)
	})
	if err != nil {
		return uuid.Nil, err
	}
	platform.NoteDemoWorkspace(demo)
	s.d.Events.Publish(ctx, eventFor(sc.WorkspaceID, "demo.progress", map[string]any{"progress": 0, "step": "Starting"}))
	return demo, nil
}

func eventFor(ws uuid.UUID, typ string, data any) platform.Event {
	b, _ := json.Marshal(data)
	return platform.Event{ID: uuid.NewString(), Topic: platform.TopicSettings, Type: typ, At: time.Now().UTC(), Data: b, WorkspaceID: ws}
}

// generate writes the world into demo, with progress on the state row and
// the real workspace's settings topic.
func (s *Service) generate(demo, real uuid.UUID) {
	ctx := platform.JobScope(context.Background(), demo, "demo.generate")
	st, _, err := s.loadState(ctx, demo)
	if err != nil || st == nil {
		s.fail(ctx, demo, real, fmt.Errorf("read state: %v", err))
		return
	}
	w, err := world.Generate(st.seed, st.asOf)
	if err != nil {
		s.fail(ctx, demo, real, err)
		return
	}
	if err := s.Generate(ctx, w, func(p int, step string) { s.progress(ctx, demo, real, p, step) }); err != nil {
		s.fail(ctx, demo, real, err)
		return
	}
	s.mu.Lock()
	s.worlds[demo] = w
	s.mu.Unlock()
	if err := s.SeedFakes(ctx, demo); err != nil {
		s.fail(ctx, demo, real, err)
		return
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_demo_state SET status = 'ready', progress = 100, step = NULL, error = NULL, generated_at = now(), last_advance_day = as_of`)
		return err
	}); err != nil {
		s.fail(ctx, demo, real, err)
		return
	}
	s.d.Events.Publish(ctx, eventFor(real, "demo.ready", map[string]any{"workspace_id": demo}))
}

// Generate runs every seeder in order inside ctx, which must be the demo
// workspace's job scope; it refuses any other scope.
func (s *Service) Generate(ctx context.Context, w *world.World, progress func(int, string)) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !platform.IsDemo(ctx, s.d.DB, sc.WorkspaceID) {
		return platform.Forbidden("demo_only", "The world is written only into the demo workspace.")
	}
	seeders := s.Seeders()
	total := 0
	for _, x := range seeders {
		total += max(1, x.Weight)
	}
	done := 0
	start := time.Now()
	for _, x := range seeders {
		if progress != nil {
			progress(min(99, done*100/max(1, total)), x.Step)
		}
		if err := x.Run(ctx, w); err != nil {
			return fmt.Errorf("%s: %w", x.Name, err)
		}
		done += max(1, x.Weight)
	}
	slog.Info("demo: world written", "workspace", sc.WorkspaceID, "seeders", len(seeders), "took", time.Since(start).Round(time.Millisecond))
	return nil
}

func (s *Service) progress(ctx context.Context, demo, real uuid.UUID, p int, step string) {
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_demo_state SET progress = $1, step = $2`, p, step)
		return err
	})
	s.d.Events.Publish(ctx, eventFor(real, "demo.progress", map[string]any{"progress": p, "step": step}))
}

func (s *Service) fail(ctx context.Context, demo, real uuid.UUID, cause error) {
	s.d.Log.Error("demo: generation failed", "workspace", demo, "err", cause)
	msg := "Setting it up stopped. Turn it off and on again."
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_demo_state SET status = 'failed', error = $1`, msg)
		return err
	})
	s.d.Events.Publish(ctx, eventFor(real, "demo.failed", map[string]any{"error": msg}))
}

// World returns the demo workspace's world (built from its stored seed and
// date when it isn't cached), for the scripted model and the account labels.
func (s *Service) World(ctx context.Context, demo uuid.UUID) (*world.World, error) {
	s.mu.Lock()
	w := s.worlds[demo]
	s.mu.Unlock()
	if w != nil {
		return w, nil
	}
	st, _, err := s.loadState(ctx, demo)
	if err != nil || st == nil {
		return nil, fmt.Errorf("no world for %s: %v", demo, err)
	}
	w, err = world.Generate(st.seed, st.asOf)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.worlds[demo] = w
	s.mu.Unlock()
	return w, nil
}

// ---- teardown (W12 §3.15) ----

func (s *Service) markTearingDown(ctx context.Context) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_demo_links SET status = 'tearing_down'`)
		return err
	})
}

// Teardown removes demo, which real's link names, in order; it is idempotent
// and resumable (the link says tearing_down until the last step).
func (s *Service) Teardown(ctx context.Context, real uuid.UUID, owner string, demo uuid.UUID) error {
	rctx := platform.WithScope(ctx, platform.Scope{WorkspaceID: real, Actor: platform.ActorSystem, ActorID: "demo.teardown", UserID: owner})
	// The link must name it, and the flag must say demo (a fresh read).
	var linked bool
	if err := s.d.Tx(rctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_demo_links WHERE demo_workspace_id = $1)`, demo).Scan(&linked)
	}); err != nil {
		return err
	}
	if !linked {
		return nil
	}
	exists, isDemo, err := s.flagNow(ctx, demo)
	if err != nil {
		return err
	}
	if exists && !isDemo {
		return fmt.Errorf("demo: refusing to tear down %s: its flag doesn't say demo", demo)
	}
	// 1. Stop the advance job for it.
	s.mu.Lock()
	s.stopped[demo] = true
	delete(s.worlds, demo)
	steps := append([]TeardownStep(nil), s.teardown...)
	s.mu.Unlock()
	if exists {
		dctx := platform.JobScope(ctx, demo, "demo.teardown")
		// 2. Drop the fake state.
		if _, err := s.d.DemoStateDrop(dctx); err != nil {
			return fmt.Errorf("fake state: %w", err)
		}
		// 3 to 5. Modules' outside state (the fakes' corpora, storage), in order.
		for _, st := range steps {
			if err := st.Run(dctx, demo); err != nil {
				return fmt.Errorf("teardown %s: %w", st.Name, err)
			}
		}
		// 6. The workspace itself: every fos_* row cascades, the flag too.
		if err := s.d.Tx(rctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `SELECT fos_demo_delete($1)`, demo)
			return err
		}); err != nil {
			return fmt.Errorf("delete workspace: %w", err)
		}
	}
	// 7. The link.
	if err := s.d.Tx(rctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM fos_demo_links WHERE demo_workspace_id = $1`, demo)
		return err
	}); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.stopped, demo)
	s.mu.Unlock()
	s.d.Events.Publish(ctx, eventFor(real, "demo.removed", map[string]any{}))
	return nil
}

// flagNow reads whether demo still exists and its flag, from the database
// (never the cache).
func (s *Service) flagNow(ctx context.Context, demo uuid.UUID) (exists, isDemo bool, err error) {
	err = s.d.Tx(platform.JobScope(ctx, demo, "demo.teardown"), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspaces WHERE id = $1), coalesce(bool_or(is_demo), false) FROM fos_workspace_flags WHERE workspace_id = $1`, demo).Scan(&exists, &isDemo)
	})
	return exists, isDemo, err
}

// ResumeTeardowns finishes teardowns a restart cut short (boot).
func (s *Service) ResumeTeardowns(ctx context.Context) error {
	if s.d.DB == nil {
		return nil
	}
	rows, err := s.d.DB.Query(ctx, `SELECT workspace_id, demo_workspace_id, owner_user_id FROM fos_demo_links_tearing_down()`)
	if err != nil {
		return err
	}
	type tl struct {
		real, demo uuid.UUID
		owner      string
	}
	var todo []tl
	for rows.Next() {
		var x tl
		if err := rows.Scan(&x.real, &x.demo, &x.owner); err != nil {
			rows.Close()
			return err
		}
		todo = append(todo, x)
	}
	rows.Close()
	for _, x := range todo {
		if err := s.Teardown(ctx, x.real, x.owner, x.demo); err != nil {
			s.d.Log.Warn("demo: resuming a teardown", "workspace", x.demo, "err", err)
		}
	}
	return nil
}

// ---- boot and the daily advance (W12 §3.12) ----

// Start runs Boot, then the daily advance with catch-up.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	s.Boot(ctx)
	go func() {
		s.AdvanceAll(ctx)
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.AdvanceAll(ctx)
			}
		}
	}()
}

// Boot is Start's part that runs before the server answers: finish
// cut-short teardowns and rebuild every demo workspace's in-memory fakes.
func (s *Service) Boot(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	if err := s.ResumeTeardowns(ctx); err != nil {
		s.d.Log.Warn("demo: resume teardowns", "err", err)
	}
	if ids, err := platform.DemoWorkspaceIDs(ctx, s.d.DB); err == nil {
		for _, id := range ids {
			if err := s.SeedFakes(ctx, id); err != nil {
				s.d.Log.Warn("demo: seed fakes at boot", "workspace", id, "err", err)
			}
		}
	}
}

// MaxCatchUp is how many missed days an advance fills in.
const MaxCatchUp = 30

// AdvanceAll advances every ready demo workspace to today.
func (s *Service) AdvanceAll(ctx context.Context) {
	ids, err := platform.DemoWorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.d.Log.Warn("demo: list demo workspaces", "err", err)
		return
	}
	for _, id := range ids {
		if _, err := s.Advance(ctx, id); err != nil {
			s.d.Log.Warn("demo: advance", "workspace", id, "err", err)
		}
	}
}

// Advance adds each missed day's activity to demo (at most MaxCatchUp days,
// each once), returning how many days it added. It runs only for a demo
// workspace whose world is ready.
func (s *Service) Advance(ctx context.Context, demo uuid.UUID) (int, error) {
	if !platform.IsDemo(ctx, s.d.DB, demo) {
		return 0, platform.Forbidden("demo_only", "Only a demo workspace advances.")
	}
	s.mu.Lock()
	stopped := s.stopped[demo]
	advancers := append([]Advancer(nil), s.advancers...)
	s.mu.Unlock()
	if stopped {
		return 0, nil
	}
	jctx := platform.JobScope(ctx, demo, "demo.advance")
	st, _, err := s.loadState(jctx, demo)
	if err != nil || st == nil || st.status != StateReady {
		return 0, err
	}
	w, err := s.World(jctx, demo)
	if err != nil {
		return 0, err
	}
	today := s.now().UTC().Truncate(24 * time.Hour)
	last := st.asOf
	if st.lastAdvance != nil {
		last = *st.lastAdvance
	}
	from := last.AddDate(0, 0, 1)
	if earliest := today.AddDate(0, 0, -(MaxCatchUp - 1)); from.Before(earliest) {
		from = earliest
	}
	n := 0
	for day := from; !day.After(today); day = day.AddDate(0, 0, 1) {
		for _, a := range advancers {
			if err := a.Run(jctx, w, day); err != nil {
				return n, fmt.Errorf("%s: %w", a.Name, err)
			}
		}
		if err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE fos_demo_state SET last_advance_day = $1`, day)
			return err
		}); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}
