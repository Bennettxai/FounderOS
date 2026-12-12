package skills

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Graph contributions (§6.6).
//
// view=skills (§3.1): the core (the workspace), departments, agents on ring
// 1 in department sectors (agents with no department in a Support sector)
// and skills on rings 2 to 4 by dependency depth: depth 0 when an agent in
// the sector links it directly, else 1 + the smallest depth of a skill in
// the sector that builds on it; ring 2 + min(depth, 2). One node per skill
// per sector (skill:<slug>@<sector>). Skills no sector reaches sit in an
// Unassigned sector. Archived skills are not drawn. Edges: pillar core to
// department, member_of agent to department, uses_skill agent to skill, and
// depends_on skill to the skill it builds on (SPEC §7.4's kind for "skill
// builds on skill"; M08 Q3's uses-with-rel default predates it).
//
// view=knowledge (contributor): skill:<slug>@<dept> on ring 3 for each skill
// linked to an agent in that department, uses_skill edges, and reads edges
// to knowledge folders from the frontmatter and from observed reads.

// ViewSkills is the skills view's name.
const ViewSkills = "skills"

// Sector keys besides department ids.
const (
	SectorSupport    = "support"
	SectorUnassigned = "unassigned"
)

var skillsTopics = []platform.Topic{platform.TopicAgents, platform.TopicSkills, platform.TopicSettings}

func registerGraph(d *platform.Deps, s *Service) {
	graph.RegisterView(d, graph.View{Name: ViewSkills, Module: Module, Topics: skillsTopics, TTL: 60 * time.Second, Build: s.buildSkills})
	graph.RegisterContributor(d, brain.ViewKnowledge, s.contributeKnowledge)
	graph.RegisterContributor(d, brain.ViewBrain, s.contributeKnowledge)     // W06-16: skills on ring 3 of the Brain
	graph.RegisterContributor(d, brain.ViewBrainCore, s.contributeKnowledge) // W06-16: adds skills only beside agents
}

func ring(n int) *int { return &n }

func deptNodeID(id uuid.UUID) string  { return "department:" + id.String() }
func agentNodeID(id uuid.UUID) string { return "agent:" + id.String() }
func skillNodeID(slug, sector string) string {
	return "skill:" + slug + "@" + sector
}

// skillSet is what both builders read.
type skillSet struct {
	depts  []graphDept
	agents []graphAgent
	skills map[uuid.UUID]summaryRow // not archived
	links  []graphLink
	deps   []depRow
	daily  map[uuid.UUID][]int
}

func (s *Service) loadSet(ctx context.Context, withDeps bool) (skillSet, error) {
	var st skillSet
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if st.depts, err = graphDepts(ctx, tx); err != nil {
			return err
		}
		if st.agents, err = graphAgents(ctx, tx); err != nil {
			return err
		}
		rows, err := graphSkills(ctx, tx, s.since30())
		if err != nil {
			return err
		}
		st.skills = map[uuid.UUID]summaryRow{}
		for _, r := range rows {
			if r.Status != StatusArchived {
				st.skills[r.ID] = r
			}
		}
		if st.links, err = graphLinks(ctx, tx); err != nil {
			return err
		}
		if withDeps {
			if st.deps, err = allDeps(ctx, tx); err != nil {
				return err
			}
		}
		st.daily, err = dailyRuns(ctx, tx, s.now())
		return err
	})
	return st, err
}

func groupOf(x summaryRow) string { return x.Domain + "/" + x.Group }

func agentStatus(a graphAgent) string {
	switch {
	case a.State == "paused":
		return "paused"
	case a.Running:
		return "running"
	case a.LastOK != nil && !*a.LastOK:
		return "error"
	}
	return "idle"
}

func (s *Service) skillData(x summaryRow, daily []int) map[string]any {
	if daily == nil {
		daily = make([]int, 30)
	}
	return map[string]any{
		"skill_id": x.ID.String(), "slug": x.Slug, "name": x.Name, "description": x.Description, "domain": x.Domain,
		"group_name": x.Group, "group": groupOf(x), "status": x.Status, "version": Short(x.CurrentSHA),
		"agents_count": x.agents, "runs_30d": x.runs30, "runs_daily": daily, "last_run_at": x.lastRun, "oe_state": x.OEState,
	}
}

// buildSkills is GET /graph?view=skills.
func (s *Service) buildSkills(ctx context.Context, in graph.Input) (graph.Payload, error) {
	st, err := s.loadSet(ctx, true)
	if err != nil {
		return graph.Payload{}, err
	}
	p := graph.Payload{Nodes: []graph.Node{}, Edges: []graph.Edge{}}
	p.Nodes = append(p.Nodes, graph.Node{ID: "core", Kind: graph.KindCore, Label: "Skills", Ring: ring(0), Status: "idle",
		Data: map[string]any{"skills": len(st.skills)}})

	knownDept := map[uuid.UUID]graphDept{}
	for _, d := range st.depts {
		knownDept[d.ID] = d
	}
	agentByID := map[uuid.UUID]graphAgent{}
	for _, a := range st.agents {
		agentByID[a.ID] = a
	}
	sectorOf := func(a graphAgent) string {
		if a.DeptID != nil {
			if _, ok := knownDept[*a.DeptID]; ok {
				return a.DeptID.String()
			}
		}
		return SectorSupport
	}
	// Links by agent (live skills only, agents that are drawn).
	linksBy := map[uuid.UUID][]graphLink{}
	slugsBy := map[uuid.UUID][]string{}
	pinsBy := map[uuid.UUID][]map[string]any{}
	for _, l := range st.links {
		x, ok := st.skills[l.Skill]
		if _, drawn := agentByID[l.Agent]; !ok || !drawn {
			continue
		}
		linksBy[l.Agent] = append(linksBy[l.Agent], l)
		slugsBy[l.Agent] = append(slugsBy[l.Agent], x.Slug)
		var pin any
		if l.Pinned != nil {
			pin = Short(*l.Pinned)
		}
		pinsBy[l.Agent] = append(pinsBy[l.Agent], map[string]any{"slug": x.Slug, "pinned_sha": pin})
	}
	buildsOn := map[uuid.UUID][]uuid.UUID{}
	for _, d := range st.deps {
		if _, ok := st.skills[d.Skill]; !ok {
			continue
		}
		if _, ok := st.skills[d.BuildsOn]; !ok {
			continue
		}
		buildsOn[d.Skill] = append(buildsOn[d.Skill], d.BuildsOn)
	}

	// Sectors in department order, then Support.
	type sector struct {
		key    string
		dept   *graphDept
		agents []graphAgent
	}
	var sectors []*sector
	byKey := map[string]*sector{}
	for i := range st.depts {
		d := st.depts[i]
		sec := &sector{key: d.ID.String(), dept: &d}
		byKey[sec.key] = sec
		sectors = append(sectors, sec)
	}
	support := &sector{key: SectorSupport}
	byKey[SectorSupport] = support
	for _, a := range st.agents {
		sec := byKey[sectorOf(a)]
		sec.agents = append(sec.agents, a)
	}
	sectors = append(sectors, support)

	placed := map[uuid.UUID]bool{}
	var linked, drafts, runs int
	for _, x := range st.skills {
		if x.agents > 0 {
			linked++
		}
		if x.Status == StatusDraft {
			drafts++
		}
		runs += x.runs30
	}

	addSkills := func(sec *sector, depth map[uuid.UUID]int, usedBy map[uuid.UUID][]string, parent *string) {
		ids := make([]uuid.UUID, 0, len(depth))
		for id := range depth {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return st.skills[ids[i]].Slug < st.skills[ids[j]].Slug })
		for _, id := range ids {
			x := st.skills[id]
			placed[id] = true
			dep := depth[id]
			data := s.skillData(x, st.daily[id])
			// W07-11: when the skill appeared, for the replay and the hover chip.
			data["appeared_at"] = x.appearedAt().UTC().Format(time.RFC3339Nano)
			data["approx"] = x.OriginApprox
			data["depth"] = dep
			data["sector"] = sec.key
			if sec.dept != nil {
				data["department_id"] = sec.dept.ID.String()
			}
			ub := usedBy[id]
			if ub == nil {
				ub = []string{}
			}
			data["used_by"] = ub
			bo := []string{}
			for _, b := range buildsOn[id] {
				bo = append(bo, st.skills[b].Slug)
			}
			sort.Strings(bo)
			data["builds_on"] = bo
			p.Nodes = append(p.Nodes, graph.Node{ID: skillNodeID(x.Slug, sec.key), Kind: graph.KindSkill, Label: x.Name, ParentID: parent,
				Ring: ring(2 + min(dep, 2)), Status: x.Status, Data: data})
			for _, a := range ub {
				p.Edges = append(p.Edges, graph.Edge{Source: a, Target: skillNodeID(x.Slug, sec.key), Kind: graph.EdgeUsesSkill})
			}
		}
		for _, id := range ids {
			for _, b := range buildsOn[id] {
				if _, ok := depth[b]; ok {
					p.Edges = append(p.Edges, graph.Edge{Source: skillNodeID(st.skills[id].Slug, sec.key), Target: skillNodeID(st.skills[b].Slug, sec.key), Kind: graph.EdgeDependsOn})
				}
			}
		}
	}
	// depthFrom walks builds_on from the roots: a skill's depth is 1 + the
	// smallest depth of a skill in the sector that builds on it.
	depthFrom := func(roots []uuid.UUID) map[uuid.UUID]int {
		depth := map[uuid.UUID]int{}
		q := []uuid.UUID{}
		for _, r := range roots {
			if _, ok := depth[r]; !ok {
				depth[r] = 0
				q = append(q, r)
			}
		}
		for len(q) > 0 {
			n := q[0]
			q = q[1:]
			for _, b := range buildsOn[n] {
				if d, ok := depth[b]; !ok || depth[n]+1 < d {
					depth[b] = depth[n] + 1
					q = append(q, b)
				}
			}
		}
		return depth
	}

	for _, sec := range sectors {
		if len(sec.agents) == 0 {
			if sec.dept != nil {
				p.Meta.EmptyDepartments = append(p.Meta.EmptyDepartments, graph.Ref{ID: deptNodeID(sec.dept.ID), Label: sec.dept.Name})
			}
			continue
		}
		var parent *string
		if sec.dept != nil {
			did := deptNodeID(sec.dept.ID)
			parent = &did
			p.Nodes = append(p.Nodes, graph.Node{ID: did, Kind: graph.KindDepartment, Label: sec.dept.Name, Ring: ring(1), Status: "idle",
				Data: map[string]any{"department_id": sec.dept.ID.String(), "slug": sec.dept.Slug, "tagline": sec.dept.Tagline, "colour_token": sec.dept.Colour,
					"position": sec.dept.Position, "agents": len(sec.agents), "sector": sec.key}})
			p.Edges = append(p.Edges, graph.Edge{Source: "core", Target: did, Kind: graph.EdgePillar})
		}
		usedBy := map[uuid.UUID][]string{}
		var roots []uuid.UUID
		for _, a := range sec.agents {
			aid := agentNodeID(a.ID)
			var dept any
			if sec.dept != nil {
				dept = sec.dept.ID.String()
			}
			slugs := slugsBy[a.ID]
			if slugs == nil {
				slugs = []string{}
			}
			pins := pinsBy[a.ID]
			if pins == nil {
				pins = []map[string]any{}
			}
			p.Nodes = append(p.Nodes, graph.Node{ID: aid, Kind: graph.KindAgent, Label: a.Name, ParentID: parent, Ring: ring(1), Status: agentStatus(a),
				Data: map[string]any{"agent_id": a.ID.String(), "slug": a.Slug, "role": a.Role, "tier": a.Tier, "department_id": dept,
					"support": sec.dept == nil, "sector": sec.key, "state": a.State, "builtin_key": a.Builtin, "skills": slugs, "skill_pins": pins}})
			if sec.dept != nil {
				p.Edges = append(p.Edges, graph.Edge{Source: aid, Target: *parent, Kind: graph.EdgeMemberOf})
			}
			for _, l := range linksBy[a.ID] {
				usedBy[l.Skill] = append(usedBy[l.Skill], aid)
				roots = append(roots, l.Skill)
			}
		}
		addSkills(sec, depthFrom(roots), usedBy, parent)
	}
	// Unassigned: what no sector reached. Its roots are the skills nothing
	// else in it builds on.
	var rest []uuid.UUID
	for id := range st.skills {
		if !placed[id] {
			rest = append(rest, id)
		}
	}
	if len(rest) > 0 {
		in := map[uuid.UUID]bool{}
		for _, id := range rest {
			in[id] = true
		}
		dependedOn := map[uuid.UUID]bool{}
		for _, id := range rest {
			for _, b := range buildsOn[id] {
				if in[b] {
					dependedOn[b] = true
				}
			}
		}
		var roots []uuid.UUID
		for _, id := range rest {
			if !dependedOn[id] {
				roots = append(roots, id)
			}
		}
		depth := depthFrom(roots)
		for _, id := range rest { // a cycle can't happen (refused), but never drop a skill
			if _, ok := depth[id]; !ok {
				depth[id] = 0
			}
		}
		addSkills(&sector{key: SectorUnassigned}, depth, map[uuid.UUID][]string{}, nil)
	}

	total := int64(len(st.skills))
	l64, u64, d64, r64 := int64(linked), total-int64(linked), int64(drafts), int64(runs)
	p.Meta.Stats = map[string]*int64{"skills": &total, "linked": &l64, "unused": &u64, "drafts": &d64, "runs_30d": &r64, "brain_skills": nil}
	state := s.brainState(ctx)
	p.Meta.OE = &graph.OEMeta{State: state.State, AgeS: state.AgeS, CapturedAt: state.CapturedAt, KeywordOnly: state.KeywordOnly,
		Degraded: nonNil(state.Degraded), Warnings: nonNil(state.Warnings), Error: state.Error}
	if state.State == "live" {
		p.Meta.Stats["brain_skills"] = s.brainSkills(ctx)
	}
	p.Meta.SkillsMeta = &graph.SkillsMeta{Domains: domainCounts(st.skills)}
	return p, nil
}

// domainCounts is view=skills' meta.domains (W07 §10): the drawn skills per
// domain and group, each skill once, by count descending then name.
func domainCounts(skills map[uuid.UUID]summaryRow) []graph.SkillsDomainCount {
	byDomain := map[string]map[string]int{}
	for _, x := range skills {
		g := byDomain[x.Domain]
		if g == nil {
			g = map[string]int{}
			byDomain[x.Domain] = g
		}
		g[x.Group]++
	}
	out := make([]graph.SkillsDomainCount, 0, len(byDomain))
	for name, groups := range byDomain {
		d := graph.SkillsDomainCount{Name: name, Groups: make([]graph.SkillsGroupCount, 0, len(groups))}
		for g, n := range groups {
			d.Groups = append(d.Groups, graph.SkillsGroupCount{Name: g, Count: n})
			d.Count += n
		}
		sort.Slice(d.Groups, func(i, j int) bool {
			a, b := d.Groups[i], d.Groups[j]
			return a.Count > b.Count || a.Count == b.Count && a.Name < b.Name
		})
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		return a.Count > b.Count || a.Count == b.Count && a.Name < b.Name
	})
	return out
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func (s *Service) brainState(ctx context.Context) brain.State {
	if b := brain.From(s.d); b != nil {
		if st, err := b.State(ctx); err == nil {
			return st
		}
	}
	if !s.oeConfigured(ctx) {
		return brain.State{State: "none"}
	}
	msg := "The brain's state couldn't be read."
	return brain.State{State: "down", Error: &msg}
}

// brainSkills is OE's stats.skills (informational, §11 Q4); nil when OE
// doesn't report it or the read fails.
func (s *Service) brainSkills(ctx context.Context) *int64 {
	l := links.From(s.d)
	if l == nil {
		return nil
	}
	api, ws, err := l.OE(ctx)
	if err != nil {
		return nil
	}
	c, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	st, err := api.Stats(c, ws)
	if err != nil {
		return nil
	}
	return st.Skills
}

// contributeKnowledge adds the skill ring to view=knowledge.
func (s *Service) contributeKnowledge(ctx context.Context, in graph.Input, p *graph.Payload) error {
	st, err := s.loadSet(ctx, false)
	if err != nil {
		return err
	}
	if len(st.skills) == 0 || len(st.links) == 0 {
		return nil
	}
	var declared, observed map[uuid.UUID][]string
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if declared, err = declaredReads(ctx, tx); err != nil {
			return err
		}
		observed, err = readsBySkill(ctx, tx, s.now().Add(-observedWindow), observedTopFolder)
		return err
	}); err != nil {
		return err
	}
	have := map[string]int{}
	for i, n := range p.Nodes {
		have[n.ID] = i
	}
	// The departments of the agents this payload draws in departments.
	deptOf := map[uuid.UUID]string{}
	for _, n := range p.Nodes {
		if n.Kind != graph.KindAgent || n.ParentID == nil || !strings.HasPrefix(*n.ParentID, "department:") {
			continue
		}
		id, err := uuid.Parse(strings.TrimPrefix(n.ID, "agent:"))
		if err == nil {
			deptOf[id] = strings.TrimPrefix(*n.ParentID, "department:")
		}
	}
	type key struct {
		skill uuid.UUID
		dept  string
	}
	usedBy := map[key][]string{}
	var order []key
	for _, l := range st.links {
		x, ok := st.skills[l.Skill]
		if !ok {
			continue
		}
		aid := agentNodeID(l.Agent)
		if i, ok := have[aid]; ok {
			skills, _ := p.Nodes[i].Data["skills"].([]string)
			p.Nodes[i].Data["skills"] = append(skills, x.Slug)
		}
		dept, ok := deptOf[l.Agent]
		if !ok {
			continue // support agents: no department to hold the copy
		}
		k := key{l.Skill, dept}
		if _, seen := usedBy[k]; !seen {
			order = append(order, k)
		}
		usedBy[k] = append(usedBy[k], aid)
	}
	sort.Slice(order, func(i, j int) bool {
		if order[i].dept != order[j].dept {
			return order[i].dept < order[j].dept
		}
		return st.skills[order[i].skill].Slug < st.skills[order[j].skill].Slug
	})
	for _, k := range order {
		x := st.skills[k.skill]
		id := skillNodeID(x.Slug, k.dept)
		parent := "department:" + k.dept
		data := s.skillData(x, st.daily[x.ID])
		data["department_id"] = k.dept
		data["used_by"] = usedBy[k]
		reads := []string{}
		seen := map[string]bool{}
		for _, src := range [][]string{declared[x.ID], observed[x.ID]} {
			for _, slug := range src {
				fid := "kf:" + slug
				if _, ok := have[fid]; ok && !seen[fid] {
					seen[fid] = true
					reads = append(reads, slug)
					p.Edges = append(p.Edges, graph.Edge{Source: id, Target: fid, Kind: graph.EdgeReads})
				}
			}
		}
		data["reads"] = reads
		p.Nodes = append(p.Nodes, graph.Node{ID: id, Kind: graph.KindSkill, Label: x.Name, ParentID: &parent, Ring: ring(3), Status: x.Status, Data: data})
		for _, a := range usedBy[k] {
			p.Edges = append(p.Edges, graph.Edge{Source: a, Target: id, Kind: graph.EdgeUsesSkill})
		}
	}
	return nil
}

// ---- observed reads (§6.6) ----

// FolderOfURI is the OE folder (node slug) of an optimal:// uri:
// optimal://<workspace>/<node>/...
func FolderOfURI(uri string) string {
	rest, ok := strings.CutPrefix(uri, "optimal://")
	if !ok {
		return ""
	}
	parts := strings.Split(rest, "/")
	if len(parts) < 2 || parts[1] == "" {
		return ""
	}
	return parts[1]
}

// RefreshReadNodes fills fos_skill_runs.read_nodes for finished runs in the
// scope's workspace: the folders of the citations brain_search returned and
// of the items brain_read read in runs that loaded a skill. Each run is read
// as the person it acted for, so private runs stay private.
func (s *Service) RefreshReadNodes(ctx context.Context) {
	sc := scopeOf(ctx)
	var runs []unreadRun
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		runs, err = unreadRuns(ctx, tx, s.now().Add(-observedWindow))
		return err
	}); err != nil {
		s.d.Log.Warn("fos skills: observed reads", "err", err)
		return
	}
	for _, r := range runs {
		rs := sc
		rs.Actor, rs.ActorID, rs.UserID = platform.ActorSystem, "skills.observed_reads", ""
		if r.User != nil {
			rs.UserID = *r.User
		}
		rctx := platform.WithScope(context.WithoutCancel(ctx), rs)
		err := s.d.Tx(rctx, func(ctx context.Context, tx pgx.Tx) error {
			visible, done, err := runFinished(ctx, tx, r.RunID)
			if err != nil || !done {
				if err == nil && !visible {
					return setReadNodes(ctx, tx, r.RunID, nil)
				}
				return err
			}
			uris, err := runReadURIs(ctx, tx, r.RunID)
			if err != nil {
				return err
			}
			seen := map[string]bool{}
			nodes := []string{}
			for _, u := range uris {
				if f := FolderOfURI(u); f != "" && !seen[f] {
					seen[f] = true
					nodes = append(nodes, f)
				}
			}
			sort.Strings(nodes)
			return setReadNodes(ctx, tx, r.RunID, nodes)
		})
		if err != nil {
			s.d.Log.Warn("fos skills: observed reads", "run", r.RunID, "err", err)
		}
	}
}
