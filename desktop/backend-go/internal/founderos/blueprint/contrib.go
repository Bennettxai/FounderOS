package blueprint

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The nine contributors of §6.1. Each maps one registry's rows to nodes,
// edges and groups; the rows come from Sources, which LiveSources reads
// from each owning module's own service (the same calls its pages make),
// and which tests replace with fake registries.

// WorkspaceRow is the workspace (platform).
type WorkspaceRow struct {
	ID   uuid.UUID
	Name string
}

// DepartmentRow is one fos_departments row (M12 Settings).
type DepartmentRow struct {
	ID       uuid.UUID
	Name     string
	Slug     string
	Tagline  string
	Position int
}

// AgentRow is one M05 agent with what it links to.
type AgentRow struct {
	ID            uuid.UUID
	Slug          string
	Name          string
	Role          string
	Tier          string
	Status        string // the M05 derived status
	DepartmentID  *uuid.UUID
	ReportsTo     *uuid.UUID
	BuiltinKey    string
	ModelRole     string
	ModelOverride string
	ComputerID    *uuid.UUID
	Skills        []string // M08 links (slugs)
	Connectors    []string // M10 slugs its tools need
	Tools         []string
	LastRunAt     *time.Time
}

// PersonRow is one workspace member.
type PersonRow struct {
	UserID      string
	Name        string
	Role        string
	Status      string // active | pending | ...
	Departments []uuid.UUID
}

// SkillRow is one M08 skill.
type SkillRow struct {
	Slug        string
	Name        string
	Description string
	Domain      string
	Group       string
	Status      string // draft | live | archived
	Version     string
	AgentsCount int
	Runs30d     int
}

// ConnectorRow is one M10 entry with its state.
type ConnectorRow struct {
	Slug     string
	Name     string
	Category string
	Kind     string // service | oauth | catalogue
	State    string // live | key_saved | error | not_set_up
	Detail   string
	Fake     bool
}

// ModelSource is the §6.9 role table and the provider's M10 state.
type ModelSource struct {
	Provider string            // anthropic | openai_compat | stub | "" (none)
	State    string            // the llm connection state
	Detail   string            // its reason
	Roles    map[string]string // role -> model id
}

// ComputerRow is one M06 registry row.
type ComputerRow struct {
	ID           uuid.UUID
	Name         string
	Kind         string
	Role         string
	Status       string
	StatusText   string
	StatusReason string
	AssignedKind string
	AssignedID   string
	Hostname     string
	Region       string
}

// Sources reads each registry. Every field must be set.
type Sources struct {
	Workspace   func(ctx context.Context) (WorkspaceRow, error)
	Departments func(ctx context.Context) ([]DepartmentRow, error)
	Agents      func(ctx context.Context) ([]AgentRow, error)
	People      func(ctx context.Context) ([]PersonRow, error)
	Skills      func(ctx context.Context) ([]SkillRow, error)
	Connectors  func(ctx context.Context) ([]ConnectorRow, error)
	Models      func(ctx context.Context) (ModelSource, error)
	Computers   func(ctx context.Context) ([]ComputerRow, error)
	Services    func(ctx context.Context) ([]platform.ComponentStatus, error)
}

// once memoises one source for one compile (agents feed both the agents
// and the models contributors).
func once[T any](fn func(context.Context) (T, error)) func(context.Context) (T, error) {
	var o sync.Once
	var v T
	var err error
	done := make(chan struct{})
	return func(ctx context.Context) (T, error) {
		go o.Do(func() {
			v, err = fn(ctx)
			close(done)
		})
		select {
		case <-done:
			return v, err
		case <-ctx.Done():
			var zero T
			return zero, ctx.Err()
		}
	}
}

// Contributors builds the nine contributors over src, in §6.1 order.
func Contributors(src Sources) []Contributor {
	agentsOnce := once(src.Agents)
	return []Contributor{
		contributor{RegWorkspace, nil, func(ctx context.Context, in Input, p *Part) error { return contribWorkspace(ctx, src.Workspace, p) }},
		contributor{RegDepartments, []string{GDepartments}, func(ctx context.Context, in Input, p *Part) error {
			return contribDepartments(ctx, src.Departments, p)
		}},
		contributor{RegAgents, []string{GDepartments, GUnassigned}, func(ctx context.Context, in Input, p *Part) error {
			return contribAgents(ctx, agentsOnce, src.Models, in.Now, p)
		}},
		contributor{RegPeople, []string{GPeople}, func(ctx context.Context, in Input, p *Part) error { return contribPeople(ctx, src.People, p) }},
		contributor{RegSkills, []string{GSkills}, func(ctx context.Context, in Input, p *Part) error { return contribSkills(ctx, src.Skills, p) }},
		contributor{RegConnectors, []string{GConnectors}, func(ctx context.Context, in Input, p *Part) error {
			return contribConnectors(ctx, src.Connectors, p)
		}},
		contributor{RegModels, []string{GModels}, func(ctx context.Context, in Input, p *Part) error {
			return contribModels(ctx, src.Models, agentsOnce, p)
		}},
		contributor{RegComputers, nil, func(ctx context.Context, in Input, p *Part) error { return contribComputers(ctx, src.Computers, p) }},
		contributor{RegServices, []string{GStores, GDaemons, GCloudStores}, func(ctx context.Context, in Input, p *Part) error {
			return contribServices(ctx, src.Services, in.Now, p)
		}},
	}
}

// ---- workspace ----

// CoreID is the workspace node's id.
func CoreID(ws uuid.UUID) string { return NodeID(graph.KindCore, ws.String()) }

func contribWorkspace(ctx context.Context, src func(context.Context) (WorkspaceRow, error), p *Part) error {
	w, err := src(ctx)
	if err != nil {
		return err
	}
	p.Rows = 1
	p.Add(NodeSpec{Kind: graph.KindCore, RegID: w.ID.String(), Label: w.Name, Status: StatusLive, Reason: "This workspace.",
		Sub: "Workspace", Source: RegWorkspace, Href: "/settings#workspace", Extra: map[string]any{"container_id": CWorkspace}})
	return nil
}

// ---- departments ----

func deptGroupID(id uuid.UUID) string { return "group:department:" + id.String() }

func contribDepartments(ctx context.Context, src func(context.Context) ([]DepartmentRow, error), p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Position < rows[j].Position })
	for _, d := range rows {
		p.Rows++
		id := p.Add(NodeSpec{Kind: graph.KindDepartment, RegID: d.ID.String(), Label: d.Name, Status: StatusLive,
			Reason: "A department of this workspace.", Group: GDepartments, Sub: firstNonEmpty(d.Tagline, "Department"),
			Source: RegDepartments, Href: "/agents?dept=" + d.ID.String(), Facts: map[string]string{"slug": d.Slug}})
		nid := id
		p.Group(graph.Group{ID: deptGroupID(d.ID), Label: d.Name, ContainerID: CWorkspace, ParentID: graph.Ptr(GDepartments),
			Level: 2, KindFilter: []string{graph.KindAgent}, NodeID: &nid})
	}
	return nil
}

// ---- agents ----

// AgentStatus maps the M05 derived status (§6.1). ok false: not drawn.
func AgentStatus(st string) (status, reason string, ok bool) {
	switch st {
	case "running":
		return StatusLive, "Running now.", true
	case "idle":
		return StatusLive, "Idle and ready to run.", true
	case "needs_setup":
		return StatusNotSetUp, "Needs setup: a tool or model it uses is not set up.", true
	case "error":
		return StatusError, "Its last run failed.", true
	case "paused":
		return StatusOff, "Paused.", true
	case "archived":
		return "", "", false
	}
	return StatusConfigured, "Reported as " + st + ".", true
}

// ModelFor resolves an agent's model: its override, else its role's model.
func ModelFor(a AgentRow, roles map[string]string) string {
	if a.ModelOverride != "" {
		return a.ModelOverride
	}
	r := a.ModelRole
	if r == "" {
		r = "agent"
	}
	return roles[r]
}

func contribAgents(ctx context.Context, src func(context.Context) ([]AgentRow, error), models func(context.Context) (ModelSource, error), now time.Time, p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	ms, merr := models(ctx)
	roles := ms.Roles
	if merr != nil {
		roles = nil // the models source reports its own failure
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	for _, a := range rows {
		status, reason, ok := AgentStatus(a.Status)
		if !ok {
			continue
		}
		p.Rows++
		group := GUnassigned
		if a.DepartmentID != nil {
			group = deptGroupID(*a.DepartmentID)
		}
		model := ModelFor(a, roles)
		facts := map[string]string{"role": a.Role, "tier": a.Tier, "skills": strconv.Itoa(len(a.Skills)), "tools": strconv.Itoa(len(a.Tools))}
		if model != "" {
			facts["model"] = model
		}
		if a.LastRunAt != nil {
			facts["last run"] = ago(now, *a.LastRunAt)
		} else {
			facts["last run"] = "Never"
		}
		if len(a.Tools) > 0 {
			names := append([]string(nil), a.Tools...)
			sort.Strings(names)
			if len(names) > toolFactMax {
				names = append(names[:toolFactMax], fmt.Sprintf("and %d more", len(a.Tools)-toolFactMax))
			}
			facts["tool names"] = strings.Join(names, ", ")
		}
		extra := map[string]any{}
		if a.BuiltinKey != "" {
			extra["builtin_key"] = a.BuiltinKey
		}
		id := p.Add(NodeSpec{Kind: graph.KindAgent, RegID: a.ID.String(), Label: a.Name, Status: status, Reason: reason,
			Group: group, Sub: firstNonEmpty(a.Role, "Agent"), Source: RegAgents, Href: "/agents?agent=" + a.ID.String(),
			Facts: facts, Extra: extra})
		if a.DepartmentID != nil {
			p.Link(id, NodeID(graph.KindDepartment, a.DepartmentID.String()), graph.EdgeMemberOf)
		}
		if a.ReportsTo != nil {
			p.Link(id, NodeID(graph.KindAgent, a.ReportsTo.String()), graph.EdgeReportsTo)
		}
		for _, s := range uniq(a.Skills) {
			p.Link(id, NodeID(graph.KindSkill, s), graph.EdgeUsesSkill)
		}
		for _, c := range uniq(a.Connectors) {
			p.Link(id, NodeID(graph.KindConnector, c), graph.EdgeUses)
		}
		if model != "" {
			p.Link(id, NodeID(graph.KindModel, model), graph.EdgeUses)
		}
		if a.ComputerID != nil {
			p.Link(id, NodeID(graph.KindComputer, a.ComputerID.String()), graph.EdgeRunsOn)
		}
	}
	return nil
}

// toolFactMax caps the tool names an agent's facts list (tools are facts,
// not drawn nodes: §10).
const toolFactMax = 12

// ---- people ----

func contribPeople(ctx context.Context, src func(context.Context) ([]PersonRow, error), p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	for _, m := range rows {
		if m.Status != "" && m.Status != "active" {
			continue // pending invites are not drawn
		}
		p.Rows++
		id := p.Add(NodeSpec{Kind: graph.KindPerson, RegID: m.UserID, Label: firstNonEmpty(m.Name, "Member"), Status: StatusLive,
			Reason: "An active member of this workspace.", Group: GPeople, Sub: firstNonEmpty(upperFirst(m.Role), "Member"),
			Source: RegPeople, Href: "/settings#members", Facts: map[string]string{"role": m.Role}})
		for _, d := range m.Departments {
			p.Link(id, NodeID(graph.KindDepartment, d.String()), graph.EdgeMemberOf)
		}
	}
	return nil
}

// ---- skills ----

// SkillStatus maps an M08 status. ok false: not drawn.
func SkillStatus(st string) (status, reason string, ok bool) {
	switch st {
	case "live":
		return StatusLive, "Published and loadable.", true
	case "draft":
		return StatusConfigured, "Draft: not published yet.", true
	case "archived":
		return "", "", false
	}
	return StatusConfigured, "Reported as " + st + ".", true
}

func skillGroupID(domain, group string) string { return "group:skills:" + domain + "/" + group }

func contribSkills(ctx context.Context, src func(context.Context) ([]SkillRow, error), p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Domain != rows[j].Domain {
			return rows[i].Domain < rows[j].Domain
		}
		if rows[i].Group != rows[j].Group {
			return rows[i].Group < rows[j].Group
		}
		return rows[i].Name < rows[j].Name
	})
	seen := map[string]bool{}
	for _, s := range rows {
		status, reason, ok := SkillStatus(s.Status)
		if !ok {
			continue
		}
		p.Rows++
		gid := skillGroupID(s.Domain, s.Group)
		if !seen[gid] {
			seen[gid] = true
			p.Group(graph.Group{ID: gid, Label: s.Domain + " / " + s.Group, ContainerID: CWorkspace, ParentID: graph.Ptr(GSkills),
				Level: 2, KindFilter: []string{graph.KindSkill}})
		}
		p.Add(NodeSpec{Kind: graph.KindSkill, RegID: s.Slug, Label: s.Name, Status: status, Reason: reason, Group: gid,
			Sub: s.Description, Source: RegSkills, Href: "/skills/" + s.Slug,
			Facts: map[string]string{"domain": s.Domain, "group": s.Group, "version": s.Version, "agents": strconv.Itoa(s.AgentsCount), "runs (30 days)": strconv.Itoa(s.Runs30d)},
			Extra: map[string]any{"slug": s.Slug}})
	}
	return nil
}

// ---- connectors ----

// ConnectorStatus maps an M10 state (§6.7: key_saved is Key saved, never
// Live).
func ConnectorStatus(st, detail string) (status, reason string) {
	switch st {
	case "live":
		return StatusLive, firstNonEmpty(detail, "Verified working.")
	case "key_saved":
		return StatusConfigured, firstNonEmpty(detail, "Key saved; not verified yet.")
	case "error":
		return StatusError, firstNonEmpty(detail, "Its check failed.")
	}
	return StatusNotSetUp, firstNonEmpty(detail, "Not set up.")
}

func contribConnectors(ctx context.Context, src func(context.Context) ([]ConnectorRow, error), p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	for _, c := range rows {
		if c.Kind != "service" && c.Kind != "oauth" {
			continue // catalogue-only entries carry no state
		}
		status, reason := ConnectorStatus(c.State, c.Detail)
		spec := NodeSpec{Kind: graph.KindConnector, RegID: c.Slug, Label: c.Name, Status: status, Reason: reason, Group: GConnectors,
			Sub: firstNonEmpty(c.Category, "Connector"), Source: RegConnectors, Href: "/connections#" + c.Slug,
			Facts: map[string]string{"kind": c.Kind, "category": c.Category}, Extra: map[string]any{"fake": c.Fake, "slug": c.Slug}}
		if status == StatusNotSetUp {
			p.AddOptional(spec) // drawn when an agent or daemon needs it
			continue
		}
		p.Rows++
		p.Add(spec)
	}
	return nil
}

// ---- models ----

// ModelStatus maps the provider's state (§6.1).
func ModelStatus(ms ModelSource) (status, reason string) {
	if ms.Provider == "stub" {
		return StatusConfigured, "stub provider"
	}
	switch ms.State {
	case "live":
		return StatusLive, firstNonEmpty(ms.Detail, "The provider answered.")
	case "key_saved":
		return StatusConfigured, firstNonEmpty(ms.Detail, "Key saved; not verified yet.")
	case "error":
		return StatusError, firstNonEmpty(ms.Detail, "The provider's check failed.")
	}
	return StatusNotSetUp, firstNonEmpty(ms.Detail, "No model provider is set up.")
}

var roleOrder = []string{"agent", "router", "deep", "cheap"}

func contribModels(ctx context.Context, src func(context.Context) (ModelSource, error), agents func(context.Context) ([]AgentRow, error), p *Part) error {
	ms, err := src(ctx)
	if err != nil {
		return err
	}
	byModel := map[string][]string{}
	for _, r := range roleOrder {
		if m := ms.Roles[r]; m != "" {
			byModel[m] = append(byModel[m], r)
		}
	}
	overrides := map[string]bool{}
	if rows, aerr := agents(ctx); aerr == nil {
		for _, a := range rows {
			if _, _, ok := AgentStatus(a.Status); ok && a.ModelOverride != "" {
				overrides[a.ModelOverride] = true
				if _, in := byModel[a.ModelOverride]; !in {
					byModel[a.ModelOverride] = nil
				}
			}
		}
	}
	status, reason := ModelStatus(ms)
	for _, m := range sortedKeys(byModel) {
		roles := byModel[m]
		facts := map[string]string{"provider": firstNonEmpty(ms.Provider, "none")}
		if len(roles) > 0 {
			facts["roles"] = strings.Join(roles, ", ")
		}
		if overrides[m] {
			facts["overridden by agents"] = "yes"
		}
		sub := "Model"
		if len(roles) > 0 {
			sub = "Role: " + strings.Join(roles, ", ")
		}
		spec := NodeSpec{Kind: graph.KindModel, RegID: m, Label: m, Status: status, Reason: reason, Group: GModels, Sub: sub,
			Source: RegModels, Href: "/settings#models", Facts: facts, Extra: map[string]any{"roles": nonNil(roles)}}
		if status == StatusNotSetUp {
			p.AddOptional(spec)
			continue
		}
		p.Rows++
		p.Add(spec)
	}
	return nil
}

// ---- computers ----

// ComputerStatus maps an M06 status. ok false: not drawn (gone).
func ComputerStatus(st, text string) (status, reason string, ok bool) {
	why := func(def string) string { return firstNonEmpty(text, def) }
	switch st {
	case "running":
		return StatusLive, why("Running."), true
	case "making", "starting", "waiting":
		return StatusConfigured, why("Starting up."), true
	case "stopping", "asleep", "stopped":
		return StatusOff, why("Not running."), true
	case "offline", "error":
		return StatusError, why("Not answering."), true
	case "gone":
		return "", "", false
	}
	return StatusConfigured, why("Reported as " + st + "."), true
}

// ComputerContainer is a machine container's id.
func ComputerContainer(id string) string { return "container:computer:" + id }

func contribComputers(ctx context.Context, src func(context.Context) ([]ComputerRow, error), p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Name != rows[j].Name {
			return rows[i].Name < rows[j].Name
		}
		return rows[i].ID.String() < rows[j].ID.String()
	})
	for _, c := range rows {
		reason := c.StatusReason
		status, r, ok := ComputerStatus(c.Status, c.StatusText)
		if !ok {
			continue
		}
		reason = firstNonEmpty(reason, r)
		p.Rows++
		cid := ComputerContainer(c.ID.String())
		id := p.Add(NodeSpec{Kind: graph.KindComputer, RegID: c.ID.String(), Label: c.Name, Status: status, Reason: reason,
			Sub: kindLabel(c.Kind), Source: RegComputers, Href: "/compute/" + c.ID.String(),
			Facts: map[string]string{"kind": kindLabel(c.Kind), "role": c.Role, "region": c.Region, "hostname": c.Hostname},
			Extra: map[string]any{"container_id": cid}})
		nid := id
		p.Containers = append(p.Containers, graph.Container{ID: cid, Kind: ContainerMachine, Label: c.Name, Members: []string{}, NodeID: &nid})
		if c.AssignedKind == "agent" && c.AssignedID != "" {
			p.Link(NodeID(graph.KindAgent, c.AssignedID), id, graph.EdgeRunsOn)
		}
	}
	return nil
}

func kindLabel(k string) string {
	switch k {
	case "miosa_computer":
		return "Cloud computer"
	case "miosa_sandbox":
		return "Sandbox"
	case "own_machine":
		return "Own machine"
	}
	return k
}

// ---- services (platform.Services components) ----

// InstallID is this install's machine node id.
const InstallID = "computer:install"

func componentStatus(st platform.ComponentState) string {
	switch st {
	case platform.ComponentLive:
		return StatusLive
	case platform.ComponentConfigured:
		return StatusConfigured
	case platform.ComponentError:
		return StatusError
	case platform.ComponentOff:
		return StatusOff
	}
	return StatusNotSetUp
}

func computerDaemons(id string) string { return "group:computer:" + id + ":daemons" }

func contribServices(ctx context.Context, src func(context.Context) ([]platform.ComponentStatus, error), now time.Time, p *Part) error {
	rows, err := src(ctx)
	if err != nil {
		return err
	}
	machine := ""
	for _, c := range rows {
		if c.Kind == platform.ComponentMachine && c.Slug == "install" {
			machine = InstallID
		}
	}
	seenGroups := map[string]bool{}
	for _, c := range rows {
		p.Rows++
		facts := map[string]string{}
		for k, v := range c.Facts {
			facts[k] = v
		}
		if c.Fake {
			facts["fake"] = "yes"
		}
		facts["checked"] = ago(now, c.CheckedAt)
		reason := firstNonEmpty(c.Reason, "Registered when it started.")
		switch c.Kind {
		case platform.ComponentMachine:
			p.Add(NodeSpec{Kind: graph.KindComputer, RegID: c.Slug, Label: c.Label, Status: componentStatus(c.State), Reason: reason,
				Sub: "This install", Source: RegServices, Facts: facts, Extra: map[string]any{"container_id": CInstall, "install": true}})
			continue
		case platform.ComponentStore:
			group := GStores
			where := "This install"
			if c.Where == platform.WhereCloud {
				group, where = GCloudStores, "Cloud"
			}
			facts["where"] = where
			id := p.Add(NodeSpec{Kind: graph.KindStore, RegID: c.Slug, Label: c.Label, Status: componentStatus(c.State), Reason: reason,
				Group: group, Sub: "Store", Source: RegServices, Facts: facts})
			if c.Where != platform.WhereCloud {
				p.Link(id, whereNode(c.Where, machine), graph.EdgeRunsOn)
			}
		case platform.ComponentDaemon:
			group := GDaemons
			if c.Where != "" && c.Where != platform.WhereInstall && c.Where != platform.WhereCloud {
				group = computerDaemons(c.Where)
				if !seenGroups[group] {
					seenGroups[group] = true
					p.Group(graph.Group{ID: group, Label: "Daemons", ContainerID: ComputerContainer(c.Where), Level: 1, KindFilter: []string{graph.KindDaemon}})
				}
			}
			id := p.Add(NodeSpec{Kind: graph.KindDaemon, RegID: c.Slug, Label: c.Label, Status: componentStatus(c.State), Reason: reason,
				Group: group, Sub: "Daemon", Source: RegServices, Facts: facts})
			if c.Where != platform.WhereCloud {
				p.Link(id, whereNode(c.Where, machine), graph.EdgeRunsOn)
			}
			for _, s := range uniq(c.Reads) {
				p.Link(id, NodeID(graph.KindStore, s), graph.EdgeReads)
			}
			for _, s := range uniq(c.Writes) {
				p.Link(id, NodeID(graph.KindStore, s), graph.EdgeDeliversTo) // §11 Q1: writes are drawn as delivers_to
			}
			for _, s := range uniq(c.Uses) {
				p.Link(id, NodeID(graph.KindConnector, s), graph.EdgeUses)
			}
		}
	}
	return nil
}

func whereNode(where, install string) string {
	if where == "" || where == platform.WhereInstall {
		if install == "" {
			return InstallID // dangling: reported as a problem
		}
		return install
	}
	return NodeID(graph.KindComputer, where)
}

// ---- helpers ----

func firstNonEmpty(vs ...string) string {
	for _, v := range vs {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func uniq(v []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range v {
		if x != "" && !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func ago(now, t time.Time) string {
	if t.IsZero() {
		return "Never"
	}
	d := now.Sub(t)
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		return fmt.Sprintf("%d min ago", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h ago", int(d.Hours()))
	}
	return fmt.Sprintf("%d days ago", int(d.Hours()/24))
}
