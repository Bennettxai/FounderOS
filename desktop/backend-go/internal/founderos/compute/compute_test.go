package compute_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ---- M06-B01 ----

func TestM06Migrations(t *testing.T) {
	e := newEnv(t)
	for _, tbl := range []string{"fos_computers", "fos_worker_tokens", "fos_computer_status_log", "fos_compute_actions", "fos_compute_webhook_inbox"} {
		var rls, force bool
		if err := e.pool.QueryRow(context.Background(), `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, tbl).Scan(&rls, &force); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
		if !rls || !force {
			t.Errorf("%s: rls %v force %v", tbl, rls, force)
		}
	}
	ctx := context.Background()
	// The checks hold: a bad tag, a bad kind, an agent assignment without an id.
	for _, q := range []string{
		`INSERT INTO fos_computers (workspace_id, kind, name, status, tags) VALUES ($1, 'own_machine', 'x', 'waiting', '{"Bad Tag"}')`,
		`INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'pc', 'x', 'waiting')`,
		`INSERT INTO fos_computers (workspace_id, kind, name, status, assigned_kind) VALUES ($1, 'own_machine', 'x', 'waiting', 'agent')`,
		`INSERT INTO fos_computers (workspace_id, kind, name, status, idle_stop_min) VALUES ($1, 'own_machine', 'x', 'waiting', 2)`,
	} {
		if _, err := e.pool.Exec(ctx, q, e.ws); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
}

func TestComputeRLS(t *testing.T) {
	e := newEnv(t)
	other := fostest.NewWorkspace(t, e.pool, e.owner, "compute other")
	id, _ := e.cloudComputer("rls-a", "active")
	ctx := platform.JobScope(context.Background(), other, "test")
	if _, err := e.s.Get(ctx, id); platform.AsError(err).Status != 404 {
		t.Fatalf("workspace B read A's computer: %v", err)
	}
	res, err := e.s.List(ctx, compute.Filter{})
	if err != nil || len(res.Items) != 0 {
		t.Fatalf("B lists %d of A's rows: %v", len(res.Items), err)
	}
}

// ---- M06-B04 ----

func TestStatusMapEveryRawValue(t *testing.T) {
	cases := []struct {
		kind compute.Kind
		raw  string
		want compute.Status
	}{
		{compute.KindComputer, "provisioning", compute.StatusMaking}, {compute.KindComputer, "creating", compute.StatusMaking},
		{compute.KindComputer, "starting", compute.StatusStarting}, {compute.KindComputer, "active", compute.StatusRunning},
		{compute.KindComputer, "running", compute.StatusRunning}, {compute.KindComputer, "stopping", compute.StatusStopping},
		{compute.KindComputer, "paused", compute.StatusAsleep}, {compute.KindComputer, "stopped", compute.StatusStopped},
		{compute.KindComputer, "error", compute.StatusError}, {compute.KindComputer, "destroyed", compute.StatusGone},
		{compute.KindComputer, "hibernating", compute.StatusUnknown},
		{compute.KindSandbox, "provisioning", compute.StatusMaking}, {compute.KindSandbox, "running", compute.StatusRunning},
		{compute.KindSandbox, "paused", compute.StatusAsleep}, {compute.KindSandbox, "stopped", compute.StatusStopped},
		{compute.KindSandbox, "error", compute.StatusError}, {compute.KindSandbox, "destroyed", compute.StatusGone},
		{compute.KindSandbox, "starting", compute.StatusUnknown},
	}
	for _, c := range cases {
		if got := compute.MapProvider(c.kind, c.raw); got != c.want {
			t.Errorf("%s %q -> %s, want %s", c.kind, c.raw, got, c.want)
		}
	}
	raw := "hibernating"
	if got := compute.StatusText(compute.StatusUnknown, &raw); got != "Reported as hibernating" {
		t.Errorf("unknown text %q", got)
	}
	if got := compute.StatusText(compute.StatusWaiting, nil); got != "Waiting for first heartbeat" {
		t.Errorf("waiting text %q", got)
	}
}

func TestActionsAllowedReasons(t *testing.T) {
	allowed := func(c compute.Computer, a compute.Action) (bool, string) {
		for _, x := range compute.ActionsAllowed(&c, true) {
			if x.Action == a {
				r := ""
				if x.Reason != nil {
					r = *x.Reason
				}
				return x.Allowed, r
			}
		}
		t.Fatalf("no %s", a)
		return false, ""
	}
	comp := compute.Computer{Kind: compute.KindComputer, Status: compute.StatusRunning, Name: "c"}
	if ok, r := allowed(comp, compute.ActPause); ok || !contains(r, "can't pause a computer") {
		t.Errorf("computer pause: %v %q", ok, r)
	}
	if ok, _ := allowed(comp, compute.ActStop); !ok {
		t.Error("running computer can't stop")
	}
	if ok, r := allowed(comp, compute.ActStart); ok || r != "It's already running." {
		t.Errorf("start running: %v %q", ok, r)
	}
	sb := compute.Computer{Kind: compute.KindSandbox, Status: compute.StatusAsleep}
	if ok, _ := allowed(sb, compute.ActResume); !ok {
		t.Error("asleep sandbox can't resume")
	}
	if ok, r := allowed(sb, compute.ActOpen); ok || r != "Cloud sandboxes have no desktop." {
		t.Errorf("sandbox open: %v %q", ok, r)
	}
	mac := compute.Computer{Kind: compute.KindMac, Status: compute.StatusRunning}
	if ok, r := allowed(mac, compute.ActStart); ok || !contains(r, "Macs take work by pulling it") {
		t.Errorf("mac start: %v %q", ok, r)
	}
	making := compute.Computer{Kind: compute.KindComputer, Status: compute.StatusMaking}
	if ok, r := allowed(making, compute.ActStop); ok || !contains(r, "wait for it to finish") {
		t.Errorf("making stop: %v %q", ok, r)
	}
	for _, x := range compute.ActionsAllowed(&comp, false) {
		if x.Action != compute.ActOpen && (x.Allowed || x.Reason == nil || *x.Reason != "FounderOS Compute isn't set up.") {
			t.Errorf("not configured %s: %+v", x.Action, x)
		}
	}
}

func TestRegistryCRUD(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodPost, api+"/machines", &e.member, map[string]any{"name": "Studio Mac", "platform": "macos"})
	if r.status != 201 {
		t.Fatalf("add mac: %d %s", r.status, r.raw)
	}
	id := r.body["computer"].(map[string]any)["id"].(string)
	got := e.call(http.MethodGet, api+"/computers/"+id, &e.member, nil)
	if got.status != 200 || got.body["status"] != "waiting" || got.body["status_text"] != "Waiting for first heartbeat" {
		t.Fatalf("get: %d %s", got.status, got.raw)
	}
	if got.body["rate"].(map[string]any)["text"] != compute.MacRateText {
		t.Errorf("mac rate text %v", got.body["rate"])
	}
	if a := got.body["assigned"].(map[string]any); a["kind"] != "person" || a["id"] != e.member.ID {
		t.Errorf("assigned %v", a)
	}
	list := e.call(http.MethodGet, api+"/computers?kind=own_machine", &e.member, nil)
	if list.status != 200 || len(list.body["items"].([]any)) != 1 {
		t.Fatalf("list: %s", list.raw)
	}
	if src := list.body["source"].(map[string]any); src["state"] != "fake" {
		t.Errorf("fakes on must read Fake, got %v", src)
	}
	p := e.call(http.MethodPatch, api+"/computers/"+id, &e.manager, map[string]any{"name": "Edit bay", "idle_stop_min": 20, "tags": []string{"edit-bay"}})
	if p.status != 200 || p.body["name"] != "Edit bay" || p.body["idle_stop_min"].(float64) != 20 {
		t.Fatalf("patch: %d %s", p.status, p.raw)
	}
	if r := e.call(http.MethodPatch, api+"/computers/"+id, &e.manager, map[string]any{"always_on": true}); r.status != 403 {
		t.Errorf("manager set always_on: %d", r.status)
	}
	if r := e.call(http.MethodPatch, api+"/computers/"+id, &e.manager, map[string]any{"tags": []string{"Bad Tag"}}); r.status != 400 {
		t.Errorf("bad tag: %d", r.status)
	}
	if r := e.call(http.MethodGet, api+"/computers/"+uuid.NewString(), &e.member, nil); r.status != 404 {
		t.Errorf("missing: %d", r.status)
	}
	if r := e.call(http.MethodGet, api+"/computers?kind=pc", &e.member, nil); r.status != 400 {
		t.Errorf("bad kind: %d", r.status)
	}
}

// ---- M06-B05 ----

func TestPollUpdatesRowsAndLog(t *testing.T) {
	e := newEnv(t)
	id, pid := e.cloudComputer("poll", "active")
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_computers SET status = 'stopped', provider_status = 'stopped' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if err := e.s.PollOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := e.status(id); got != "running" {
		t.Fatalf("after poll %s (provider %s)", got, pid)
	}
	if n := e.count(`SELECT count(*) FROM fos_computer_status_log WHERE computer_id = $1 AND source = 'poll' AND to_status = 'running' AND from_status = 'stopped'`, id); n != 1 {
		t.Fatalf("status log rows %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.status' AND subject_id = $2`, e.ws, id.String()); n != 1 {
		t.Fatalf("computer.status events %d", n)
	}
	// A second poll with no change writes nothing more.
	_ = e.s.PollOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_computer_status_log WHERE computer_id = $1`, id); n != 1 {
		t.Fatalf("an unchanged poll logged %d rows", n)
	}
	if src := e.s.Source(platform.JobScope(context.Background(), e.ws, "test")); src.State != compute.SourceFake || src.ReadAt == nil {
		t.Fatalf("source %+v", src)
	}
}

func TestPollSkipsOtherWorkspaceTags(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	other := uuid.New()
	c, err := e.fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: other, Name: "theirs"}, "")
	if err != nil {
		t.Fatal(err)
	}
	_ = e.fake.Client().StartComputer(ctx, c.ID, "")
	var id uuid.UUID
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status) VALUES ($1, 'miosa_computer', 'stray', $2, 'stopped') RETURNING id`, e.ws, c.ID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	_ = e.s.PollOnce(ctx)
	if got := e.status(id); got != "stopped" {
		t.Fatalf("a resource tagged for another workspace changed this row to %s", got)
	}
}

func TestTrackTimesOutTo10Min(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	c, _ := e.fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: e.ws, Name: "slow"}, "")
	var id uuid.UUID
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, status_at) VALUES ($1, 'miosa_computer', 'slow', $2, 'making', $3) RETURNING id`,
		e.ws, c.ID, e.clock().Add(-11*time.Minute)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	e.s.TrackOnce(ctx)
	if got := e.status(id); got != "error" {
		t.Fatalf("after 11 min making: %s", got)
	}
	var why string
	_ = e.pool.QueryRow(ctx, `SELECT status_reason FROM fos_computers WHERE id = $1`, id).Scan(&why)
	if why != "Still making after 10 minutes." {
		t.Fatalf("reason %q", why)
	}
	// Inside the window the fake settles after 3 track ticks.
	c2, _ := e.fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: e.ws, Name: "fresh"}, "")
	var id2 uuid.UUID
	_ = e.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status, status_at) VALUES ($1, 'miosa_computer', 'fresh', $2, 'making', $3) RETURNING id`,
		e.ws, c2.ID, e.clock()).Scan(&id2)
	for i := 0; i < 3; i++ {
		e.s.TrackOnce(ctx)
	}
	if got := e.status(id2); got != "running" {
		t.Fatalf("after 3 ticks: %s", got)
	}
}

func TestGoneNeedsTwoMissesAnd404(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	id, pid := e.cloudComputer("vanish", "active")
	if err := e.fake.Client().DeleteComputer(ctx, pid); err != nil {
		t.Fatal(err)
	}
	_ = e.s.PollOnce(ctx)
	if got := e.status(id); got != "running" {
		t.Fatalf("one miss made it %s", got)
	}
	_ = e.s.PollOnce(ctx)
	if got := e.status(id); got != "gone" {
		t.Fatalf("two misses and a 404: %s", got)
	}
	// The gone scenario: lists omit it, but one miss is never enough.
	id2, _ := e.cloudComputer("blink", "active")
	e.fake.SetMode(miosa.ModeGone)
	_ = e.s.PollOnce(ctx)
	e.fake.SetMode("")
	_ = e.s.PollOnce(ctx)
	if got := e.status(id2); got != "running" {
		t.Fatalf("a single missed poll made it %s", got)
	}
}

// ---- M06-B06 ----

func TestActionWithoutTokenIs412(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("starter", "stopped")
	key := "k-" + uuid.NewString()
	r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.manager, map[string]any{}, "Idempotency-Key", key)
	if r.status != 412 || r.errCode() != "confirm_required" {
		t.Fatalf("start without token: %d %s", r.status, r.raw)
	}
	d := r.detail()
	if d["title"] != "Start starter?" || d["confirm_token"] == "" || d["rate_text"] != "Rate not given" {
		t.Fatalf("412 detail %v", d)
	}
	lines := d["lines"].([]any)
	if !contains(lines[0].(string), "hasn't reported this one's rate") {
		t.Fatalf("lines %v", lines)
	}
	if e.status(id) != "stopped" || e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1`, id) != 0 {
		t.Fatal("a 412 ran the action")
	}
	ok := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.manager,
		map[string]any{"confirm_token": d["confirm_token"]}, "Idempotency-Key", "k2-"+uuid.NewString())
	if ok.status != 202 || ok.body["computer"].(map[string]any)["status"] != "running" {
		t.Fatalf("confirmed start: %d %s", ok.status, ok.raw)
	}
	if r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.manager, map[string]any{}); r.status != 400 || r.errCode() != "idempotency_key_required" {
		t.Fatalf("no key: %d %s", r.status, r.raw)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1 AND state = 'done' AND confirmed_statement IS NOT NULL AND actor_kind = 'user'`, id); n != 1 {
		t.Fatalf("action rows %d", n)
	}
}

func TestTokenBindsRate(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("rated")
	ctx, a := e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner)
	if _, err := e.s.Do(ctx, a, sb.ID, compute.ActPause, compute.ActionParams{}, compute.Confirm{}, "p1"); err == nil {
		t.Fatal("pause ran without a confirm")
	}
	_, err := e.s.Do(ctx, a, sb.ID, compute.ActExtend, compute.ActionParams{TTLSec: 3600}, compute.Confirm{}, "e1")
	tok := confirmToken(t, err)
	if _, err := e.pool.Exec(ctx, `UPDATE fos_computers SET cost_cents_per_hour = 99 WHERE id = $1`, sb.ID); err != nil {
		t.Fatal(err)
	}
	_, err = e.s.Do(ctx, a, sb.ID, compute.ActExtend, compute.ActionParams{TTLSec: 3600}, compute.Confirm{Token: tok}, "e2")
	wantErr(t, err, 412, "confirm_required")
	tok2 := confirmToken(t, err)
	// A changed param also needs a new 412.
	_, err = e.s.Do(ctx, a, sb.ID, compute.ActExtend, compute.ActionParams{TTLSec: 86400}, compute.Confirm{Token: tok2}, "e3")
	wantErr(t, err, 412, "confirm_required")
	if _, err := e.s.Do(ctx, a, sb.ID, compute.ActExtend, compute.ActionParams{TTLSec: 3600}, compute.Confirm{Token: tok2}, "e4"); err != nil {
		t.Fatalf("matching token refused: %v", err)
	}
}

func TestActionIdempotent(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("twice", "stopped")
	path := api + "/computers/" + id.String() + "/actions/start"
	first := e.call(http.MethodPost, path, &e.manager, map[string]any{}, "Idempotency-Key", "probe-1")
	tok := first.detail()["confirm_token"]
	body := map[string]any{"confirm_token": tok}
	a := e.call(http.MethodPost, path, &e.manager, body, "Idempotency-Key", "run-1")
	b := e.call(http.MethodPost, path, &e.manager, body, "Idempotency-Key", "run-1")
	if a.status != 202 || b.status != 202 || a.body["action_id"] != b.body["action_id"] {
		t.Fatalf("replay: %d %d %v %v", a.status, b.status, a.body["action_id"], b.body["action_id"])
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1`, id); n != 1 {
		t.Fatalf("ran %d times", n)
	}
	// The Go interface dedupes on the key too.
	ctx := e.userCtx(e.owner, platform.RoleOwner)
	sb := e.sandbox("dedupe")
	act := e.actor(e.owner, platform.RoleOwner)
	r1, err1 := e.s.Do(ctx, act, sb.ID, compute.ActPause, compute.ActionParams{}, compute.Confirm{Approved: true}, "same")
	r2, err2 := e.s.Do(ctx, act, sb.ID, compute.ActPause, compute.ActionParams{}, compute.Confirm{Approved: true}, "same")
	if err1 != nil || r1.ActionID != r2.ActionID {
		t.Fatalf("Go replay: %v %v %v", err1, err2, r2.ActionID)
	}
}

func TestHardCapRefuses409(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("capped", "stopped")
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_usage_events (workspace_id, kind, unit, quantity, cost_cents) VALUES ($1, 'compute', 'hour', 1, 5000)`, e.ws); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents, alert_pct, hard_stop) VALUES ($1, 'workspace', 5000, 80, true)`, e.ws); err != nil {
		t.Fatal(err)
	}
	r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.owner, map[string]any{}, "Idempotency-Key", "cap-1")
	if r.status != 409 || r.errCode() != "budget_exceeded" {
		t.Fatalf("hard cap: %d %s", r.status, r.raw)
	}
	if !contains(r.raw, "This would pass the workspace budget: $50.00 of $50.00 used this month.") {
		t.Fatalf("sentence: %s", r.raw)
	}
	// Even an approved Go call is refused at a hard stop.
	_, err := e.s.Do(e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner), id, compute.ActStart, compute.ActionParams{}, compute.Confirm{Approved: true}, "cap-2")
	wantErr(t, err, 409, "budget_exceeded")
	if e.status(id) != "stopped" {
		t.Fatal("started past a hard cap")
	}
}

func TestComputerPauseRefused(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("nopause", "active")
	r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/pause", &e.owner, map[string]any{}, "Idempotency-Key", "p")
	if r.status != 409 || r.errCode() != "state_conflict" || !contains(r.raw, "Stop keeps its disk") {
		t.Fatalf("pause: %d %s", r.status, r.raw)
	}
}

func TestLiveSpendOff409(t *testing.T) {
	e := newEnv(t, func(c *platform.Config) {
		c.Fakes = map[string]bool{}
		c.MIOSA.APIKey = "msk_live_test_key"
		c.MIOSA.BaseURL = "http://127.0.0.1:1/api/v1"
	})
	var id uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, status) VALUES ($1, 'miosa_computer', 'live', 'cmp_live', 'stopped') RETURNING id`, e.ws).Scan(&id); err != nil {
		t.Fatal(err)
	}
	r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.owner, map[string]any{}, "Idempotency-Key", "live")
	if r.status != 409 || r.errCode() != "live_spend_off" {
		t.Fatalf("live spend off: %d %s", r.status, r.raw)
	}
	if contains(r.raw, "msk_") {
		t.Fatal("the key reached a response")
	}
}

// ---- M06-B07 ----

func TestViewerHostAllowList(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("desk", "active")
	r := e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.manager, nil)
	if r.status != 200 || !strings.HasPrefix(r.body["url"].(string), "http://127.0.0.1:") || !contains(r.body["url"].(string), "/api/v1/fos-fake/miosa/desktop/") {
		t.Fatalf("fake viewer: %d %s", r.status, r.raw)
	}
	e.fake.SetMode(miosa.ModeEmbedBadHost)
	bad := e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.manager, nil)
	if bad.status != 502 || bad.errCode() != "viewer_host_refused" {
		t.Fatalf("bad host: %d %s", bad.status, bad.raw)
	}
	e.fake.SetMode("")
	// The real allow list: https on *.miosa.ai (one or more labels) only.
	e.fake.DesktopBase = ""
	ok := e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.manager, nil)
	if ok.status != 200 || !strings.HasPrefix(ok.body["url"].(string), "https://") || !strings.HasSuffix(ok.body["host"].(string), ".computer.miosa.ai") {
		t.Fatalf("allowed host: %d %s", ok.status, ok.raw)
	}
	if r := e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.member, nil); r.status != 403 {
		t.Fatalf("a member opened a computer that isn't theirs: %d", r.status)
	}
}

func TestViewerNotLive409(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("sleepy", "stopped")
	r := e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.owner, nil)
	if r.status != 409 || r.errCode() != "not_live" || !contains(r.raw, "Start it to see its desktop here.") {
		t.Fatalf("not live: %d %s", r.status, r.raw)
	}
	sb := e.sandbox("headless")
	if r := e.call(http.MethodGet, api+"/computers/"+sb.ID.String()+"/viewer", &e.owner, nil); r.status != 409 || r.errCode() != "wrong_kind" {
		t.Fatalf("sandbox viewer: %d %s", r.status, r.raw)
	}
}

func TestRenewAt30sFloor(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("renew", "active")
	v, err := e.s.Viewer(e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner), id)
	if err != nil {
		t.Fatal(err)
	}
	if got := v.ExpiresAt.Sub(v.RenewAt); got != 5*time.Minute {
		t.Fatalf("renew %s before expiry, want 5 min", got)
	}
	// The embed fixture's expires_at is in the past without DesktopBase:
	// expiry falls back to now + 55 min, and a near expiry floors at now + 30 s.
	e.fake.DesktopBase = ""
	v2, err := e.s.Viewer(e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner), id)
	if err != nil {
		t.Fatal(err)
	}
	if got := v2.ExpiresAt.Sub(e.clock()); got != 55*time.Minute {
		t.Fatalf("fallback expiry %s", got)
	}
	if r := compute.RenewAtForTest(e.clock().Add(2*time.Minute), e.clock()); !r.Equal(e.clock().Add(30 * time.Second)) {
		t.Fatalf("floor %s", r.Sub(e.clock()))
	}
}

// ---- M06-B08 ----

func TestTokenShownOnce(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodPost, api+"/machines", &e.member, map[string]any{"name": "Edit Mac", "platform": "macos"})
	tok, _ := r.body["token"].(string)
	if r.status != 201 || !strings.HasPrefix(tok, "fosw_") {
		t.Fatalf("add: %d %s", r.status, r.raw)
	}
	inst := r.body["install"].(map[string]any)
	if inst["reachable"] != false || !contains(inst["command"].(string), "/api/v1/fos-worker/install.sh | sh") {
		t.Fatalf("install %v", inst)
	}
	id := r.body["computer"].(map[string]any)["id"].(string)
	got := e.call(http.MethodGet, api+"/computers/"+id, &e.member, nil)
	if contains(got.raw, tok) || contains(got.raw, tok[5:20]) {
		t.Fatal("the token showed a second time")
	}
	w := got.body["worker"].(map[string]any)["token"].(map[string]any)
	if w["hint"] != tok[len(tok)-4:] {
		t.Fatalf("hint %v", w)
	}
	beat := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", tok, map[string]any{"hostname": "mac", "platform": "darwin", "caps": []string{"edit", "grade", "bogus"}, "self_check": map[string]any{"ok": true}})
	if beat.status != 200 || beat.body["status"] != "running" || beat.body["next_beat_ms"].(float64) != 15000 {
		t.Fatalf("first beat: %d %s", beat.status, beat.raw)
	}
	after := e.call(http.MethodGet, api+"/computers/"+id, &e.member, nil)
	if after.body["status"] != "running" || after.body["worker_online"] != true || len(after.body["caps"].([]any)) != 2 {
		t.Fatalf("after beat: %s", after.raw)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'worker.online'`, e.ws) != 1 {
		t.Fatal("worker.online not sent once")
	}
	if fast := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", tok, map[string]any{}); fast.status != 429 {
		t.Fatalf("second beat in 1 s: %d", fast.status)
	}
	rot := e.call(http.MethodPost, api+"/computers/"+id+"/token", &e.member, nil)
	if rot.status != 201 || rot.body["token"] == tok {
		t.Fatalf("rotate: %d %s", rot.status, rot.raw)
	}
	e.advance(2 * time.Second)
	if old := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", tok, map[string]any{}); old.status != 401 || old.errCode() != "token_revoked" {
		t.Fatalf("rotated token: %d %s", old.status, old.raw)
	}
	if r := e.call(http.MethodPost, api+"/computers/"+id+"/token", &e.manager, nil); r.status != 403 {
		t.Fatalf("a manager rotated someone's Mac token: %d", r.status)
	}
}

func TestTokenHashOnly(t *testing.T) {
	e := newEnv(t)
	res, err := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "Hash Mac", "macos", compute.RoleStudioWorker)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(res.Token))
	var stored []byte
	var hint string
	if err := e.pool.QueryRow(context.Background(), `SELECT token_hash, hint FROM fos_worker_tokens WHERE computer_id = $1`, res.Computer.ID).Scan(&stored, &hint); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(stored, sum[:]) || hint != res.Token[len(res.Token)-4:] {
		t.Fatal("the stored token isn't its SHA-256")
	}
	if n := e.count(`SELECT count(*) FROM fos_worker_tokens WHERE position($1 in encode(token_hash, 'escape')) > 0 OR position($1 in hint) > 0`, res.Token); n != 0 {
		t.Fatal("the raw token is stored")
	}
	if n := e.count(`SELECT count(*) FROM fos_idempotency WHERE response_body::text LIKE '%' || $1 || '%'`, res.Token); n != 0 {
		t.Fatal("the token is stored in an idempotency replay")
	}
}

func TestHeartbeatOtherWorkspace401(t *testing.T) {
	e := newEnv(t)
	res, err := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "A Mac", "macos", "")
	if err != nil {
		t.Fatal(err)
	}
	other := fostest.NewWorkspace(t, e.pool, e.owner, "compute B")
	// The same secret claimed for workspace B: the hash differs and B's rows are
	// invisible from A's token, so it's refused.
	forged := "fosw_" + strings.ReplaceAll(other.String(), "-", "") + res.Token[len("fosw_")+32:]
	if r := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", forged, map[string]any{}); r.status != 401 {
		t.Fatalf("forged workspace: %d %s", r.status, r.raw)
	}
	for _, bad := range []string{"fosw_bogus", "fosm_" + strings.Repeat("a", 64), "fosw_" + strings.Repeat("0", 32) + "_x"} {
		if r := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", bad, map[string]any{}); r.status != 401 {
			t.Fatalf("bad token %q: %d", bad, r.status)
		}
	}
	// A's machine id is not readable from B's scope even with A's token id.
	m, err := e.s.MachineByToken(context.Background(), res.Token)
	if err != nil || m.WorkspaceID != e.ws || m.ID != res.Computer.ID {
		t.Fatalf("lookup %+v %v", m, err)
	}
	if _, err := e.s.MachineByTokenHash(context.Background(), sha256.Sum256([]byte(res.Token))); err != platform.ErrMachineNotFound {
		t.Fatalf("a bare hash found a machine: %v", err)
	}
}

func TestRevokedToken401(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodPost, api+"/machines", &e.member, map[string]any{"name": "Gone Mac"})
	tok, id := r.body["token"].(string), r.body["computer"].(map[string]any)["id"].(string)
	if del := e.call(http.MethodDelete, api+"/computers/"+id+"/token", &e.member, nil); del.status != 204 {
		t.Fatalf("revoke: %d %s", del.status, del.raw)
	}
	if b := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", tok, map[string]any{}); b.status != 401 || b.errCode() != "token_revoked" {
		t.Fatalf("revoked beat: %d %s", b.status, b.raw)
	}
	got := e.call(http.MethodGet, api+"/computers/"+id, &e.member, nil)
	if got.body["status"] != "gone" {
		t.Fatalf("a revoked Mac is %v", got.body["status"])
	}
}

func TestOneLiveTokenPerMachine(t *testing.T) {
	e := newEnv(t)
	res, _ := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "One", "macos", "")
	for i := 0; i < 3; i++ {
		if _, err := e.s.RotateToken(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), res.Computer.ID); err != nil {
			t.Fatal(err)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_worker_tokens WHERE computer_id = $1 AND revoked_at IS NULL`, res.Computer.ID); n != 1 {
		t.Fatalf("%d live tokens", n)
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_worker_tokens (workspace_id, computer_id, token_hash, hint) VALUES ($1, $2, $3, 'zzzz')`,
		e.ws, res.Computer.ID, bytes.Repeat([]byte{1}, 32)); err == nil {
		t.Fatal("a second live token was accepted")
	}
}

func TestSweepOffline45s(t *testing.T) {
	e := newEnv(t)
	res, _ := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "Sweep", "macos", "")
	if b := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", res.Token, map[string]any{}); b.status != 200 {
		t.Fatalf("beat %d", b.status)
	}
	e.advance(44 * time.Second)
	e.s.SweepOnce(context.Background())
	if got := e.status(res.Computer.ID); got != "running" {
		t.Fatalf("at 44 s: %s", got)
	}
	e.advance(2 * time.Second)
	e.s.SweepOnce(context.Background())
	if got := e.status(res.Computer.ID); got != "offline" {
		t.Fatalf("at 46 s: %s", got)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'worker.offline'`, e.ws) != 1 {
		t.Fatal("worker.offline not sent")
	}
	e.s.SweepOnce(context.Background())
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'worker.offline'`, e.ws) != 1 {
		t.Fatal("worker.offline sent per sweep, not on change")
	}
	got, _ := e.s.Get(e.userCtx(e.member, platform.RoleMember), res.Computer.ID)
	if !strings.HasPrefix(got.StatusText, "Offline, last seen") {
		t.Fatalf("status text %q", got.StatusText)
	}
	if b := e.worker(http.MethodPost, platform.PrefixWorker+"/heartbeat", res.Token, map[string]any{}); b.status != 200 || e.status(res.Computer.ID) != "running" {
		t.Fatal("a beat didn't bring it back")
	}
}

func TestInstallScriptHasNoSecret(t *testing.T) {
	e := newEnv(t)
	r := e.worker(http.MethodGet, platform.PrefixWorker+"/install.sh", "", nil)
	if r.status != 200 || !strings.HasPrefix(r.raw, "#!/bin/sh") || !contains(r.raw, "stty -echo") || !contains(r.raw, "launchctl bootstrap") {
		t.Fatalf("install.sh: %d %.200s", r.status, r.raw)
	}
	if contains(r.raw, "fosw_0") || contains(r.raw, "msk_") || contains(r.raw, "compute-test-secret") {
		t.Fatal("the script carries a secret")
	}
}

// ---- M06-B09 ----

func TestCreateSandboxTagsAndGates(t *testing.T) {
	e := newEnv(t)
	ctx, a := e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner)
	spec := compute.SandboxSpec{Name: "Render box", Preset: "standard", TTLSec: 3600, IdempotencyKey: "mk-1"}
	_, err := e.s.CreateSandbox(ctx, a, spec)
	tok := confirmToken(t, err)
	spec.Confirm = compute.Confirm{Token: tok}
	c, err := e.s.CreateSandbox(ctx, a, spec)
	if err != nil {
		t.Fatal(err)
	}
	if c.Kind != compute.KindSandbox || c.Role != compute.RoleStudioWorker || *c.Size != "medium" || c.Assigned == nil || c.Assigned.Kind != compute.AssignStudio {
		t.Fatalf("made %+v", c)
	}
	sb, err := e.fake.Client().GetSandbox(context.Background(), *c.ProviderID)
	if err != nil {
		t.Fatal(err)
	}
	if sb.Metadata[miosa.WorkspaceTag] != e.ws.String() || sb.Metadata["fos_computer_id"] != c.ID.String() || !strings.HasPrefix(sb.Name, "fos-"+strings.ReplaceAll(e.ws.String(), "-", "")+"-render-box") {
		t.Fatalf("tags %+v name %s", sb.Metadata, sb.Name)
	}
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'held' AND scope->>'module' = 'studio' AND scope->>'computer_id' = $2`, e.ws, c.ID.String()); n != 1 {
		t.Fatalf("holds %d", n)
	}
	again, err := e.s.CreateSandbox(ctx, a, spec)
	if err != nil || again.ID != c.ID {
		t.Fatalf("replayed create made another: %v", err)
	}
	if _, err := e.s.CreateSandbox(ctx, a, compute.SandboxSpec{Name: "x", IdempotencyKey: ""}); platform.AsError(err).Code != "idempotency_key_required" {
		t.Fatalf("no key: %v", err)
	}
	if _, err := e.s.CreateSandbox(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), compute.SandboxSpec{Name: "x", IdempotencyKey: "m"}); platform.AsError(err).Status != 403 {
		t.Fatalf("member made a sandbox: %v", err)
	}
	e.fake.SetMode(miosa.ModeCreditsLow)
	_, err = e.s.CreateSandbox(e.jobCtx(), compute.SystemActor("t"), compute.SandboxSpec{Name: "poor", IdempotencyKey: "poor"})
	wantErr(t, err, 422, "provider_refused")
	if !contains(err.Error(), "Not enough compute credits") {
		t.Fatalf("refusal words: %v", err)
	}
	if n := e.count(`SELECT count(*) FROM fos_computers WHERE workspace_id = $1 AND name = 'poor'`, e.ws); n != 0 {
		t.Fatal("a refused create left a row")
	}
}

func TestNeverPublicVisibility(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("private")
	sb, _ := e.fake.Client().GetSandbox(context.Background(), *c.ProviderID)
	_ = sb
	found := false
	for _, r := range e.fake.Requests {
		if strings.HasPrefix(r, "POST /api/v1/sandboxes ") {
			found = true
		}
	}
	if !found {
		t.Fatal("no create request")
	}
	// The client sends visibility on every create (checked on the wire).
	srv := &visibilityProbe{}
	cl := miosa.NewREST(miosa.Options{BaseURL: "http://probe", APIKey: "k", HTTP: &http.Client{Transport: srv}})
	_, _ = cl.CreateSandbox(context.Background(), miosa.CreateSandboxInput{WorkspaceID: e.ws, Name: "a"}, "")
	_, _ = cl.CreateComputer(context.Background(), miosa.CreateComputerInput{WorkspaceID: e.ws, Name: "b"}, "")
	if len(srv.bodies) != 2 {
		t.Fatalf("bodies %d", len(srv.bodies))
	}
	for _, b := range srv.bodies {
		if !contains(b, `"visibility":"tenant"`) || contains(b, `"visibility":"public"`) {
			t.Fatalf("create body %s", b)
		}
	}
}

func TestWakeResumesThenMarksAutoOff(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("waker")
	ctx := e.jobCtx()
	if _, err := e.s.Sleep(ctx, c.ID, "test"); err != nil {
		t.Fatal(err)
	}
	if got := e.status(c.ID); got != "asleep" {
		t.Fatalf("after sleep %s", got)
	}
	woke, err := e.s.Wake(ctx, compute.Actor{Kind: platform.ActorAgent, ID: "studio-agent", Module: "studio"}, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if woke.Status != compute.StatusRunning || !woke.AutoOff {
		t.Fatalf("woke %s auto_off %v", woke.Status, woke.AutoOff)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1 AND action = 'wake' AND state = 'done'`, c.ID); n != 1 {
		t.Fatalf("wake actions %d", n)
	}
	if _, err := e.s.Wake(ctx, compute.Actor{Kind: platform.ActorAgent, ID: "other-agent"}, c.ID); platform.AsError(err).Code != "not_assigned" {
		t.Fatalf("an unassigned agent: %v", err)
	}
}

func TestExecWrongKindForMac(t *testing.T) {
	e := newEnv(t)
	res, _ := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "No exec", "macos", "")
	_, err := e.s.Exec(e.jobCtx(), compute.SystemActor("t"), res.Computer.ID, "ls", 10)
	wantErr(t, err, 409, "wrong_kind")
	c := e.sandbox("execbox")
	out, err := e.s.Exec(e.jobCtx(), compute.SystemActor("t"), c.ID, "echo hi", 10)
	if err != nil || out.Stdout != "hi\n" || out.ExitCode != 0 {
		t.Fatalf("exec %+v %v", out, err)
	}
	if out, _ := e.s.Exec(e.jobCtx(), compute.SystemActor("t"), c.ID, "false", 10); out.ExitCode != 1 {
		t.Fatalf("false exits %d", out.ExitCode)
	}
	_, _ = e.s.Sleep(e.jobCtx(), c.ID, "t")
	_, err = e.s.Exec(e.jobCtx(), compute.SystemActor("t"), c.ID, "ls", 10)
	wantErr(t, err, 409, "not_live")
	if _, err := e.s.Exec(e.jobCtx(), compute.SystemActor("t"), c.ID, strings.Repeat("x", 4001), 10); platform.AsError(err).Status != 400 {
		t.Fatalf("long command: %v", err)
	}
	big := compute.CapOutputForTest(strings.Repeat("a", compute.ExecMaxOutput+10), "err", compute.ExecMaxOutput)
	if !big.Truncated || len(big.Stdout)+len(big.Stderr) > compute.ExecMaxOutput {
		t.Fatalf("cap %v %d", big.Truncated, len(big.Stdout))
	}
}

func TestFilesPut6MBPieces(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("files")
	files := e.s.Files(compute.SystemActor("t"), c.ID)
	data := bytes.Repeat([]byte("0123456789"), 1_300_000) // 13 MB: three pieces
	n, err := files.Put(e.jobCtx(), "/workspace/in/bundle.tar", bytes.NewReader(data))
	if err != nil || n != int64(len(data)) {
		t.Fatalf("put %d %v", n, err)
	}
	writes := 0
	for _, r := range e.fake.Requests {
		if strings.HasPrefix(r, "POST /api/v1/sandboxes/"+*c.ProviderID+"/files/write") {
			writes++
		}
	}
	if writes != 3 {
		t.Fatalf("%d writes, want 3 pieces of at most 6 MB", writes)
	}
	got, err := files.Get(e.jobCtx(), "/workspace/in/bundle.tar")
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("read back %d bytes %v", len(got), err)
	}
	list, err := files.List(e.jobCtx(), "/workspace/in")
	if err != nil || len(list) != 1 || list[0].Name != "bundle.tar" {
		t.Fatalf("list %+v %v (pieces must be cleaned up)", list, err)
	}
	small, err := files.Put(e.jobCtx(), "/workspace/a.txt", strings.NewReader("hi"))
	if err != nil || small != 2 {
		t.Fatalf("small put %d %v", small, err)
	}
}

func TestPathRefused(t *testing.T) {
	for _, p := range []string{"/etc/passwd", "/workspace/../etc", "workspace/a", "/workspace/a/../../b", "", "/workspacex/a", "/workspace/\x00"} {
		if _, err := compute.CleanPath(p); platform.AsError(err).Code != "path_refused" {
			t.Errorf("%q accepted", p)
		}
	}
	for _, p := range []string{"/workspace", "/workspace/a/b.txt", "/workspace//a"} {
		if _, err := compute.CleanPath(p); err != nil {
			t.Errorf("%q refused: %v", p, err)
		}
	}
	e := newEnv(t)
	c := e.sandbox("paths")
	if _, err := e.s.Files(compute.SystemActor("t"), c.ID).Put(e.jobCtx(), "/etc/x", strings.NewReader("x")); platform.AsError(err).Code != "path_refused" {
		t.Fatalf("put outside: %v", err)
	}
}

// ---- M06-B10 ----

func TestIdleSleepsWokenWorker(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("idler")
	ctx := e.jobCtx()
	if _, err := e.s.Sleep(ctx, c.ID, "t"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Wake(ctx, compute.SystemActor("t"), c.ID); err != nil {
		t.Fatal(err)
	}
	e.advance(14 * time.Minute)
	e.s.IdleOnce(context.Background())
	if got := e.status(c.ID); got != "running" {
		t.Fatalf("slept early: %s", got)
	}
	job := uuid.New()
	_ = e.s.SetRunningJob(ctx, c.ID, &job)
	e.advance(10 * time.Minute)
	e.s.IdleOnce(context.Background())
	if got := e.status(c.ID); got != "running" {
		t.Fatalf("slept with a job: %s", got)
	}
	_ = e.s.SetRunningJob(ctx, c.ID, nil)
	e.advance(14 * time.Minute)
	e.s.IdleOnce(context.Background())
	if got := e.status(c.ID); got != "running" {
		t.Fatalf("idle clock didn't restart when the job cleared: %s", got)
	}
	e.advance(2 * time.Minute)
	e.s.IdleOnce(context.Background())
	if got := e.status(c.ID); got != "asleep" {
		t.Fatalf("after 16 idle minutes: %s", got)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.slept'`, e.ws) == 0 {
		t.Fatal("no activity row for the idle sleep")
	}
}

func TestAlwaysOnNeverSleeps(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("always")
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_computers SET always_on = true WHERE id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	e.advance(3 * time.Hour)
	e.s.IdleOnce(context.Background())
	if got := e.status(c.ID); got != "running" {
		t.Fatalf("always on slept: %s", got)
	}
	_, err := e.s.Sleep(e.jobCtx(), c.ID, "t")
	wantErr(t, err, 409, "state_conflict")
}

func TestKeepaliveExtendsThroughGate(t *testing.T) {
	e := newEnv(t)
	c := e.sandbox("kept", func(s *compute.SandboxSpec) { s.TTLSec = 3600 })
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_computers SET always_on = true WHERE id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	before := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1`, e.ws)
	e.s.KeepaliveOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1 AND action = 'keepalive' AND state = 'done'`, c.ID); n != 1 {
		t.Fatalf("keepalive actions %d", n)
	}
	if after := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1`, e.ws); after != before+1 {
		t.Fatalf("keepalive didn't pass the gate (%d -> %d holds)", before, after)
	}
	var exp time.Time
	_ = e.pool.QueryRow(context.Background(), `SELECT ttl_expires_at FROM fos_computers WHERE id = $1`, c.ID).Scan(&exp)
	if d := exp.Sub(e.clock()); d < 23*time.Hour {
		t.Fatalf("ttl left %s, want 1 day", d)
	}
	// At a hard stop the gate refuses it.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents, hard_stop) VALUES ($1, 'workspace', 100, true)`, e.ws); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_usage_events (workspace_id, kind, unit, cost_cents) VALUES ($1, 'compute', 'hour', 100)`, e.ws); err != nil {
		t.Fatal(err)
	}
	e.advance(2 * time.Hour)
	_, err := e.s.Keepalive(e.jobCtx(), c.ID)
	wantErr(t, err, 409, "budget_exceeded")
}

// ---- §9 extras ----

func TestKeyNeverInResponse(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("keyless", "active")
	sb := e.sandbox("keyless-sb")
	e.call(http.MethodGet, api+"/computers", &e.owner, nil)
	e.call(http.MethodGet, api+"/computers/"+id.String(), &e.owner, nil)
	e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.owner, nil)
	e.call(http.MethodPost, api+"/computers/"+sb.ID.String()+"/actions/pause", &e.owner, map[string]any{}, "Idempotency-Key", "kk")
	e.call(http.MethodGet, api+"/summary", &e.owner, nil)
	e.call(http.MethodGet, api+"/picker", &e.owner, nil)
	e.fake.Set("error")
	e.call(http.MethodGet, api+"/computers/"+id.String()+"/viewer", &e.owner, nil)
	e.fake.Set("ok")
	for _, r := range e.responses {
		if contains(r, "msk_") {
			t.Fatalf("a response carries the key: %s", r)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND (summary LIKE '%msk_%' OR data::text LIKE '%msk_%')`, e.ws); n != 0 {
		t.Fatal("an activity row carries the key")
	}
}

func TestSummaryAndPicker(t *testing.T) {
	e := newEnv(t)
	e.cloudComputer("run1", "active")
	sb := e.sandbox("pick-sb")
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_computers SET cost_cents_per_hour = 8 WHERE id = $1`, sb.ID); err != nil {
		t.Fatal(err)
	}
	res, _ := e.s.RegisterMachine(e.userCtx(e.member, platform.RoleMember), e.actor(e.member, platform.RoleMember), "Pick Mac", "macos", compute.RoleStudioWorker)
	s := e.call(http.MethodGet, api+"/summary", &e.member, nil)
	if s.status != 200 || s.body["running"].(float64) != 2 || s.body["burn_cents_per_hour"].(float64) != 8 || s.body["unknown_rate_count"].(float64) != 1 || s.body["macs_total"].(float64) != 1 {
		t.Fatalf("summary %s", s.raw)
	}
	p := e.call(http.MethodGet, api+"/picker?for=studio&needs=grade", &e.member, nil)
	opts := p.body["options"].([]any)
	if p.status != 200 || opts[0].(map[string]any)["id"] != "any" {
		t.Fatalf("picker %s", p.raw)
	}
	byName := map[string]map[string]any{}
	for _, o := range opts {
		m := o.(map[string]any)
		byName[m["name"].(string)] = m
	}
	if m := byName["Pick Mac"]; m["takes_work"] != false || m["reason"] != "Waiting for its first heartbeat" || m["rate_text"] != compute.MacRateText {
		t.Fatalf("mac option %v", m)
	}
	if m := byName["pick-sb"]; m["takes_work"] != false || m["reason"] != "Can't grade" || m["rate_text"] != "8 credits/h (about $0.08/h)" {
		t.Fatalf("sandbox option %v", m)
	}
	if _, ok := byName["run1"]; ok {
		t.Fatal("a general computer listed for studio")
	}
	_ = res
}

type visibilityProbe struct{ bodies []string }

func (v *visibilityProbe) RoundTrip(r *http.Request) (*http.Response, error) {
	b := new(bytes.Buffer)
	_, _ = b.ReadFrom(r.Body)
	v.bodies = append(v.bodies, b.String())
	return &http.Response{StatusCode: 201, Header: http.Header{"Content-Type": {"application/json"}},
		Body: ioNop(`{"id":"x","status":"running"}`), Request: r}, nil
}
