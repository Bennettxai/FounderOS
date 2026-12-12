package skills

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M08 agent tools (§7). skills_load and skills_read_file are read, so M05
// grants them to every agent; the write tools stop for approval unless the
// workspace auto-approves them.

type listArgs struct {
	Q     string `json:"q,omitempty" desc:"Words to look for in skill names and descriptions"`
	Group string `json:"group,omitempty" desc:"Only this Domain/Group"`
}

type loadArgs struct {
	Slug string `json:"slug" desc:"The skill's slug, from your skills list"`
}

type readFileArgs struct {
	Slug string `json:"slug" desc:"The skill's slug"`
	Path string `json:"path" desc:"A file path inside the skill, as skills_load lists it"`
}

type proposeArgs struct {
	Description string `json:"description" desc:"What the new skill should do (20 to 1,024 characters)"`
}

type createArgs struct {
	Name        string `json:"name" desc:"Kebab-case name (becomes the slug)"`
	Description string `json:"description" desc:"What the skill does, up to 1,024 characters"`
	Domain      string `json:"domain" desc:"The Domain part of Domain/Group"`
	Group       string `json:"group" desc:"The Group part of Domain/Group"`
}

type updateBodyArgs struct {
	Slug  string `json:"slug" desc:"The skill's slug"`
	Body  string `json:"body" desc:"The full new SKILL.md, frontmatter included"`
	IfSHA string `json:"if_sha" desc:"The current version sha you edited (from skills_load or the skill page)"`
}

type linkArgs struct {
	Slug  string `json:"slug" desc:"The skill's slug"`
	Agent string `json:"agent" desc:"The agent's id, slug or exact name"`
}

func decode(raw json.RawMessage, v any) error {
	if len(raw) == 0 {
		raw = json.RawMessage(`{}`)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return platform.BadRequest("invalid_args", "The tool's arguments aren't valid: "+err.Error())
	}
	return nil
}

func skillLink(slug string) []agents.Link {
	return []agents.Link{{Label: "Open skill", Href: "/skills/" + slug}}
}

func registerTools(d *platform.Deps, s *Service) {
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_list", Module: Module, Class: platform.ClassRead, Args: listArgs{},
		Description: "List the workspace's skills (slug, name, Domain/Group, status, version, agents, runs in 30 days). Filter by words or a Domain/Group.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a listArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			items, _, err := s.List(tc.Ctx, ListFilter{Q: a.Q, Group: a.Group}, platform.Page{Limit: 100})
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d skills.", len(items)), Data: map[string]any{"items": items},
				Links: []agents.Link{{Label: "Open Skills", Href: "/skills?view=list"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_load", Module: Module, Class: platform.ClassRead, Args: loadArgs{},
		Description: "Load one of your linked skills: its SKILL.md body (pinned or current version, up to 40,000 characters) and its file list.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a loadArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			agentID, err := uuid.Parse(tc.AgentID)
			if err != nil {
				return agents.ToolResult{}, platform.BadRequest("no_agent", "skills_load runs inside an agent's turn.")
			}
			run, _ := uuid.Parse(tc.RunID)
			out, err := s.Load(tc.Ctx, agentID, run, tc.UserID, a.Slug)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Loaded skill %s (%s).", out.Slug, out.Version), Data: out, Links: skillLink(out.Slug)}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_read_file", Module: Module, Class: platform.ClassRead, Args: readFileArgs{},
		Description: "Read one text file (up to 100 KB) of a linked skill's version, by the path skills_load lists.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a readFileArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			agentID, err := uuid.Parse(tc.AgentID)
			if err != nil {
				return agents.ToolResult{}, platform.BadRequest("no_agent", "skills_read_file runs inside an agent's turn.")
			}
			out, err := s.ReadFile(tc.Ctx, agentID, a.Slug, a.Path)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Read %s from skill %s.", a.Path, a.Slug), Data: out, Links: skillLink(a.Slug)}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_propose", Module: Module, Class: platform.ClassRead, Args: proposeArgs{},
		Description: "Propose where a new skill belongs (Domain/Group plus up to 2 alternates) and a name, from its description. Writes nothing.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a proposeArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			out, err := s.Propose(tc.Ctx, a.Description)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Proposed " + out.Proposed.Path + ".", Data: out}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_create", Module: Module, Class: platform.ClassWrite, Args: createArgs{},
		Description: "Create a draft skill (a SKILL.md and a GROUP file) with a kebab-case name, a description and a Domain/Group.",
		Proposal: func(tc agents.ToolCtx, raw json.RawMessage) (agents.Proposal, error) {
			var a createArgs
			_ = decode(raw, &a)
			return agents.Proposal{Summary: fmt.Sprintf("Create the draft skill %s in %s / %s.", ToKebabCase(a.Name), a.Domain, a.Group)}, nil
		},
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a createArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			out, err := s.Create(tc.Ctx, CreateInput(a), SourceAPI)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Created the draft skill " + out.Slug + ".", Data: out.SkillSummary, Links: skillLink(out.Slug)}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_update_body", Module: Module, Class: platform.ClassWrite, Args: updateBodyArgs{},
		Description: "Save a new SKILL.md for a skill. if_sha must be the version you edited; a newer save refuses yours.",
		Proposal: func(tc agents.ToolCtx, raw json.RawMessage) (agents.Proposal, error) {
			var a updateBodyArgs
			_ = decode(raw, &a)
			return agents.Proposal{Summary: fmt.Sprintf("Save a new version of skill %s (%d characters).", a.Slug, len([]rune(a.Body)))}, nil
		},
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a updateBodyArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			out, err := s.PutBody(tc.Ctx, a.Slug, BodyInput{Body: a.Body}, a.IfSHA)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Skill %s is now version %s.", out.Slug, out.Version), Data: out.SkillSummary, Links: skillLink(out.Slug)}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "skills_link_agent", Module: Module, Class: platform.ClassWrite, Args: linkArgs{},
		Description: "Link a skill to an agent (by id, slug or exact name) so it shows in that agent's skills list.",
		Proposal: func(tc agents.ToolCtx, raw json.RawMessage) (agents.Proposal, error) {
			var a linkArgs
			_ = decode(raw, &a)
			return agents.Proposal{Summary: fmt.Sprintf("Link skill %s to %s.", a.Slug, a.Agent)}, nil
		},
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a linkArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			out, err := s.LinkAgent(tc.Ctx, a.Slug, LinkInput{AgentID: a.Agent})
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Linked skill %s.", out.Skill), Data: out, Links: skillLink(out.Skill)}, nil
		},
	})
}
