package blueprint

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// scopeTx answers WithWorkspaceTx's scope read-back and nothing else.
type scopeTx struct{ pgx.Tx }

type scopeRow []any

func (r scopeRow) Scan(dest ...any) error {
	for i, d := range dest {
		*(d.(*string)) = r[i].(string)
	}
	return nil
}

func (*scopeTx) QueryRow(_ context.Context, _ string, args ...any) pgx.Row { return scopeRow(args) }
func (*scopeTx) Commit(context.Context) error                              { return nil }
func (*scopeTx) Rollback(context.Context) error                            { return nil }

type scopeDB struct{}

func (scopeDB) Begin(context.Context) (pgx.Tx, error) { return &scopeTx{}, nil }

// A pgx connection serves one query at a time, so parallel contributors must
// never share the caller's open transaction: that crashed the whole server
// with "concurrent map read and map write".
func TestContributorsDoNotShareTheCallersTx(t *testing.T) {
	ctx := platform.JobScope(context.Background(), uuid.New(), "test")
	var mu sync.Mutex
	seen := map[pgx.Tx]int{}
	note := func(tx pgx.Tx) {
		mu.Lock()
		seen[tx]++
		mu.Unlock()
	}
	var cs []Contributor
	for _, id := range []string{"a", "b", "c", "d"} {
		cs = append(cs, contributor{id, nil, func(ctx context.Context, _ Input, _ *Part) error {
			return platform.WithWorkspaceTx(ctx, scopeDB{}, func(_ context.Context, tx pgx.Tx) error {
				note(tx)
				return nil
			})
		}})
	}
	err := platform.WithWorkspaceTx(ctx, scopeDB{}, func(ctx context.Context, tx pgx.Tx) error {
		note(tx)
		for _, r := range runContributors(ctx, Input{}, cs, 5*time.Second) {
			if r.err != nil {
				t.Errorf("%s: %v", r.c.Name(), r.err)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(seen) != len(cs)+1 {
		t.Fatalf("want a transaction of its own for the caller and each of %d contributors, got %d distinct", len(cs), len(seen))
	}
}
