package platform

// Every job's demo policy (W12 §3.5, W01-SEC-10e).
//
//	skip  install-level work against a real provider (the MIOSA credit pull,
//	      billing sync, OptimalEngine commit retries): it never runs for a
//	      demo workspace.
//	fake  work that acts through resolved clients (agent schedules, the Studio
//	      sweep, the Content Lab radar): in a demo workspace it runs against
//	      the fakes, like any action there.
//
// A job name a JobScope call uses without a policy here fails
// TestEveryJobDeclaresDemoPolicy (an AST scan of every JobScope call), and a
// job type registered on upstream's queue without one fails the boot.

import (
	"context"
	"fmt"
	"sort"
	"sync"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DemoPolicy is a job's rule for demo workspaces.
type DemoPolicy string

const (
	DemoSkip DemoPolicy = "skip"
	DemoFake DemoPolicy = "fake"
)

// jobDemoPolicies is every FounderOS job and its policy. Job types on
// upstream's queue are here too (links, connections, agents).
var jobDemoPolicies = map[string]DemoPolicy{
	// Real-provider, install-level work: never for a demo workspace.
	"fos-usage-miosa-pull":    DemoSkip, // reads the install's MIOSA account
	"fos-usage-credits":       DemoSkip,
	"fos-usage-billing-sync":  DemoSkip, // reads Stripe
	"fos-hooks-stripe":        DemoSkip,
	"fos-oe-commit-retry":     DemoSkip,
	"fos-service-links":       DemoSkip,
	"fos-links-repair":        DemoSkip, // makes the OE and Content Lab tenants
	"fos-connections-check":   DemoSkip, // calls each provider's check endpoint
	"fos-connections-refresh": DemoSkip,
	"fos-studio-drive-scan":   DemoSkip, // lists the real Drive
	"fos-compute-rates":       DemoSkip, // reads MIOSA's price list
	"compute.webhook":         DemoSkip, // MIOSA's signed webhooks
	"compute.worker_auth":     DemoSkip, // machine tokens never authenticate in demo (W12-08)
	"burn.local":              DemoSkip, // this Mac's transcripts are real usage
	"import:glados":           DemoSkip, // W09-48: no import into a demo workspace

	// W13: this Mac's Canopy (a host shell): never for a demo workspace
	// (canopy.tick and canopy.keys are below).
	"canopy.status": DemoSkip,

	// Local or resolved-client work: runs against the fakes in a demo scope.
	"platform.sweep":                DemoFake,
	"platform.secrets_reseal":       DemoFake, // W01-SEC-11a: local re-encryption, no provider call
	"platform.demo_flag":            DemoFake,
	"platform.egress_guard":         DemoFake,
	"settings.invite_peek":          DemoFake,
	"settings.workspace_teardown":   DemoFake,
	"contentlab.audience":           DemoFake,
	"agents.workspace_users":        DemoFake,
	"fos.agent_schedule":            DemoFake,
	"fos-thread-commit":             DemoFake,
	"fos-usage-alerts":              DemoFake,
	"fos-usage-reservations-expire": DemoFake,
	"fos-usage-retention":           DemoFake,
	"fos-usage-rollup-repair":       DemoFake,
	"fos-funnel-daily":              DemoFake,
	"fos-compute-idle":              DemoFake,
	"fos-compute-keepalive":         DemoFake,
	"fos-compute-meter":             DemoFake,
	"fos-compute-poll":              DemoFake,
	"fos-compute-retention":         DemoFake,
	"fos-compute-sweep":             DemoFake,
	"fos-compute-track":             DemoFake,
	"fos-compute-ttl-warn":          DemoFake,
	"fos-studio-sweep":              DemoFake,
	"fos-studio-demo-worker":        DemoFake, // the demo workspace's own Studio machines (studio/demo_worker.go), in-process
	"fos-lab-scheduler":             DemoFake,
	"fos-lab-usage-sync":            DemoFake,
	"fos-lab-health-poll":           DemoFake,
	"demo.generate":                 DemoFake,
	"demo.advance":                  DemoFake,
	"demo.teardown":                 DemoFake,
	"demo.seed_fakes":               DemoFake,
	"fos-studio-angles":             DemoFake, // Find angles: the Apify client resolves per scope
	"fos-studio-provision":          DemoFake, // cloud workers: the MIOSA client resolves per scope
	"fos-studio-tag":                DemoFake, // the tagger: the model resolves per scope
	"fos-studio-thread-notice":      DemoFake,
	"fos-studio-wake":               DemoFake,
	"links.ensure":                  DemoFake, // workspace-first-seen: OE and Content Lab tenants on the resolved (fake) clients
	"agents.builtins":               DemoFake,
	// 2.2 A: agent.state recomputes and the Conductor's plan work (K7,
	// dispatch); local rows only, the model resolves per scope.
	"agents.state":     DemoFake,
	"agents.conductor": DemoFake,
	// W14's notifier: approval notices, chat replies and review notices are
	// in-app only in a demo scope (the webpush slug resolves to its fake).
	"notify.approval": DemoFake,
	"notify.chat":     DemoFake,
	"notify.studio":   DemoFake,

	// W13's Canopy runs coding agents as the host user; it is hidden in a
	// demo workspace (W12 Q5, W12-29), so its jobs never run for one.
	"canopy.keys": DemoSkip,
	"canopy.tick": DemoSkip,

	// 2.2 C: the nightly Trash purge deletes windows deleted 30 days ago; local
	// rows only, so it runs in a demo workspace too.
	"canvas.trash_purge": DemoFake,

	// 2.2 B (K6): the refresh a Brain subscriber or an own ingest asks for
	// reads through the resolved (fake) OE client; the event log and its
	// prune are local rows. A demo workspace emits K6 from its fakes (B-60).
	"brainevents.refresh": DemoFake,
	"brainevents.log":     DemoFake,
	"brainevents.prune":   DemoFake,
}

// JobPolicies is the registry on Deps: the table above plus any a module
// declares at boot.
type JobPolicies struct {
	mu sync.RWMutex
	m  map[string]DemoPolicy
}

func newJobPolicies() *JobPolicies {
	m := make(map[string]DemoPolicy, len(jobDemoPolicies))
	for k, v := range jobDemoPolicies {
		m[k] = v
	}
	return &JobPolicies{m: m}
}

// Declare adds or replaces job's policy.
func (j *JobPolicies) Declare(job string, p DemoPolicy) error {
	if p != DemoSkip && p != DemoFake {
		return fmt.Errorf("founderos: job %q: demo policy must be skip or fake", job)
	}
	j.mu.Lock()
	j.m[job] = p
	j.mu.Unlock()
	return nil
}

// Policy returns job's policy.
func (j *JobPolicies) Policy(job string) (DemoPolicy, bool) {
	j.mu.RLock()
	defer j.mu.RUnlock()
	p, ok := j.m[job]
	return p, ok
}

// Require fails when job has no policy (boot: every queued job type).
func (j *JobPolicies) Require(job string) error {
	if _, ok := j.Policy(job); !ok {
		return fmt.Errorf("founderos: job %q declares no demo policy (skip or fake)", job)
	}
	return nil
}

// Names lists every declared job, sorted.
func (j *JobPolicies) Names() []string {
	j.mu.RLock()
	defer j.mu.RUnlock()
	out := make([]string, 0, len(j.m))
	for k := range j.m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// DeclaredJobPolicy is the static table's policy for job (tests).
func DeclaredJobPolicy(job string) (DemoPolicy, bool) {
	p, ok := jobDemoPolicies[job]
	return p, ok
}

// WorkspaceFilter narrows a cross-workspace loop.
type WorkspaceFilter int

const (
	// AllWorkspaces includes demo workspaces (fake jobs).
	AllWorkspaces WorkspaceFilter = iota
	// SkipDemo leaves demo workspaces out (skip jobs).
	SkipDemo
)

// WorkspaceIDsFiltered lists every workspace, without the demo ones under
// SkipDemo. A failure to read the demo list is an error, never "no demo".
func WorkspaceIDsFiltered(ctx context.Context, db *pgxpool.Pool, f WorkspaceFilter) ([]uuid.UUID, error) {
	ids, err := workspaceIDs(ctx, db)
	if err != nil || f != SkipDemo {
		return ids, err
	}
	return dropDemo(ctx, db, ids)
}

// ForJob lists the workspaces job may loop over: SkipDemo when its policy is
// skip, or when it has none (fail closed).
func (d *Deps) ForJob(ctx context.Context, job string, ids []uuid.UUID) ([]uuid.UUID, error) {
	if p, ok := d.Jobs.Policy(job); ok && p == DemoFake {
		return ids, nil
	}
	return dropDemo(ctx, d.DB, ids)
}

func dropDemo(ctx context.Context, db *pgxpool.Pool, ids []uuid.UUID) ([]uuid.UUID, error) {
	if db == nil {
		return ids, nil
	}
	demo, err := DemoWorkspaceIDs(ctx, db)
	if err != nil {
		return nil, fmt.Errorf("list demo workspaces: %w", err)
	}
	skip := make(map[uuid.UUID]bool, len(demo))
	for _, id := range demo {
		skip[id] = true
		NoteDemoWorkspace(id)
	}
	out := ids[:0:0]
	for _, id := range ids {
		if !skip[id] {
			out = append(out, id)
		}
	}
	return out, nil
}
