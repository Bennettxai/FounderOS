package home

import (
	"context"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// ViewTeam is the team view on the shared graph service (SPEC §7.4,
// M01-B03): GET /api/v1/fos/graph?view=team.
const ViewTeam = "team"

// teamTopics make the cached view stale: agents (runs, edits, people),
// compute (machines an agent runs on) and settings (departments).
var teamTopics = []platform.Topic{platform.TopicAgents, platform.TopicCompute, platform.TopicSettings}

// TeamTTL caps how long a team payload is served between topic moves.
const TeamTTL = 60 * time.Second

func registerTeamView(d *platform.Deps) {
	graph.RegisterView(d, graph.View{Name: ViewTeam, Module: Module, Topics: teamTopics, TTL: TeamTTL, Build: teamBuilder{d}.build})
}

type teamBuilder struct{ d *platform.Deps }

func ring(n int) *int { return &n }

// Node ids.
func deptNode(id uuid.UUID) string               { return "department:" + id.String() }
func agentNode(id uuid.UUID) string              { return "agent:" + id.String() }
func personNode(user string, d uuid.UUID) string { return "person:" + user + "@" + d.String() }
func computerNode(id uuid.UUID) string           { return "computer:" + id.String() }

// maxReportsLookups bounds the per-agent reads that find reports_to.
const maxReportsLookups = 200

// build is the team view: core, departments (pillar), agents (member_of a
// department, reports_to their lead, runs_on their computer), people seated
// in departments (R10, member_of) and computers. Every read is a member-level
// route of its module (the payload is cached per workspace, for every role),
// and a module switched off adds nothing.
func (b teamBuilder) build(ctx context.Context, in graph.Input) (graph.Payload, error) {
	d := b.d
	p := graph.Payload{Nodes: []graph.Node{}, Edges: []graph.Edge{}}
	p.Nodes = append(p.Nodes, graph.Node{ID: "core", Kind: graph.KindCore, Label: "Team", Ring: ring(0), Status: "live", Data: map[string]any{}})

	depts := []settings.Department{}
	if readable(ctx, d, "GET", "/settings/departments") {
		ds, err := settings.From(d).ListDepartments(ctx)
		if err != nil {
			return p, err
		}
		depts = ds
	}
	sort.SliceStable(depts, func(i, j int) bool { return depts[i].Position < depts[j].Position })
	deptName := map[uuid.UUID]string{}
	for _, dp := range depts {
		deptName[dp.ID] = dp.Name
		data := map[string]any{"position": dp.Position, "slug": dp.Slug, "href": "/agents?dept=" + dp.Slug}
		if dp.ColourToken != nil {
			data["colour_token"] = *dp.ColourToken
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: deptNode(dp.ID), Kind: graph.KindDepartment, Label: dp.Name, Ring: ring(1), Status: "live", Data: data})
		p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: deptNode(dp.ID), Kind: graph.EdgePillar})
	}

	if !readable(ctx, d, "GET", "/agents") {
		return p, nil
	}
	as := agents.From(d)
	list, _, err := pages(listCap, func(pg platform.Page) ([]agents.AgentSummary, *string, error) {
		return as.ListAgents(ctx, agents.AgentFilter{}, pg)
	})
	if err != nil {
		return p, err
	}
	doing := map[uuid.UUID]string{}
	if readable(ctx, d, "GET", "/agents/tasks") {
		tasks, _, err := as.ListTasks(ctx, agents.TaskFilter{Status: "doing"}, platform.Page{Limit: 200})
		if err != nil {
			return p, err
		}
		for _, t := range tasks {
			if t.AgentID != nil {
				if _, ok := doing[*t.AgentID]; !ok {
					doing[*t.AgentID] = t.Title
				}
			}
		}
	}
	drawn := map[uuid.UUID]bool{}
	for _, a := range list {
		if a.Status == agents.StatusArchived {
			continue
		}
		drawn[a.ID] = true
		data := map[string]any{"href": agentHref(a.ID), "role": a.Role, "tier": a.Tier, "builtin": a.Builtin, "current_task": nil, "department": nil}
		if t, ok := doing[a.ID]; ok {
			data["current_task"] = t
		}
		var parent *string
		if a.DepartmentID != nil {
			if name, ok := deptName[*a.DepartmentID]; ok {
				id := deptNode(*a.DepartmentID)
				parent = &id
				data["department"] = name
				data["department_id"] = a.DepartmentID.String()
			}
		}
		p.Nodes = append(p.Nodes, graph.Node{ID: agentNode(a.ID), Kind: graph.KindAgent, Label: a.Name, ParentID: parent, Ring: ring(2), Status: a.Status, Data: data})
		if parent != nil {
			p.Edges = append(p.Edges, graph.Edge{Source: agentNode(a.ID), Target: *parent, Kind: graph.EdgeMemberOf})
		}
	}
	// reports_to comes from each agent's own record (GET /agents/:id).
	n := 0
	for _, a := range list {
		if !drawn[a.ID] || n >= maxReportsLookups {
			continue
		}
		n++
		full, err := as.GetAgent(ctx, a.ID)
		if err != nil {
			continue
		}
		if full.ReportsTo != nil && drawn[*full.ReportsTo] {
			p.Edges = append(p.Edges, graph.Edge{Source: agentNode(a.ID), Target: agentNode(*full.ReportsTo), Kind: graph.EdgeReportsTo})
		}
	}

	if readable(ctx, d, "GET", "/agents/people") {
		people, err := as.People(ctx, nil)
		if err != nil {
			return p, err
		}
		for _, pp := range people {
			if _, ok := deptName[pp.DepartmentID]; !ok {
				continue
			}
			label := pp.UserID
			if pp.Name != nil && *pp.Name != "" {
				label = *pp.Name
			}
			id := personNode(pp.UserID, pp.DepartmentID)
			parent := deptNode(pp.DepartmentID)
			p.Nodes = append(p.Nodes, graph.Node{ID: id, Kind: graph.KindPerson, Label: label, ParentID: &parent, Ring: ring(2), Status: "live",
				Data: map[string]any{"user_id": pp.UserID, "title": pp.Title, "department_id": pp.DepartmentID.String()}})
			p.Edges = append(p.Edges, graph.Edge{Source: id, Target: parent, Kind: graph.EdgeMemberOf})
		}
	}

	if readable(ctx, d, "GET", "/compute/computers") && compute.From(d) != nil {
		machines, err := computeSource{d}.all(ctx, compute.Filter{})
		if err != nil {
			return p, err
		}
		have := map[uuid.UUID]bool{}
		for _, m := range machines {
			have[m.ID] = true
			p.Nodes = append(p.Nodes, graph.Node{ID: computerNode(m.ID), Kind: graph.KindComputer, Label: m.Name, Ring: ring(3), Status: string(m.Status),
				Data: map[string]any{"kind": string(m.Kind), "href": computerHref(m.ID)}})
		}
		for _, a := range list {
			if drawn[a.ID] && a.ComputerID != nil && have[*a.ComputerID] {
				p.Edges = append(p.Edges, graph.Edge{Source: agentNode(a.ID), Target: computerNode(*a.ComputerID), Kind: graph.EdgeRunsOn})
			}
		}
	}
	return p, nil
}
