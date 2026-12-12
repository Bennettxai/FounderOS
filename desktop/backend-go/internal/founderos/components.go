package founderos

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/blueprint"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// M09 §6.2: this install's machine, stores and daemons register on
// d.Services from the code path that started them, so the Blueprint draws
// exactly what runs and nothing that did not start.

// Component slugs.
const (
	compInstall  = "install"
	compPostgres = "postgres"
	compRedis    = "redis"
	compOE       = "oe"
	compCINTEL   = "cintel"
	compStorage  = "storage"
	compMIOSA    = "miosa"
)

// registerComponents runs at the end of Build: the host, then each store
// whose client actually started.
func registerComponents(d *platform.Deps) {
	host, err := os.Hostname()
	if err != nil || host == "" {
		host = "This machine"
	}
	d.Services.RegisterComponent(platform.Component{Slug: compInstall, Kind: platform.ComponentMachine, Label: host,
		Where: platform.WhereInstall, Facts: map[string]string{"hostname": host, "platform": runtime.GOOS + "/" + runtime.GOARCH}})

	if d.DB != nil {
		pool := d.DB
		cfg := pool.Config().ConnConfig
		d.Services.RegisterComponent(platform.Component{Slug: compPostgres, Kind: platform.ComponentStore, Label: "BusinessOS database",
			Where: whereHost(cfg.Host), Facts: map[string]string{"engine": "Postgres", "database": cfg.Database},
			Health: func(ctx context.Context) platform.ComponentHealth {
				ctx, cancel := context.WithTimeout(ctx, time.Second)
				defer cancel()
				start := time.Now()
				if err := pool.Ping(ctx); err != nil {
					return platform.ComponentHealth{State: platform.ComponentError, Reason: "Ping failed: " + err.Error()}
				}
				return platform.ComponentHealth{State: platform.ComponentLive, Reason: fmt.Sprintf("Answered a ping in %d ms.", time.Since(start).Milliseconds())}
			}})
	}
	if d.Redis != nil {
		rdb := d.Redis
		d.Services.RegisterComponent(platform.Component{Slug: compRedis, Kind: platform.ComponentStore, Label: "Redis",
			Where: whereHost(hostOf(rdb.Options().Addr)), Facts: map[string]string{"use": "event relay"},
			Health: func(ctx context.Context) platform.ComponentHealth {
				if err := rdb.Ping(ctx).Err(); err != nil {
					return platform.ComponentHealth{State: platform.ComponentError, Reason: "Ping failed: " + err.Error()}
				}
				return platform.ComponentHealth{State: platform.ComponentLive, Reason: "Answered a ping."}
			}})
	}
	if o := oe.From(d); o != nil && o.Configured() {
		where := whereURL(d.Config.OE.URL)
		if o.FakeOE != nil {
			where = platform.WhereInstall // the fake runs in this process
		}
		d.Services.RegisterComponent(platform.Component{Slug: compOE, Kind: platform.ComponentStore, Label: "OptimalEngine",
			Where: where, Facts: map[string]string{"holds": "the brain"}, Health: d.Services.HealthOf("oe")})
	}
	if c := cintel.From(d); c != nil {
		// The install's own client (the demo workspace's fake isn't one of
		// this install's components).
		if sc, ok := c.(*cintel.Scoped); ok && !c.Fake() {
			c = sc.Real()
		}
		if _, off := c.(cintel.NotConfigured); !off {
			where := whereURL(d.Config.CINTEL.URL)
			if c.Fake() {
				where = platform.WhereInstall
			}
			d.Services.RegisterComponent(platform.Component{Slug: compCINTEL, Kind: platform.ComponentStore, Label: "Content Lab service",
				Where: where, Health: d.Services.HealthOf("cintel")})
		}
	}
	if st := storage.From(d); st != nil {
		where, kind := platform.WhereCloud, "S3"
		if _, local := st.Backend().(*storage.Local); local {
			where, kind = platform.WhereInstall, "Local folder"
		}
		d.Services.RegisterComponent(platform.Component{Slug: compStorage, Kind: platform.ComponentStore, Label: "Media storage",
			Where: where, Facts: map[string]string{"backend": kind},
			Health: func(ctx context.Context) platform.ComponentHealth {
				_, err := st.Stat(ctx, "00000000-0000-0000-0000-000000000000/blueprint/probe/health")
				if err == nil || errors.Is(err, storage.ErrNotFound) {
					return platform.ComponentHealth{State: platform.ComponentLive, Reason: "Answered a probe read."}
				}
				return platform.ComponentHealth{State: platform.ComponentError, Reason: "A probe read failed: " + err.Error()}
			}})
	}
	if m := miosa.From(d); m != nil && (m.Fake() || d.Config.MIOSA.APIKey != "") {
		d.Services.RegisterComponent(platform.Component{Slug: compMIOSA, Kind: platform.ComponentStore, Label: "MIOSA API",
			Where: platform.WhereCloud, Facts: map[string]string{"holds": "cloud computers"}, Health: d.Services.HealthOf("miosa")})
	}
}

// registerStartedDaemons runs in Boot after each worker started. They
// report no heartbeat yet, so they read Configured ("Started; no run
// reported yet") until they beat through d.Services.Beat.
func registerStartedDaemons(d *platform.Deps) {
	daemon := func(slug, label string, interval time.Duration, reads, writes []string) {
		d.Services.RegisterComponent(platform.Component{Slug: slug, Kind: platform.ComponentDaemon, Label: label, Where: platform.WhereInstall,
			Reads: present(d, reads...), Writes: present(d, writes...), Interval: interval, Health: d.Services.BeatHealth(slug, interval)})
	}
	daemon("event-hub", "Event hub", 0, nil, present(d, compRedis))
	if d.DB != nil {
		daemon("platform-sweeper", "Platform sweeper", d.Config.SweepInterval, []string{compPostgres}, []string{compPostgres})
		daemon("compute-workers", "Compute workers", 0, []string{compPostgres, compMIOSA}, []string{compPostgres})
		daemon("usage-metering", "Usage metering", 0, []string{compPostgres}, []string{compPostgres})
		daemon("agent-recovery", "Agent run recovery", 0, []string{compPostgres}, []string{compPostgres})
		daemon("studio-sweep", "Studio sweep", 0, []string{compPostgres, compStorage}, []string{compPostgres})
		daemon("funnel-daily", "Funnel daily", 24*time.Hour, []string{compPostgres}, []string{compPostgres})
		daemon("skills-index", "Skills index retries", 0, []string{compPostgres}, []string{compOE})
	}
}

// jobDaemons declares what each FounderOS job type on upstream's queue
// reads and writes.
var jobDaemons = map[string]struct {
	label         string
	reads, writes []string
	uses          []string
}{
	links.JobType:          {"Service links repair", []string{compPostgres}, []string{compOE, compCINTEL}, nil},
	connections.JobType:    {"Connection checks", []string{compPostgres}, []string{compPostgres}, nil},
	agents.ScheduleJobType: {"Agent schedules", []string{compPostgres}, []string{compPostgres}, nil},
	agents.CommitJobType:   {"Chat memory commit", []string{compPostgres}, []string{compOE}, nil},
}

// registerJobDaemon runs from RegisterJobs for each handler a job worker
// registers: one daemon per job type.
func registerJobDaemon(d *platform.Deps, jobType string) {
	decl, ok := jobDaemons[jobType]
	label := decl.label
	if !ok {
		label = jobType
	}
	d.Services.RegisterComponent(platform.Component{Slug: "job:" + jobType, Kind: platform.ComponentDaemon, Label: label,
		Where: platform.WhereInstall, Reads: present(d, decl.reads...), Writes: present(d, decl.writes...), Uses: decl.uses,
		Facts:  map[string]string{"job type": jobType, "queue": "upstream background jobs"},
		Health: blueprint.JobHealth(d.DB, jobType, d.Now)})
}

// present keeps the store slugs that registered (a relation to a store
// that did not start would be a dangling edge).
func present(d *platform.Deps, slugs ...string) []string {
	have := map[string]bool{}
	for _, c := range d.Services.ComponentSlugs() {
		have[c] = true
	}
	var out []string
	for _, s := range slugs {
		if have[s] {
			out = append(out, s)
		}
	}
	return out
}

func hostOf(addr string) string {
	if h, _, err := net.SplitHostPort(addr); err == nil {
		return h
	}
	return addr
}

func whereURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return platform.WhereInstall
	}
	return whereHost(u.Hostname())
}

// whereHost places a store: loopback or a socket is this install, anything
// else is the cloud.
func whereHost(h string) string {
	h = strings.TrimSpace(h)
	if h == "" || strings.HasPrefix(h, "/") || h == "localhost" {
		return platform.WhereInstall
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return platform.WhereInstall
	}
	return platform.WhereCloud
}
