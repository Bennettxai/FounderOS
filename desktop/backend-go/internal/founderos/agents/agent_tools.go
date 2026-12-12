package agents

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05's own agent tools (§7.2). Names follow the registry rule
// <module>_<verb>, so §7.2's tasks_list is agents_tasks_list and so on.
// Every read tool is a default grant; the Conductor also gets agents_delegate.

// Delegate is agents_delegate's name (the web draws its row as a subagent).
const DelegateTool = "agents_delegate"

type toolListArgs struct {
	Department string `json:"department,omitempty" desc:"A department name or slug"`
	Q          string `json:"q,omitempty" desc:"Words in the agent's name, role or slug"`
}

type toolGetArgs struct {
	Slug string `json:"slug" desc:"The agent's slug, as agents_list shows it"`
}

type toolDelegateArgs struct {
	Slug    string `json:"slug" desc:"The agent to hand the work to"`
	Request string `json:"request" desc:"What it should do, in a sentence or two"`
}

type toolTasksListArgs struct {
	Agent  string `json:"agent,omitempty" desc:"An agent's slug; empty for every agent"`
	Status string `json:"status,omitempty" enum:"open,doing,blocked,done,active" desc:"active means not done"`
}

type toolTaskCreateArgs struct {
	Title    string     `json:"title"`
	Detail   string     `json:"detail,omitempty"`
	Agent    string     `json:"agent,omitempty" desc:"An agent's slug; empty to give it to the person you work for"`
	Priority string     `json:"priority,omitempty" enum:"low,normal,high"`
	DueAt    *time.Time `json:"due_at,omitempty"`
}

type toolTaskUpdateArgs struct {
	ID     string `json:"id" desc:"The task id"`
	Status string `json:"status,omitempty" enum:"open,doing,blocked,done"`
	Detail string `json:"detail,omitempty"`
}

type toolScheduleArgs struct {
	Agent    string `json:"agent" desc:"The agent's slug"`
	Prompt   string `json:"prompt" desc:"What the agent does each time"`
	Cron     string `json:"cron" desc:"5 cron fields: minute hour day-of-month month day-of-week"`
	Timezone string `json:"timezone" desc:"An IANA timezone such as Europe/London"`
}

type toolDispatchArgs struct {
	TargetKind string `json:"target_kind" enum:"agent,computer"`
	Target     string `json:"target" desc:"An agent's slug, or a computer's name"`
	Request    string `json:"request" desc:"The task for an agent, or the command for a computer"`
}

type toolActivityArgs struct {
	Agent string `json:"agent,omitempty" desc:"An agent's slug"`
	Limit int    `json:"limit,omitempty" desc:"At most 50"`
}

func decodeArgs(raw json.RawMessage, v any) error {
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return fmt.Errorf("the arguments don't match the tool's schema: %w", err)
	}
	return nil
}

func (s *Service) agentBySlug(tc ToolCtx, slug string) (Agent, error) {
	a, err := s.agentByToken(tc.Ctx, strings.TrimPrefix(strings.TrimSpace(slug), "@"))
	if err != nil {
		return Agent{}, fmt.Errorf("there is no agent called %s", slug)
	}
	return a, nil
}

// registerOwnTools adds §7.2's tools (called once, from From).
func (s *Service) registerOwnTools() {
	d := s.d
	RegisterTool(d, Tool{
		Name: "agents_list", Module: Module, Class: platform.ClassRead, Args: toolListArgs{},
		Description: "List the workspace's agents: slug, name, role, department and status.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolListArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			list, _, err := s.ListAgents(tc.Ctx, AgentFilter{Q: strings.TrimSpace(a.Q)}, platform.Page{Limit: 200})
			if err != nil {
				return ToolResult{}, err
			}
			dept := strings.ToLower(strings.TrimSpace(a.Department))
			names := map[uuid.UUID]string{}
			var rows []map[string]any
			_ = s.d.Tx(tc.Ctx, func(ctx context.Context, tx pgx.Tx) error {
				for _, x := range list {
					if x.DepartmentID != nil {
						if _, ok := names[*x.DepartmentID]; !ok {
							names[*x.DepartmentID] = departmentName(ctx, tx, *x.DepartmentID)
						}
					}
				}
				return nil
			})
			for _, x := range list {
				dn := ""
				if x.DepartmentID != nil {
					dn = names[*x.DepartmentID]
				}
				if dept != "" && strings.ToLower(dn) != dept && Slugify(dn) != dept {
					continue
				}
				rows = append(rows, map[string]any{"slug": x.Slug, "name": x.Name, "role": x.Role, "department": dn, "status": x.Status, "tier": x.Tier})
			}
			return ToolResult{Summary: fmt.Sprintf("%d agents.", len(rows)), Data: rows}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_get", Module: Module, Class: platform.ClassRead, Args: toolGetArgs{},
		Description: "One agent's charter, role, tools and last run, by slug.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolGetArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			ag, err := s.agentBySlug(tc, a.Slug)
			if err != nil {
				return ToolResult{}, err
			}
			full, err := s.GetAgent(tc.Ctx, ag.ID)
			if err != nil {
				return ToolResult{}, err
			}
			var tools []string
			for _, g := range full.Tools {
				tools = append(tools, g.ToolName)
			}
			data := map[string]any{"slug": full.Slug, "name": full.Name, "role": full.Role, "tier": full.Tier, "charter": full.Charter,
				"status": full.Status, "tools": tools, "last_run": full.LastRun}
			return ToolResult{Summary: full.Name + ": " + full.Status + ".", Data: data,
				Links: []Link{{Label: full.Name, Href: "/agents?agent=" + full.ID.String()}}}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: DelegateTool, Module: Module, Class: platform.ClassWrite, Args: toolDelegateArgs{},
		Description: "Hand work to another agent: it gets a task and a run, and its reply comes back here.",
		Proposal: func(tc ToolCtx, raw json.RawMessage) (Proposal, error) {
			var a toolDelegateArgs
			if err := decodeArgs(raw, &a); err != nil {
				return Proposal{}, err
			}
			return Proposal{Summary: fmt.Sprintf("Hand work to @%s: %s", strings.TrimPrefix(a.Slug, "@"), clip(a.Request, 160)),
				Extra: map[string]any{"delegate_to": a.Slug}}, nil
		},
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolDelegateArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			req := strings.TrimSpace(a.Request)
			if req == "" {
				return ToolResult{}, fmt.Errorf("say what the agent should do")
			}
			to, err := s.agentBySlug(tc, a.Slug)
			if err != nil {
				return ToolResult{}, err
			}
			if to.ID.String() == tc.AgentID {
				return ToolResult{}, fmt.Errorf("an agent can't delegate to itself")
			}
			if to.State != StateActive {
				return ToolResult{}, fmt.Errorf("%s is %s, so it can't take work", to.Name, to.State)
			}
			return s.delegate(tc, to, req)
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_tasks_list", Module: Module, Class: platform.ClassRead, Args: toolTasksListArgs{},
		Description: "List tasks: title, agent or person, status, priority, due date.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolTasksListArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			f := TaskFilter{Status: a.Status}
			if a.Agent != "" {
				ag, err := s.agentBySlug(tc, a.Agent)
				if err != nil {
					return ToolResult{}, err
				}
				f.AgentID = &ag.ID
			}
			list, _, err := s.ListTasks(tc.Ctx, f, platform.Page{Limit: 100})
			if err != nil {
				return ToolResult{}, err
			}
			rows := make([]map[string]any, 0, len(list))
			for _, t := range list {
				who := "person"
				if t.Agent != nil {
					who = t.Agent.Slug
				}
				rows = append(rows, map[string]any{"id": t.ID, "title": t.Title, "owner": who, "status": t.Status, "priority": t.Priority, "due_at": t.DueAt})
			}
			return ToolResult{Summary: fmt.Sprintf("%d tasks.", len(rows)), Data: rows}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_tasks_create", Module: Module, Class: platform.ClassWrite, Args: toolTaskCreateArgs{},
		Description: "Add a task for an agent or for the person you work for.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolTaskCreateArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			in := TaskInput{Title: &a.Title, Detail: &a.Detail, DueAt: a.DueAt}
			if a.Priority != "" {
				in.Priority = &a.Priority
			}
			if a.Agent != "" {
				ag, err := s.agentBySlug(tc, a.Agent)
				if err != nil {
					return ToolResult{}, err
				}
				k := OwnerAgent
				in.AgentID, in.OwnerKind = &ag.ID, &k
			} else {
				k := OwnerMe
				in.OwnerKind = &k
			}
			t, err := s.CreateTask(tc.Ctx, in)
			if err != nil {
				return ToolResult{}, err
			}
			return ToolResult{Summary: "Task added: " + t.Title, Data: map[string]any{"id": t.ID, "title": t.Title, "status": t.Status},
				Links: []Link{{Label: "Tasks", Href: "/agents?tab=tasks"}}}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_tasks_update", Module: Module, Class: platform.ClassWrite, Args: toolTaskUpdateArgs{},
		Description: "Change a task's status or detail.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolTaskUpdateArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			id, err := uuid.Parse(strings.TrimSpace(a.ID))
			if err != nil {
				return ToolResult{}, fmt.Errorf("%q isn't a task id", a.ID)
			}
			in := TaskInput{}
			if a.Status != "" {
				in.Status = &a.Status
			}
			if a.Detail != "" {
				in.Detail = &a.Detail
			}
			t, err := s.UpdateTask(tc.Ctx, id, in)
			if err != nil {
				return ToolResult{}, err
			}
			return ToolResult{Summary: fmt.Sprintf("Task %s is %s.", t.Title, t.Status), Data: map[string]any{"id": t.ID, "status": t.Status}}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_schedules_create", Module: Module, Class: platform.ClassWrite, Args: toolScheduleArgs{},
		Description: "Give an agent a schedule: a prompt it runs on a cron in a timezone.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolScheduleArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			ag, err := s.agentBySlug(tc, a.Agent)
			if err != nil {
				return ToolResult{}, err
			}
			sch, err := s.CreateSchedule(tc.Ctx, ScheduleInput{AgentID: &ag.ID, Prompt: &a.Prompt, Cron: &a.Cron, Timezone: &a.Timezone})
			if err != nil {
				return ToolResult{}, err
			}
			return ToolResult{Summary: fmt.Sprintf("%s runs %s.", ag.Name, strings.ToLower(sch.CronText[:1])+sch.CronText[1:]),
				Data: map[string]any{"id": sch.ID, "cron": sch.Cron, "next_runs": sch.NextRuns}, Links: []Link{{Label: "Schedules", Href: "/agents?tab=schedules"}}}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_dispatch_run", Module: Module, Class: platform.ClassWrite, Args: toolDispatchArgs{},
		Description: "Hand a task to an agent, or run a command on a running cloud computer. A computer that must be woken first is a spend.",
		ClassFor: func(tc ToolCtx, raw json.RawMessage) (platform.ActionClass, error) {
			var a toolDispatchArgs
			if err := decodeArgs(raw, &a); err != nil {
				return "", err
			}
			if a.TargetKind != TargetComputer {
				return platform.ClassWrite, nil
			}
			cb := s.compute()
			if cb == nil {
				return platform.ClassWrite, nil
			}
			c, err := cb.FindByName(tc.Ctx, a.Target)
			if err != nil {
				return platform.ClassWrite, nil
			}
			return ExecClass(c.Running), nil
		},
		Estimate: func(tc ToolCtx, raw json.RawMessage) (Estimate, error) {
			var a toolDispatchArgs
			_ = decodeArgs(raw, &a)
			return Estimate{Kind: platform.UsageCompute, Statement: fmt.Sprintf("Waking %s costs money; its rate is on the Compute page.", a.Target)}, nil
		},
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolDispatchArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			in := DispatchInput{Request: a.Request, Confirm: true}
			if tc.ThreadID != "" {
				if id, err := uuid.Parse(tc.ThreadID); err == nil {
					in.ThreadID = &id
				}
			}
			switch a.TargetKind {
			case TargetAgent:
				ag, err := s.agentBySlug(tc, a.Target)
				if err != nil {
					return ToolResult{}, err
				}
				in.Target.Kind, in.Target.ID = TargetAgent, ag.ID
			case TargetComputer:
				cb := s.compute()
				if cb == nil {
					return ToolResult{}, fmt.Errorf("FounderOS Compute isn't set up")
				}
				c, err := cb.FindByName(tc.Ctx, a.Target)
				if err != nil {
					return ToolResult{}, fmt.Errorf("there is no computer called %s", a.Target)
				}
				in.Target.Kind, in.Target.ID = TargetComputer, c.ID
			default:
				return ToolResult{}, fmt.Errorf("target_kind must be agent or computer")
			}
			r, err := s.Dispatch(tc.Ctx, in)
			if err != nil {
				return ToolResult{}, err
			}
			sum := r.Text
			if r.Result != "" {
				sum += " (" + r.Result + ")"
			}
			return ToolResult{Summary: sum, Data: r, Links: []Link{{Label: "Open", Href: r.Href}}}, nil
		},
	})
	RegisterTool(d, Tool{
		Name: "agents_activity_recent", Module: Module, Class: platform.ClassRead, Args: toolActivityArgs{},
		Description: "What agents did lately: runs, replies, tool calls and review decisions, newest first.",
		Run: func(tc ToolCtx, raw json.RawMessage) (ToolResult, error) {
			var a toolActivityArgs
			if err := decodeArgs(raw, &a); err != nil {
				return ToolResult{}, err
			}
			if a.Limit <= 0 || a.Limit > 50 {
				a.Limit = 20
			}
			var agent *uuid.UUID
			if a.Agent != "" {
				ag, err := s.agentBySlug(tc, a.Agent)
				if err != nil {
					return ToolResult{}, err
				}
				agent = &ag.ID
			}
			items, _, err := s.Activity(tc.Ctx, agent, platform.Page{Limit: a.Limit})
			if err != nil {
				return ToolResult{}, err
			}
			return ToolResult{Summary: fmt.Sprintf("%d recent items.", len(items)), Data: items}, nil
		},
	})
}

// delegate gives another agent a task and a run on it (parent: the caller's
// run). The reply comes back to the chat as a subagent row.
func (s *Service) delegate(tc ToolCtx, to Agent, req string) (ToolResult, error) {
	ctx := tc.Ctx
	sc, _ := platform.ScopeFrom(ctx)
	var parent *uuid.UUID
	if id, err := uuid.Parse(tc.RunID); err == nil {
		parent = &id
	}
	var run Run
	var taskID uuid.UUID
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var vis *string
		if parent != nil {
			if p, err := getRun(ctx, tx, *parent); err == nil {
				vis = p.visibility
			}
		}
		aid := to.ID
		var err error
		taskID, err = insertTask(ctx, tx, sc.WorkspaceID, Task{AgentID: &aid, OwnerKind: OwnerAgent, Title: firstLine(req, 200), Detail: req,
			Status: TaskDoing, Priority: "normal", Source: "delegate", CreatedBy: actorName(sc)})
		if err != nil {
			return err
		}
		if run, _, err = s.startWorkRun(ctx, tx, workRun{agent: to, kind: TriggerTask, task: &taskID, parent: parent, visibility: vis,
			prompt: "Another agent handed you this task:\n" + req + "\nDo it, then reply with what you did in a sentence or two."}); err != nil {
			return err
		}
		return setTaskRun(ctx, tx, taskID, run.ID, TaskDoing)
	})
	if err != nil {
		return ToolResult{}, err
	}
	return ToolResult{Summary: fmt.Sprintf("Sent to %s as a task.", to.Name),
		Data:  map[string]any{"agent": map[string]any{"id": to.ID, "slug": to.Slug, "name": to.Name, "role": to.Role}, "request": req, "run_id": run.ID, "task_id": taskID, "status": "queued"},
		Links: []Link{{Label: to.Name, Href: runHref(to.ID, run.ID)}}}, nil
}
