// Package tools registers M06 Compute's agent tools (spec/modules/
// M06-compute.md §7) through M05's registry. It lives apart from compute
// because agents reaches compute (agents -> llm -> usage -> compute).
//
// An agent acts only on machines assigned to it (or to Studio, for Studio's
// built-in agent); no tool resizes, deletes or assigns.
package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ModelOutputCap is how much command output the model sees (§7).
const ModelOutputCap = 16 << 10

// ListArgs is compute_list.
type ListArgs struct {
	Kind   string `json:"kind,omitempty" enum:"computer,sandbox,mac" desc:"computer, sandbox or mac"`
	Status string `json:"status,omitempty" desc:"a status word: running, asleep, stopped, ..."`
	Mine   bool   `json:"mine,omitempty" desc:"only machines assigned to this agent"`
}

// MachineArgs names one machine.
type MachineArgs struct {
	ComputerID string `json:"computer_id" desc:"the machine's id from compute_list"`
}

// CreateArgs is compute_create.
type CreateArgs struct {
	Kind     string `json:"kind" enum:"sandbox,computer" desc:"sandbox (headless) or computer (desktop)"`
	Name     string `json:"name" desc:"1 to 60 characters"`
	Size     string `json:"size" enum:"xs,small,medium,large,xl"`
	Template string `json:"template,omitempty"`
	TTLSec   int    `json:"ttl_sec,omitempty" desc:"sandboxes: 60 to 86400 seconds, default 4 hours"`
}

// ExecArgs is compute_exec.
type ExecArgs struct {
	ComputerID string `json:"computer_id"`
	Command    string `json:"command" desc:"up to 4,000 characters"`
	TimeoutSec int    `json:"timeout_sec,omitempty" desc:"1 to 600, default 60"`
}

// Item is one machine as the model reads it.
type Item struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Kind       string  `json:"kind"`
	Status     string  `json:"status"`
	StatusText string  `json:"status_text"`
	RateText   string  `json:"rate_text"`
	Assigned   *string `json:"assigned"`
	Yours      bool    `json:"yours"`
}

var kindArg = map[string]compute.Kind{"computer": compute.KindComputer, "sandbox": compute.KindSandbox, "mac": compute.KindMac}

func kindWord(k compute.Kind) string {
	for w, v := range kindArg {
		if v == k {
			return w
		}
	}
	return string(k)
}

// actor is the calling agent; Studio's built-in agent carries module studio.
func actor(tc agents.ToolCtx) compute.Actor {
	a := compute.Actor{Kind: platform.ActorAgent, ID: tc.AgentID}
	_ = tc.Deps.Tx(tc.Ctx, func(ctx context.Context, tx pgx.Tx) error {
		var key *string
		if err := tx.QueryRow(ctx, `SELECT builtin_key FROM fos_agents WHERE id::text = $1`, tc.AgentID).Scan(&key); err == nil && key != nil && *key == "studio" {
			a.Module = "studio"
		}
		return nil
	})
	return a
}

func svc(tc agents.ToolCtx) *compute.Service { return compute.From(tc.Deps) }

func parse(args json.RawMessage, v any) error {
	if len(args) == 0 {
		return nil
	}
	if err := json.Unmarshal(args, v); err != nil {
		return platform.BadRequest("invalid_args", "The arguments don't match the tool's schema.")
	}
	return nil
}

func machine(tc agents.ToolCtx, args json.RawMessage) (*compute.ComputerDetail, error) {
	var in MachineArgs
	if err := parse(args, &in); err != nil {
		return nil, err
	}
	id, err := uuid.Parse(in.ComputerID)
	if err != nil {
		return nil, platform.NotFound()
	}
	return svc(tc).Get(tc.Ctx, id)
}

// allowed is the §7 scope: assigned to the agent, or to Studio for Studio's
// own agent.
func allowed(a compute.Actor, c *compute.Computer) error {
	if c.Assigned != nil && c.Assigned.Kind == compute.AssignAgent && c.Assigned.ID != nil && *c.Assigned.ID == a.ID {
		return nil
	}
	if c.Assigned != nil && c.Assigned.Kind == compute.AssignStudio && a.Module == "studio" {
		return nil
	}
	return platform.Forbidden("not_assigned", "This computer isn't assigned to this agent.")
}

func key(tc agents.ToolCtx, verb, id string) string {
	return fmt.Sprintf("agent-%s-%s-%s-%s", tc.AgentID, tc.RunID, verb, id)
}

func hourEstimate(c *compute.Computer, statement string) agents.Estimate {
	e := agents.Estimate{Kind: platform.UsageCompute, Statement: statement}
	if c.Rate.CentsPerHour != nil {
		v := *c.Rate.CentsPerHour
		e.Cents = &v
	}
	return e
}

// Register adds compute_list, compute_start, compute_stop, compute_create
// and compute_exec to the M05 registry.
func Register(d *platform.Deps) {
	if compute.From(d) == nil {
		return
	}
	configured := func(tc agents.ToolCtx) (bool, string) {
		src := svc(tc).Source(tc.Ctx)
		return src.State != compute.SourceNotSetUp, compute.SetupHref
	}
	agents.RegisterTool(d, agents.Tool{
		Name: "compute_list", Module: compute.Module, Class: platform.ClassRead, Args: ListArgs{},
		Description: "Lists the workspace's machines (cloud computers, cloud sandboxes and Macs) with their status and honest rate text.",
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			var in ListArgs
			if err := parse(args, &in); err != nil {
				return agents.ToolResult{}, err
			}
			f := compute.Filter{Kind: kindArg[in.Kind], Status: compute.Status(in.Status), Limit: platform.MaxLimit}
			if in.Mine {
				f.AssignedKind, f.AssignedID = compute.AssignAgent, tc.AgentID
			}
			res, err := svc(tc).List(tc.Ctx, f)
			if err != nil {
				return agents.ToolResult{}, err
			}
			items := make([]Item, 0, len(res.Items))
			for _, c := range res.Items {
				it := Item{ID: c.ID.String(), Name: c.Name, Kind: kindWord(c.Kind), Status: string(c.Status), StatusText: c.StatusText, RateText: c.Rate.Text}
				if c.Assigned != nil {
					l := c.Assigned.Label
					it.Assigned = &l
					it.Yours = c.Assigned.Kind == compute.AssignAgent && c.Assigned.ID != nil && *c.Assigned.ID == tc.AgentID
				}
				items = append(items, it)
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d machines.", len(items)), Data: map[string]any{"items": items, "source": res.Source.State},
				Links: []agents.Link{{Label: "Compute", Href: "/compute"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "compute_start", Module: compute.Module, Class: platform.ClassSpend, Args: MachineArgs{}, Configured: configured,
		Description: "Starts a stopped cloud computer, or resumes an asleep cloud sandbox, that is assigned to this agent. It bills by the hour while it runs.",
		Estimate: func(tc agents.ToolCtx, args json.RawMessage) (agents.Estimate, error) {
			c, err := machine(tc, args)
			if err != nil {
				return agents.Estimate{}, err
			}
			e := hourEstimate(&c.Computer, fmt.Sprintf("Start %s. Billed at %s while it runs.", c.Name, c.Rate.Text))
			e.Live = svc(tc).Source(tc.Ctx).State == compute.SourceLive
			return e, nil
		},
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			c, err := machine(tc, args)
			if err != nil {
				return agents.ToolResult{}, err
			}
			a := actor(tc)
			if err := allowed(a, &c.Computer); err != nil {
				return agents.ToolResult{}, err
			}
			act := compute.ActStart
			if c.Kind == compute.KindSandbox {
				act = compute.ActResume
			}
			res, err := svc(tc).Do(tc.Ctx, a, c.ID, act, compute.ActionParams{}, compute.Confirm{Approved: true}, key(tc, string(act), c.ID.String()))
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%s is %s.", res.Computer.Name, strings.ToLower(res.Computer.StatusText)),
				Data:  map[string]any{"id": res.Computer.ID, "status": res.Computer.Status, "status_text": res.Computer.StatusText},
				Links: []agents.Link{{Label: res.Computer.Name, Href: "/compute/" + res.Computer.ID.String()}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "compute_stop", Module: compute.Module, Class: platform.ClassSpend, Args: MachineArgs{}, Configured: configured,
		Description: "Stops a cloud computer or sandbox assigned to this agent. It keeps its disk; billing stops. It costs nothing.",
		Estimate: func(tc agents.ToolCtx, args json.RawMessage) (agents.Estimate, error) {
			zero := 0.0
			return agents.Estimate{Cents: &zero, Kind: platform.UsageCompute, Statement: "Stopping costs nothing and ends its billing."}, nil
		},
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			c, err := machine(tc, args)
			if err != nil {
				return agents.ToolResult{}, err
			}
			a := actor(tc)
			if err := allowed(a, &c.Computer); err != nil {
				return agents.ToolResult{}, err
			}
			res, err := svc(tc).Do(tc.Ctx, a, c.ID, compute.ActStop, compute.ActionParams{}, compute.Confirm{Approved: true}, key(tc, "stop", c.ID.String()))
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%s is %s.", res.Computer.Name, strings.ToLower(res.Computer.StatusText)),
				Data: map[string]any{"id": res.Computer.ID, "status": res.Computer.Status}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "compute_create", Module: compute.Module, Class: platform.ClassSpend, Args: CreateArgs{}, Configured: configured,
		Description: "Makes a cloud sandbox or cloud computer assigned to this agent. It bills by the hour while it runs; the agent's budget applies.",
		Estimate: func(tc agents.ToolCtx, args json.RawMessage) (agents.Estimate, error) {
			var in CreateArgs
			if err := parse(args, &in); err != nil {
				return agents.Estimate{}, err
			}
			cat, err := svc(tc).Catalog(tc.Ctx)
			if err != nil {
				return agents.Estimate{}, err
			}
			k := kindArg[in.Kind]
			e := agents.Estimate{Kind: platform.UsageCompute, Live: cat.Source.State == compute.SourceLive,
				Statement: fmt.Sprintf("Make %s (%s, %s). %s while it runs.", in.Name, in.Kind, in.Size, cat.RateTexts[k][in.Size])}
			if r := cat.Rates[k][in.Size]; r != nil {
				v := *r
				e.Cents = &v
			}
			return e, nil
		},
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			var in CreateArgs
			if err := parse(args, &in); err != nil {
				return agents.ToolResult{}, err
			}
			k, ok := kindArg[in.Kind]
			if !ok || k == compute.KindMac {
				return agents.ToolResult{}, platform.BadRequest("invalid_kind", "kind is sandbox or computer.")
			}
			c, err := svc(tc).CreateConfirmed(tc.Ctx, actor(tc), compute.CreateInput{Kind: k, Name: in.Name, Size: in.Size, Template: in.Template, TTLSec: in.TTLSec},
				key(tc, "create", in.Name))
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Made %s; it's %s.", c.Name, strings.ToLower(c.StatusText)),
				Data:  map[string]any{"id": c.ID, "name": c.Name, "status": c.Status, "rate_text": c.Rate.Text},
				Links: []agents.Link{{Label: c.Name, Href: "/compute/" + c.ID.String()}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "compute_exec", Module: compute.Module, Class: platform.ClassWrite, Args: ExecArgs{}, Configured: configured,
		Description: "Runs a shell command on a cloud computer or sandbox assigned to this agent. A running machine is a write; one that must be woken first is a spend.",
		ClassFor: func(tc agents.ToolCtx, args json.RawMessage) (platform.ActionClass, error) {
			c, err := machine(tc, args)
			if err != nil {
				return "", err
			}
			return agents.ExecClass(c.Status == compute.StatusRunning), nil
		},
		Estimate: func(tc agents.ToolCtx, args json.RawMessage) (agents.Estimate, error) {
			c, err := machine(tc, args)
			if err != nil {
				return agents.Estimate{}, err
			}
			if c.Status == compute.StatusRunning {
				zero := 0.0
				return agents.Estimate{Cents: &zero, Kind: platform.UsageCompute, Statement: "It's running, so the command costs nothing extra."}, nil
			}
			e := hourEstimate(&c.Computer, fmt.Sprintf("Wake %s to run the command. Billed at %s while it runs.", c.Name, c.Rate.Text))
			e.Live = svc(tc).Source(tc.Ctx).State == compute.SourceLive
			return e, nil
		},
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			var in ExecArgs
			if err := parse(args, &in); err != nil {
				return agents.ToolResult{}, err
			}
			c, err := machine(tc, args)
			if err != nil {
				return agents.ToolResult{}, err
			}
			a := actor(tc)
			if err := allowed(a, &c.Computer); err != nil {
				return agents.ToolResult{}, err
			}
			if c.Status != compute.StatusRunning {
				if _, err := svc(tc).Wake(tc.Ctx, a, c.ID); err != nil {
					return agents.ToolResult{}, err
				}
			}
			r, err := svc(tc).Exec(tc.Ctx, a, c.ID, in.Command, in.TimeoutSec)
			if err != nil {
				return agents.ToolResult{}, err
			}
			out := CapForModel(r, ModelOutputCap)
			return agents.ToolResult{Summary: fmt.Sprintf("Ran a command on %s (exit %d).", c.Name, r.ExitCode), Data: out}, nil
		},
	})
}

// ModelResult is what the model reads from compute_exec.
type ModelResult struct {
	ExitCode   int    `json:"exit_code"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	DurationMS int64  `json:"duration_ms"`
}

// CapForModel keeps at most limit bytes of output (stdout first), flagging
// the cut.
func CapForModel(r compute.ExecResult, limit int) ModelResult {
	out := ModelResult{ExitCode: r.ExitCode, Stdout: r.Stdout, Stderr: r.Stderr, Truncated: r.Truncated, DurationMS: r.DurationMS}
	if len(out.Stdout) > limit {
		out.Stdout, out.Truncated = out.Stdout[:limit], true
	}
	if room := limit - len(out.Stdout); len(out.Stderr) > room {
		if room < 0 {
			room = 0
		}
		out.Stderr, out.Truncated = out.Stderr[:room], true
	}
	return out
}
