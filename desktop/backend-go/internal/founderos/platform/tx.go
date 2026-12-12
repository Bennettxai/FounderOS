package platform

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// AppRole is the Postgres role every FounderOS transaction runs as. It has no
// BYPASSRLS, owns nothing and is a member of no role. Since migration 220 it
// is also FounderOS's login (FOS_DATABASE_URL), so RESET ROLE inside a
// transaction lands on fos_app itself, never on the table owner (SEC-03b).
const AppRole = "fos_app"

// ErrNoScope means a FounderOS query ran without a workspace in context.
var ErrNoScope = errors.New("founderos: no workspace scope in context")

// ErrScopeNotApplied means the role or settings read back from Postgres
// didn't match what WithWorkspaceTx set (W01-SEC-03c).
var ErrScopeNotApplied = errors.New("founderos: workspace scope not applied")

// Beginner is satisfied by *pgxpool.Pool and pgx.Conn.
type Beginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// TxFunc runs inside a workspace transaction.
type TxFunc func(ctx context.Context, tx pgx.Tx) error

type txState struct {
	tx          pgx.Tx
	workspaceID string
	after       []func()
}

type txKey struct{}

// WithWorkspaceTx opens a transaction, switches to the fos_app role and sets
// app.workspace_id, app.user_id and app.machine_id (all SET LOCAL), then calls
// fn. The workspace comes from the context scope (RequireWorkspace,
// RequireWorker or JobScope); there is no way to run without one. A nested
// call for the same workspace reuses the open transaction. Functions queued
// with AfterCommit run once the commit succeeds.
func WithWorkspaceTx(ctx context.Context, db Beginner, fn TxFunc) error {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return ErrNoScope
	}
	if st, ok := ctx.Value(txKey{}).(*txState); ok && st != nil {
		if st.workspaceID != s.WorkspaceID.String() {
			return fmt.Errorf("founderos: nested transaction for workspace %s inside %s", s.WorkspaceID, st.workspaceID)
		}
		return fn(ctx, st.tx)
	}
	if db == nil {
		return NotConfigured("The database", "")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	machine := ""
	if s.Actor == ActorMachine {
		machine = s.MachineID.String()
	}
	// Set the role and the three settings, and read them back in the same
	// round trip (W01-SEC-03c): if anything between here and Postgres drops
	// them (a statement pooler, a misrouted connection), the transaction
	// stops before any query runs on a wrong or missing scope.
	var got [4]string
	if err := tx.QueryRow(ctx, `SELECT x.r, x.w, x.u, x.m FROM (SELECT
		set_config('role', $1, true) AS set_role,
		set_config('app.workspace_id', $2, true) AS set_ws,
		set_config('app.user_id', $3, true) AS set_user,
		set_config('app.machine_id', $4, true) AS set_machine) s,
		LATERAL (SELECT current_user::text AS r,
			coalesce(current_setting('app.workspace_id', true), '') AS w,
			coalesce(current_setting('app.user_id', true), '') AS u,
			coalesce(current_setting('app.machine_id', true), '') AS m
			WHERE s.set_role IS NOT NULL AND s.set_ws IS NOT NULL
			  AND s.set_user IS NOT NULL AND s.set_machine IS NOT NULL) x`,
		AppRole, s.WorkspaceID.String(), s.UserID, machine).Scan(&got[0], &got[1], &got[2], &got[3]); err != nil {
		return fmt.Errorf("set workspace scope: %w", err)
	}
	if want := [4]string{AppRole, s.WorkspaceID.String(), s.UserID, machine}; got != want {
		return fmt.Errorf("%w: role %q, workspace %q", ErrScopeNotApplied, got[0], got[1])
	}
	st := &txState{tx: tx, workspaceID: s.WorkspaceID.String()}
	if err := fn(context.WithValue(ctx, txKey{}, st), tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit: %w", err)
	}
	for _, f := range st.after {
		f()
	}
	return nil
}

// AfterCommit queues f to run after the enclosing WithWorkspaceTx commits.
// Outside a transaction it runs f at once.
func AfterCommit(ctx context.Context, f func()) {
	if st, ok := ctx.Value(txKey{}).(*txState); ok && st != nil {
		st.after = append(st.after, f)
		return
	}
	f()
}

// InTx reports whether ctx is inside WithWorkspaceTx.
func InTx(ctx context.Context) bool {
	st, ok := ctx.Value(txKey{}).(*txState)
	return ok && st != nil
}
