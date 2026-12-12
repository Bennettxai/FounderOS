package burn_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// CR11 and W04-10 on the real machine registry: M06's fos_computers with
// the usage_reporter role (migration 285), fosw_ tokens looked up under RLS,
// and a real test database. No fake registry anywhere in this file.

func realRegistry(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	reg := compute.From(e.d)
	if reg == nil {
		t.Fatal("no machine registry")
	}
	e.d.Machines = reg
	return e
}

// mint makes a reporter as u in ws and returns its id and token.
func (e *env) mint(u fostest.User, ws uuid.UUID, name string) (string, string) {
	e.t.Helper()
	r := e.call(http.MethodPost, "/api/v1/fos/usage/burn/reporters", u, ws, map[string]string{"name": name})
	if r.status != 201 {
		e.t.Fatalf("mint %s: %d %s", name, r.status, r.raw)
	}
	tok, _ := r.body["token"].(string)
	rep, _ := r.body["reporter"].(map[string]any)
	id, _ := rep["id"].(string)
	if tok == "" || id == "" {
		e.t.Fatalf("mint %s: %s", name, r.raw)
	}
	return id, tok
}

func (e *env) bearer(method, path, token string) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	return e.do(req)
}

func reporterIDs(r resp) []string {
	var out []string
	items, _ := r.body["items"].([]any)
	for _, it := range items {
		if m, ok := it.(map[string]any); ok {
			out = append(out, m["id"].(string))
		}
	}
	return out
}

func has(ids []string, id string) bool {
	for _, v := range ids {
		if v == id {
			return true
		}
	}
	return false
}

func TestReporterMintRevoke(t *testing.T) {
	e := realRegistry(t)
	src := e.call(http.MethodGet, "/api/v1/fos/usage/burn/sources", e.owner, e.ws, nil)
	if src.status != 200 || src.body["reporters_state"] != "ready" || src.body["reporters_note"] != "" {
		t.Fatalf("sources before any reporter: %d %s", src.status, src.raw)
	}

	// Mint: admin and up, the token shown once, a usage_reporter row in M06.
	r := e.call(http.MethodPost, "/api/v1/fos/usage/burn/reporters", e.admin, e.ws, map[string]string{"name": "mac-mini"})
	if r.status != 201 || r.header.Get("Cache-Control") != "no-store" {
		t.Fatalf("mint: %d %s", r.status, r.raw)
	}
	tok, _ := r.body["token"].(string)
	rep, _ := r.body["reporter"].(map[string]any)
	id, _ := rep["id"].(string)
	if !strings.HasPrefix(tok, "fosw_"+strings.ReplaceAll(e.ws.String(), "-", "")+"_") || rep["role"] != "usage_reporter" || rep["name"] != "mac-mini" {
		t.Fatalf("mint body: %s", r.raw)
	}
	if n := e.count(`SELECT count(*) FROM fos_computers WHERE id = $1 AND workspace_id = $2 AND role = 'usage_reporter' AND kind = 'own_machine'`, id, e.ws); n != 1 {
		t.Fatalf("registry rows for the reporter: %d", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_worker_tokens WHERE computer_id = $1 AND revoked_at IS NULL`, id); n != 1 {
		t.Fatalf("live tokens: %d", n)
	}
	for _, u := range []fostest.User{e.manager, e.member} {
		if m := e.call(http.MethodPost, "/api/v1/fos/usage/burn/reporters", u, e.ws, map[string]string{"name": "x"}); m.status != 403 {
			t.Fatalf("a %s minted: %d", u.Email, m.status)
		}
	}
	// Compute's own add-a-Mac can't make one: reporters are an admin's, from Usage.
	if m := e.call(http.MethodPost, "/api/v1/fos/compute/machines", e.owner, e.ws, map[string]string{"name": "sneak", "platform": "macos", "role": "usage_reporter"}); m.status != 400 {
		t.Fatalf("compute minted a reporter: %d %s", m.status, m.raw)
	}

	// Listed on Usage, never again with its token; absent from Compute.
	list := e.call(http.MethodGet, "/api/v1/fos/usage/burn/reporters", e.admin, e.ws, nil)
	if list.status != 200 || !has(reporterIDs(list), id) || strings.Contains(list.raw, tok) {
		t.Fatalf("list: %d %s", list.status, list.raw)
	}
	if c := e.call(http.MethodGet, "/api/v1/fos/compute/computers", e.owner, e.ws, nil); c.status != 200 || strings.Contains(c.raw, id) {
		t.Fatalf("compute lists the reporter: %d %s", c.status, c.raw)
	}
	for _, p := range []string{"/api/v1/fos/compute/computers/" + id, "/api/v1/fos/compute/computers/" + id + "/history"} {
		if c := e.call(http.MethodGet, p, e.owner, e.ws, nil); c.status != 404 {
			t.Fatalf("GET %s: %d %s", p, c.status, c.raw)
		}
	}
	if c := e.call(http.MethodGet, "/api/v1/fos/compute/picker", e.owner, e.ws, nil); c.status != 200 || strings.Contains(c.raw, id) {
		t.Fatalf("the picker offers the reporter: %d %s", c.status, c.raw)
	}

	// The minted token pushes; its last push shows on Sources.
	if p := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mac-mini", reading("2026-11-20", 3))); p.status != 200 {
		t.Fatalf("push with the minted token: %d %s", p.status, p.raw)
	}
	if b := dayBurn(t, e, e.ws, "2026-11-20"); b == nil || *b == 0 {
		t.Fatalf("the push didn't land in A: %v", b)
	}
	src = e.call(http.MethodGet, "/api/v1/fos/usage/burn/sources", e.owner, e.ws, nil)
	if !strings.Contains(src.raw, id) || strings.Contains(src.raw, tok) {
		t.Fatalf("sources after a push: %s", src.raw)
	}

	// Revoke: 204, gone from the list, the token stops working, a second revoke is 404.
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/burn/reporters/"+id, e.owner, e.ws, nil); d.status != 204 {
		t.Fatalf("revoke %d %s", d.status, d.raw)
	}
	if list = e.call(http.MethodGet, "/api/v1/fos/usage/burn/reporters", e.admin, e.ws, nil); has(reporterIDs(list), id) {
		t.Fatalf("listed after revoke: %s", list.raw)
	}
	e.advance(2 * time.Minute)
	if p := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("mac-mini", reading("2026-11-21", 3))); p.status != 401 {
		t.Fatalf("push after revoke: %d %s", p.status, p.raw)
	}
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/burn/reporters/"+id, e.owner, e.ws, nil); d.status != 404 {
		t.Fatalf("second revoke %d", d.status)
	}
	// A Studio Mac isn't a reporter: Usage can't revoke it.
	sm := e.call(http.MethodPost, "/api/v1/fos/compute/machines", e.owner, e.ws, map[string]string{"name": "Studio Mac", "platform": "macos", "role": "studio_worker"})
	if sm.status != 201 {
		t.Fatalf("studio mac: %d %s", sm.status, sm.raw)
	}
	smID := sm.body["computer"].(map[string]any)["id"].(string)
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/burn/reporters/"+smID, e.owner, e.ws, nil); d.status != 404 {
		t.Fatalf("revoked a studio mac through usage: %d", d.status)
	}
}

// TestReporterTenancy: a reporter is its workspace's alone. Its pushes land
// only there, another workspace can't list or revoke it, and a token edited
// to name another workspace isn't valid.
func TestReporterTenancy(t *testing.T) {
	e := realRegistry(t)
	idA, tokA := e.mint(e.owner, e.ws, "mini-a")
	if p := e.push("/api/v1/fos-worker/usage/readings", tokA, pushBody("mini-a", reading("2026-11-19", 7))); p.status != 200 {
		t.Fatalf("A push: %d %s", p.status, p.raw)
	}
	if b := dayBurn(t, e, e.ws, "2026-11-19"); b == nil || *b == 0 {
		t.Fatalf("A's push isn't in A: %v", b)
	}
	if b := dayBurn(t, e, e.wsB, "2026-11-19"); b != nil && *b != 0 {
		t.Fatalf("A's push reached B: %d", *b)
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_machines WHERE workspace_id = $1 AND name = 'mini-a'`, e.wsB); n != 0 {
		t.Fatalf("B has A's machine: %d", n)
	}

	// B's owner: A's reporter isn't in B's list, and revoking it from B is 404.
	if l := e.call(http.MethodGet, "/api/v1/fos/usage/burn/reporters", e.ownerB, e.wsB, nil); l.status != 200 || has(reporterIDs(l), idA) {
		t.Fatalf("B lists A's reporter: %d %s", l.status, l.raw)
	}
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/burn/reporters/"+idA, e.ownerB, e.wsB, nil); d.status != 404 {
		t.Fatalf("B revoked A's reporter: %d", d.status)
	}
	// B's owner can't act in A at all.
	if d := e.call(http.MethodDelete, "/api/v1/fos/usage/burn/reporters/"+idA, e.ownerB, e.ws, nil); d.status != 403 && d.status != 404 {
		t.Fatalf("B's owner in A: %d", d.status)
	}

	// A's token with B's workspace in its name: invalid, and nothing lands in B.
	wsHexA, wsHexB := strings.ReplaceAll(e.ws.String(), "-", ""), strings.ReplaceAll(e.wsB.String(), "-", "")
	forged := strings.Replace(tokA, wsHexA, wsHexB, 1)
	e.advance(2 * time.Minute)
	if p := e.push("/api/v1/fos-worker/usage/readings", forged, pushBody("mini-a", reading("2026-11-18", 9))); p.status != 401 {
		t.Fatalf("forged token into B: %d %s", p.status, p.raw)
	}
	if b := dayBurn(t, e, e.wsB, "2026-11-18"); b != nil && *b != 0 {
		t.Fatalf("the forged push reached B: %d", *b)
	}

	// B's own reporter still works, into B only.
	_, tokB := e.mint(e.ownerB, e.wsB, "mini-b")
	if p := e.push("/api/v1/fos-worker/usage/readings", tokB, pushBody("mini-b", reading("2026-11-17", 5))); p.status != 200 {
		t.Fatalf("B push: %d %s", p.status, p.raw)
	}
	if b := dayBurn(t, e, e.ws, "2026-11-17"); b != nil && *b != 0 {
		t.Fatalf("B's push reached A: %d", *b)
	}
}

// TestReporterTokenReachesUsageOnly: a usage_reporter token reaches the
// three usage push routes and is refused (403 machine_role_required) by every
// other worker route the server mounts, Studio's job claims and Compute's
// heartbeat included. Session routes don't take machine tokens at all.
func TestReporterTokenReachesUsageOnly(t *testing.T) {
	e := realRegistry(t)
	_, tok := e.mint(e.owner, e.ws, "only-usage")

	// Allowed: config, readings, the GladOS-shape push.
	if r := e.bearer(http.MethodGet, "/api/v1/fos-worker/usage/config", tok); r.status != 200 {
		t.Fatalf("config: %d %s", r.status, r.raw)
	}
	if r := e.push("/api/v1/fos-worker/usage/readings", tok, pushBody("only-usage", reading("2026-11-20", 2))); r.status != 200 {
		t.Fatalf("readings: %d %s", r.status, r.raw)
	}
	e.advance(2 * time.Minute)
	gl := map[string]any{"machine": "only-usage-gl", "readings": []map[string]any{{"plan": "claude", "day": "2026-11-20", "model": "claude-opus-4-5", "input": 1, "output": 1, "cacheWrite": 0}}}
	if r := e.push("/api/v1/fos-worker/usage/push", tok, gl); r.status != 200 {
		t.Fatalf("gladOS push: %d %s", r.status, r.raw)
	}

	// Refused: every other worker route.
	refused := 0
	for _, ri := range e.d.Routes.All() {
		if ri.Kind != platform.KindWorker || compute.OpenWorkerRoutes[ri.Method+" "+ri.Path] {
			continue
		}
		if strings.HasPrefix(ri.Path, platform.PrefixWorker+"/usage/") {
			continue
		}
		r := e.bearer(ri.Method, fillParams(ri.Path), tok)
		code := ""
		if er, ok := r.body["error"].(map[string]any); ok {
			code, _ = er["code"].(string)
		}
		if r.status != 403 || code != "machine_role_required" {
			t.Errorf("%s %s with a reporter token: %d %s", ri.Method, ri.Path, r.status, r.raw)
		}
		refused++
	}
	// Studio's claim and Compute's heartbeat must be among them.
	for _, must := range []string{"POST " + platform.PrefixWorker + "/heartbeat", "POST " + platform.PrefixWorker + "/studio/jobs/:id/claim"} {
		found := false
		for _, ri := range e.d.Routes.All() {
			if ri.Method+" "+ri.Path == must {
				found = true
			}
		}
		if !found {
			t.Errorf("%s isn't mounted; the refusal list missed it", must)
		}
	}
	if refused < 10 {
		t.Fatalf("only %d worker routes checked", refused)
	}

	// Session routes: a machine token is not a session.
	for _, p := range []string{"/api/v1/fos/compute/computers", "/api/v1/fos/usage/burn", "/api/v1/fos/studio/queue"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set(platform.WorkspaceHeader, e.ws.String())
		if r := e.do(req); r.status != 401 {
			t.Errorf("GET %s with a reporter token: %d %s", p, r.status, r.raw)
		}
	}

	// The narrow rule refuses only reporters: a Studio Mac's token still
	// beats, and a general Mac's token still can't push usage.
	sm := e.call(http.MethodPost, "/api/v1/fos/compute/machines", e.owner, e.ws, map[string]string{"name": "Beat Mac", "platform": "macos", "role": "studio_worker"})
	if sm.status != 201 {
		t.Fatalf("studio mac: %d %s", sm.status, sm.raw)
	}
	if r := e.bearer(http.MethodPost, platform.PrefixWorker+"/heartbeat", sm.body["token"].(string)); r.status == 403 || r.status == 401 {
		t.Fatalf("a studio worker's heartbeat: %d %s", r.status, r.raw)
	}
	gm := e.call(http.MethodPost, "/api/v1/fos/compute/machines", e.owner, e.ws, map[string]string{"name": "General Mac", "platform": "macos"})
	if gm.status != 201 {
		t.Fatalf("general mac: %d %s", gm.status, gm.raw)
	}
	if r := e.push("/api/v1/fos-worker/usage/readings", gm.body["token"].(string), pushBody("general", reading("2026-11-20", 1))); r.status != 403 {
		t.Fatalf("a general mac pushed usage: %d %s", r.status, r.raw)
	}
}

// fillParams puts a value in each :param and *param of a gin path.
func fillParams(p string) string {
	segs := strings.Split(p, "/")
	for i, s := range segs {
		switch {
		case strings.HasPrefix(s, ":"):
			if s == ":n" {
				segs[i] = "1"
			} else {
				segs[i] = uuid.NewString()
			}
		case strings.HasPrefix(s, "*"):
			segs[i] = "x"
		}
	}
	return strings.Join(segs, "/")
}
