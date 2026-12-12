package founderos

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// registerAgentTools adds the agent tools of modules written before the M05
// registry (M05 §7.1) to it. Those modules declare their tools in the
// platform index themselves; RegisterSimple keeps that entry and adds the
// runnable tool. Modules built after M05 call agents.RegisterTool from their
// own Register.
//
// It also wires M05's bridges to M06 (dispatch to a computer, Connected to)
// and M10 (each tool's connection state): those modules may import agents,
// so agents never imports them.
func registerAgentTools(d *platform.Deps) {
	for _, t := range settings.From(d).Tools() {
		agents.RegisterSimple(d, agents.SimpleTool{
			Name: t.Name, Module: settings.Module, Description: t.Description, Class: t.Class, Args: t.Args, Run: t.Run,
		})
	}
	for _, t := range connections.From(d).Tools() {
		agents.RegisterSimple(d, agents.SimpleTool{
			Name: t.Name, Module: connections.Module, Description: t.Description, Class: t.Class, Args: t.Args, Run: t.Run,
		})
	}
	agents.UseCompute(d, computeBridge{d: d})
	agents.UseConnections(d, func(ctx context.Context, slug string) (agents.ConnectionState, error) {
		st, err := connections.From(d).Status(ctx, slug)
		if err != nil {
			return agents.ConnectionState{}, err
		}
		return agents.ConnectionState{State: string(st.State), Fake: st.Fake, Href: st.Href}, nil
	})
}

// computeBridge is M06's service as M05's dispatch and sheet use it.
type computeBridge struct{ d *platform.Deps }

func info(c compute.Computer) agents.ComputerInfo {
	return agents.ComputerInfo{ID: c.ID, Name: c.Name, Kind: string(c.Kind), Status: string(c.Status), Cloud: c.Kind.Cloud(),
		Running: c.Status == compute.StatusRunning}
}

func (b computeBridge) Computer(ctx context.Context, id uuid.UUID) (agents.ComputerInfo, error) {
	c, err := compute.From(b.d).Get(ctx, id)
	if err != nil {
		return agents.ComputerInfo{}, err
	}
	return info(c.Computer), nil
}

func (b computeBridge) FindByName(ctx context.Context, name string) (agents.ComputerInfo, error) {
	want := strings.ToLower(strings.TrimSpace(name))
	cursor := ""
	for page := 0; page < 20; page++ {
		res, err := compute.From(b.d).List(ctx, compute.Filter{Limit: 200, Cursor: cursor})
		if err != nil {
			return agents.ComputerInfo{}, err
		}
		for _, c := range res.Items {
			if strings.ToLower(c.Name) == want {
				return info(c), nil
			}
		}
		if res.NextCursor == nil {
			break
		}
		cursor = *res.NextCursor
	}
	return agents.ComputerInfo{}, platform.NotFound()
}

func (b computeBridge) Exec(ctx context.Context, sc platform.Scope, id uuid.UUID, cmd string, timeoutSec int) (agents.ExecOutput, error) {
	a := compute.Actor{Kind: sc.Actor, ID: sc.UserID, Role: sc.Role, Module: agents.Module}
	if sc.Actor != platform.ActorUser {
		a.ID = sc.ActorID
	}
	r, err := compute.From(b.d).Exec(ctx, a, id, cmd, timeoutSec)
	if err != nil {
		return agents.ExecOutput{}, err
	}
	return agents.ExecOutput{ExitCode: r.ExitCode, Stdout: r.Stdout, Stderr: r.Stderr, Truncated: r.Truncated}, nil
}
