package canvassync

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M-01: migration 310.
func TestMigration310Journal(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	var forced, enabled bool
	if err := e.owner.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'fos_canvas_ops'::regclass`).Scan(&enabled, &forced); err != nil {
		t.Fatal(err)
	}
	if !enabled || !forced {
		t.Fatalf("RLS enabled %v forced %v, want both", enabled, forced)
	}
	if n := e.count(t, `SELECT count(*) FROM pg_policy WHERE polrelid = 'fos_canvas_ops'::regclass AND polname = 'fos_workspace_isolation'`); n != 1 {
		t.Fatalf("workspace policy: %d", n)
	}
	var def string
	if err := e.owner.QueryRow(ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'fos_canvas_ops_op_id'`).Scan(&def); err != nil {
		t.Fatal(err)
	}
	if def != "UNIQUE (workspace_id, space_id, op_id)" {
		t.Fatalf("op_id constraint: %s", def)
	}
	if err := e.owner.QueryRow(ctx, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'fos_canvas_ops'::regclass AND contype = 'p'`).Scan(&def); err != nil {
		t.Fatal(err)
	}
	if def != "PRIMARY KEY (workspace_id, space_id, seq)" {
		t.Fatalf("primary key: %s", def)
	}
	for priv, want := range map[string]bool{"SELECT": true, "INSERT": true, "DELETE": true, "UPDATE": false} {
		var has bool
		if err := e.owner.QueryRow(ctx, `SELECT has_table_privilege('fos_app', 'fos_canvas_ops', $1)`, priv).Scan(&has); err != nil {
			t.Fatal(err)
		}
		if has != want {
			t.Errorf("fos_app %s on fos_canvas_ops: %v, want %v", priv, has, want)
		}
	}
	if n := e.count(t, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'fos_canvas_spaces' AND column_name = 'seq' AND data_type = 'bigint'`); n != 1 {
		t.Fatalf("fos_canvas_spaces.seq: %d", n)
	}
	// Raw reads as fos_app see nothing without a workspace, and only their own with one.
	space := e.space(t)
	e.commit(t, space, CreateWindow(notesWindow(v7(t), 0)))
	var n int
	if err := e.app.QueryRow(ctx, `SELECT count(*) FROM fos_canvas_ops`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("fos_app without app.workspace_id read %d rows (%v)", n, err)
	}
}

// M-02: each committed batch takes the next seq; rows carry it as version.
func TestCommitAssignsNextSeq(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	id := v7(t)
	for i, op := range []Op{
		CreateWindow(notesWindow(id, 0)),
		SetWindow(id, WindowPatch{Rect: &Rect{X: 10, Y: 20, W: 500, H: 400}}),
		SetSpace(ptr("Renamed"), nil),
	} {
		ack, err := Commit(e.ctx, e.app, space, e.member(), v7(t), int64(i), []Op{op})
		if err != nil {
			t.Fatal(err)
		}
		if ack.Seq != int64(i+1) || ack.Duplicate {
			t.Fatalf("batch %d: ack %+v", i, ack)
		}
	}
	if s := e.spaceSeq(t, space); s != 3 {
		t.Fatalf("space seq %d", s)
	}
	var version int64
	var x float64
	if err := e.owner.QueryRow(context.Background(), `SELECT version, x FROM fos_canvas_windows WHERE id = $1`, id).Scan(&version, &x); err != nil {
		t.Fatal(err)
	}
	if version != 2 || x != 10 {
		t.Fatalf("window version %d x %v", version, x)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1 AND seq IN (1, 2, 3)`, space); n != 3 {
		t.Fatalf("journal rows %d", n)
	}
	// Two spaces keep separate sequences.
	other := e.space(t)
	if ack := e.commit(t, other, CreateWindow(notesWindow(v7(t), 0))); ack.Seq != 1 {
		t.Fatalf("other space seq %d", ack.Seq)
	}
}

// M-02: one bad op rejects the batch and writes nothing.
func TestCommitBatchAtomic(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	keep := v7(t)
	e.commit(t, space, CreateWindow(notesWindow(keep, 0)))
	before := e.spaceSeq(t, space)

	a, b := v7(t), v7(t)
	cases := map[string][]Op{
		"state error last": {CreateWindow(notesWindow(a, 0)), SetWindow(keep, WindowPatch{Title: ptr("moved")}), DeleteWindow(v7(t))},
		"shape error last": {CreateWindow(notesWindow(b, 0)), SetWindow(keep, WindowPatch{Z: ptr("bad-z")})},
		"size error first": {SetWindow(keep, WindowPatch{Rect: &Rect{W: 1, H: 1}}), CreateWindow(notesWindow(v7(t), 0))},
	}
	for name, ops := range cases {
		_, err := Commit(e.ctx, e.app, space, e.member(), v7(t), before, ops)
		if err == nil {
			t.Fatalf("%s: committed", name)
		}
		asReject(t, err)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_windows WHERE space_id = $1`, space); n != 1 {
		t.Fatalf("windows %d, want 1", n)
	}
	var title string
	_ = e.owner.QueryRow(context.Background(), `SELECT title FROM fos_canvas_windows WHERE id = $1`, keep).Scan(&title)
	if title != "" {
		t.Fatalf("title changed to %q by a rejected batch", title)
	}
	if s := e.spaceSeq(t, space); s != before {
		t.Fatalf("seq moved %d -> %d", before, s)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, space); n != 1 {
		t.Fatalf("journal rows %d", n)
	}
	// The next good batch still gets the next seq: no gaps.
	if ack := e.commit(t, space, CreateWindow(notesWindow(v7(t), 0))); ack.Seq != before+1 {
		t.Fatalf("seq after rejects %d", ack.Seq)
	}
}

// M-02: rows, seq and journal are one transaction.
func TestCommitJournalSameTx(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	id := v7(t)
	op := v7(t)
	if _, err := Commit(e.ctx, e.app, space, e.member(), op, 0, []Op{CreateWindow(notesWindow(id, 0))}); err != nil {
		t.Fatal(err)
	}
	// The same transaction (sub)id wrote the window, the space's seq and the journal row.
	var wx, sx, jx string
	ctx := context.Background()
	if err := e.owner.QueryRow(ctx, `SELECT xmin::text FROM fos_canvas_windows WHERE id = $1`, id).Scan(&wx); err != nil {
		t.Fatal(err)
	}
	if err := e.owner.QueryRow(ctx, `SELECT xmin::text FROM fos_canvas_spaces WHERE id = $1`, space).Scan(&sx); err != nil {
		t.Fatal(err)
	}
	if err := e.owner.QueryRow(ctx, `SELECT xmin::text FROM fos_canvas_ops WHERE op_id = $1`, op).Scan(&jx); err != nil {
		t.Fatal(err)
	}
	if wx != sx || sx != jx {
		t.Fatalf("xmin window %s space %s journal %s: not one transaction", wx, sx, jx)
	}
	// The journal holds the normalised batch: z defaulted, state filled.
	var ops []Op
	var stored []byte
	if err := e.owner.QueryRow(ctx, `SELECT ops FROM fos_canvas_ops WHERE op_id = $1`, op).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(stored, &ops); err != nil || len(ops) != 1 {
		t.Fatalf("journal ops %s: %v", stored, err)
	}
	var w winCreate
	_ = json.Unmarshal(ops[0].Window, &w)
	if w.Z != "V" || w.State != "normal" || w.SpaceID != space {
		t.Fatalf("normalised window %+v", w)
	}

	// Inside a caller's transaction that rolls back, nothing stays.
	boom := errors.New("caller fails")
	id2 := v7(t)
	err := platform.WithWorkspaceTx(e.ctx, e.app, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := Commit(ctx, e.app, space, e.member(), v7(t), 1, []Op{CreateWindow(notesWindow(id2, 0))}); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("outer: %v", err)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_windows WHERE id = $1`, id2); n != 0 {
		t.Fatal("window survived the caller's rollback")
	}
	if s := e.spaceSeq(t, space); s != 1 {
		t.Fatalf("seq %d after the caller's rollback", s)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1`, space); n != 1 {
		t.Fatalf("journal rows %d after the caller's rollback", n)
	}
}

// M-02: subscribers (the ack fan-out) run only after the commit, and see
// the rows from any other connection; a rolled-back batch never reaches them.
func TestAckAfterCommit(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	var mu sync.Mutex
	var got []Committed
	visible := map[uuid.UUID]int{}
	cancel := OnCommitted(func(ctx context.Context, c Committed) {
		if c.SpaceID != space {
			return
		}
		var n int
		// Another connection: only committed rows are visible to it.
		_ = e.owner.QueryRow(context.Background(), `SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1 AND op_id = $2`, c.SpaceID, c.OpID).Scan(&n)
		mu.Lock()
		got = append(got, c)
		visible[c.OpID] = n
		mu.Unlock()
	})
	defer cancel()

	op := v7(t)
	ack, err := Commit(e.ctx, e.app, space, e.member(), op, 0, []Op{CreateWindow(notesWindow(v7(t), 0))})
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if len(got) != 1 || got[0].OpID != op || got[0].Seq != ack.Seq || visible[op] != 1 || len(got[0].Ops) != 1 {
		t.Fatalf("own tx: got %+v visible %v", got, visible)
	}
	mu.Unlock()

	// Inside a caller's transaction: nothing until that commits.
	op2 := v7(t)
	err = platform.WithWorkspaceTx(e.ctx, e.app, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := Commit(ctx, e.app, space, e.member(), op2, 1, []Op{CreateWindow(notesWindow(v7(t), 0))}); err != nil {
			return err
		}
		mu.Lock()
		defer mu.Unlock()
		if len(got) != 1 {
			t.Errorf("subscriber ran before the caller committed")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if len(got) != 2 || visible[op2] != 1 {
		t.Fatalf("after the caller's commit: %d notifications, visible %d", len(got), visible[op2])
	}
	mu.Unlock()

	// Rolled back: never.
	op3 := v7(t)
	_ = platform.WithWorkspaceTx(e.ctx, e.app, func(ctx context.Context, tx pgx.Tx) error {
		_, _ = Commit(ctx, e.app, space, e.member(), op3, 2, []Op{CreateWindow(notesWindow(v7(t), 0))})
		return errors.New("roll back")
	})
	// Rejected and duplicate: never.
	_, _ = Commit(e.ctx, e.app, space, e.member(), v7(t), 2, []Op{DeleteWindow(v7(t))})
	_, _ = Commit(e.ctx, e.app, space, e.member(), op, 2, []Op{CreateWindow(notesWindow(v7(t), 0))})
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("%d notifications, want 2 (rollback, reject and duplicate must not notify)", len(got))
	}
}

// M-04: a repeated op_id returns the original ack and writes nothing.
func TestDuplicateOpIDReturnsOriginalAck(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	op := v7(t)
	id := v7(t)
	first, err := Commit(e.ctx, e.app, space, e.member(), op, 0, []Op{CreateWindow(notesWindow(id, 0))})
	if err != nil {
		t.Fatal(err)
	}
	e.commit(t, space, SetWindow(id, WindowPatch{Title: ptr("later")}))
	// The same op_id, even with different ops, is the original ack.
	for _, ops := range [][]Op{
		{CreateWindow(notesWindow(id, 0))},
		{SetWindow(id, WindowPatch{Title: ptr("replayed")})},
	} {
		again, err := Commit(e.ctx, e.app, space, e.member(), op, 5, ops)
		if err != nil {
			t.Fatal(err)
		}
		if again.Seq != first.Seq || again.OpID != op || !again.Duplicate {
			t.Fatalf("duplicate ack %+v, original %+v", again, first)
		}
	}
	if s := e.spaceSeq(t, space); s != 2 {
		t.Fatalf("seq %d", s)
	}
	if n := e.count(t, `SELECT count(*) FROM fos_canvas_ops WHERE op_id = $1`, op); n != 1 {
		t.Fatalf("journal rows for op %d", n)
	}
	var title string
	_ = e.owner.QueryRow(context.Background(), `SELECT title FROM fos_canvas_windows WHERE id = $1`, id).Scan(&title)
	if title != "later" {
		t.Fatalf("title %q", title)
	}
	// The same op_id on another space is a different batch.
	other := e.space(t)
	if ack, err := Commit(e.ctx, e.app, other, e.member(), op, 0, []Op{CreateWindow(notesWindow(v7(t), 0))}); err != nil || ack.Duplicate || ack.Seq != 1 {
		t.Fatalf("other space: %+v %v", ack, err)
	}
}

// M-04: 20 concurrent senders of one op_id get one journal row and one ack.
func TestConcurrentDuplicateOpID(t *testing.T) {
	e := newEnv(t)
	space := e.space(t)
	e.commit(t, space, CreateWindow(notesWindow(v7(t), 0)))
	op := v7(t)
	id := v7(t)
	batch := []Op{CreateWindow(notesWindow(id, 0))}
	const n = 20
	acks := make([]Ack, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	var dup atomic.Int32
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			acks[i], errs[i] = Commit(e.ctx, e.app, space, e.member(), op, 1, batch)
			if acks[i].Duplicate {
				dup.Add(1)
			}
		}(i)
	}
	close(start)
	wg.Wait()
	for i := range acks {
		if errs[i] != nil {
			t.Fatalf("sender %d: %v", i, errs[i])
		}
		if acks[i].Seq != 2 || acks[i].OpID != op {
			t.Fatalf("sender %d: ack %+v", i, acks[i])
		}
	}
	if dup.Load() != n-1 {
		t.Fatalf("%d duplicates, want %d", dup.Load(), n-1)
	}
	if c := e.count(t, `SELECT count(*) FROM fos_canvas_ops WHERE space_id = $1 AND op_id = $2`, space, op); c != 1 {
		t.Fatalf("journal rows %d", c)
	}
	if s := e.spaceSeq(t, space); s != 2 {
		t.Fatalf("seq %d", s)
	}
	if c := e.count(t, `SELECT count(*) FROM fos_canvas_windows WHERE id = $1`, id); c != 1 {
		t.Fatalf("windows %d", c)
	}
}

func ptr[T any](v T) *T { return &v }
