package platform

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

// Deps is what every FounderOS package gets in Register(r, d).
//
// Packages that platform can't import (storage, llm, oe, miosa, ...) attach
// their service with Provide under a private key and expose a typed accessor,
// e.g. storage.From(d). That keeps Deps free of import cycles.
type Deps struct {
	Config    Config
	DB        *pgxpool.Pool // the fos_app login (FOS_DATABASE_URL); nil in degraded mode
	Redis     *redis.Client // nil when Redis isn't connected
	Log       *slog.Logger
	Now       func() time.Time
	Events    *Hub
	Activity  *Activity
	Approvals *Approvals
	Spend     *Spend        // the spend gate and metering writer (§6.12)
	Secrets   *Secrets      // per-workspace service keys (§6.8)
	Services  *Services     // service health for GET /fos/system (§6.13)
	Machines  MachineTokens // set by M06; nil means worker routes answer 503
	Routes    *Routes
	Tools     *ToolIndex
	Clients   *Clients     // the per-scope client resolver (W12 §3.2)
	Jobs      *JobPolicies // every job's demo policy (W12 §3.5)

	// Upstream is upstream's login (bos_app, DATABASE_URL), used only to put
	// FounderOS's jobs on upstream's scheduler (scheduled_jobs): fos_app holds
	// no privilege on upstream's tables beyond its read list (W01-SEC-03a).
	// Nil in tests; UpstreamDB then falls back to DB.
	Upstream *pgxpool.Pool

	ext     sync.Map
	seen    sync.Map // workspaces whose first-seen hooks ran
	hooksMu sync.Mutex
	hooks   []namedHook
	bg      sync.WaitGroup
}

// UpstreamDB is the pool for upstream's job tables: Upstream when set, else DB.
func (d *Deps) UpstreamDB() *pgxpool.Pool {
	if d.Upstream != nil {
		return d.Upstream
	}
	return d.DB
}

// NewDeps wires the platform services.
func NewDeps(cfg Config, db *pgxpool.Pool, rdb *redis.Client, log *slog.Logger) *Deps {
	if log == nil {
		log = slog.Default()
	}
	d := &Deps{Config: cfg, DB: db, Redis: rdb, Log: log, Now: time.Now}
	d.Events = NewHub(rdb, log)
	d.Activity = NewActivity(d.Events)
	var beginner Beginner
	if db != nil {
		beginner = db
	}
	clock := func() time.Time { return d.Now() }
	d.Approvals = NewApprovals(beginner, d.Activity, clock, log)
	d.Spend = NewSpend(beginner, d.Activity, clock, cfg.LiveSpendOK, cfg.LiveSpendCapUSD)
	d.Secrets = NewSecrets(beginner, cfg.TokenEncryptionKey)
	d.Services = NewServices(clock)
	d.Services.demo = d.InDemo
	d.Routes = &Routes{d: d}
	d.Tools = &ToolIndex{}
	d.Clients = newClients(d)
	d.Jobs = newJobPolicies()
	installEgressHooks(d)
	return d
}

// Tx is WithWorkspaceTx on d.DB.
func (d *Deps) Tx(ctx context.Context, fn TxFunc) error {
	if d.DB == nil {
		return NotConfigured("The database", "")
	}
	return WithWorkspaceTx(ctx, d.DB, fn)
}

// Provide attaches a service under key (use an unexported key type).
func (d *Deps) Provide(key, v any) { d.ext.Store(key, v) }

// Lookup returns what Provide attached.
func (d *Deps) Lookup(key any) (any, bool) { return d.ext.Load(key) }

// Start runs the platform's background work until ctx ends: the Redis event
// relay and the sweeper (approval expiry, idempotency cleanup). The sweeper
// loops over workspaces with a job scope each; there is no bypass path.
func (d *Deps) Start(ctx context.Context) {
	go d.Events.Run(ctx)
	if d.DB == nil {
		return
	}
	if err := d.PrimeDemoCache(ctx); err != nil {
		d.Log.Warn("fos: could not read the demo workspaces", "err", err)
	}
	// W01-SEC-11a: bind any secret sealed before migration 222 to its
	// workspace, once (idempotent; a no-op once every row is bound).
	go d.ResealAll(ctx)
	go func() {
		t := time.NewTicker(d.Config.SweepInterval)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				d.SweepOnce(ctx)
			}
		}
	}()
}

// SweepOnce expires due approvals and spend holds, and drops stale
// idempotency rows, in every workspace.
func (d *Deps) SweepOnce(ctx context.Context) {
	ids, err := workspaceIDs(ctx, d.DB)
	if err != nil {
		d.Log.Warn("fos sweep: list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		jctx := JobScope(ctx, ws, "platform.sweep")
		if _, err := d.Approvals.Sweep(jctx); err != nil {
			d.Log.Warn("fos sweep: approvals", "workspace", ws, "err", err)
		}
		if _, err := d.Spend.ExpireHolds(jctx); err != nil {
			d.Log.Warn("fos sweep: spend holds", "workspace", ws, "err", err)
		}
		if err := WithWorkspaceTx(jctx, d.DB, func(ctx context.Context, tx pgx.Tx) error {
			_, err := sweepIdempotency(ctx, tx, IdempotencyTTL)
			return err
		}); err != nil {
			d.Log.Warn("fos sweep: idempotency", "workspace", ws, "err", err)
		}
	}
}
