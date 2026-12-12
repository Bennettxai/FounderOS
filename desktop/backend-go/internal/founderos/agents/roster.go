package agents

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The roster's reads (M05-B14): the activity union, the stat tiles, Works
// with, Connected to, the people seated in departments, the model list and
// the dock width.

// Activity is GET /agents/activity: runs, assistant and tool messages,
// broadcast replies and deliverable decisions, newest first. User turns are
// never in it.
func (s *Service) Activity(ctx context.Context, agent *uuid.UUID, p platform.Page) ([]ActivityItem, *string, error) {
	var after struct {
		At time.Time `json:"a"`
		ID string    `json:"i"`
	}
	var at *time.Time
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
		at = &after.At
	}
	if err := s.syncDeliverables(ctx); err != nil {
		s.d.Log.Warn("agents: deliverables sync", "err", err)
	}
	var out []ActivityItem
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = activityRows(ctx, tx, agent, at, after.ID, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		c := platform.EncodeCursor(map[string]any{"a": last.At, "i": last.ID})
		next = &c
	}
	if out == nil {
		out = []ActivityItem{}
	}
	return out, next, nil
}

// Stats is GET /agents/stats. Each tile comes from its own source; a tile
// whose source can't answer is null (shown absent), never 0.
func (s *Service) Stats(ctx context.Context) (Stats, error) {
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	_ = s.syncDeliverables(ctx)
	var out Stats
	type q struct {
		dst  **int
		name string
		sql  string
	}
	for _, x := range []q{
		{&out.Total, "total", `SELECT count(*) FROM fos_agents WHERE state <> 'archived'`},
		{&out.Active, "active", `SELECT count(*) FROM fos_agents WHERE state = 'active'`},
		{&out.OpenTasks, "open_tasks", `SELECT count(*) FROM fos_agent_tasks WHERE status <> 'done'`},
		{&out.Schedules, "schedules", `SELECT count(*) FROM fos_agent_schedules WHERE enabled`},
		{&out.Runs7d, "runs_7d", `SELECT fos_agent_runs_7d()`},
		{&out.Pending, "pending_deliverables", `SELECT count(*) FROM fos_deliverables WHERE status = 'pending'`},
	} {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			n, err := countInt(ctx, tx, x.sql)
			if err != nil {
				return err
			}
			*x.dst = n
			return nil
		})
		if err != nil {
			s.d.Log.Warn("agents: stat unknown", "stat", x.name, "err", err)
			*x.dst = nil
		}
	}
	return out, nil
}

// WorksWith is GET /agents/:id/works-with: who the agent works with, walked
// out to depth (1 to 10) through reports-to, reports, the same department
// and the same computer. Each agent appears once, at its nearest depth.
func (s *Service) WorksWith(ctx context.Context, id uuid.UUID, depth int) ([]WorksWithItem, error) {
	if depth == 0 {
		depth = 1
	}
	if depth < 1 || depth > MaxWorksWithDepth {
		return nil, platform.BadRequest("invalid_depth", fmt.Sprintf("depth is 1 to %d.", MaxWorksWithDepth))
	}
	var all []Agent
	var grants map[uuid.UUID][]Grant
	var running map[uuid.UUID]bool
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getAgent(ctx, tx, id); err != nil {
			return notFound(err)
		}
		var err error
		if all, err = listAgents(ctx, tx, AgentFilter{}, "", 0); err != nil {
			return err
		}
		if err = withAvatars(ctx, tx, all); err != nil {
			return err
		}
		if grants, err = grantsByAgent(ctx, tx); err != nil {
			return err
		}
		running, err = liveRunAgents(ctx, tx)
		return err
	})
	if err != nil {
		return nil, err
	}
	byID := map[uuid.UUID]Agent{}
	for _, a := range all {
		if a.State != StateArchived || a.ID == id {
			byID[a.ID] = a
		}
	}
	type edge struct {
		to       uuid.UUID
		relation string
	}
	neighbours := func(a Agent) []edge {
		var out []edge
		if a.ReportsTo != nil {
			out = append(out, edge{*a.ReportsTo, "reports_to"})
		}
		for _, b := range all {
			if b.ID == a.ID || b.State == StateArchived {
				continue
			}
			switch {
			case b.ReportsTo != nil && *b.ReportsTo == a.ID:
				out = append(out, edge{b.ID, "report"})
			case a.DepartmentID != nil && b.DepartmentID != nil && *a.DepartmentID == *b.DepartmentID:
				out = append(out, edge{b.ID, "department"})
			case a.ComputerID != nil && b.ComputerID != nil && *a.ComputerID == *b.ComputerID:
				out = append(out, edge{b.ID, "computer"})
			}
		}
		return out
	}
	seen := map[uuid.UUID]bool{id: true}
	frontier := []uuid.UUID{id}
	var out []WorksWithItem
	for d := 1; d <= depth && len(frontier) > 0 && len(out) < 200; d++ {
		var next []uuid.UUID
		for _, from := range frontier {
			a, ok := byID[from]
			if !ok {
				continue
			}
			for _, e := range neighbours(a) {
				b, ok := byID[e.to]
				if !ok || seen[e.to] {
					continue
				}
				seen[e.to] = true
				next = append(next, e.to)
				via := from
				item := WorksWithItem{Agent: s.summary(ctx, b, grants[b.ID], running[b.ID]), Relation: e.relation, Depth: d}
				if from != id {
					item.Via = &via
				}
				out = append(out, item)
			}
		}
		frontier = next
	}
	if out == nil {
		out = []WorksWithItem{}
	}
	return out, nil
}

func (s *Service) summary(ctx context.Context, a Agent, grants []Grant, running bool) AgentSummary {
	return AgentSummary{ID: a.ID, Slug: a.Slug, Name: a.Name, Role: a.Role, DepartmentID: a.DepartmentID, Tier: a.Tier,
		Status: s.status(ctx, a, s.describeGrants(ctx, a, grants), running), Builtin: a.Builtin, ComputerID: a.ComputerID,
		LastRunAt: a.LastRunAt, LastRunOK: a.LastRunOK, Avatar: a.Avatar, Runner: a.Runner}
}

// slugFromHref is the M10 slug in a Set up href (/connections#<slug>).
func slugFromHref(h string) string {
	if i := strings.LastIndex(h, "#"); i >= 0 && strings.HasPrefix(h, "/connections") {
		return h[i+1:]
	}
	return ""
}

// Connected is GET /agents/:id/connected: each granted tool's honest M10
// state, the computer and the model. A tool that needs no connection says
// none; a key that is only present is Key saved, never Live.
func (s *Service) Connected(ctx context.Context, id uuid.UUID) (Connected, error) {
	var a Agent
	var grants []Grant
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if a, err = getAgent(ctx, tx, id); err != nil {
			return notFound(err)
		}
		grants, err = listGrants(ctx, tx, id)
		return err
	}); err != nil {
		return Connected{}, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	tc := ToolCtx{Ctx: ctx, WorkspaceID: sc.WorkspaceID.String(), AgentID: a.ID.String(), UserID: sc.UserID, Deps: s.d}
	conn := s.connections()
	out := Connected{Tools: []ConnectedTool{}}
	for _, g := range grants {
		t, ok := LookupTool(s.d, g.ToolName)
		if !ok {
			continue
		}
		ct := ConnectedTool{Name: t.Name, Module: t.Module, Class: string(t.Class), State: ConnNone}
		slug := t.Connection
		okc, href := t.configured(tc)
		if slug == "" && !okc {
			slug = slugFromHref(href)
		}
		switch {
		case slug != "" && conn != nil:
			st, err := conn(ctx, slug)
			if err != nil {
				ct.State = string(platform.StateNotSetUp)
			} else {
				ct.State, ct.Fake = st.State, st.Fake
				if st.Href != "" {
					href = st.Href
				}
			}
			if !okc && ct.State == string(platform.StateLive) {
				// The tool itself says it can't run: never show it Live.
				ct.State = string(platform.StateKeySaved)
			}
		case !okc:
			ct.State = string(platform.StateNotSetUp)
		case t.Configured != nil:
			ct.State = string(platform.StateKeySaved)
		}
		if slug != "" {
			v := slug
			ct.Slug = &v
		}
		if ct.State == string(platform.StateNotSetUp) || ct.State == string(platform.StateError) {
			if href == "" && slug != "" {
				href = "/connections#" + slug
			}
			if href != "" {
				h := href
				ct.SetupHref = &h
			}
		}
		out.Tools = append(out.Tools, ct)
	}
	if a.ComputerID != nil {
		if cb := s.compute(); cb != nil {
			if c, err := cb.Computer(ctx, *a.ComputerID); err == nil {
				out.Computer = &ConnectedComputer{ID: c.ID, Name: c.Name, Kind: c.Kind, Status: c.Status, Href: "/compute/" + c.ID.String()}
			}
		}
	}
	tcx, _ := s.Context(ctx)
	out.Model = tcx.Model
	return out, nil
}

// ---- people ----

// People is GET /agents/people.
func (s *Service) People(ctx context.Context, dept *uuid.UUID) ([]Person, error) {
	var out []Person
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listPeople(ctx, tx, dept)
		return err
	})
	return out, err
}

// SeatPerson is POST /agents/people (manager): a member seated in a department.
func (s *Service) SeatPerson(ctx context.Context, in PersonInput) (Person, error) {
	sc, _ := platform.ScopeFrom(ctx)
	in.UserID = strings.TrimSpace(in.UserID)
	in.Title = strings.TrimSpace(in.Title)
	if in.UserID == "" {
		return Person{}, platform.BadRequest("invalid_user", "Pick a member to seat.")
	}
	if len([]rune(in.Title)) > 120 {
		return Person{}, platform.BadRequest("invalid_title", "Keep the title under 120 characters.")
	}
	var out Person
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if ok, err := departmentVisible(ctx, tx, in.DepartmentID); err != nil {
			return err
		} else if !ok {
			return platform.BadRequest("unknown_department", "That department doesn't exist in this workspace.")
		}
		if ok, err := isMember(ctx, tx, sc.WorkspaceID, in.UserID); err != nil {
			return err
		} else if !ok {
			return platform.BadRequest("not_a_member", "Only a member of this workspace can be seated.")
		}
		id, created, err := insertPerson(ctx, tx, sc.WorkspaceID, in)
		if err != nil {
			return err
		}
		if !created {
			return platform.Conflict("already_seated", "That person is already in this department.")
		}
		list, err := listPeople(ctx, tx, &in.DepartmentID)
		if err != nil {
			return err
		}
		for _, p := range list {
			if p.ID == id {
				out = p
			}
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "person.seated", SubjectKind: "department_person",
			SubjectID: id.String(), Summary: fmt.Sprintf("%s joined %s.", personName(out), departmentName(ctx, tx, in.DepartmentID)),
			Data: map[string]any{"department_id": in.DepartmentID}})
		return err
	})
	return out, err
}

func personName(p Person) string {
	switch {
	case p.Name != nil && *p.Name != "":
		return *p.Name
	case p.Email != nil:
		return *p.Email
	}
	return "A member"
}

// UnseatPerson is DELETE /agents/people/:id (manager).
func (s *Service) UnseatPerson(ctx context.Context, id uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ok, err := deletePerson(ctx, tx, id)
		if err != nil {
			return err
		}
		if !ok {
			return platform.NotFound()
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "person.unseated", SubjectKind: "department_person",
			SubjectID: id.String(), Summary: "Someone left a department."})
		return err
	})
}

// ---- models ----

// modelCatalogue are the SPEC §6.9 models; those in the price table are offered.
var modelCatalogue = []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"}

// Models is GET /agents/models: the price table (llm/prices.go) and what
// each role resolves to, for the model selector.
func (s *Service) Models(ctx context.Context) (Models, error) {
	out := Models{Items: []ModelOption{}, Roles: map[string]string{}}
	l := llm.From(s.d)
	if l != nil && l.ProviderFor(ctx) != "" {
		for r, m := range l.Models() {
			out.Roles[string(r)] = m
		}
		out.Fake = l.ShowsFake(ctx)
	}
	seen := map[string]bool{}
	var ids []string
	for _, m := range out.Roles {
		if !seen[m] {
			seen[m] = true
			ids = append(ids, m)
		}
	}
	for _, m := range modelCatalogue {
		if _, ok := llm.PriceFor(m); !ok {
			continue
		}
		if !seen[m] {
			seen[m] = true
			ids = append(ids, m)
		}
	}
	sort.Strings(ids)
	for _, id := range ids {
		o := ModelOption{ID: id, Provider: "anthropic"}
		if i := strings.Index(id, "/"); i > 0 {
			o.Provider = id[:i]
		}
		if p, ok := llm.PriceFor(id); ok {
			in, outp := p.InputPerM, p.OutputPerM
			o.InputPerM, o.OutputPerM = &in, &outp
		}
		out.Items = append(out.Items, o)
	}
	return out, nil
}

// ---- dock width (M12 user settings, fos_dock_width) ----

// DockDefault is the dock width before a person picks one.
const DockDefault = 380

// ClampDock keeps a width in 300 to 760 px.
func ClampDock(w int) int {
	if w < 300 {
		return 300
	}
	if w > 760 {
		return 760
	}
	return w
}

// Dock is GET /threads/dock: the caller's dock width.
func (s *Service) Dock(ctx context.Context) (DockWidth, error) {
	out := DockWidth{Width: DockDefault}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		b, err := dockSetting(ctx, tx)
		if err != nil || len(b) == 0 || string(b) == "null" {
			return err
		}
		var w int
		if json.Unmarshal(b, &w) == nil && w > 0 {
			out.Width, out.Stored = ClampDock(w), true
		}
		return nil
	})
	return out, err
}

// SetDock is PUT /threads/dock (300 to 760 px).
func (s *Service) SetDock(ctx context.Context, w int) (DockWidth, error) {
	sc, _ := platform.ScopeFrom(ctx)
	if sc.UserID == "" {
		return DockWidth{}, platform.Forbidden("user_required", "Only a person has a dock.")
	}
	if w < 300 || w > 760 {
		return DockWidth{}, platform.BadRequest("invalid_width", "The dock is 300 to 760 px wide.")
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return putDockSetting(ctx, tx, w) }); err != nil {
		return DockWidth{}, err
	}
	return DockWidth{Width: w, Stored: true}, nil
}
