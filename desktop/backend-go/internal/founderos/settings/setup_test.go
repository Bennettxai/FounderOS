package settings_test

import (
	"context"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

func stepStatus(t *testing.T, s settings.Setup, id string) string {
	t.Helper()
	for _, p := range s.Phases {
		for _, st := range p.Steps {
			if st.ID == id {
				return st.Status
			}
		}
	}
	t.Fatalf("no step %s", id)
	return ""
}

func (e *env) setup(a tenant) settings.Setup {
	e.t.Helper()
	r := e.do("GET", base+"/setup", &a.member, a.ws, nil)
	want(e.t, r, 200)
	var s settings.Setup
	r.json(e.t, &s)
	return s
}

// TestChecklistTicksItself: auto steps flip to verified when what they check
// becomes true, with no one ticking them, and a module's own step (as M10
// registers keys.<slug>) works the same way.
func TestChecklistTicksItself(t *testing.T) {
	e := newEnv(t)
	live := false
	settings.RegisterStep(e.d, settings.Step{ID: "keys.llm", Phase: 2, Kind: settings.StepAuto, Required: true, Module: "connections",
		Title: "Model key is Live", SetupSlug: "llm",
		Verify: func(context.Context) (bool, string, error) { return live, "Key saved is not Live", nil }})
	a := e.tenant("bringup")
	s := e.setup(a)
	if s.CompletedAt != nil || s.Totals.Total != 10 || s.Totals.Verified != 3 || s.Totals.RequiredOpen != 5 {
		// encryption, storage and the second member verify on a test
		// install; links, profile, departments, keys.llm and
		// manual.recovery stay open.
		t.Fatalf("fresh totals %+v", s.Totals)
	}
	if stepStatus(t, s, "foundation.encryption") != "verified" || stepStatus(t, s, "foundation.storage") != "verified" {
		t.Fatal("encryption or storage didn't verify")
	}
	if stepStatus(t, s, "foundation.departments") != "open" || stepStatus(t, s, "team.second_member") != "verified" {
		t.Fatalf("departments/second member: %+v", s.Phases)
	}
	want(t, e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "Ops", "colour_token": "chart-1"}), 201)
	e.linksOK(a)
	want(t, e.do("PUT", base+"/onboarding/profile", &a.owner, a.ws, map[string]any{"business_profile": map[string]any{
		"summary": "We do ops.", "industry": "Ops", "offers": []string{}, "audience": "x", "tools_detected": []string{},
		"suggested_departments": []string{}, "confidence": "low"}}), 200)
	s = e.setup(a)
	for _, id := range []string{"foundation.departments", "foundation.profile"} {
		if stepStatus(t, s, id) != "verified" {
			t.Fatalf("%s didn't tick itself", id)
		}
	}
	// The links row was written behind the cache's back; a settings write refreshes it.
	want(t, e.do("POST", base+"/setup/steps/manual.recovery/mark", &a.admin, a.ws, nil), 204)
	s = e.setup(a)
	if stepStatus(t, s, "foundation.links") != "verified" || stepStatus(t, s, "manual.recovery") != "marked" || s.CompletedAt != nil {
		t.Fatalf("before the key: %+v", s)
	}
	live = true
	e.exec(`INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'connections', 'connections.state_changed')`, a.ws)
	s = e.setup(a)
	if stepStatus(t, s, "keys.llm") != "verified" || s.CompletedAt == nil || s.Totals.RequiredOpen != 0 {
		t.Fatalf("complete: %+v", s)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'settings.bringup_complete'`, a.ws) != 1 {
		t.Fatal("no bringup_complete activity")
	}
}

func TestAutoStepCannotBeMarked(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("bringup-mark")
	r := e.do("POST", base+"/setup/steps/foundation.departments/mark", &a.admin, a.ws, nil)
	wantErr(t, r, 409, "auto_step")
	if r.message(t) != "This step checks itself." {
		t.Fatalf("message %q", r.message(t))
	}
	want(t, e.do("POST", base+"/setup/steps/no.such/mark", &a.admin, a.ws, nil), 404)
	wantErr(t, e.do("POST", base+"/setup/steps/manual.backup/mark", &a.member, a.ws, nil), 403, "role_required")
	want(t, e.do("POST", base+"/setup/steps/manual.backup/mark", &a.admin, a.ws, nil), 204)
	if stepStatus(t, e.setup(a), "manual.backup") != "marked" {
		t.Fatal("not marked")
	}
	want(t, e.do("DELETE", base+"/setup/steps/manual.backup/mark", &a.admin, a.ws, nil), 204)
	if stepStatus(t, e.setup(a), "manual.backup") != "open" {
		t.Fatal("not unmarked")
	}
}

func TestCompletionSticky(t *testing.T) {
	e := newEnv(t)
	ok := true
	settings.RegisterStep(e.d, settings.Step{ID: "keys.llm", Phase: 2, Kind: settings.StepAuto, Required: true, Module: "connections", Title: "Model key",
		Verify: func(context.Context) (bool, string, error) { return ok, "Error", nil }})
	a := e.tenant("bringup-sticky")
	want(t, e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "Ops", "colour_token": "chart-1"}), 201)
	e.linksOK(a)
	e.exec(`INSERT INTO fos_workspace_profile (workspace_id, timezone, profile_confirmed_at) VALUES ($1, 'UTC', now())`, a.ws)
	want(t, e.do("POST", base+"/setup/steps/manual.recovery/mark", &a.admin, a.ws, nil), 204)
	s := e.setup(a)
	if s.CompletedAt == nil || s.Regressed {
		t.Fatalf("not complete: %+v", s.Totals)
	}
	done := *s.CompletedAt
	ok = false // the key goes to Error
	e.exec(`INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'connections', 'connections.state_changed')`, a.ws)
	s = e.setup(a)
	if stepStatus(t, s, "keys.llm") != "open" || !s.Regressed || s.CompletedAt == nil || !s.CompletedAt.Equal(done) {
		t.Fatalf("regression: %+v", s)
	}
}

// linksOK marks the workspace's service links healthy, after the platform's
// first-seen hooks (links.ensure) have run.
func (e *env) linksOK(a tenant) {
	e.t.Helper()
	e.d.WaitBackground()
	e.exec(`INSERT INTO fos_service_links (workspace_id, state) VALUES ($1, 'ok')
		ON CONFLICT (workspace_id) DO UPDATE SET state = 'ok', last_error = NULL`, a.ws)
}
