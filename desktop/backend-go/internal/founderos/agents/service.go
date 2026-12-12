package agents

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Service is M05's logic: agents, threads, the runtime and routing.
type Service struct {
	d   *platform.Deps
	reg *Registry

	mu       sync.Mutex
	builtins map[string]BuiltinAgent

	lanes   *lanes
	streams *streams
	watch   *approvalWatch
	runs    sync.WaitGroup

	// RouterTimeout caps the Conductor's router call (§6.2: 5 s).
	RouterTimeout time.Duration
	// HistoryTokens is the history window per turn (§6.1: 24,000 tokens).
	HistoryTokens int
}

type svcKey struct{}

var svcMu sync.Mutex

// From returns d's agents service, creating it on first use so modules can
// register tools and built-ins in any order.
func From(d *platform.Deps) *Service {
	svcMu.Lock()
	defer svcMu.Unlock()
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := &Service{
		d: d, reg: registry(d), builtins: map[string]BuiltinAgent{},
		lanes: newLanes(), streams: newStreams(), RouterTimeout: 5 * time.Second, HistoryTokens: 24000,
	}
	s.watch = newApprovalWatch(s)
	s.builtins[ConductorKey] = conductorBuiltin()
	d.Provide(svcKey{}, s)
	s.registerDeliverableKind()
	s.registerOwnTools()
	return s
}

// Wait blocks until every run started so far has finished (tests).
func (s *Service) Wait() { s.runs.Wait() }

func (s *Service) now() time.Time { return s.d.Now().UTC() }

// ---- built-in agents ----

// BuiltinGrant is a tool a built-in agent is created with.
type BuiltinGrant struct {
	Tool        string
	AutoApprove bool
}

// BuiltinAgent is a module's own agent (the Conductor, M02's studio). It is
// structural like a department: created when its module is enabled, never
// archived or deleted (pause only).
type BuiltinAgent struct {
	Key          string // builtin_key, e.g. "studio"
	Module       string // the fos_modules id that owns it
	Slug         string
	Name         string
	Role         string
	Charter      string
	Instructions string
	ModelRole    string // agent (default), deep or cheap
	MaxSteps     int    // default 8
	Tools        []BuiltinGrant
	// TurnContext adds a per-turn block to the system prompt (M02's subject).
	TurnContext func(ctx context.Context, t TurnInfo) (string, error)
}

// TurnInfo is what a built-in's TurnContext sees.
type TurnInfo struct {
	AgentID, ThreadID, RunID uuid.UUID
	ContextKey               *string
	UserID                   string
}

// RegisterBuiltin adds a module's built-in agent (call it from Register).
func RegisterBuiltin(d *platform.Deps, b BuiltinAgent) {
	if !regexp.MustCompile(`^[a-z][a-z0-9_]{1,39}$`).MatchString(b.Key) || b.Key == ConductorKey {
		panic(fmt.Sprintf("founderos: bad built-in agent key %q", b.Key))
	}
	if b.Name == "" || !slugPattern.MatchString(b.Slug) || b.Module == "" {
		panic(fmt.Sprintf("founderos: built-in agent %s needs a name, a slug and a module", b.Key))
	}
	s := From(d)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, dup := s.builtins[b.Key]; dup {
		panic(fmt.Sprintf("founderos: built-in agent %s registered twice", b.Key))
	}
	s.builtins[b.Key] = b
}

func conductorBuiltin() BuiltinAgent {
	return BuiltinAgent{
		Key: ConductorKey, Module: Module, Slug: "conductor", Name: "Conductor", Role: "Routes the team thread",
		Charter: "Read each team message, hand it to the agent best placed to answer, and answer yourself when no agent fits.",
		Instructions: "Answer plainly and briefly. When you hand work on, say who has it. " +
			"Never claim an action ran until its result arrives.",
		Tools: []BuiltinGrant{{Tool: DelegateTool}},
	}
}

func (s *Service) builtin(key string) (BuiltinAgent, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.builtins[key]
	return b, ok
}

// EnsureBuiltins creates the workspace's built-in agents whose module is
// enabled (the workspace-create hook and the first read both call it).
func (s *Service) EnsureBuiltins(ctx context.Context) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return platform.ErrNoScope
	}
	s.mu.Lock()
	list := make([]BuiltinAgent, 0, len(s.builtins))
	for _, b := range s.builtins {
		list = append(list, b)
	}
	s.mu.Unlock()
	sort.Slice(list, func(i, j int) bool { return list[i].Key < list[j].Key })
	for _, b := range list {
		if on, err := s.d.ModuleEnabled(ctx, b.Module); err != nil {
			return err
		} else if !on {
			continue
		}
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			if _, err := getAgentByBuiltin(ctx, tx, b.Key); err == nil {
				return nil
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			slug := b.Slug
			for i := 2; ; i++ {
				taken, err := slugTaken(ctx, tx, slug, uuid.Nil)
				if err != nil {
					return err
				}
				if !taken {
					break
				}
				slug = fmt.Sprintf("%s-%d", b.Slug, i)
			}
			role := b.ModelRole
			if role == "" {
				role = "agent"
			}
			steps := b.MaxSteps
			if steps <= 0 {
				steps = llm.DefaultMaxSteps
			}
			key := b.Key
			by := "system"
			a, created, err := insertBuiltin(ctx, tx, sc.WorkspaceID, newAgent{
				slug: slug, name: b.Name, role: b.Role, tier: "lead", charter: b.Charter, instructions: b.Instructions,
				modelRole: role, state: StateActive, builtinKey: &key, createdBy: &by, maxSteps: steps,
			})
			if err != nil || !created {
				return err // !created: another request made it first
			}
			for _, g := range s.defaultGrants(b) {
				if err := addGrant(ctx, tx, sc.WorkspaceID, a.ID, g, "system"); err != nil {
					return err
				}
			}
			_, err = s.d.Activity.Write(ctx, tx, platform.Entry{
				Topic: platform.TopicAgents, Type: "agent.created", SubjectKind: "agent", SubjectID: a.ID.String(),
				Summary: "Built-in agent " + a.Name + " was added.", Data: map[string]any{"builtin_key": b.Key},
				ActorKind: platform.ActorSystem, ActorID: "agents.builtins",
			})
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

// defaultGrants: every read tool (§7.2), plus the built-in's own grants.
// The owning module's Locked tools are fixed on its own built-in (R12).
func (s *Service) defaultGrants(b BuiltinAgent) []Grant {
	byName := map[string]Grant{}
	for _, t := range Tools(s.d) {
		if t.Class == platform.ClassRead {
			byName[t.Name] = Grant{ToolName: t.Name, AutoApprove: t.DefaultAutoApprove, Locked: t.Locked && t.Module == b.Module}
		}
	}
	for _, g := range b.Tools {
		t, ok := LookupTool(s.d, g.Tool)
		if !ok {
			continue
		}
		auto := (g.AutoApprove || t.DefaultAutoApprove) && autoApproveAllowedFor(t)
		byName[t.Name] = Grant{ToolName: t.Name, AutoApprove: auto, Locked: t.Locked && t.Module == b.Module}
	}
	out := make([]Grant, 0, len(byName))
	for _, g := range byName {
		out = append(out, g)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ToolName < out[j].ToolName })
	return out
}

// ---- agents ----

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// Slugify is §6.2's name-slug: lower, runs of [^a-z0-9] to "-".
func Slugify(s string) string {
	return strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(s), "-"), "-")
}

var (
	tiers      = map[string]bool{"lead": true, "specialist": true, "worker": true}
	modelRoles = map[string]bool{"agent": true, "deep": true, "cheap": true}
	states     = map[string]bool{StateActive: true, StatePaused: true, StateArchived: true}
)

// CreateAgent is POST /agents.
func (s *Service) CreateAgent(ctx context.Context, in AgentInput) (Agent, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Agent{}, platform.ErrNoScope
	}
	if in.State != nil {
		return Agent{}, platform.BadRequest("state_not_allowed", "A new agent starts active; set its state afterwards.")
	}
	a := Agent{Tier: "worker", ModelRole: "agent", State: StateActive, MaxSteps: llm.DefaultMaxSteps}
	if err := applyInput(&a, in, true); err != nil {
		return Agent{}, err
	}
	if a.Slug == "" {
		a.Slug = clip(Slugify(a.Name), 60)
		a.Slug = strings.Trim(a.Slug, "-")
	}
	if a.Slug == "" || !slugPattern.MatchString(a.Slug) {
		return Agent{}, platform.BadRequest("invalid_slug", "The slug must be lowercase letters, digits and dashes (at most 60).")
	}
	var out Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := s.checkRefs(ctx, tx, a); err != nil {
			return err
		}
		if taken, err := slugTaken(ctx, tx, a.Slug, uuid.Nil); err != nil {
			return err
		} else if taken {
			return platform.Conflict("slug_taken", fmt.Sprintf("An agent called %s already exists.", a.Slug))
		}
		by := sc.UserID
		created, err := insertAgent(ctx, tx, sc.WorkspaceID, newAgent{
			slug: a.Slug, name: a.Name, role: a.Role, tier: a.Tier, charter: a.Charter, instructions: a.Instructions,
			modelRole: a.ModelRole, state: StateActive, departmentID: a.DepartmentID, reportsTo: a.ReportsTo,
			computerID: a.ComputerID, modelOverride: a.ModelOverride, ownerUserID: a.OwnerUserID, createdBy: &by, maxSteps: a.MaxSteps,
			runner: a.Runner, harnessPreset: a.HarnessPreset, fallbackRunner: a.FallbackRunner,
		})
		if err != nil {
			return err
		}
		for _, g := range s.defaultGrants(BuiltinAgent{}) {
			if err := addGrant(ctx, tx, sc.WorkspaceID, created.ID, g, sc.UserID); err != nil {
				return err
			}
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicAgents, Type: "agent.created", SubjectKind: "agent", SubjectID: created.ID.String(),
			Summary: "Agent " + created.Name + " was added.",
		}); err != nil {
			return err
		}
		out, err = s.decorate(ctx, tx, created)
		return err
	})
	return out, err
}

// UpdateAgent is PATCH /agents/:id.
func (s *Service) UpdateAgent(ctx context.Context, id uuid.UUID, in AgentInput) (Agent, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Agent{}, platform.ErrNoScope
	}
	var out Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getAgent(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		next := cur
		if err := applyInput(&next, in, false); err != nil {
			return err
		}
		if cur.Builtin {
			if next.Slug != cur.Slug || next.Name != cur.Name {
				return platform.Conflict("builtin_locked", "A built-in agent keeps its name and slug.")
			}
			if next.State == StateArchived {
				return platform.Conflict("builtin_locked", "A built-in agent can be paused, never archived.")
			}
		}
		if next.State == StateArchived && cur.State != StateArchived && !sc.Role.AtLeast(platform.RoleAdmin) {
			return platform.Forbidden("role_required", "Archiving an agent needs the admin role or higher.")
		}
		if next.ComputerID != cur.ComputerID && !sameUUID(next.ComputerID, cur.ComputerID) {
			return platform.BadRequest("computer_via_compute", "Assign a computer from Compute; it sets the agent's computer.")
		}
		if !slugPattern.MatchString(next.Slug) || len(next.Slug) > 60 {
			return platform.BadRequest("invalid_slug", "The slug must be lowercase letters, digits and dashes (at most 60).")
		}
		if next.Slug != cur.Slug {
			if taken, err := slugTaken(ctx, tx, next.Slug, id); err != nil {
				return err
			} else if taken {
				return platform.Conflict("slug_taken", fmt.Sprintf("An agent called %s already exists.", next.Slug))
			}
		}
		if err := s.checkRefs(ctx, tx, next); err != nil {
			return err
		}
		if next.ReportsTo != nil && !sameUUID(next.ReportsTo, cur.ReportsTo) {
			chain, err := reportsChain(ctx, tx, *next.ReportsTo)
			if err != nil {
				return err
			}
			for _, x := range chain {
				if x == id {
					return platform.Conflict("reports_to_cycle", fmt.Sprintf("That would make %s report to itself.", cur.Name))
				}
			}
		}
		saved, err := updateAgent(ctx, tx, next)
		if err != nil {
			return err
		}
		if saved.State == StateArchived && cur.State != StateArchived {
			// An archived agent runs nothing: its schedules stop and their
			// upstream mirrors go.
			list, err := listSchedules(ctx, tx, &id)
			if err != nil {
				return err
			}
			for _, sch := range list {
				if !sch.Enabled {
					continue
				}
				sch.Enabled = false
				if err := updateSchedule(ctx, tx, sch, true); err != nil {
					return err
				}
				if err := unmirrorSchedule(ctx, tx, sch.ID); err != nil {
					return err
				}
			}
		}
		typ := "agent.updated"
		if saved.State != cur.State {
			typ = "agent." + saved.State
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicAgents, Type: typ, SubjectKind: "agent", SubjectID: id.String(),
			Summary: "Agent " + saved.Name + " was updated.",
		}); err != nil {
			return err
		}
		out, err = s.decorate(ctx, tx, saved)
		return err
	})
	return out, err
}

func sameUUID(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func applyInput(a *Agent, in AgentInput, create bool) error {
	str := func(p *string, max int, field string, required bool, dst *string) error {
		if p == nil {
			if required && create {
				return platform.BadRequest("invalid_"+field, fmt.Sprintf("%s is required.", field))
			}
			return nil
		}
		v := strings.TrimSpace(*p)
		if required && v == "" {
			return platform.BadRequest("invalid_"+field, fmt.Sprintf("%s is required.", field))
		}
		if len([]rune(v)) > max {
			return platform.BadRequest("invalid_"+field, fmt.Sprintf("Keep %s under %d characters.", field, max+1))
		}
		*dst = v
		return nil
	}
	if err := str(in.Name, 80, "name", true, &a.Name); err != nil {
		return err
	}
	if err := str(in.Role, 120, "role", false, &a.Role); err != nil {
		return err
	}
	if err := str(in.Charter, 2000, "charter", false, &a.Charter); err != nil {
		return err
	}
	if in.Instructions != nil {
		if len([]rune(*in.Instructions)) > 20000 {
			return platform.BadRequest("invalid_instructions", "Keep the instructions under 20,000 characters.")
		}
		a.Instructions = *in.Instructions
	}
	if in.Slug != nil {
		a.Slug = strings.TrimSpace(*in.Slug)
	}
	if in.Tier != nil {
		if !tiers[*in.Tier] {
			return platform.BadRequest("invalid_tier", "tier must be lead, specialist or worker.")
		}
		a.Tier = *in.Tier
	}
	if in.ModelRole != nil {
		if !modelRoles[*in.ModelRole] {
			return platform.BadRequest("invalid_model_role", "model_role must be agent, deep or cheap.")
		}
		a.ModelRole = *in.ModelRole
	}
	if in.ModelOverride != nil || in.clear["model_override"] {
		if in.ModelOverride == nil || *in.ModelOverride == "" {
			a.ModelOverride = nil
		} else if _, ok := llm.PriceFor(*in.ModelOverride); !ok {
			return platform.BadRequest("unknown_model", fmt.Sprintf("%s isn't in the price table, so it can't be used.", *in.ModelOverride))
		} else {
			v := *in.ModelOverride
			a.ModelOverride = &v
		}
	}
	if in.State != nil {
		if !states[*in.State] {
			return platform.BadRequest("invalid_state", "state must be active, paused or archived.")
		}
		a.State = *in.State
	}
	if in.MaxSteps != nil {
		if *in.MaxSteps < 1 || *in.MaxSteps > 16 {
			return platform.BadRequest("invalid_max_steps", "max_steps must be from 1 to 16.")
		}
		a.MaxSteps = *in.MaxSteps
	}
	if in.DepartmentID != nil || in.clear["department_id"] {
		a.DepartmentID = in.DepartmentID
	}
	if in.ReportsTo != nil || in.clear["reports_to"] {
		a.ReportsTo = in.ReportsTo
	}
	if in.OwnerUserID != nil || in.clear["owner_user_id"] {
		a.OwnerUserID = in.OwnerUserID
	}
	if err := applyRunnerInput(a, in, create); err != nil { // 2.2 A §3.11 (runner_fields.go)
		return err
	}
	if create && (in.ComputerID != nil) {
		a.ComputerID = in.ComputerID
	} else if in.ComputerID != nil || in.clear["computer_id"] {
		a.ComputerID = in.ComputerID
	}
	return nil
}

func (s *Service) checkRefs(ctx context.Context, tx pgx.Tx, a Agent) error {
	if a.DepartmentID != nil {
		if ok, err := departmentVisible(ctx, tx, *a.DepartmentID); err != nil {
			return err
		} else if !ok {
			return platform.BadRequest("unknown_department", "That department doesn't exist in this workspace.")
		}
	}
	if a.ReportsTo != nil {
		if a.ID != uuid.Nil && *a.ReportsTo == a.ID {
			return platform.Conflict("reports_to_cycle", fmt.Sprintf("That would make %s report to itself.", a.Name))
		}
		if _, err := getAgent(ctx, tx, *a.ReportsTo); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return platform.BadRequest("unknown_reports_to", "The agent it reports to doesn't exist in this workspace.")
			}
			return err
		}
	}
	if a.ComputerID != nil && a.ID == uuid.Nil {
		return platform.BadRequest("computer_via_compute", "Assign a computer from Compute after creating the agent.")
	}
	return nil
}

// GetAgent is GET /agents/:id.
func (s *Service) GetAgent(ctx context.Context, id uuid.UUID) (Agent, error) {
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	var out Agent
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		out, err = s.decorate(ctx, tx, a)
		return err
	})
	return out, err
}

// decorate fills status, grants (with configured state) and the last run.
func (s *Service) decorate(ctx context.Context, tx pgx.Tx, a Agent) (Agent, error) {
	grants, err := listGrants(ctx, tx, a.ID)
	if err != nil {
		return a, err
	}
	a.Tools = s.describeGrants(ctx, a, grants)
	if sb := s.skills(); sb != nil {
		if a.Skills, err = sb.AgentSkills(ctx, a.ID); err != nil {
			return a, err
		}
	}
	running, err := liveRunAgents(ctx, tx)
	if err != nil {
		return a, err
	}
	if a.LastRun, err = lastRun(ctx, tx, a.ID); err != nil {
		return a, err
	}
	a.Status = s.status(ctx, a, a.Tools, running[a.ID])
	if err := withAvatar(ctx, tx, &a); err != nil {
		return a, err
	}
	if a.ComputerID != nil {
		if cb := s.compute(); cb != nil {
			if c, err := cb.Computer(ctx, *a.ComputerID); err == nil {
				var v any = ConnectedComputer{ID: c.ID, Name: c.Name, Kind: c.Kind, Status: c.Status, Href: "/compute/" + c.ID.String()}
				a.Computer = &v
			}
		}
	}
	return a, nil
}

func (s *Service) describeGrants(ctx context.Context, a Agent, grants []Grant) []Grant {
	sc, _ := platform.ScopeFrom(ctx)
	tc := ToolCtx{Ctx: ctx, WorkspaceID: sc.WorkspaceID.String(), AgentID: a.ID.String(), UserID: sc.UserID, Deps: s.d}
	out := make([]Grant, 0, len(grants))
	for _, g := range grants {
		t, ok := LookupTool(s.d, g.ToolName)
		g.Known = ok
		if ok {
			g.Class, g.Module = string(t.Class), t.Module
			okc, href := t.configured(tc)
			g.Configured = okc
			if !okc && href != "" {
				g.SetupHref = &href
			}
		}
		out = append(out, g)
	}
	return out
}

// status is §4's derived status.
func (s *Service) status(ctx context.Context, a Agent, grants []Grant, running bool) string {
	switch {
	case a.State == StateArchived:
		return StatusArchived
	case a.State == StatePaused:
		return StatusPaused
	case running:
		return StatusRunning
	}
	if !s.modelConfigured(ctx) {
		return StatusNeedsSetup
	}
	for _, g := range grants {
		if g.Known && !g.Configured {
			return StatusNeedsSetup
		}
	}
	if a.LastRunOK != nil && !*a.LastRunOK {
		return StatusError
	}
	return StatusIdle
}

// modelConfigured reports whether ctx has a model provider: the install's,
// or in a demo workspace the scripted model its calls go to (D25, master
// §12 CR28), whatever keys the install has.
func (s *Service) modelConfigured(ctx context.Context) bool {
	l := llm.From(s.d)
	return l != nil && l.ProviderFor(ctx) != ""
}

// ListAgents is GET /agents.
func (s *Service) ListAgents(ctx context.Context, f AgentFilter, p platform.Page) ([]AgentSummary, *string, error) {
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	var after struct {
		Slug string `json:"s"`
	}
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
	}
	var out []AgentSummary
	var next *string
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		list, err := listAgents(ctx, tx, f, after.Slug, 0)
		if err != nil {
			return err
		}
		if err := withAvatars(ctx, tx, list); err != nil {
			return err
		}
		grants, err := grantsByAgent(ctx, tx)
		if err != nil {
			return err
		}
		running, err := liveRunAgents(ctx, tx)
		if err != nil {
			return err
		}
		counts := map[uuid.UUID]int{}
		if sb := s.skills(); sb != nil {
			if counts, err = sb.SkillCounts(ctx); err != nil {
				return err
			}
		}
		for _, a := range list {
			st := s.status(ctx, a, s.describeGrants(ctx, a, grants[a.ID]), running[a.ID])
			if f.Status != "" && st != f.Status {
				continue
			}
			out = append(out, AgentSummary{
				ID: a.ID, Slug: a.Slug, Name: a.Name, Role: a.Role, DepartmentID: a.DepartmentID, Tier: a.Tier, Status: st,
				Builtin: a.Builtin, ComputerID: a.ComputerID, LastRunAt: a.LastRunAt, LastRunOK: a.LastRunOK, SkillsCount: counts[a.ID], Avatar: a.Avatar,
				Runner: a.Runner,
			})
			if len(out) > p.Limit {
				break
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if len(out) > p.Limit {
		out = out[:p.Limit]
		c := platform.EncodeCursor(map[string]string{"s": out[len(out)-1].Slug})
		next = &c
	}
	return out, next, nil
}

// ListTools is GET /agents/tools: the registry with each tool's honest state.
func (s *Service) ListTools(ctx context.Context) ([]ToolView, error) {
	avail, err := s.d.AvailableTools(ctx)
	if err != nil {
		return nil, err
	}
	on := map[string]bool{}
	for _, t := range avail {
		on[t.Name] = true
	}
	sc, _ := platform.ScopeFrom(ctx)
	tc := ToolCtx{Ctx: ctx, WorkspaceID: sc.WorkspaceID.String(), UserID: sc.UserID, Deps: s.d}
	out := []ToolView{}
	for _, t := range Tools(s.d) {
		if !on[t.Name] {
			continue
		}
		ok, href := t.configured(tc)
		v := ToolView{
			Name: t.Name, Module: t.Module, Class: string(t.Class), Description: t.Description, ArgsSchema: t.schema,
			Configured: ok, DefaultAutoApprove: t.DefaultAutoApprove, Locked: t.Locked, AutoApproveAllowed: autoApproveAllowedFor(t),
		}
		if !ok && href != "" {
			v.SetupHref = &href
		}
		out = append(out, v)
	}
	return out, nil
}

// SetTools is PUT /agents/:id/tools: replaces the agent's grants.
// auto_approve is refused for send and destroy tools (every role), and needs
// admin for write and spend tools (§5.1). Locked grants can't change (R12).
func (s *Service) SetTools(ctx context.Context, id uuid.UUID, in []GrantInput) ([]Grant, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	var out []Grant
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgent(ctx, tx, id)
		if err != nil {
			return notFound(err)
		}
		if a.State == StateArchived {
			return platform.Conflict("agent_archived", "An archived agent is read only.")
		}
		cur, err := listGrants(ctx, tx, id)
		if err != nil {
			return err
		}
		curBy := map[string]Grant{}
		for _, g := range cur {
			curBy[g.ToolName] = g
		}
		seen := map[string]bool{}
		var next []Grant
		for _, g := range in {
			if seen[g.ToolName] {
				return platform.BadRequest("duplicate_tool", fmt.Sprintf("%s is listed twice.", g.ToolName))
			}
			seen[g.ToolName] = true
			t, ok := LookupTool(s.d, g.ToolName)
			if !ok {
				return platform.BadRequest("unknown_tool", fmt.Sprintf("There is no tool called %s.", g.ToolName)).WithDetail(map[string]string{"tool": g.ToolName})
			}
			prev, had := curBy[g.ToolName]
			if had && prev.Locked {
				if g.AutoApprove != prev.AutoApprove {
					return platform.Conflict("grant_locked", fmt.Sprintf("%s is fixed on this agent by its module.", t.Name))
				}
				next = append(next, prev)
				continue
			}
			if g.AutoApprove {
				if !autoApproveAllowed(t.Class) {
					return platform.BadRequest("auto_approve_not_allowed", fmt.Sprintf("%s is a %s tool; it always asks for approval.", t.Name, t.Class))
				}
				if t.NeverAuto {
					// W01-SEC-09c.
					return platform.BadRequest("auto_approve_not_allowed", fmt.Sprintf("%s always asks for approval: %s.", t.Name, neverAutoTable[t.Name]))
				}
				if (t.Class == platform.ClassWrite || t.Class == platform.ClassSpend || t.ClassFor != nil) &&
					!(had && prev.AutoApprove) && !sc.Role.AtLeast(platform.RoleAdmin) {
					return platform.Forbidden("role_required", "Turning on auto-approve for a write or spend tool needs the admin role or higher.")
				}
			}
			next = append(next, Grant{ToolName: t.Name, AutoApprove: g.AutoApprove})
		}
		for _, g := range cur {
			if g.Locked && !seen[g.ToolName] {
				return platform.Conflict("grant_locked", fmt.Sprintf("%s is fixed on this agent by its module.", g.ToolName))
			}
		}
		if err := replaceGrants(ctx, tx, sc.WorkspaceID, id, next, sc.UserID); err != nil {
			return err
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicAgents, Type: "agent.tools", SubjectKind: "agent", SubjectID: id.String(),
			Summary: fmt.Sprintf("%s's tools changed (%d granted).", a.Name, len(next)),
		}); err != nil {
			return err
		}
		saved, err := listGrants(ctx, tx, id)
		if err != nil {
			return err
		}
		out = s.describeGrants(ctx, a, saved)
		return nil
	})
	return out, err
}

// SetComputer records the agent's latest computer. Only M06 calls it, on
// assignment (§4: one agent may hold several computers; this is the latest).
func (s *Service) SetComputer(ctx context.Context, agentID uuid.UUID, computerID *uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return setAgentComputer(ctx, tx, agentID, computerID) })
}
