package compute_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M06 P6 (B11 to B19, A04): create, catalog, resize, delete, assignment,
// rates and meter, import, webhooks, TTL warning, retention, exec and files.

// computerOfSize registers a computer of a size on the fake.
func (e *env) computerOfSize(name, status, size string) (uuid.UUID, string) {
	e.t.Helper()
	ctx := context.Background()
	c, err := e.fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: e.ws, Name: name, Size: size}, "")
	if err != nil {
		e.t.Fatal(err)
	}
	if status == "active" {
		_ = e.fake.Client().StartComputer(ctx, c.ID, "")
	} else {
		_ = e.fake.Client().StopComputer(ctx, c.ID)
	}
	var id uuid.UUID
	if err := e.pool.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, size, status, provider_status)
		VALUES ($1, 'miosa_computer', $2, $3, $4, $5, $6) RETURNING id`, e.ws, name, c.ID, size,
		compute.MapProvider(compute.KindComputer, status), status).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id, c.ID
}

func (e *env) twoStep(method, path string, user *userRef, body map[string]any) (resp, resp) {
	e.t.Helper()
	first := e.call(method, path, user.u, body, "Idempotency-Key", "a-"+uuid.NewString())
	if first.status != 412 {
		return first, first
	}
	b := map[string]any{}
	for k, v := range body {
		b[k] = v
	}
	b["confirm_token"] = first.detail()["confirm_token"]
	second := e.call(method, path, user.u, b, "Idempotency-Key", "b-"+uuid.NewString())
	return first, second
}

type userRef struct{ u *fostestUser }

type fostestUser = fostest.User

type noticeLog struct {
	mu    sync.Mutex
	items []string
}

func (n *noticeLog) notify(_ context.Context, typ, title, body, link string, users []string, admins bool) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.items = append(n.items, typ+"|"+title)
	return nil
}

func (n *noticeLog) count(prefix string) int {
	n.mu.Lock()
	defer n.mu.Unlock()
	c := 0
	for _, i := range n.items {
		if strings.HasPrefix(i, prefix) {
			c++
		}
	}
	return c
}

// ---- B11 create and catalog ----

func TestCreateComputerMetadata(t *testing.T) {
	e := newEnv(t)
	if r := e.call(http.MethodPost, api+"/computers", &e.manager, map[string]any{"kind": "miosa_computer", "name": "Desk", "size": "small"},
		"Idempotency-Key", "m-1"); r.status != 403 {
		t.Fatalf("manager made a computer: %d", r.status)
	}
	first, made := e.twoStep(http.MethodPost, api+"/computers", &userRef{&e.admin}, map[string]any{
		"kind": "miosa_computer", "name": "Desk", "size": "small", "idle_stop_min": 20, "tags": []string{"design"}})
	if first.status != 412 || first.detail()["title"] != "Make Desk?" {
		t.Fatalf("412: %d %s", first.status, first.raw)
	}
	lines := first.detail()["lines"].([]any)
	if lines[0] != "miosa-desktop, small." || !contains(lines[1].(string), "No small machine on this account has reported a rate yet.") {
		t.Fatalf("lines %v", lines)
	}
	if made.status != 201 || made.body["status"] != "making" || made.body["tags"].([]any)[0] != "design" {
		t.Fatalf("made: %d %s", made.status, made.raw)
	}
	id := made.body["id"].(string)
	var pid string
	if err := e.pool.QueryRow(context.Background(), `SELECT provider_id FROM fos_computers WHERE id = $1`, id).Scan(&pid); err != nil {
		t.Fatal(err)
	}
	meta := e.fake.ComputerMeta(pid)
	if meta[miosa.WorkspaceTag] != e.ws.String() || meta["fos_computer_id"] != id {
		t.Fatalf("metadata %v", meta)
	}
	cm, _ := e.fake.Client().GetComputer(context.Background(), pid)
	if cm.Visibility != miosa.DefaultVisibility || !strings.HasPrefix(cm.Name, compute.ProviderName(e.ws, "Desk")[:13]) {
		t.Fatalf("visibility %q name %q", cm.Visibility, cm.Name)
	}
	if secs, ok := e.fake.AutoStop(pid); !ok || secs != 1200 {
		t.Fatalf("auto-stop %d %v, want 1200", secs, ok)
	}
	_, on := e.twoStep(http.MethodPost, api+"/computers", &userRef{&e.owner}, map[string]any{
		"kind": "miosa_computer", "name": "Server", "size": "medium", "always_on": true})
	if on.status != 201 {
		t.Fatalf("always on: %d %s", on.status, on.raw)
	}
	_ = e.pool.QueryRow(context.Background(), `SELECT provider_id FROM fos_computers WHERE id = $1`, on.body["id"]).Scan(&pid)
	if secs, _ := e.fake.AutoStop(pid); secs != 0 {
		t.Fatalf("always on auto-stop %d, want 0", secs)
	}
}

func TestCreateSandboxTTLBounds(t *testing.T) {
	e := newEnv(t)
	for _, c := range []struct {
		body map[string]any
		code string
	}{
		{map[string]any{"kind": "miosa_sandbox", "name": "s", "size": "small", "ttl_sec": 30}, "invalid_ttl"},
		{map[string]any{"kind": "miosa_sandbox", "name": "s", "size": "small", "ttl_sec": 90000}, "invalid_ttl"},
		{map[string]any{"kind": "miosa_computer", "name": "s", "size": "small", "ttl_sec": 3600}, "invalid_ttl"},
		{map[string]any{"kind": "own_machine", "name": "s", "size": "small"}, "invalid_kind"},
		{map[string]any{"kind": "miosa_sandbox", "name": "s", "size": "huge"}, "invalid_size"},
		{map[string]any{"kind": "miosa_sandbox", "name": "s", "size": "small", "tags": []string{"Bad Tag"}}, "invalid_tags"},
	} {
		if r := e.call(http.MethodPost, api+"/computers", &e.admin, c.body, "Idempotency-Key", uuid.NewString()); r.status != 400 || r.errCode() != c.code {
			t.Errorf("%v: %d %s", c.body, r.status, r.raw)
		}
	}
	first, made := e.twoStep(http.MethodPost, api+"/computers", &userRef{&e.admin}, map[string]any{"kind": "miosa_sandbox", "name": "Hour", "size": "xs", "ttl_sec": 3600})
	if !contains(first.raw, "miosa-sandbox, xs, live for 1 hour unless extended.") {
		t.Fatalf("412 %s", first.raw)
	}
	if made.status != 201 || made.body["ttl_expires_at"] == nil {
		t.Fatalf("made %d %s", made.status, made.raw)
	}
	if r := e.call(http.MethodPost, api+"/computers", &e.admin, map[string]any{"kind": "miosa_sandbox", "name": "k", "size": "xs"}); r.errCode() != "idempotency_key_required" {
		t.Fatalf("no key: %s", r.raw)
	}
}

func TestNamePrefixFallback(t *testing.T) {
	e := newEnv(t)
	e.makeOperator(e.owner) // W01-SEC-12c: the import list below is the operator's
	e.fake.SetMode(miosa.ModeNoMetadata)
	_, made := e.twoStep(http.MethodPost, api+"/computers", &userRef{&e.owner}, map[string]any{"kind": "miosa_sandbox", "name": "Prefixed", "size": "small"})
	if made.status != 201 {
		t.Fatalf("made %d %s", made.status, made.raw)
	}
	var pid, pname string
	if err := e.pool.QueryRow(context.Background(), `SELECT provider_id, provider_name FROM fos_computers WHERE id = $1`, made.body["id"]).Scan(&pid, &pname); err != nil {
		t.Fatal(err)
	}
	if len(e.fake.SandboxMeta(pid)) != 0 {
		t.Fatalf("metadata was sent: %v", e.fake.SandboxMeta(pid))
	}
	want := "fos-" + strings.ReplaceAll(e.ws.String(), "-", "") + "-prefixed" // W01-SEC-12a: the full UUID
	sb, _ := e.fake.Client().GetSandbox(context.Background(), pid)
	if pname != want || sb.Name != want {
		t.Fatalf("names %q %q, want %q", pname, sb.Name, want)
	}
	e.fake.SetMode("")
	e.fake.SetStatus(pid, "paused")
	if err := e.s.PollOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := e.status(uuid.MustParse(made.body["id"].(string))); st != "asleep" {
		t.Fatalf("the poll skipped a prefix-tagged sandbox: %s", st)
	}
	list, err := e.s.ListImportable(e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner))
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range list.Items {
		if it.ProviderID == pid {
			t.Fatal("import offers a prefix-tagged sandbox")
		}
	}
	// Another workspace's tag (its full UUID in the name) is skipped by the poll.
	other := e.fake.AddUntagged("sandbox", "fos-"+strings.ReplaceAll(uuid.NewString(), "-", "")+"-theirs", "small", "running")
	var oid uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, size, status)
		VALUES ($1, 'miosa_sandbox', 'theirs', $2, 'small', 'stopped') RETURNING id`, e.ws, other).Scan(&oid); err != nil {
		t.Fatal(err)
	}
	_ = e.s.PollOnce(context.Background())
	if e.status(oid) != "stopped" {
		t.Fatalf("the poll applied another workspace's prefix: %s", e.status(oid))
	}
}

func TestCatalogNeverGuessesRate(t *testing.T) {
	e := newEnv(t)
	r := e.call(http.MethodGet, api+"/catalog", &e.member, nil)
	if r.status != 200 {
		t.Fatalf("catalog %d %s", r.status, r.raw)
	}
	var cat compute.Catalog
	_ = json.Unmarshal([]byte(r.raw), &cat)
	for k, sizes := range cat.Rates {
		for s, v := range sizes {
			if v != nil {
				t.Errorf("%s %s rate %v with no source", k, s, *v)
			}
			if cat.RateTexts[k][s] != "Rate not given" {
				t.Errorf("rate text %q", cat.RateTexts[k][s])
			}
		}
	}
	if len(cat.Sizes) != 5 || cat.Sizes[1].Computer == nil || cat.Sizes[1].Computer.CPUCount != 2 {
		t.Fatalf("sizes %+v", cat.Sizes)
	}
	if !contains(strings.Join(cat.Templates.Sandbox, ","), "nextjs-postgres") || cat.TTLChoices[1] != 4*3600 || len(cat.Presets) != 3 {
		t.Fatalf("catalog %+v", cat)
	}
	e.sandbox("rated")
	r = e.call(http.MethodGet, api+"/catalog", &e.member, nil)
	_ = json.Unmarshal([]byte(r.raw), &cat)
	if v := cat.Rates[compute.KindSandbox]["small"]; v == nil || *v != 12 {
		t.Fatalf("sandbox small rate %v", v)
	}
	if cat.Rates[compute.KindComputer]["small"] != nil {
		t.Fatal("a sandbox's rate was used for a computer")
	}
}

// ---- B12 resize ----

func resizeSandbox(t *testing.T, e *env, id uuid.UUID, size string, allow bool) (compute.ActionResult, error) {
	t.Helper()
	ctx, a := e.userCtx(e.owner, platform.RoleOwner), e.actor(e.owner, platform.RoleOwner)
	p := compute.ActionParams{Size: size, AllowRecreate: allow}
	_, err := e.s.Do(ctx, a, id, compute.ActResize, p, compute.Confirm{}, "rz-1-"+uuid.NewString())
	pe := wantErr(t, err, 412, "confirm_required")
	d := pe.Detail.(compute.ConfirmDetail)
	if d.Title != "Resize "+mustName(e, id)+" to "+size+"?" {
		t.Fatalf("title %q", d.Title)
	}
	if allow != contains(strings.Join(d.Lines, " "), "makes a new copy from its disk") {
		t.Fatalf("recreate line %v (allow %v)", d.Lines, allow)
	}
	return e.s.Do(ctx, a, id, compute.ActResize, p, compute.Confirm{Token: d.ConfirmToken}, "rz-2-"+uuid.NewString())
}

func mustName(e *env, id uuid.UUID) string {
	var n string
	_ = e.pool.QueryRow(context.Background(), `SELECT name FROM fos_computers WHERE id = $1`, id).Scan(&n)
	return n
}

func TestResizeRecreateFollowsId(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("rz", func(s *compute.SandboxSpec) { s.Preset = ""; s.Size = "small" })
	old := *sb.ProviderID
	e.fake.SetMode(miosa.ModeResizeRestart)
	res, err := resizeSandbox(t, e, sb.ID, "medium", true)
	if err != nil {
		t.Fatal(err)
	}
	if res.Computer.ID != sb.ID || *res.Computer.Size != "medium" || res.Computer.ProviderID == nil || *res.Computer.ProviderID == old {
		t.Fatalf("after resize %+v", res.Computer)
	}
	var prev []string
	_ = e.pool.QueryRow(context.Background(), `SELECT provider_prev_ids FROM fos_computers WHERE id = $1`, sb.ID).Scan(&prev)
	if len(prev) != 1 || prev[0] != old {
		t.Fatalf("prev ids %v", prev)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.id_changed' AND data->>'old_provider_id' = $2`, e.ws, old); n != 1 {
		t.Fatalf("id_changed events %d", n)
	}
}

func TestResizeWithoutAllowRecreate409(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("rz-no", func(s *compute.SandboxSpec) { s.Preset = ""; s.Size = "small" })
	e.fake.SetMode(miosa.ModeResizeRestart)
	_, err := resizeSandbox(t, e, sb.ID, "large", false)
	pe := wantErr(t, err, 409, "state_conflict")
	if !contains(pe.Message, "Allow a new copy") {
		t.Fatalf("message %q", pe.Message)
	}
	var size, pid string
	_ = e.pool.QueryRow(context.Background(), `SELECT size, provider_id FROM fos_computers WHERE id = $1`, sb.ID).Scan(&size, &pid)
	if size != "small" || pid != *sb.ProviderID {
		t.Fatalf("row changed: %s %s", size, pid)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1 AND action = 'resize' AND state = 'failed'`, sb.ID); n != 1 {
		t.Fatalf("failed resize rows %d", n)
	}
	// Without the recreate mode it resizes live.
	e.fake.SetMode("")
	res, err := resizeSandbox(t, e, sb.ID, "large", false)
	if err != nil || *res.Computer.Size != "large" || *res.Computer.ProviderID != *sb.ProviderID {
		t.Fatalf("live resize %+v %v", res.Computer, err)
	}
}

func TestLeftBehindRowAsleep(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("rz-left", func(s *compute.SandboxSpec) { s.Preset = ""; s.Size = "small" })
	old := *sb.ProviderID
	e.fake.SetMode(miosa.ModeResizeRestart)
	if _, err := resizeSandbox(t, e, sb.ID, "medium", true); err != nil {
		t.Fatal(err)
	}
	var left uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM fos_computers WHERE provider_id = $1 AND workspace_id = $2`, old, e.ws).Scan(&left); err != nil {
		t.Fatal(err)
	}
	r := e.call(http.MethodGet, api+"/computers/"+left.String(), &e.member, nil)
	if r.status != 200 || r.body["status"] != "asleep" || r.body["superseded_by"] != sb.ID.String() || r.body["superseded_by_name"] != "rz-left" {
		t.Fatalf("left behind %d %s", r.status, r.raw)
	}
	for _, x := range r.body["actions_allowed"].([]any) {
		m := x.(map[string]any)
		switch m["action"] {
		case "delete":
			if m["allowed"] != true {
				t.Errorf("can't delete the old copy: %v", m)
			}
		default:
			if m["allowed"] == true {
				t.Errorf("%s allowed on the old copy", m["action"])
			}
		}
	}
}

// ---- B13 delete ----

func TestDeleteNeeds412Loss(t *testing.T) {
	e := newEnv(t)
	id, pid := e.cloudComputer("doomed", "stopped")
	if r := e.call(http.MethodDelete, api+"/computers/"+id.String(), &e.manager, nil, "Idempotency-Key", "d-0"); r.status != 403 {
		t.Fatalf("manager delete %d", r.status)
	}
	first, done := e.twoStep(http.MethodDelete, api+"/computers/"+id.String(), &userRef{&e.admin}, map[string]any{})
	d := first.detail()
	if first.status != 412 || d["danger"] != true || d["title"] != "Delete doomed?" || d["lines"].([]any)[0] != "It's deleted with its disk. This can't be undone." {
		t.Fatalf("412 %d %s", first.status, first.raw)
	}
	if done.status != 202 || done.body["action_id"] == nil {
		t.Fatalf("delete %d %s", done.status, done.raw)
	}
	if _, err := e.fake.Client().GetComputer(context.Background(), pid); platform.AsError(err).Status != 404 {
		t.Fatalf("still on the provider: %v", err)
	}
	if e.status(id) != "gone" || e.count(`SELECT count(*) FROM fos_computers WHERE id = $1 AND deleted_at IS NOT NULL`, id) != 1 {
		t.Fatal("row not gone")
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.deleted' AND subject_id = $2`, e.ws, id.String()) != 1 {
		t.Fatal("no computer.deleted event")
	}
}

func TestDeletedRowReadOnly(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("readonly", "stopped")
	if _, r := e.twoStep(http.MethodDelete, api+"/computers/"+id.String(), &userRef{&e.owner}, map[string]any{}); r.status != 202 {
		t.Fatalf("delete %d %s", r.status, r.raw)
	}
	g := e.call(http.MethodGet, api+"/computers/"+id.String(), &e.member, nil)
	if g.status != 200 || g.body["status"] != "gone" || g.body["deleted_at"] == nil {
		t.Fatalf("get %d %s", g.status, g.raw)
	}
	if r := e.call(http.MethodPatch, api+"/computers/"+id.String(), &e.owner, map[string]any{"name": "again"}); r.status != 409 {
		t.Fatalf("patch %d", r.status)
	}
	if r := e.call(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &e.owner, map[string]any{}, "Idempotency-Key", "ro-1"); r.status != 409 {
		t.Fatalf("start %d %s", r.status, r.raw)
	}
	if r := e.call(http.MethodDelete, api+"/computers/"+id.String(), &e.owner, nil, "Idempotency-Key", "ro-2"); r.status != 409 {
		t.Fatalf("delete again %d %s", r.status, r.raw)
	}
	if r := e.call(http.MethodPut, api+"/computers/"+id.String()+"/assignment", &e.owner, map[string]any{"kind": "studio"}); r.status != 409 {
		t.Fatalf("assign %d", r.status)
	}
	l := e.call(http.MethodGet, api+"/computers", &e.member, nil)
	if contains(l.raw, id.String()) {
		t.Fatal("the list shows a deleted machine")
	}
	_, err := e.s.Delete(e.jobCtx(), compute.Actor{Kind: platform.ActorAgent, ID: uuid.NewString()}, id, compute.Confirm{Approved: true}, "agent-del")
	wantErr(t, err, 403, "role_required")
}

// ---- B14 assignment and tags ----

func (e *env) agent(name string) string {
	e.t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, $2, $3) RETURNING id::text`,
		e.ws, strings.ToLower(strings.ReplaceAll(name, " ", "-"))+"-"+uuid.NewString()[:6], name).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func TestAssignValidatesTarget(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("assignee", "stopped")
	p := api + "/computers/" + id.String() + "/assignment"
	for _, body := range []map[string]any{
		{"kind": "agent", "id": uuid.NewString()},
		{"kind": "agent", "id": "not-a-uuid"},
		{"kind": "person", "id": "nobody-here"},
		{"kind": "studio", "id": "x"},
		{"kind": "boss"},
	} {
		if r := e.call(http.MethodPut, p, &e.manager, body); r.status != 400 || r.errCode() != "invalid_assign" {
			t.Errorf("%v: %d %s", body, r.status, r.raw)
		}
	}
	if r := e.call(http.MethodPut, p, &e.member, map[string]any{"kind": "studio"}); r.status != 403 {
		t.Fatalf("member assign %d", r.status)
	}
	r := e.call(http.MethodPut, p, &e.manager, map[string]any{"kind": "person", "id": e.member.ID})
	if r.status != 200 || r.body["assigned"].(map[string]any)["kind"] != "person" || r.body["assigned"].(map[string]any)["label"] == "Person" {
		t.Fatalf("person %d %s", r.status, r.raw)
	}
	mac := e.call(http.MethodPost, api+"/machines", &e.member, map[string]any{"name": "A Mac"})
	macID := mac.body["computer"].(map[string]any)["id"].(string)
	agent := e.agent("Mac agent")
	if r := e.call(http.MethodPut, api+"/computers/"+macID+"/assignment", &e.manager, map[string]any{"kind": "agent", "id": agent}); r.status != 400 {
		t.Fatalf("agent on a Mac %d", r.status)
	}
}

func TestAssignMirrorsAgentComputer(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("agent-box", "stopped")
	agent := e.agent("Builder")
	p := api + "/computers/" + id.String() + "/assignment"
	r := e.call(http.MethodPut, p, &e.manager, map[string]any{"kind": "agent", "id": agent})
	if r.status != 200 || r.body["assigned"].(map[string]any)["label"] != "Builder" {
		t.Fatalf("assign %d %s", r.status, r.raw)
	}
	var cid *uuid.UUID
	_ = e.pool.QueryRow(context.Background(), `SELECT computer_id FROM fos_agents WHERE id::text = $1`, agent).Scan(&cid)
	if cid == nil || *cid != id {
		t.Fatalf("agent computer_id %v, want %s", cid, id)
	}
	if r := e.call(http.MethodPut, p, &e.manager, map[string]any{"kind": "none"}); r.status != 200 || r.body["assigned"] != nil {
		t.Fatalf("unassign %d %s", r.status, r.raw)
	}
	_ = e.pool.QueryRow(context.Background(), `SELECT computer_id FROM fos_agents WHERE id::text = $1`, agent).Scan(&cid)
	if cid != nil {
		t.Fatalf("agent still points at %s", *cid)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'computer.updated' AND data->'fields' ? 'assigned'`, e.ws) != 2 {
		t.Fatal("assignment events")
	}
}

func TestTagRules(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("tagged", "stopped")
	p := api + "/computers/" + id.String()
	many := make([]string, 21)
	for i := range many {
		many[i] = "t" + string(rune('a'+i))
	}
	for _, tags := range [][]string{many, {"Bad"}, {"-dash"}, {strings.Repeat("a", 33)}, {"a b"}} {
		if r := e.call(http.MethodPatch, p, &e.manager, map[string]any{"tags": tags}); r.status != 400 || r.errCode() != "invalid_tags" {
			t.Errorf("%v: %d", tags, r.status)
		}
	}
	if r := e.call(http.MethodPatch, p, &e.manager, map[string]any{"tags": []string{"render", "gpu-2"}, "name": "Renamed"}); r.status != 200 || r.body["name"] != "Renamed" {
		t.Fatalf("ok tags %d %s", r.status, r.raw)
	}
	if l := e.call(http.MethodGet, api+"/computers?tag=gpu-2", &e.member, nil); !contains(l.raw, id.String()) {
		t.Fatal("tag filter")
	}
	if l := e.call(http.MethodGet, api+"/computers?tag=none-such", &e.member, nil); contains(l.raw, id.String()) {
		t.Fatal("tag filter matched a missing tag")
	}
}

// ---- B15 rates and meter ----

func TestRateSourceOrder(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("rated-sb")
	a, _ := e.computerOfSize("small-a", "stopped", "small")
	b, _ := e.computerOfSize("small-b", "stopped", "small")
	med, _ := e.computerOfSize("medium-c", "stopped", "medium")
	large, _ := e.computerOfSize("large-d", "stopped", "large")
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_usage_events (workspace_id, kind, unit, quantity, cost_cents, credits, computer_id, provider, provider_ref)
		VALUES ($1, 'compute', 'hour', 2, 16, 16, $2, 'miosa', 'session:ses_x:1')`, e.ws, b); err != nil {
		t.Fatal(err)
	}
	e.fake.SetPricing(json.RawMessage(`{"computer": {"medium": 20}}`))
	e.s.RatesOnce(context.Background())
	check := func(id uuid.UUID, cents *float64, src string) {
		t.Helper()
		var c *float64
		var s *string
		_ = e.pool.QueryRow(context.Background(), `SELECT cost_cents_per_hour::float8, rate_source FROM fos_computers WHERE id = $1`, id).Scan(&c, &s)
		if (cents == nil) != (c == nil) || (c != nil && *c != *cents) || (src == "") != (s == nil) || (s != nil && *s != src) {
			t.Errorf("%s: rate %v source %v, want %v %q", mustName(e, id), c, s, cents, src)
		}
	}
	f := func(v float64) *float64 { return &v }
	check(sb.ID, f(12), compute.RateSandboxUsage)
	check(a, f(8), compute.RateSessions)
	check(med, f(20), compute.RatePricing)
	check(large, nil, "")
}

func heldFor(e *env, id uuid.UUID) (n int, est float64, exp time.Time) {
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*), coalesce(max(estimate_cents), 0)::float8, coalesce(max(expires_at), 'epoch')
		FROM fos_spend_reservations WHERE state = 'held' AND scope->>'computer_id' = $1 AND expires_at > $2`, id.String(), e.clock()).Scan(&n, &est, &exp)
	return
}

func TestMeterRenewsHold(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("metered")
	if n, _, _ := heldFor(e, sb.ID); n != 1 {
		t.Fatalf("create holds %d", n)
	}
	e.s.MeterOnce(context.Background())
	if e.count(`SELECT count(*) FROM fos_spend_reservations WHERE scope->>'computer_id' = $1`, sb.ID.String()) != 1 {
		t.Fatal("renewed a fresh hold")
	}
	e.advance(45 * time.Minute)
	e.s.MeterOnce(context.Background())
	n, est, exp := heldFor(e, sb.ID)
	if n != 1 || est != 12 || !exp.Equal(e.clock().Add(time.Hour)) {
		t.Fatalf("renewed hold: %d %v %v", n, est, exp)
	}
	if e.count(`SELECT count(*) FROM fos_spend_reservations WHERE scope->>'computer_id' = $1 AND state = 'released'`, sb.ID.String()) != 1 {
		t.Fatal("the old hold wasn't released")
	}
}

func TestUnknownRateNoHold(t *testing.T) {
	e := newEnv(t)
	e.fake.SetMode(miosa.ModeNoRate)
	sb := e.sandbox("unrated")
	e.advance(2 * time.Hour)
	before := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE scope->>'computer_id' = $1`, sb.ID.String())
	e.s.MeterOnce(context.Background())
	if after := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE scope->>'computer_id' = $1`, sb.ID.String()); after != before {
		t.Fatalf("a machine with no rate got a hold (%d -> %d)", before, after)
	}
}

func TestMeterStopsAtHardCapAfterNotice(t *testing.T) {
	e := newEnv(t)
	log := &noticeLog{}
	e.s.SetNotifier(log.notify)
	sb := e.sandbox("capped-runner")
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_usage_events (workspace_id, at, kind, unit, quantity, cost_cents) VALUES ($1, $2, 'compute', 'hour', 1, 95)`, e.ws, e.clock()); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents, alert_pct, hard_stop) VALUES ($1, 'workspace', 100, 80, true)`, e.ws); err != nil {
		t.Fatal(err)
	}
	e.advance(45 * time.Minute)
	e.s.MeterOnce(ctx)
	if e.status(sb.ID) != "running" || log.count("fos.compute.hard_stop|") != 1 {
		t.Fatalf("notice: status %s, notices %v", e.status(sb.ID), log.items)
	}
	e.advance(5 * time.Minute)
	e.s.MeterOnce(ctx)
	if e.status(sb.ID) != "running" || log.count("fos.compute.hard_stop|") != 1 {
		t.Fatalf("stopped before 10 minutes: %s %v", e.status(sb.ID), log.items)
	}
	e.advance(6 * time.Minute)
	e.s.MeterOnce(ctx)
	if e.status(sb.ID) == "running" || log.count("fos.compute.hard_stopped|") != 1 {
		t.Fatalf("after the notice: %s %v", e.status(sb.ID), log.items)
	}
	if e.count(`SELECT count(*) FROM fos_compute_actions WHERE computer_id = $1 AND action = 'stop' AND actor_kind = 'system' AND state = 'done'`, sb.ID) != 1 {
		t.Fatal("no system stop action")
	}
}

// ---- B16 import ----

func TestImportOwnerOnly(t *testing.T) {
	e := newEnv(t)
	e.makeOperator(e.owner) // W01-SEC-12c: the owner must also be the install operator
	for _, u := range []*fostestUser{&e.member, &e.manager, &e.admin} {
		if r := e.call(http.MethodGet, api+"/import", u, nil); r.status != 403 {
			t.Errorf("GET /import as %s: %d", u.ID, r.status)
		}
		if r := e.call(http.MethodPost, api+"/import", u, map[string]any{"provider_ids": []string{"x"}}); r.status != 403 {
			t.Errorf("POST /import as %s: %d", u.ID, r.status)
		}
	}
	if r := e.call(http.MethodGet, api+"/import", &e.owner, nil); r.status != 200 {
		t.Fatalf("owner %d %s", r.status, r.raw)
	}
}

func TestImportTagsMetadata(t *testing.T) {
	e := newEnv(t)
	e.makeOperator(e.owner) // W01-SEC-12c
	cmp := e.fake.AddUntagged("computer", "legacy-desk", "small", "stopped")
	sbx := e.fake.AddUntagged("sandbox", "legacy-sb", "xs", "running")
	e.cloudComputer("already-ours", "stopped")
	r := e.call(http.MethodGet, api+"/import", &e.owner, nil)
	if r.status != 200 || len(r.body["items"].([]any)) != 2 {
		t.Fatalf("importable %s", r.raw)
	}
	if r := e.call(http.MethodPost, api+"/import", &e.owner, map[string]any{"provider_ids": []string{"cmp_unknown"}}); r.status != 400 {
		t.Fatalf("unknown id %d", r.status)
	}
	done := e.call(http.MethodPost, api+"/import", &e.owner, map[string]any{"provider_ids": []string{cmp, sbx}})
	if done.status != 200 || len(done.body["imported"].([]any)) != 2 {
		t.Fatalf("import %d %s", done.status, done.raw)
	}
	if e.fake.ComputerMeta(cmp)[miosa.WorkspaceTag] != e.ws.String() || e.fake.SandboxMeta(sbx)[miosa.WorkspaceTag] != e.ws.String() {
		t.Fatal("not tagged")
	}
	if e.count(`SELECT count(*) FROM fos_computers WHERE workspace_id = $1 AND provider_id = ANY($2)`, e.ws, []string{cmp, sbx}) != 2 {
		t.Fatal("not registered")
	}
	if r := e.call(http.MethodGet, api+"/import", &e.owner, nil); len(r.body["items"].([]any)) != 0 {
		t.Fatalf("still importable: %s", r.raw)
	}
}

// ---- B17 webhooks ----

func (e *env) hook(body []byte, sig string) int {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/fos-hooks/miosa", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if sig != "" {
		req.Header.Set(compute.WebhookSignatureHeader, sig)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w.Code
}

func TestWebhookDisabled404(t *testing.T) {
	e := newEnv(t)
	_, pid := e.cloudComputer("hooked", "stopped")
	body := []byte(`{"id":"dlv_1","event":"computer.status_changed","data":{"id":"` + pid + `","status":"active"}}`)
	if code := e.hook(body, compute.SignWebhook("whsec_x", body)); code != 404 {
		t.Fatalf("signed while off: %d", code)
	}
	if code := e.hook(body, ""); code != 401 {
		t.Fatalf("unsigned: %d", code)
	}
}

func TestWebhookDedupe(t *testing.T) {
	t.Setenv("FOS_MIOSA_WEBHOOK_SECRET", "whsec_test")
	t.Setenv("FOS_MIOSA_WEBHOOK_SCHEME", "hmac-sha256")
	e := newEnv(t)
	id, pid := e.cloudComputer("hooked", "stopped")
	body := []byte(`{"id":"dlv_dupe","event":"computer.status_changed","data":{"id":"` + pid + `","status":"active","metadata":{"fos_workspace_id":"` + e.ws.String() + `"}}}`)
	if code := e.hook(body, compute.SignWebhook("whsec_wrong", body)); code != 401 {
		t.Fatalf("bad signature %d", code)
	}
	for i := 0; i < 2; i++ {
		if code := e.hook(body, compute.SignWebhook("whsec_test", body)); code != 204 {
			t.Fatalf("delivery %d: %d", i, code)
		}
	}
	if e.status(id) != "running" {
		t.Fatalf("status %s", e.status(id))
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE workspace_id = $1 AND delivery_id = 'dlv_dupe' AND processed_at IS NOT NULL`, e.ws); n != 1 {
		t.Fatalf("inbox rows %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_computer_status_log WHERE computer_id = $1 AND source = 'webhook'`, id); n != 1 {
		t.Fatalf("webhook status rows %d", n)
	}
}

func TestWebhookResolvesWorkspace(t *testing.T) {
	t.Setenv("FOS_MIOSA_WEBHOOK_SECRET", "whsec_test")
	t.Setenv("FOS_MIOSA_WEBHOOK_SCHEME", "hmac-sha256")
	e := newEnv(t)
	id, pid := e.cloudComputer("resolved", "stopped")
	// No metadata in the delivery: the workspace comes from the resource.
	body := []byte(`{"id":"dlv_get","type":"computer.status_changed","data":{"id":"` + pid + `","status":"active"}}`)
	if code := e.hook(body, compute.SignWebhook("whsec_test", body)); code != 204 {
		t.Fatalf("delivery %d", code)
	}
	if e.status(id) != "running" || e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE workspace_id = $1 AND delivery_id = 'dlv_get'`, e.ws) != 1 {
		t.Fatalf("not resolved: %s", e.status(id))
	}
	// An unknown resource has no workspace: dropped, never stored.
	lost := []byte(`{"id":"dlv_lost","event":"computer.status_changed","data":{"id":"cmp_nowhere","status":"active"}}`)
	if code := e.hook(lost, compute.SignWebhook("whsec_test", lost)); code != 204 {
		t.Fatalf("lost delivery %d", code)
	}
	if e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE delivery_id = 'dlv_lost'`) != 0 {
		t.Fatal("stored a delivery with no workspace")
	}
}

// ---- B19 TTL warning and retention ----

func TestTTLWarnOnce(t *testing.T) {
	e := newEnv(t)
	log := &noticeLog{}
	e.s.SetNotifier(log.notify)
	sb := e.sandbox("short-lived") // TTL 1 hour
	e.advance(20 * time.Minute)
	e.s.TTLWarnOnce(context.Background())
	if log.count("fos.compute.ttl|") != 0 {
		t.Fatal("warned 40 minutes out")
	}
	e.advance(15 * time.Minute)
	e.s.TTLWarnOnce(context.Background())
	e.advance(5 * time.Minute)
	e.s.TTLWarnOnce(context.Background())
	if log.count("fos.compute.ttl|") != 1 || e.count(`SELECT count(*) FROM fos_activity WHERE subject_id = $1 AND type = 'computer.ttl_warning'`, sb.ID.String()) != 1 {
		t.Fatalf("warnings %v", log.items)
	}
}

func TestStatusLogRetention90d(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("logged", "stopped")
	for _, age := range []time.Duration{91 * 24 * time.Hour, 89 * 24 * time.Hour} {
		if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_computer_status_log (workspace_id, computer_id, at, to_status, source)
			VALUES ($1, $2, $3, 'stopped', 'poll')`, e.ws, id, e.clock().Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	e.s.RetentionOnce(context.Background())
	if n := e.count(`SELECT count(*) FROM fos_computer_status_log WHERE computer_id = $1`, id); n != 1 {
		t.Fatalf("rows left %d, want the 89-day one", n)
	}
}

// ---- A03 history, A04 exec and files ----

func TestHistoryListsStatusAndActions(t *testing.T) {
	e := newEnv(t)
	id, _ := e.cloudComputer("history", "stopped")
	if _, r := e.twoStep(http.MethodPost, api+"/computers/"+id.String()+"/actions/start", &userRef{&e.manager}, map[string]any{}); r.status != 202 {
		t.Fatalf("start %d", r.status)
	}
	h := e.call(http.MethodGet, api+"/computers/"+id.String()+"/history?limit=1", &e.member, nil)
	if h.status != 200 || len(h.body["items"].([]any)) != 1 || h.body["next_cursor"] == nil {
		t.Fatalf("history %d %s", h.status, h.raw)
	}
	all := e.call(http.MethodGet, api+"/computers/"+id.String()+"/history", &e.member, nil)
	var types []string
	for _, x := range all.body["items"].([]any) {
		m := x.(map[string]any)
		types = append(types, m["type"].(string))
		if m["type"] == "action" && m["actor"].(map[string]any)["kind"] != "user" {
			t.Errorf("actor %v", m["actor"])
		}
	}
	if !contains(strings.Join(types, ","), "status") || !contains(strings.Join(types, ","), "action") {
		t.Fatalf("types %v", types)
	}
}

func TestExecWSRelayFrames(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("shell")
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	dial := func(u *fostestUser) (*websocket.Conn, *http.Response, error) {
		h := http.Header{}
		h.Set("Cookie", u.Cookie().String())
		url := "ws" + strings.TrimPrefix(srv.URL, "http") + api + "/computers/" + sb.ID.String() + "/exec/stream?workspace_id=" + e.ws.String()
		return websocket.DefaultDialer.Dial(url, h)
	}
	if _, r, err := dial(&e.member); err == nil || r == nil || r.StatusCode != 403 {
		t.Fatalf("member opened a shell: %v %v", r, err)
	}
	ws, _, err := dial(&e.manager)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	// W13-14: the line shell behaves like a PTY: a prompt, the typed line
	// echoed, then the output with CRLF line ends and the prompt again.
	var f miosa.ExecFrame
	if err := ws.ReadJSON(&f); err != nil || f.Type != "stdout" || f.Data != miosa.Prompt {
		t.Fatalf("prompt frame %+v %v", f, err)
	}
	if err := ws.WriteJSON(miosa.ExecFrame{Type: "stdin", Data: "echo hello\n"}); err != nil {
		t.Fatal(err)
	}
	if err := ws.ReadJSON(&f); err != nil || f.Type != "stdout" || f.Data != "echo hello\r\n" {
		t.Fatalf("echo frame %+v %v", f, err)
	}
	if err := ws.ReadJSON(&f); err != nil || f.Type != "stdout" || f.Data != "hello\r\n" {
		t.Fatalf("stdout frame %+v %v", f, err)
	}
	if err := ws.ReadJSON(&f); err != nil || f.Data != miosa.Prompt {
		t.Fatalf("prompt after output %+v %v", f, err)
	}
	_ = ws.WriteJSON(miosa.ExecFrame{Type: "stdin", Data: "exit\n"})
	if err := ws.ReadJSON(&f); err != nil || f.Type != "stdout" || f.Data != "exit\r\n" {
		t.Fatalf("exit echo %+v %v", f, err)
	}
	if err := ws.ReadJSON(&f); err != nil || f.Type != "exit" || f.Code == nil || *f.Code != 0 {
		t.Fatalf("exit frame %+v %v", f, err)
	}
	if err := ws.ReadJSON(&f); err != nil || f.Type != "close" {
		t.Fatalf("close frame %+v %v", f, err)
	}
}

func TestFileDownloadStreams(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("filer")
	files := e.s.Files(compute.SystemActor("t"), sb.ID)
	if _, err := files.Put(e.jobCtx(), "/workspace/out/cut.mp4", strings.NewReader("video bytes")); err != nil {
		t.Fatal(err)
	}
	if _, err := files.Put(e.jobCtx(), "/workspace/notes.txt", strings.NewReader("hi")); err != nil {
		t.Fatal(err)
	}
	l := e.call(http.MethodGet, api+"/computers/"+sb.ID.String()+"/files?path=/workspace", &e.manager, nil)
	if l.status != 200 || len(l.body["items"].([]any)) != 2 || l.body["items"].([]any)[0].(map[string]any)["is_dir"] != true {
		t.Fatalf("list %d %s", l.status, l.raw)
	}
	if r := e.call(http.MethodGet, api+"/computers/"+sb.ID.String()+"/files?path=/etc", &e.manager, nil); r.status != 400 || r.errCode() != "path_refused" {
		t.Fatalf("traversal %d", r.status)
	}
	if r := e.call(http.MethodGet, api+"/computers/"+sb.ID.String()+"/files?path=/workspace", &e.member, nil); r.status != 403 {
		t.Fatalf("member files %d", r.status)
	}
	req := httptest.NewRequest(http.MethodGet, api+"/computers/"+sb.ID.String()+"/files/content?path=/workspace/out/cut.mp4", nil)
	req.AddCookie(e.manager.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	if w.Code != 200 || w.Body.String() != "video bytes" || !contains(w.Header().Get("Content-Disposition"), `attachment; filename="cut.mp4"`) ||
		w.Header().Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("download %d %q %v", w.Code, w.Body.String(), w.Header())
	}
}

func TestUploadOver8MBChunked(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("uploader")
	data := bytes.Repeat([]byte("abcdefghij"), 900_000) // 9 MB: two pieces
	req := httptest.NewRequest(http.MethodPut, api+"/computers/"+sb.ID.String()+"/files/content?path=/workspace/big.bin", bytes.NewReader(data))
	req.AddCookie(e.manager.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	req.Header.Set("Content-Type", "application/octet-stream")
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	if w.Code != 201 || !contains(w.Body.String(), `"size":9000000`) {
		t.Fatalf("upload %d %s", w.Code, w.Body.String())
	}
	writes := 0
	for _, r := range e.fake.Requests {
		if strings.HasPrefix(r, "POST /api/v1/sandboxes/"+*sb.ProviderID+"/files/write") {
			writes++
		}
	}
	if writes != 2 {
		t.Fatalf("%d writes, want 2 pieces", writes)
	}
	got, err := e.s.Files(compute.SystemActor("t"), sb.ID).Get(e.jobCtx(), "/workspace/big.bin")
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("read back %d %v", len(got), err)
	}
}
