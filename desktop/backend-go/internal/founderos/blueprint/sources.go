package blueprint

import (
	"context"
	"errors"
	"strings"
	"sync"

	"github.com/google/uuid"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// LiveSources reads every registry through its owning module's service:
// the same calls that module's own pages make, never a copied table read.
// A module that is not attached answers with the reason, which leaves its
// source unavailable.
func LiveSources(d *platform.Deps) Sources {
	return Sources{
		Workspace:   func(ctx context.Context) (WorkspaceRow, error) { return liveWorkspace(ctx, d) },
		Departments: func(ctx context.Context) ([]DepartmentRow, error) { return liveDepartments(ctx, d) },
		Agents:      func(ctx context.Context) ([]AgentRow, error) { return liveAgents(ctx, d) },
		People:      func(ctx context.Context) ([]PersonRow, error) { return livePeople(ctx, d) },
		Skills:      func(ctx context.Context) ([]SkillRow, error) { return liveSkills(ctx, d) },
		Connectors:  func(ctx context.Context) ([]ConnectorRow, error) { return liveConnectors(ctx, d) },
		Models:      func(ctx context.Context) (ModelSource, error) { return liveModels(ctx, d) },
		Computers:   func(ctx context.Context) ([]ComputerRow, error) { return liveComputers(ctx, d) },
		Services: func(ctx context.Context) ([]platform.ComponentStatus, error) {
			return d.Services.Components(ctx, false), nil
		},
	}
}

var errNotAttached = func(what string) error { return errors.New(what + " is not running in this install.") }

// pageLimit is the page size the sources read with (the §6.3 maximum).
const pageLimit = 200

func liveWorkspace(ctx context.Context, d *platform.Deps) (WorkspaceRow, error) {
	sc, _ := platform.ScopeFrom(ctx)
	p, err := settings.From(d).GetProfile(ctx)
	if err != nil {
		return WorkspaceRow{}, err
	}
	return WorkspaceRow{ID: sc.WorkspaceID, Name: firstNonEmpty(p.Name, "Workspace")}, nil
}

func liveDepartments(ctx context.Context, d *platform.Deps) ([]DepartmentRow, error) {
	ds, err := settings.From(d).ListDepartments(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]DepartmentRow, 0, len(ds))
	for _, x := range ds {
		r := DepartmentRow{ID: x.ID, Name: x.Name, Slug: x.Slug, Position: x.Position}
		if x.Tagline != nil {
			r.Tagline = *x.Tagline
		}
		out = append(out, r)
	}
	return out, nil
}

func liveAgents(ctx context.Context, d *platform.Deps) ([]AgentRow, error) {
	as := agents.From(d)
	if as == nil {
		return nil, errNotAttached("Agents")
	}
	var ids []agents.AgentSummary
	cursor := ""
	for {
		page, next, err := as.ListAgents(ctx, agents.AgentFilter{}, platform.Page{Limit: pageLimit, Cursor: cursor})
		if err != nil {
			return nil, err
		}
		ids = append(ids, page...)
		if next == nil {
			break
		}
		cursor = *next
	}
	sk := skills.From(d)
	sc, _ := platform.ScopeFrom(ctx)
	out := make([]AgentRow, len(ids))
	errs := make([]error, len(ids))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, sum := range ids {
		if sum.Status == agents.StatusArchived {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, id agents.AgentSummary) {
			defer wg.Done()
			defer func() { <-sem }()
			a, err := as.GetAgent(ctx, id.ID)
			if err != nil {
				errs[i] = err
				return
			}
			r := AgentRow{ID: a.ID, Slug: a.Slug, Name: a.Name, Role: a.Role, Tier: a.Tier, Status: a.Status,
				DepartmentID: a.DepartmentID, ReportsTo: a.ReportsTo, ModelRole: a.ModelRole, ComputerID: a.ComputerID, LastRunAt: a.LastRunAt}
			if a.BuiltinKey != nil {
				r.BuiltinKey = *a.BuiltinKey
			}
			if a.ModelOverride != nil {
				r.ModelOverride = *a.ModelOverride
			}
			tc := agents.ToolCtx{Ctx: ctx, WorkspaceID: sc.WorkspaceID.String(), AgentID: a.ID.String(), UserID: sc.UserID, Deps: d}
			for _, g := range a.Tools {
				r.Tools = append(r.Tools, g.ToolName)
				t, ok := agents.LookupTool(d, g.ToolName)
				if !ok {
					continue
				}
				slug := t.Connection
				if slug == "" && t.Configured != nil {
					if ok, href := t.Configured(tc); !ok {
						slug = slugFromHref(href)
					}
				}
				if slug != "" {
					r.Connectors = append(r.Connectors, slug)
				}
			}
			if sk != nil {
				links, err := sk.AgentSkills(ctx, a.ID)
				if err != nil {
					errs[i] = err
					return
				}
				for _, l := range links {
					if x, ok := l.(skills.AgentSkill); ok && x.Status != skills.StatusArchived {
						r.Skills = append(r.Skills, x.Slug)
					}
				}
			}
			out[i] = r
		}(i, sum)
	}
	wg.Wait()
	rows := out[:0:0]
	for i := range out {
		if errs[i] != nil {
			return nil, errs[i]
		}
		if out[i].Name != "" {
			rows = append(rows, out[i])
		}
	}
	return rows, nil
}

func slugFromHref(h string) string {
	if i := strings.Index(h, "#"); i >= 0 && strings.HasPrefix(h, "/connections") {
		return h[i+1:]
	}
	return ""
}

func livePeople(ctx context.Context, d *platform.Deps) ([]PersonRow, error) {
	ms, err := settings.From(d).ListMembers(ctx)
	if err != nil {
		return nil, err
	}
	// M12 records seats in fos_department_people through M05 (R10).
	seats := map[string][]uuid.UUID{}
	if as := agents.From(d); as != nil {
		ps, err := as.People(ctx, nil)
		if err != nil {
			return nil, err
		}
		for _, p := range ps {
			seats[p.UserID] = append(seats[p.UserID], p.DepartmentID)
		}
	}
	out := make([]PersonRow, 0, len(ms))
	for _, m := range ms {
		out = append(out, PersonRow{UserID: m.UserID, Name: m.Name, Role: m.Role, Status: m.Status, Departments: seats[m.UserID]})
	}
	return out, nil
}

func liveSkills(ctx context.Context, d *platform.Deps) ([]SkillRow, error) {
	sk := skills.From(d)
	if sk == nil {
		return nil, errNotAttached("Skills")
	}
	var out []SkillRow
	cursor := ""
	for {
		page, next, err := sk.List(ctx, skills.ListFilter{}, platform.Page{Limit: pageLimit, Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, s := range page {
			out = append(out, SkillRow{Slug: s.Slug, Name: s.Name, Description: s.Description, Domain: s.Domain, Group: s.Group,
				Status: s.Status, Version: s.Version, AgentsCount: s.AgentsCount, Runs30d: s.Runs30d})
		}
		if next == nil {
			return out, nil
		}
		cursor = *next
	}
}

func liveConnectors(ctx context.Context, d *platform.Deps) ([]ConnectorRow, error) {
	l, err := connections.From(d).List(ctx, connections.Filter{})
	if err != nil {
		return nil, err
	}
	out := make([]ConnectorRow, 0, len(l.Items))
	for _, e := range l.Items {
		out = append(out, ConnectorRow{Slug: e.Slug, Name: e.Name, Category: e.Category, Kind: string(e.Kind), State: string(e.State), Detail: e.Detail, Fake: e.Fake})
	}
	return out, nil
}

func liveModels(ctx context.Context, d *platform.Deps) (ModelSource, error) {
	l := llm.From(d)
	if l == nil {
		return ModelSource{}, errNotAttached("The model layer")
	}
	ms := ModelSource{Provider: l.ProviderFor(ctx), Roles: map[string]string{}}
	for r, m := range l.Models() {
		ms.Roles[string(r)] = m
	}
	st, err := connections.From(d).Status(ctx, "llm")
	if err != nil {
		ms.State = string(connections.StateNotSetUp)
	} else {
		ms.State, ms.Detail = string(st.State), st.Detail
	}
	if ms.Provider == "" {
		ms.State = string(connections.StateNotSetUp)
	}
	return ms, nil
}

func liveComputers(ctx context.Context, d *platform.Deps) ([]ComputerRow, error) {
	cs := compute.From(d)
	if cs == nil {
		return nil, errNotAttached("Compute")
	}
	var out []ComputerRow
	cursor := ""
	for {
		res, err := cs.List(ctx, compute.Filter{Limit: pageLimit, Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, c := range res.Items {
			r := ComputerRow{ID: c.ID, Name: c.Name, Kind: string(c.Kind), Role: string(c.Role), Status: string(c.Status), StatusText: c.StatusText}
			if c.StatusReason != nil {
				r.StatusReason = *c.StatusReason
			}
			if c.Assigned != nil {
				r.AssignedKind = string(c.Assigned.Kind)
				if c.Assigned.ID != nil {
					r.AssignedID = *c.Assigned.ID
				}
			}
			if c.Hostname != nil {
				r.Hostname = *c.Hostname
			}
			if c.Region != nil {
				r.Region = *c.Region
			}
			out = append(out, r)
		}
		if res.NextCursor == nil || *res.NextCursor == "" {
			return out, nil
		}
		cursor = *res.NextCursor
	}
}
