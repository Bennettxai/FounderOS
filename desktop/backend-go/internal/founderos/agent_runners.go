package founderos

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

// wireAgentRunners hands A's harness runner T's HarnessBridge (2.2 A §3.8,
// T-54, CR68). terminals may import agents in future, so agents never
// imports terminals: this adapter maps one onto the other. The MIOSA runner
// needs no wiring (it reads M06's per-scope client through miosa).
func wireAgentRunners(d *platform.Deps) {
	t := terminals.From(d)
	if t == nil {
		return
	}
	agents.UseHarness(d, harnessAdapter{d: d, b: t.Bridge()})
}

type harnessAdapter struct {
	d *platform.Deps
	b terminals.HarnessBridge
}

func (h harnessAdapter) Available(ctx context.Context) (bool, string) { return h.b.Available(ctx) }

func (h harnessAdapter) Launch(ctx context.Context, l agents.HarnessLaunch) (uuid.UUID, error) {
	return h.b.Launch(ctx, terminals.LaunchRequest{TermWorkspaceID: l.TermWorkspaceID, PresetID: l.PresetID, Prompt: l.Prompt,
		Initiator: terminals.Initiator{Kind: "dispatch", RunID: l.RunID.String(), GuestText: l.GuestText}})
}

func (h harnessAdapter) Prompt(ctx context.Context, session uuid.UUID, text string) error {
	return h.b.Prompt(ctx, session, text)
}

func (h harnessAdapter) Stop(ctx context.Context, session uuid.UUID) error { return h.b.Stop(ctx, session) }

func (h harnessAdapter) Watch(ctx context.Context, session uuid.UUID) (<-chan agents.HarnessState, func(), error) {
	in, stop, err := h.b.Watch(ctx, session)
	if err != nil {
		return nil, nil, err
	}
	out := make(chan agents.HarnessState, 16)
	quit := make(chan struct{})
	go func() {
		defer close(out)
		for {
			select {
			case <-quit:
				return
			case ev, ok := <-in:
				if !ok {
					return
				}
				select {
				case out <- agents.HarnessState{SessionID: ev.SessionID, State: ev.State, Code: ev.Code}:
				case <-quit:
					return
				}
			}
		}
	}()
	return out, func() { close(quit); stop() }, nil
}

// Session reads T's session row in the caller's workspace (RLS scopes it).
func (h harnessAdapter) Session(ctx context.Context, session uuid.UUID) (agents.HarnessSession, error) {
	var out agents.HarnessSession
	err := h.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var preset *uuid.UUID
		err := tx.QueryRow(ctx, `SELECT preset_id, status, exit_code FROM fos_term_sessions WHERE id = $1 AND transport = 'local'`, session).
			Scan(&preset, &out.Status, &out.Code)
		if err == pgx.ErrNoRows {
			return platform.NotFound()
		}
		out.Harness = preset != nil
		return err
	})
	return out, err
}
