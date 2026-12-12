package fostest

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// NewDemoWorkspace makes the demo workspace for real (a workspace owner
// owns) the only way one comes to exist: fos_demo_create (migration 266), as
// fos_app, in real's scope as the owner. It returns the demo workspace.
func NewDemoWorkspace(t testing.TB, owner *pgxpool.Pool, u User, real uuid.UUID) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	app := AppFor(t, owner)
	tx, err := app.Begin(ctx)
	if err != nil {
		t.Fatalf("demo workspace: begin: %v", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, real.String(), u.ID); err != nil {
		t.Fatalf("demo workspace: scope: %v", err)
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT fos_demo_create($1, $2, 1, 42, $3)`, "Pinecrest", "pinecrest-"+randHex(5), time.Now().UTC().Format("2006-01-02")).Scan(&id); err != nil {
		t.Fatalf("demo workspace: create: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("demo workspace: commit: %v", err)
	}
	return id
}
