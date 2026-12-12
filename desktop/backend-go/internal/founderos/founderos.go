// Package founderos wires FounderOS into the BusinessOS server with exactly
// the SPEC §4.2 upstream touches:
//
//  1. internal/handlers/routes.go: founderos.RegisterRoutes(api, auth, founderos.Current())
//  2. cmd/server/bootstrap.go: one block that calls Boot (builds platform.Deps,
//     starts FounderOS workers) and wraps the CSRF skipper with CSRFSkipper,
//     plus one line in upstream's job worker loop, RegisterJobs, because every
//     upstream worker must know every job type on the shared queue (X16).
//  3. internal/config is untouched: platform.LoadConfig reads env directly.
package founderos

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/blueprint"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/canvas"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/demo"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/funnel"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/home"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/modules"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/security/desktopauth"
	"github.com/rhl/businessos-backend/internal/founderos/security/mfaroutes"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
	redisClient "github.com/rhl/businessos-backend/internal/redis"
)

var (
	mu      sync.RWMutex
	current *platform.Deps
)

// exit stops the process; tests replace it.
var (
	osExit = os.Exit
	exit   = osExit
)

// checkProduction is W15-18: in production, a configuration that would run a
// hosted server unsafely stops the server before anything starts
// (hosting.CheckProduction names each rule). This is the one place Boot can
// fail the server, because a hosted server that starts wrong is worse than
// one that doesn't start.
func checkProduction() {
	r := hosting.CheckProduction(os.Getenv, platform.RepoRoot())
	for _, w := range r.Warnings {
		slog.Warn("founderos: " + w)
	}
	if err := r.Err(); err != nil {
		slog.Error("SECURITY ERROR: founderos: " + err.Error())
		exit(1)
	}
}

// Boot builds the FounderOS deps from env, FounderOS's own pool (the fos_app
// login, FOS_DATABASE_URL), upstream's pool (bos_app, used only for
// upstream's job scheduler) and (when connected) the upstream Redis client,
// installs them, and starts the platform's background work. Apart from the
// production boot checks (checkProduction, W15-18) it never fails the
// server: a FounderOS part that can't start answers 503 not_configured
// instead.
func Boot(ctx context.Context, pool, upstream *pgxpool.Pool, redisConnected bool) *platform.Deps {
	checkProduction()
	var rdb *redis.Client
	if redisConnected {
		rdb = redisClient.Client()
	}
	d := Build(platform.LoadConfig(), pool, rdb)
	d.Upstream = upstream
	security.InstallMFA(platform.MFAOf(d)) // W01-SEC-06b: one MFA service for upstream's sign-in hook and the gates
	Install(d)
	d.Start(ctx)
	compute.From(d).Start(ctx)
	usage.From(d).Start(ctx)
	burn.From(d).Start(ctx)       // W04: the local transcript reader (operator mode only)
	agents.From(d).Start(ctx)     // M05: runs a restart cut off are marked interrupted
	studio.From(d).Start(ctx)     // M02: the Studio sweep and Drive scan
	funnel.From(d).Start(ctx)     // M04: fos-funnel-daily at 00:10 UTC
	contentlab.From(d).Start(ctx) // M03: usage pull, run poll, health and the money scheduler
	skills.From(d).Start(ctx)     // M08: index retries and observed reads
	if err := links.EnsureSchedule(ctx, d.UpstreamDB()); err != nil {
		d.Log.Warn("founderos: could not schedule "+links.JobType, "err", err)
	}
	connections.Boot(ctx, d, d.UpstreamDB())
	startLocal(ctx, d)        // W13: Canopy's probe and key push (local build only)
	demo.From(d).Start(ctx)   // W12: finish cut-short teardowns, the daily advance
	registerStartedDaemons(d) // M09: the workers above, as Blueprint daemons
	// 2.2 C: the nightly Trash purge (C-23).
	canvas.From(d).Start(ctx)
	// 2.2 B: carry 2.1 avatar choices' creature seeds over (B-52).
	agents.From(d).StartCreatures(ctx)
	// 2.2 B: the hourly prune of the K6 event log (B-61).
	brainevents.From(d).Start(ctx)
	return d
}

// RegisterJobs adds FounderOS's handlers to one of upstream's background job
// workers. Upstream workers take any job type off the shared queue, so every
// worker must know every type; bootstrap.go calls this in its worker loop:
// founderos.RegisterJobs(worker.RegisterHandler).
func RegisterJobs[H ~func(context.Context, map[string]interface{}) (interface{}, error)](register func(string, H)) {
	d := Current()
	if d == nil {
		return
	}
	inner := register
	register = func(jobType string, h H) {
		inner(jobType, h)
		registerJobDaemon(d, jobType) // M09: one Blueprint daemon per job type
	}
	if l := links.From(d); l != nil {
		register(links.JobType, H(l.Handler()))
	}
	register(connections.JobType, H(connections.From(d).Handler()))
	register(agents.ScheduleJobType, H(agents.From(d).ScheduleHandler())) // M05: agent schedules
	register(agents.CommitJobType, H(agents.From(d).CommitHandler()))     // M05: chat memory
}

// Build wires every FounderOS service onto fresh Deps (tests call it too).
func Build(cfg platform.Config, pool *pgxpool.Pool, rdb *redis.Client) *platform.Deps {
	d := platform.NewDeps(cfg, pool, rdb, slog.Default())
	var drive storage.DriveResolver
	if d.Clients.InstallFake("drive") {
		drive = storage.NewFakeDrive()
	}
	if st, err := storage.New(cfg, drive); err != nil {
		d.Log.Warn("founderos: media storage not available", "err", err)
	} else {
		storage.Attach(d, st)
	}
	registerDriveHealth(d)

	// Service clients (X11, X14) and service links (X16).
	llm.Attach(d, llm.New(d))
	mc, mf := miosa.New(cfg)
	miosa.Attach(d, mc, mf)
	compute.ProvideFake(d, mf)
	compute.Attach(d) // M06: the machine registry is d.Machines (R1)
	usage.Attach(d)   // M11 ledger: the spend gate's budget source
	burn.Attach(d)    // W04: token burn (Claude Code and Codex), never ledger rows
	oeSvc := oe.NewService(cfg)
	oe.Attach(d, oeSvc)
	brainevents.Attach(d) // 2.2 B: K6; wraps the OE client in brainevents.Observe (B-56)
	ci := cintel.New(cfg)
	cintel.Attach(d, ci)
	fakes.Placeholders(d, os.Getenv)
	attachComputeUsage(d) // M06 and M11: the agent mirror and billing (after the placeholders)
	// Service links get the per-scope Content Lab client (W12).
	links.Attach(d, links.New(d, oeSvc, cintel.From(d)))
	brain.Attach(d)      // M07: the OE state resolver and the knowledge view
	skills.Attach(d)     // M08: the skills view, the knowledge skill ring and M05's skills bridge
	studio.Attach(d)     // M02 Studio (after compute, storage and the fakes)
	funnel.Attach(d)     // M04 Funnel (its source fakes and the delete approval kind)
	contentlab.Attach(d) // M03 Content Lab (after cintel and links)
	// M01 Home: its providers over every module and the team graph view.
	home.Attach(d)
	blueprint.Attach(d)
	// 2.2 C: the canvas store, kinds registry and budgets.
	canvas.Attach(d)
	// 2.2 T: terminal projects, sessions, the import and the exec stream's
	// tee for the view mirror (after compute).
	terminals.Attach(d)
	// 2.2 A: the agent runners' harness bridge (T-54's, after terminals).
	wireAgentRunners(d)
	attachLocal(d)        // W13: Canopy (local build only)
	registerComponents(d) // M09: this install's machine and the stores that started
	registerOutboundClients(d)
	attachW14(d) // W14: the notifier (push, approval notices) and the webpush slug
	demo.Wire(d) // W12: the demo workspace (its seeds, the upstream gate, the account labels)
	if err := d.Clients.Check(); err != nil {
		// W12 §3.2: a service with no fake fails the boot.
		panic(err)
	}
	return d
}

// registerOutboundClients registers the services whose clients are built
// per call (the Brain's URL reader, the Connections checks) and the email
// slug, so every listed service has a fake (W12 §3.2). Their HTTP goes
// through platform.OutboundClient, whose guard refuses a demo scope.
func registerOutboundClients(d *platform.Deps) {
	for _, slug := range []string{"fetch", "connections", "email"} {
		slug := slug
		if d.Clients.Resolve(context.Background(), slug) != nil {
			continue
		}
		d.Clients.MustRegister(slug, platform.ClientSpec{
			Real: func() any { return slug },
			Fake: func() any { return slug + ".fake" },
		})
	}
}

// registerDriveHealth reports the Drive source (§6.14): the fake when
// FOS_FAKES names drive, else it waits on M10's Google connection.
func registerDriveHealth(d *platform.Deps) {
	sw := fakes.NewSwitch(fakes.ScenarioFor(nil, "drive"))
	d.Services.Register("drive", "Google Drive", func(ctx context.Context) platform.ServiceHealth {
		if d.Clients.UseFake(ctx, "drive") {
			return sw.Health(false)
		}
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "Google Drive connects through Connections (M10)."}
	})
}

// Install makes d the deps RegisterRoutes uses.
func Install(d *platform.Deps) {
	mu.Lock()
	current = d
	mu.Unlock()
}

// Current returns the installed deps (nil before Boot).
func Current() *platform.Deps {
	mu.RLock()
	defer mu.RUnlock()
	return current
}

// CSRFSkipper exempts the machine and webhook prefixes from upstream's CSRF
// check (§6.2): machines and providers have no browser session. Session
// routes under /api/v1/fos keep CSRF.
func CSRFSkipper(next func(*gin.Context) bool) func(*gin.Context) bool {
	return func(c *gin.Context) bool {
		p := c.Request.URL.Path
		if strings.HasPrefix(p, platform.PrefixWorker+"/") || strings.HasPrefix(p, platform.PrefixHooks+"/") {
			return true
		}
		// W01-SEC-05g: the desktop exchange has no session to ride on. It
		// takes JSON only (no cross-site form can send it) and the PKCE
		// verifier is the proof.
		if p == desktopauth.Path && c.Request.Method == "POST" {
			return true
		}
		// W13: /canopy/ checks Origin and Sec-Fetch-Site instead (local.go).
		if csrfLocal(p) {
			return true
		}
		return next != nil && next(c)
	}
}

// RegisterRoutes mounts every FounderOS route. Upstream calls its route
// registration twice (legacy /api and current /api/v1); FounderOS mounts only
// on /api/v1, so nothing exists under legacy /api/fos.
func RegisterRoutes(api *gin.RouterGroup, auth gin.HandlerFunc, d *platform.Deps) {
	if d == nil || api.BasePath() != "/api/v1" {
		return
	}
	session := api.Group("/fos", platform.RefMiddleware(), auth, platform.RequireWorkspace(d))
	signed := api.Group("/fos", platform.RefMiddleware())
	worker := api.Group("/fos-worker", platform.RefMiddleware(), platform.RequireWorker(d))
	hooks := api.Group("/fos-hooks", platform.RefMiddleware())
	account := api.Group("/fos", platform.RefMiddleware(), auth)
	d.Routes.Mount(session, worker, hooks, signed)
	d.Routes.MountPublic(signed, account)

	platform.Register(session, d)
	storage.Register(session, d)
	settings.Register(session, d)
	connections.Register(session, d)
	agents.Register(session, d)
	// 2.2 B: /fos/agents/:id/creature (B-52, B-53).
	agents.RegisterCreatures(session, d)
	registerAgentTools(d)
	compute.Register(session, d)
	usage.Register(session, d)
	burn.Register(session, d)  // W04: /fos/usage/burn* and /fos-worker/usage/*
	graph.Register(session, d) // GET /graph: the shared graph service (§7.4)
	brain.Register(session, d)
	studio.Register(session, d)     // M02: /fos/studio and /fos-worker/studio (R2)
	funnel.Register(session, d)     // M04: /fos/funnel
	contentlab.Register(session, d) // M03: /fos/lab and the lab_* agent tools
	skills.Register(session, d)     // M08: /fos/skills and the skills agent tools
	blueprint.Register(session, d)  // M09: /fos/blueprint and view=blueprint
	demo.Register(session, d)       // W12: /fos/settings/demo
	registerComputeUsageTools(d)
	// M01 Home: /fos/home and home_summary.
	home.Register(session, d)
	desktopauth.Register(d)   // W01-SEC-05g: POST /fos/auth/desktop/exchange
	mfaroutes.Register(d)     // W01-SEC-06b, 06e: /fos/auth/mfa/verify, /fos/account/mfa*, /fos/account/reauth
	registerLocal(session, d) // W13: desktop, local operator and Canopy routes (local build only)
	registerW14(session, d)   // W14: /fos/phone/glance and /fos/notifications/:id/target
	// 2.2 C: /fos/canvas (REST; saves go through canvassync.Commit, CR40).
	canvas.Register(session, d)
	// 2.2 T: /fos/terminals and, in the local build, /fos/local/harness/ws.
	terminals.Register(session, d)
	// 2.2 B: /fos/brain/events (K6, SSE) and /fos/brain/replay.
	brainevents.Register(session, d)
	// Module packages register here as they land.
	// 2.2 P: /fos/modules and /fos/apps (P-04, P-10).
	modules.Register(session, d)
	platform.RegisterWorker(worker, d)
	compute.RegisterOpen(api, d)
}
