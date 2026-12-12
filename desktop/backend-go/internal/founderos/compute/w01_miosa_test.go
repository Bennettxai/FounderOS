package compute_test

// FounderOS 2.1 W01-SEC-12 (research 06 F-13): MIOSA tags are the full
// workspace UUID only (12a), a webhook's signed timestamp must be within 5
// minutes (12b; the receiver stays off until MIOSA documents its scheme), and
// only the install operator imports machines from the install's one MIOSA
// account (12c).

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// makeOperator records u as this install's operator (fos_install_operator is
// one row per database; every test that needs it sets it).
func (e *env) makeOperator(u fostest.User) {
	e.t.Helper()
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `DELETE FROM fos_install_operator`); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_install_operator (user_id, claim_email) VALUES ($1, lower($2))`, u.ID, u.Email); err != nil {
		e.t.Fatal(err)
	}
}

func TestPrefixOnlyNamesDropped(t *testing.T) {
	t.Setenv("FOS_MIOSA_WEBHOOK_SECRET", "whsec_test")
	t.Setenv("FOS_MIOSA_WEBHOOK_SCHEME", "hmac-sha256")
	e := newEnv(t)
	ctx := context.Background()
	hex := strings.ReplaceAll(e.ws.String(), "-", "")

	// The name tag carries the full UUID.
	if n := compute.ProviderName(e.ws, "Render Box"); n != "fos-"+hex+"-render-box" {
		t.Fatalf("ProviderName = %q", n)
	}
	if n := compute.ProviderName(e.ws, strings.Repeat("x", 80)); len(n) > 63 || !strings.HasPrefix(n, "fos-"+hex+"-x") {
		t.Fatalf("long ProviderName = %q (%d)", n, len(n))
	}

	// A machine named with only this workspace's old 8-hex prefix and no
	// metadata belongs to nobody: the import offers it to the operator as
	// untagged, and a webhook about it is dropped, never filed under a
	// workspace whose id happens to start with those 8 hex.
	short := e.fake.AddUntagged("computer", "fos-"+hex[:8]+"-old-desk", "small", "running")
	e.makeOperator(e.owner)
	list := e.call(http.MethodGet, api+"/import", &e.owner, nil)
	if list.status != 200 || !contains(list.raw, short) {
		t.Fatalf("an 8-hex prefix counted as a tag: %d %s", list.status, list.raw)
	}
	dlv := []byte(`{"id":"dlv_short","event":"computer.status_changed","data":{"id":"` + short + `","status":"active","name":"fos-` + hex[:8] + `-old-desk"}}`)
	if code := e.hook(dlv, compute.SignWebhook("whsec_test", dlv)); code != 204 {
		t.Fatalf("delivery %d", code)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE delivery_id = 'dlv_short'`); n != 0 {
		t.Fatalf("a prefix-only name was resolved to a workspace (%d inbox rows)", n)
	}

	// A full-UUID name is a tag: for this workspace it resolves; for
	// another workspace it is hidden from the import and never resolved here.
	mine := e.fake.AddUntagged("computer", "fos-"+hex+"-named-desk", "small", "running")
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, size, status) VALUES ($1, 'miosa_computer', 'named', $2, 'small', 'stopped')`, e.ws, mine); err != nil {
		t.Fatal(err)
	}
	other := uuid.New()
	theirs := e.fake.AddUntagged("computer", "fos-"+strings.ReplaceAll(other.String(), "-", "")+"-theirs", "small", "running")
	list = e.call(http.MethodGet, api+"/import", &e.owner, nil)
	if contains(list.raw, theirs) || contains(list.raw, mine) {
		t.Fatalf("the import offers a full-UUID-tagged machine: %s", list.raw)
	}
	named := []byte(`{"id":"dlv_named","event":"computer.status_changed","data":{"id":"` + mine + `","status":"active","name":"fos-` + hex + `-named-desk"}}`)
	if code := e.hook(named, compute.SignWebhook("whsec_test", named)); code != 204 {
		t.Fatalf("named delivery %d", code)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE workspace_id = $1 AND delivery_id = 'dlv_named'`, e.ws); n != 1 {
		t.Fatalf("a full-UUID name didn't resolve (%d)", n)
	}
	foreign := []byte(`{"id":"dlv_foreign","event":"computer.status_changed","data":{"id":"` + theirs + `","status":"active","metadata":{"fos_workspace_id":"` + other.String() + `"}}}`)
	if code := e.hook(foreign, compute.SignWebhook("whsec_test", foreign)); code != 204 {
		t.Fatalf("foreign delivery %d", code)
	}
	if n := e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE delivery_id = 'dlv_foreign'`); n != 0 {
		t.Fatalf("a workspace this install doesn't hold got an inbox row (%d)", n)
	}

	// A new sandbox made where metadata isn't accepted is named with the
	// full UUID, so the poll still finds its workspace.
	e.fake.SetMode(miosa.ModeNoMetadata)
	_, made := e.twoStep(http.MethodPost, api+"/computers", &userRef{&e.owner}, map[string]any{"kind": "miosa_sandbox", "name": "Fallback", "size": "small"})
	if made.status != 201 {
		t.Fatalf("made %d %s", made.status, made.raw)
	}
	var pname string
	if err := e.pool.QueryRow(ctx, `SELECT provider_name FROM fos_computers WHERE id = $1`, made.body["id"]).Scan(&pname); err != nil {
		t.Fatal(err)
	}
	if pname != "fos-"+hex+"-fallback" {
		t.Fatalf("provider name %q", pname)
	}
}

func TestWebhookReplayOutsideWindowRefused(t *testing.T) {
	// Off by default: until FOS_MIOSA_WEBHOOK_SECRET and _SCHEME are both
	// set (MIOSA's scheme is undocumented, M06-B17), even a well-signed,
	// fresh delivery is a 404.
	off := newEnv(t)
	body := []byte(`{"id":"dlv_off","event":"computer.status_changed","data":{"id":"cmp_x","status":"active"}}`)
	if code := off.hook(body, compute.SignWebhookAt("whsec_test", off.clock(), body)); code != 404 {
		t.Fatalf("receiver off: %d, want 404", code)
	}

	t.Setenv("FOS_MIOSA_WEBHOOK_SECRET", "whsec_test")
	t.Setenv("FOS_MIOSA_WEBHOOK_SCHEME", "hmac-sha256")
	e := newEnv(t)
	id, pid := e.cloudComputer("replayed", "stopped")
	mk := func(dlv string) []byte {
		return []byte(`{"id":"` + dlv + `","event":"computer.status_changed","data":{"id":"` + pid + `","status":"active","metadata":{"fos_workspace_id":"` + e.ws.String() + `"}}}`)
	}
	inbox := func(dlv string) int {
		return e.count(`SELECT count(*) FROM fos_compute_webhook_inbox WHERE delivery_id = $1`, dlv)
	}
	now := e.clock()
	refused := []struct {
		name, dlv, sig string
		want           int
	}{
		{"6 minutes old", "dlv_old", compute.SignWebhookAt("whsec_test", now.Add(-6*time.Minute), mk("dlv_old")), 401},
		{"6 minutes ahead", "dlv_future", compute.SignWebhookAt("whsec_test", now.Add(6*time.Minute), mk("dlv_future")), 401},
		{"a day old", "dlv_day", compute.SignWebhookAt("whsec_test", now.Add(-24*time.Hour), mk("dlv_day")), 401},
		{"the old unsigned-time form", "dlv_legacy", "sha256=" + strings.Repeat("0", 64), 401},
		{"no timestamp", "dlv_nots", "v1=" + strings.Repeat("a", 64), 401},
		{"a fresh timestamp swapped onto an old signature", "dlv_swap", swapTimestamp(compute.SignWebhookAt("whsec_test", now.Add(-10*time.Minute), mk("dlv_swap")), now), 401},
		{"the wrong secret", "dlv_wrong", compute.SignWebhookAt("whsec_other", now, mk("dlv_wrong")), 401},
		{"no signature", "dlv_none", "", 401},
	}
	for _, tc := range refused {
		if code := e.hook(mk(tc.dlv), tc.sig); code != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, code, tc.want)
		}
		if n := inbox(tc.dlv); n != 0 {
			t.Errorf("%s: stored (%d inbox rows)", tc.name, n)
		}
	}
	if st := e.status(id); st != "stopped" {
		t.Fatalf("a refused delivery changed the status: %s", st)
	}
	// The stale answer names the reason; a bad MAC doesn't learn the window.
	if r := e.hookResp(mk("dlv_old2"), compute.SignWebhookAt("whsec_test", now.Add(-6*time.Minute), mk("dlv_old2"))); !strings.Contains(r, "stale_delivery") {
		t.Errorf("stale body %s", r)
	}
	if r := e.hookResp(mk("dlv_bad2"), compute.SignWebhookAt("whsec_other", now.Add(-6*time.Minute), mk("dlv_bad2"))); !strings.Contains(r, "bad_signature") {
		t.Errorf("bad MAC outside the window: %s", r)
	}

	// Inside the window, either side: accepted once, deduplicated after.
	for i, at := range []time.Time{now.Add(-4 * time.Minute), now.Add(4 * time.Minute)} {
		dlv := []string{"dlv_recent", "dlv_soon"}[i]
		if code := e.hook(mk(dlv), compute.SignWebhookAt("whsec_test", at, mk(dlv))); code != 204 {
			t.Fatalf("%s inside the window: %d", dlv, code)
		}
		if inbox(dlv) != 1 {
			t.Fatalf("%s not stored", dlv)
		}
	}
	if st := e.status(id); st != "running" {
		t.Fatalf("status after a good delivery: %s", st)
	}
	// Replaying the accepted delivery later, outside the window, is refused.
	e.advance(6 * time.Minute)
	if code := e.hook(mk("dlv_recent"), compute.SignWebhookAt("whsec_test", now.Add(-4*time.Minute), mk("dlv_recent"))); code != 401 {
		t.Fatalf("a replay 10 minutes on: %d", code)
	}
}

// swapTimestamp keeps the v1 MAC and replaces t.
func swapTimestamp(header string, at time.Time) string {
	_, mac, _ := strings.Cut(header, ",")
	return "t=" + strconv.FormatInt(at.Unix(), 10) + "," + mac
}

// hookResp posts a delivery and returns the response body.
func (e *env) hookResp(body []byte, sig string) string {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/fos-hooks/miosa", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(compute.WebhookSignatureHeader, sig)
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w.Body.String()
}

func TestImportOperatorOnly(t *testing.T) {
	e := newEnv(t)
	cmp := e.fake.AddUntagged("computer", "legacy-desk", "small", "stopped")
	// Another workspace's owner is the install operator, not this one's.
	opUser := fostest.NewUser(t, e.pool, "cmp-install-operator")
	fostest.NewWorkspace(t, e.pool, opUser, "operator's own")
	e.makeOperator(opUser)

	for name, u := range map[string]*fostest.User{"owner": &e.owner, "admin": &e.admin, "manager": &e.manager, "member": &e.member, "viewer": &e.viewer} {
		for _, r := range []resp{
			e.call(http.MethodGet, api+"/import", u, nil),
			e.call(http.MethodPost, api+"/import", u, map[string]any{"provider_ids": []string{cmp}}),
		} {
			if r.status != 403 {
				t.Errorf("a non-operator %s: %d %s, want 403", name, r.status, r.raw)
			}
			if r.status == 403 && name == "owner" && r.errCode() != "operator_required" {
				t.Errorf("owner refusal code %q", r.errCode())
			}
		}
	}
	if contains(e.call(http.MethodGet, api+"/import", &e.owner, nil).raw, cmp) {
		t.Error("a refused list named the machine")
	}
	if len(e.fake.ComputerMeta(cmp)) != 0 || e.count(`SELECT count(*) FROM fos_computers WHERE workspace_id = $1 AND provider_id = $2`, e.ws, cmp) != 0 {
		t.Fatal("a refused import tagged or registered the machine")
	}
	// Agents never import, operator or not.
	if _, err := e.s.ListImportable(e.userCtx(e.owner, platform.RoleOwner), compute.Actor{Kind: platform.ActorAgent, ID: uuid.NewString(), Role: platform.RoleOwner}); err == nil {
		t.Error("an agent listed importable machines")
	}

	// The operator, as this workspace's owner, imports.
	e.makeOperator(e.owner)
	if r := e.call(http.MethodGet, api+"/import", &e.owner, nil); r.status != 200 || !contains(r.raw, cmp) {
		t.Fatalf("operator list %d %s", r.status, r.raw)
	}
	if r := e.call(http.MethodPost, api+"/import", &e.owner, map[string]any{"provider_ids": []string{cmp}}); r.status != 200 {
		t.Fatalf("operator import %d %s", r.status, r.raw)
	}
	// Being the operator doesn't lift the owner floor: as an admin here, no.
	if _, err := e.s.ListImportable(e.userCtx(e.owner, platform.RoleAdmin), e.actor(e.owner, platform.RoleAdmin)); err == nil {
		t.Error("the operator imported without the owner role in this workspace")
	}
}
