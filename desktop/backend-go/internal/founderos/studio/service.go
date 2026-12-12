// Package studio is M02 Studio (spec/modules/M02-studio.md): the chat-first
// video module. Go and Postgres hold footage, jobs, the library, the
// calendar, the team and the chat's Studio state. Cutting and rendering run
// on worker machines (M06's registry, R1) reached only through the worker
// protocol under /api/v1/fos-worker/studio (R2).
package studio

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// DefaultPipelineRepo and DefaultPipelineSHA are §6.13's defaults (Q-S2).
const (
	DefaultPipelineRepo = "brodyautomates/glassjaw-pipeline"
	DefaultPipelineSHA  = "974cc95987ff8533642b01f9bc22a92f0285b297"
)

// Env is the Studio slice of the install env (§6.13).
type Env struct {
	PipelineRepo    string
	PipelineSHA     string // the pinned commit (default taken when unset)
	ShaSet          bool   // GLASSJAW_PIPELINE_SHA was set: the release gate is armed
	WorkerPublicURL string
	APIURL          string
	BundleDir       string
	ZernioKey       string
	ClaudeToken     string
	TSAuthKey       string
	ApifyToken      string
}

// LoadEnv reads the Studio env with getenv.
func LoadEnv(getenv func(string) string, cfg platform.Config) Env {
	if getenv == nil {
		getenv = os.Getenv
	}
	e := Env{
		PipelineRepo:    strings.TrimSpace(getenv("GLASSJAW_PIPELINE_REPO")),
		PipelineSHA:     strings.TrimSpace(getenv("GLASSJAW_PIPELINE_SHA")),
		WorkerPublicURL: strings.TrimSpace(firstNonEmpty(getenv("FOS_WORKER_PUBLIC_URL"), cfg.WorkerPublicURL)),
		APIURL:          strings.TrimSpace(getenv("FOUNDEROS_API_URL")),
		BundleDir:       strings.TrimSpace(getenv("FOS_STUDIO_BUNDLE_DIR")),
		ZernioKey:       strings.TrimSpace(getenv("ZERNIO_API_KEY")),
		ClaudeToken:     strings.TrimSpace(getenv("CLAUDE_CODE_OAUTH_TOKEN")),
		TSAuthKey:       strings.TrimSpace(getenv("TS_AUTHKEY")),
		ApifyToken:      strings.TrimSpace(getenv("APIFY_TOKEN")),
	}
	if e.PipelineRepo == "" {
		e.PipelineRepo = DefaultPipelineRepo
	}
	e.ShaSet = e.PipelineSHA != ""
	if !e.ShaSet {
		e.PipelineSHA = DefaultPipelineSHA
	}
	if e.BundleDir == "" && cfg.StorageDir != "" {
		e.BundleDir = strings.TrimRight(cfg.StorageDir, "/") + "/_bundles"
	}
	return e
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if strings.TrimSpace(x) != "" {
			return x
		}
	}
	return ""
}

// Release is Go's release string <sha7>-<adapter version> (§6.17).
func (e Env) Release() string {
	sha := e.PipelineSHA
	if len(sha) > 7 {
		sha = sha[:7]
	}
	return sha + "-" + AdapterVersion
}

// FakeRelease is the release a fake worker reports (§6.16).
func FakeRelease() string { return "fake-" + AdapterVersion }

// Service is M02's service. One per Deps (Attach).
type Service struct {
	d   *platform.Deps
	env Env

	mu           sync.Mutex
	lastProgress map[uuid.UUID]time.Time
	bootAt       time.Time
	onlyWS       []uuid.UUID
	turns        map[string]*turnCount

	bus    *bus
	tagger Tagger
	// The service clients resolve per scope (W12 §3.2): a demo workspace
	// always gets the fakes. apifySet is a test's replacement.
	zernioReal, zernioFake Zernio
	driveReal, driveFake   DriveSource
	apifyReal, apifyFake   Apify
	apifySet               Apify

	// WakeSync makes auto-wake run in the caller (tests); production runs it
	// in the background so a sweep never waits 240 s.
	WakeSync bool
	// ProvisionSync runs cloud provisioning in the caller (tests).
	ProvisionSync bool

	// The demo workspace's Studio machines (demo_worker.go). DemoSync runs a
	// pass in the caller after a queue change (tests); DemoPace is the pause
	// between a run's progress reports (0 is the default, below 0 none).
	DemoSync   bool
	DemoPace   time.Duration
	demoWG     sync.WaitGroup
	demoPasses map[uuid.UUID]*demoPass
}

type depKey struct{}

// Attach builds the Studio service on d (idempotent).
func Attach(d *platform.Deps) *Service {
	if s := From(d); s != nil {
		return s
	}
	s := &Service{d: d, env: LoadEnv(nil, d.Config), lastProgress: map[uuid.UUID]time.Time{},
		bootAt: d.Now(), turns: map[string]*turnCount{}, bus: newBus()}
	s.zernioReal, s.zernioFake = newZernio(d, s.env)
	s.driveReal, s.driveFake = newDrive(d)
	s.apifyReal, s.apifyFake = newApify(d, s.env)
	d.Clients.MustRegister("zernio", platform.ClientSpec{Real: func() any { return s.zernioReal }, Fake: func() any { return s.zernioFake }})
	d.Clients.MustRegister("apify", platform.ClientSpec{Real: func() any { return s.apifyReal }, Fake: func() any { return s.apifyFake }})
	d.Clients.MustRegister("drive", platform.ClientSpec{Real: func() any { return s.driveReal }, Fake: func() any { return s.driveFake }})
	d.Clients.MustRegister("worker", platform.ClientSpec{Real: func() any { return "worker" }, Fake: func() any { return "worker.fake" }})
	d.Provide(depKey{}, s)
	s.registerKinds()
	if c := compute.From(d); c != nil {
		c.SetQueueProbe(s.queueProbe)
	}
	d.Services.Register("glassjaw", "Render pipeline", s.pipelineHealth)
	s.registerLiveHealth()
	return s
}

// From returns the Studio service on d (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// SetEnv replaces the env (tests).
func (s *Service) SetEnv(e Env) { s.env = e }

// EnvNow is the current env.
func (s *Service) EnvNow() Env { return s.env }

// OnlyWorkspaces limits the background loops to ws (tests share a database).
func (s *Service) OnlyWorkspaces(ws ...uuid.UUID) { s.onlyWS = ws }

// SetBootAt moves the restart-grace clock (tests).
func (s *Service) SetBootAt(t time.Time) { s.bootAt = t }

func (s *Service) now() time.Time { return s.d.Now().UTC() }

func (s *Service) tx(ctx context.Context, fn platform.TxFunc) error { return s.d.Tx(ctx, fn) }

func (s *Service) store() *storage.Store { return storage.From(s.d) }

// pipelineConfigured: the render pipeline is set up when its SHA is pinned
// in env, or the worker fake is on (§3.3 not-configured map).
func (s *Service) pipelineConfigured(ctx context.Context) bool {
	return s.env.ShaSet || s.d.Clients.UseFake(ctx, "worker")
}

// zernioFor, apifyFor and driveFor resolve the client for ctx's scope.
func (s *Service) zernioFor(ctx context.Context) Zernio {
	if z, ok := s.d.Clients.Resolve(ctx, "zernio").(Zernio); ok && z != nil {
		return z
	}
	return s.zernioFake
}

func (s *Service) apifyFor(ctx context.Context) Apify {
	if s.apifySet != nil {
		return s.apifySet
	}
	if a, ok := s.d.Clients.Resolve(ctx, "apify").(Apify); ok && a != nil {
		return a
	}
	return s.apifyFake
}

func (s *Service) driveFor(ctx context.Context) DriveSource {
	if d, ok := s.d.Clients.Resolve(ctx, "drive").(DriveSource); ok && d != nil {
		return d
	}
	return s.driveFake
}

func (s *Service) pipelineHealth(ctx context.Context) platform.ServiceHealth {
	switch {
	case s.env.ShaSet:
		return platform.ServiceHealth{State: platform.StateKeySaved, Detail: "Pinned to " + s.env.Release() + "; checked when a worker reports its self-check."}
	case s.d.Clients.UseFake(ctx, "worker"):
		return platform.ServiceHealth{State: platform.StateNotSetUp, Fake: true, Detail: "Fake workers are on."}
	}
	return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "GLASSJAW_PIPELINE_SHA is not set."}
}

// ---- actors ----

// actor is who calls a service method.
type actor struct {
	Kind   platform.ActorKind
	UserID string
	Role   platform.Role
	// Via is how a chat write arrived (card, proposal, auto, note_mode, command, watch).
	Via string
}

func actorFrom(ctx context.Context) actor {
	sc, _ := platform.ScopeFrom(ctx)
	return actor{Kind: sc.Actor, UserID: sc.UserID, Role: sc.Role}
}

func (a actor) member() bool { return a.Kind == platform.ActorUser && a.Role == platform.RoleMember }

func (a actor) atLeast(r platform.Role) bool {
	if a.Kind != platform.ActorUser && a.Kind != platform.ActorAgent {
		return true
	}
	return a.Role.AtLeast(r)
}

func (a actor) ref() *string {
	if a.UserID == "" {
		return nil
	}
	u := a.UserID
	return &u
}

// ---- helpers ----

func (s *Service) sign(key *string) *string {
	if key == nil || *key == "" {
		return nil
	}
	st := s.store()
	if st == nil {
		return nil
	}
	u, _, err := st.SignedURL(*key, storage.MaxSignedTTL)
	if err != nil {
		return nil
	}
	return &u
}

// event writes one activity row (topic studio) inside tx; the §6.5 event is
// published after commit (§6.11: every state change writes one).
func (s *Service) event(ctx context.Context, tx pgx.Tx, typ, subjKind, subjID, summary string, data any) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicStudio, Type: typ,
		SubjectKind: subjKind, SubjectID: subjID, Summary: summary, Data: data})
	return err
}

func jsonOf(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func ptr[T any](v T) *T { return &v }

func deref[T any](p *T) T {
	var z T
	if p == nil {
		return z
	}
	return *p
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

// workspaces lists the workspaces the background loops visit.
func (s *Service) workspaces(ctx context.Context) ([]uuid.UUID, error) {
	if len(s.onlyWS) > 0 {
		return s.onlyWS, nil
	}
	if s.d.DB == nil {
		return nil, nil
	}
	rows, err := s.d.DB.Query(ctx, `SELECT id FROM workspaces ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// eachWorkspace runs fn in a job scope per workspace (no bypass path).
func (s *Service) eachWorkspace(ctx context.Context, job string, fn func(ctx context.Context) error) {
	ids, err := s.workspaces(ctx)
	if err != nil {
		s.d.Log.Warn("studio: list workspaces", "job", job, "err", err)
		return
	}
	for _, ws := range ids {
		if err := fn(platform.JobScope(ctx, ws, job)); err != nil {
			s.d.Log.Warn("studio: "+job, "workspace", ws, "err", err)
		}
	}
}

// Start runs Studio's background loops until ctx ends (§6.11): the sweep
// every 60 s, the Drive scan every 10 min, and the demo workspaces' Studio
// machines every 20 s (demo_worker.go; nothing for a real workspace).
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	go func() {
		sweep := time.NewTicker(60 * time.Second)
		scan := time.NewTicker(10 * time.Minute)
		demo := time.NewTicker(DemoBeatEvery)
		defer sweep.Stop()
		defer scan.Stop()
		defer demo.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-sweep.C:
				s.SweepOnce(ctx)
			case <-scan.C:
				s.ScanAllOnce(ctx)
			case <-demo.C:
				s.demoBeatAll(ctx) // demo workspaces only
			}
		}
	}()
}
