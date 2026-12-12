package canvassync

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// env is one workspace with a member, on the package's test database.
type env struct {
	owner *pgxpool.Pool // the table owner, for seeding and reading behind RLS
	app   *pgxpool.Pool // fos_app, as production runs
	ws    uuid.UUID
	user  fostest.User
	ctx   context.Context
}

func newEnv(t *testing.T) *env {
	t.Helper()
	owner := fostest.DB(t)
	u := fostest.NewUser(t, owner, "canvassync")
	ws := fostest.NewWorkspace(t, owner, u, "Canvas sync")
	ctx := platform.WithScope(context.Background(), platform.Scope{
		WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: platform.RoleOwner,
	})
	return &env{owner: owner, app: fostest.AppFor(t, owner), ws: ws, user: u, ctx: ctx}
}

func v7(t testing.TB) uuid.UUID {
	t.Helper()
	id, err := uuid.NewV7()
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// space inserts a space the way C's store does (C owns spaces; tests seed).
func (e *env) space(t *testing.T) uuid.UUID {
	t.Helper()
	id := v7(t)
	if _, err := e.owner.Exec(context.Background(), `INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES ($1, $2, 'Test space', $3)`,
		id, e.ws, e.user.ID); err != nil {
		t.Fatalf("seed space: %v", err)
	}
	return id
}

func (e *env) member() Actor { return Member(e.user.ID) }

func (e *env) commit(t *testing.T, space uuid.UUID, ops ...Op) Ack {
	t.Helper()
	ack, err := Commit(e.ctx, e.app, space, e.member(), v7(t), 0, ops)
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	return ack
}

func (e *env) count(t *testing.T, q string, args ...any) int {
	t.Helper()
	var n int
	if err := e.owner.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (e *env) spaceSeq(t *testing.T, space uuid.UUID) int64 {
	t.Helper()
	var n int64
	if err := e.owner.QueryRow(context.Background(), `SELECT seq FROM fos_canvas_spaces WHERE id = $1`, space).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// notes is a valid window of a kind with permissive props.
func notesWindow(id uuid.UUID, x float64) NewWindow {
	return NewWindow{
		ID: id, Kind: "notes", Ref: &Ref{Type: "notes_doc", ID: id.String()},
		Rect: Rect{X: x, Y: 0, W: 400, H: 300},
	}
}

func asReject(t *testing.T, err error) *Reject {
	t.Helper()
	r, ok := err.(*Reject)
	if !ok {
		t.Fatalf("want *Reject, got %T %v", err, err)
	}
	return r
}

func raw(s string) json.RawMessage { return json.RawMessage(s) }

func rep(s string, n int) string { return strings.Repeat(s, n) }
