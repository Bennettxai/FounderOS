package settings_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

type callLog struct {
	mu    sync.Mutex
	calls []string
	fail  map[string]int // name -> failures left
}

func (c *callLog) step(name string, order int) settings.TeardownStep {
	return settings.TeardownStep{Name: name, Order: order, What: "the " + name + " resources tagged with this workspace",
		Run: func(_ context.Context, ws uuid.UUID) error {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.calls = append(c.calls, name)
			if c.fail[name] > 0 {
				c.fail[name]--
				return errors.New(name + " is down")
			}
			return nil
		}}
}

func TestDeleteNeeds412(t *testing.T) {
	e := newEnv(t)
	log := &callLog{}
	step := log.step("miosa", 10)
	step.Count = func(context.Context) ([]settings.TeardownCount, error) {
		return []settings.TeardownCount{{Noun: "computers (stopped and deleted)", Count: 3}}, nil
	}
	settings.RegisterTeardown(e.d, step)
	a := e.tenant("del412")
	r := e.do("POST", base+"/danger/delete-workspace", &a.owner, a.ws, map[string]any{})
	wantErr(t, r, 412, "confirm_required")
	msg := r.message(t)
	if !strings.Contains(msg, "3 computers (stopped and deleted)") || !strings.Contains(msg, "miosa resources") || !strings.Contains(msg, "can't be undone") {
		t.Fatalf("412 statement %q", msg)
	}
	var body struct {
		Error struct {
			Detail settings.DeleteStatement `json:"detail"`
		} `json:"error"`
	}
	r.json(t, &body)
	if body.Error.Detail.Slug == "" || len(body.Error.Detail.Counts) == 0 {
		t.Fatalf("detail %s", r.body)
	}
	// The typed slug must match.
	wantErr(t, e.do("POST", base+"/danger/delete-workspace", &a.owner, a.ws, map[string]any{"confirm": true, "confirm_slug": "wrong"}), 400, "confirm_mismatch")
	wantErr(t, e.do("POST", base+"/danger/delete-workspace", &a.admin, a.ws, map[string]any{"confirm": true}), 403, "role_required")
	if len(log.calls) != 0 {
		t.Fatal("teardown ran before confirm")
	}
	want(t, e.do("POST", base+"/danger/delete-workspace", &a.owner, a.ws, map[string]any{"confirm": true, "confirm_slug": body.Error.Detail.Slug}), 202)
	e.s.Wait()
	if e.count(`SELECT count(*) FROM workspaces WHERE id = $1`, a.ws) != 0 {
		t.Fatal("workspace not deleted")
	}
}

func TestTeardownOrderAndIdempotent(t *testing.T) {
	e := newEnv(t)
	log := &callLog{fail: map[string]int{"oe": 3}}
	settings.RegisterTeardown(e.d, log.step("oe", 30))
	settings.RegisterTeardown(e.d, log.step("miosa", 10))
	settings.RegisterTeardown(e.d, log.step("cintel", 20))
	a := e.tenant("teardown")
	// A stored file under the workspace prefix.
	dir := filepath.Join(e.d.Config.StorageDir, a.ws.String(), "settings", "logo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(dir, "logo.png"), []byte("x"), 0o644)
	ctx := platform.JobScope(context.Background(), a.ws, "test.teardown")
	if err := e.s.Teardown(ctx); err == nil || !strings.Contains(err.Error(), "oe is down") {
		t.Fatalf("first run: %v", err)
	}
	// miosa and cintel ran once each, oe was tried 3 times; nothing after oe ran.
	if strings.Join(log.calls, ",") != "miosa,cintel,oe,oe,oe" {
		t.Fatalf("calls %v", log.calls)
	}
	if e.count(`SELECT count(*) FROM workspaces WHERE id = $1`, a.ws) != 1 {
		t.Fatal("the row went before every external step finished")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("storage deleted before oe finished")
	}
	// A rerun finishes: every step is idempotent.
	if err := e.s.Teardown(ctx); err != nil {
		t.Fatalf("rerun: %v", err)
	}
	if strings.Join(log.calls[5:], ",") != "miosa,cintel,oe" {
		t.Fatalf("rerun calls %v", log.calls[5:])
	}
	if _, err := os.Stat(filepath.Join(e.d.Config.StorageDir, a.ws.String())); !os.IsNotExist(err) {
		t.Fatal("storage prefix left")
	}
	if e.count(`SELECT count(*) FROM workspaces WHERE id = $1`, a.ws) != 0 {
		t.Fatal("workspace row left")
	}
	if err := e.s.Teardown(ctx); err != nil {
		t.Fatalf("third run on a deleted workspace: %v", err)
	}
}

func TestDeleteBlockedByReservation(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("del-held")
	e.exec(`INSERT INTO fos_spend_reservations (workspace_id, estimate_cents, state, settled_cents) VALUES ($1, 5, 'held', NULL), ($1, 7, 'held', NULL), ($1, 1, 'settled', 1)`, a.ws)
	r := e.do("POST", base+"/danger/delete-workspace", &a.owner, a.ws, map[string]any{"confirm": true})
	wantErr(t, r, 409, "spend_running")
	if r.message(t) != "Wait for 2 running jobs or cancel them." {
		t.Fatalf("message %q", r.message(t))
	}
}
