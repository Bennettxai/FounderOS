package brain

// The demo workspace's Brain (W12 §3.10, W12-15): the world's documents
// (SOPs per department, offers, a brief per client, call notes per won deal,
// weekly meetings) in the OptimalEngine fake, under the demo workspace's own
// OE workspace (made by its service link, which a demo scope makes on the
// fake). Each department's documents sit in a node named after it, so the
// department mapping resolves by name. Documents come from templates and
// world facts, with no model calls; real OE never sees demo traffic.

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoRefuse(ctx context.Context, d *platform.Deps) error {
	if _, ok := platform.ScopeFrom(ctx); !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "This is written only into the demo workspace.")
	}
	return nil
}

// demoNode is the OE node a department's documents sit in.
func demoNode(department string) string {
	return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(department), " ", "-"))
}

// DemoSeedFakes loads the world's corpus onto the OE fake for ctx's demo
// workspace (in memory, idempotent: run it at every boot).
func DemoSeedFakes(ctx context.Context, d *platform.Deps, w *world.World) error {
	if err := demoRefuse(ctx, d); err != nil {
		return err
	}
	svc := oe.From(d)
	l := links.From(d)
	if svc == nil || svc.DemoOE == nil || l == nil {
		return errors.New("brain: no OptimalEngine fake or service links")
	}
	link, err := l.Ensure(ctx, false)
	if err != nil {
		return err
	}
	if link.OEWorkspaceID == nil {
		msg := "the demo workspace's brain link has no OptimalEngine workspace"
		if link.LastError != nil {
			msg += ": " + *link.LastError
		}
		return errors.New(msg)
	}
	if key, _, err := d.Secrets.Get(ctx, links.SecretSlug, links.SecretName); err == nil {
		sc, _ := platform.ScopeFrom(ctx)
		svc.DemoOE.DemoTrust(key, *link.OEWorkspaceID, sc.WorkspaceID.String())
	}
	docs := make([]oe.DemoDoc, 0, len(w.Docs))
	for _, doc := range w.Docs {
		docs = append(docs, oe.DemoDoc{Key: doc.Key, Title: doc.Title, Text: doc.Text, Node: demoNode(doc.Department), At: doc.At})
	}
	svc.DemoOE.DemoLoad(*link.OEWorkspaceID, docs)
	return nil
}

// DemoSeed writes the demo workspace's Brain: its corpus on the fake, and
// the ingest log that put it there (each document indexed when it was
// written; SOPs, offers and briefs added by the owner, call and meeting
// notes by the agents that took them).
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if err := DemoSeedFakes(ctx, d, w); err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	ws := sc.WorkspaceID
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var owner string
		if err := tx.QueryRow(ctx, `SELECT owner_id FROM workspaces WHERE id = $1`, ws).Scan(&owner); err != nil {
			return err
		}
		n := len(w.Docs)
		ids, titles, nodes, signals, by := make([]uuid.UUID, n), make([]string, n), make([]string, n), make([]string, n), make([]*string, n)
		bytes := make([]int64, n)
		at, done := make([]time.Time, n), make([]time.Time, n)
		for i, doc := range w.Docs {
			ids[i] = uuid.NewSHA1(ws, []byte("brain-ingest/"+doc.Key))
			titles[i], nodes[i], bytes[i] = clipTitle(doc.Title), demoNode(doc.Department), int64(len(doc.Text))
			signals[i] = "sig_" + strings.ReplaceAll(ids[i].String(), "-", "")[:16]
			if doc.Kind != "call" && doc.Kind != "meeting" {
				by[i] = &owner
			}
			at[i], done[i] = doc.At, doc.At.Add(time.Duration(4+i%9)*time.Second)
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO fos_brain_ingests (id, workspace_id, kind, title, bytes, oe_node, oe_signal_id, status, created_by, created_at, finished_at)
			SELECT x.id, $1, 'text', x.title, x.bytes, x.node, x.signal, 'indexed', x.by, x.at, x.done
			FROM unnest($2::uuid[], $3::text[], $4::bigint[], $5::text[], $6::text[], $7::text[], $8::timestamptz[], $9::timestamptz[])
				AS x(id, title, bytes, node, signal, by, at, done)
			ON CONFLICT (id) DO NOTHING`, ws, ids, titles, bytes, nodes, signals, by, at, done)
		return err
	})
}

func clipTitle(s string) string {
	if r := []rune(strings.TrimSpace(s)); len(r) > 300 {
		return string(r[:300])
	}
	return strings.TrimSpace(s)
}
