package settings_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

func TestAppearanceRoundTrip(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("look")
	var got settings.Appearance
	r := e.do("GET", base+"/appearance", &a.member, a.ws, nil)
	want(t, r, 200)
	r.json(t, &got)
	if got != settings.DefaultAppearance {
		t.Fatalf("default %+v", got)
	}
	wantErr(t, e.do("PUT", base+"/appearance", &a.member, a.ws, map[string]string{"ground": "neon", "accent": "ice", "transparency": "auto", "motion": "auto"}), 400, "invalid_appearance")
	r = e.do("PUT", base+"/appearance", &a.member, a.ws, map[string]string{"ground": "auto", "accent": "ember", "transparency": "reduced", "motion": "full"})
	want(t, r, 200)
	r.json(t, &got)
	if got != (settings.Appearance{Ground: "system", Accent: "ember", Transparency: "reduced", Motion: "full"}) {
		t.Fatalf("saved %+v (auto must store as system)", got)
	}
	// The cookie mirror the pre-paint script reads.
	var mirror string
	for _, c := range (&http.Response{Header: r.hdr}).Cookies() {
		if c.Name == settings.AppearanceCookie {
			mirror = c.Value
			if c.HttpOnly || c.Path != "/" {
				t.Fatalf("cookie flags: %+v", c)
			}
		}
	}
	raw, _ := url.QueryUnescape(mirror)
	var m settings.Appearance
	if err := json.Unmarshal([]byte(raw), &m); err != nil || m != got {
		t.Fatalf("cookie mirror %q", mirror)
	}
	// Per user: someone else still has the default; the same user reads it back.
	e.do("GET", base+"/appearance", &a.admin, a.ws, nil).json(t, &m)
	if m != settings.DefaultAppearance {
		t.Fatalf("leaked to another user: %+v", m)
	}
	e.do("GET", base+"/appearance", &a.member, a.ws, nil).json(t, &m)
	if m != got {
		t.Fatalf("read back %+v", m)
	}
	// Stored in upstream user_settings.custom_settings under fos_appearance.
	if e.count(`SELECT count(*) FROM user_settings WHERE user_id = $1 AND custom_settings->'fos_appearance'->>'accent' = 'ember'`, a.member.ID) != 1 {
		t.Fatal("not in user_settings.custom_settings")
	}
}

func TestModuleOffRoutes404(t *testing.T) {
	e := newEnv(t)
	// A stand-in Studio route, registered the way every module registers.
	e.d.Routes.Handle(e.d.Routes.Session(), http.MethodGet, "/studio/ping", platform.RouteOpt{Role: platform.RoleMember}, func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })
	a := e.tenant("mods")
	b := e.tenant("mods-b")
	want(t, e.do("GET", "/api/v1/fos/studio/ping", &a.member, a.ws, nil), 200)
	wantErr(t, e.do("PUT", base+"/modules/studio", &a.member, a.ws, map[string]bool{"enabled": false}), 403, "role_required")
	want(t, e.do("PUT", base+"/modules/studio", &a.admin, a.ws, map[string]bool{"enabled": false}), 200)
	want(t, e.do("GET", "/api/v1/fos/studio/ping", &a.member, a.ws, nil), 404)
	want(t, e.do("GET", "/api/v1/fos/studio/ping", &b.member, b.ws, nil), 200)
	var list struct {
		Items []settings.ModuleSwitch `json:"items"`
	}
	e.do("GET", base+"/modules", &a.member, a.ws, nil).json(t, &list)
	if len(list.Items) != len(platform.Modules) || list.Items[0].Module != "home" || list.Items[1].Module != "chat" {
		t.Fatalf("modules: %+v", list.Items)
	}
	for _, m := range list.Items {
		if (m.Module == "studio") == m.Enabled {
			t.Fatalf("%s enabled=%v", m.Module, m.Enabled)
		}
	}
	// Data is kept: switching back on restores the route.
	want(t, e.do("PUT", base+"/modules/studio", &a.admin, a.ws, map[string]bool{"enabled": true}), 200)
	want(t, e.do("GET", "/api/v1/fos/studio/ping", &a.member, a.ws, nil), 200)
	want(t, e.do("PUT", base+"/modules/nope", &a.admin, a.ws, map[string]bool{"enabled": false}), 404)
}

func TestLockedModule409(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("locked")
	for _, m := range []string{"home", "settings", "connections"} {
		wantErr(t, e.do("PUT", base+"/modules/"+m, &a.owner, a.ws, map[string]bool{"enabled": false}), 409, "module_locked")
	}
	// Even a row written behind its back can't switch Settings off.
	e.exec(`INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, 'settings', false)`, a.ws)
	platform.ForgetModules(a.ws)
	want(t, e.do("GET", base+"/profile", &a.member, a.ws, nil), 200)
}

func TestModuleOffHidesAgentTools(t *testing.T) {
	e := newEnv(t)
	e.d.Tools.Declare(platform.ToolInfo{Name: "studio_list_ideas", Module: "studio", Class: platform.ClassRead})
	a := e.tenant("tools-off")
	ctx := scope(a.ws, a.owner, platform.RoleOwner)
	names := func() map[string]bool {
		ts, err := e.d.AvailableTools(ctx)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]bool{}
		for _, x := range ts {
			out[x.Name] = true
		}
		return out
	}
	if !names()["studio_list_ideas"] || !names()["settings_get_profile"] {
		t.Fatalf("tools on: %v", names())
	}
	want(t, e.do("PUT", base+"/modules/studio", &a.admin, a.ws, map[string]bool{"enabled": false}), 200)
	if got := names(); got["studio_list_ideas"] || !got["settings_get_profile"] {
		t.Fatalf("tools with studio off: %v", got)
	}
}

func TestDepartmentSlugUnique(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("depts")
	mk := func(name, colour string) settings.Department {
		r := e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": name, "colour_token": colour})
		want(t, r, 201)
		var d settings.Department
		r.json(t, &d)
		return d
	}
	sales := mk("Sales & Growth", "chart-1")
	if sales.Slug != "sales-growth" || sales.Position != 0 {
		t.Fatalf("dept %+v", sales)
	}
	wantErr(t, e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "sales growth", "colour_token": "chart-2"}), 409, "slug_taken")
	wantErr(t, e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "Ops", "colour_token": "#ff0000"}), 400, "invalid_colour")
	wantErr(t, e.do("POST", base+"/departments", &a.member, a.ws, map[string]string{"name": "Ops", "colour_token": "chart-2"}), 403, "role_required")
	ops := mk("Café Ops", "chart-2")
	if ops.Slug != "cafe-ops" || ops.Position != 1 {
		t.Fatalf("dept %+v", ops)
	}
	// Renaming never changes the slug.
	r := e.do("PATCH", base+"/departments/"+sales.ID.String(), &a.admin, a.ws, map[string]string{"name": "Revenue"})
	want(t, r, 200)
	var d settings.Department
	r.json(t, &d)
	if d.Name != "Revenue" || d.Slug != "sales-growth" {
		t.Fatalf("renamed %+v", d)
	}
	// Reorder needs every id once.
	wantErr(t, e.do("POST", base+"/departments/reorder", &a.admin, a.ws, map[string]any{"ids": []uuid.UUID{ops.ID}}), 400, "invalid_order")
	wantErr(t, e.do("POST", base+"/departments/reorder", &a.admin, a.ws, map[string]any{"ids": []uuid.UUID{ops.ID, ops.ID}}), 400, "invalid_order")
	r = e.do("POST", base+"/departments/reorder", &a.admin, a.ws, map[string]any{"ids": []uuid.UUID{ops.ID, sales.ID}})
	want(t, r, 200)
	var list struct {
		Items []settings.Department `json:"items"`
	}
	r.json(t, &list)
	if list.Items[0].ID != ops.ID || list.Items[1].ID != sales.ID {
		t.Fatalf("order %+v", list.Items)
	}
	// At most 24.
	for i := 2; i < settings.MaxDepartments; i++ {
		mk("Dept "+strings.Repeat("x", i), "chart-3")
	}
	wantErr(t, e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "One too many", "colour_token": "chart-1"}), 409, "department_limit")
}

func TestDepartmentDeleteReferenced409(t *testing.T) {
	e := newEnv(t)
	refs := map[uuid.UUID]int{}
	settings.RegisterDepartmentRefs(e.d, settings.DepartmentRefs{Module: "agents", Noun: "agents", Count: func(_ context.Context, id uuid.UUID) (int, error) { return refs[id], nil }})
	a := e.tenant("dept-del")
	r := e.do("POST", base+"/departments", &a.admin, a.ws, map[string]string{"name": "Support", "colour_token": "chart-4"})
	want(t, r, 201)
	var d settings.Department
	r.json(t, &d)
	refs[d.ID] = 3
	r = e.do("DELETE", base+"/departments/"+d.ID.String(), &a.admin, a.ws, map[string]bool{"confirm": true})
	wantErr(t, r, 409, "department_referenced")
	if r.message(t) != "Move its 3 agents first." {
		t.Fatalf("message %q", r.message(t))
	}
	var list struct {
		Items []settings.Department `json:"items"`
	}
	e.do("GET", base+"/departments", &a.member, a.ws, nil).json(t, &list)
	if list.Items[0].Refs != 3 {
		t.Fatalf("refs %d", list.Items[0].Refs)
	}
	refs[d.ID] = 0
	wantErr(t, e.do("DELETE", base+"/departments/"+d.ID.String(), &a.admin, a.ws, nil), 412, "confirm_required")
	want(t, e.do("DELETE", base+"/departments/"+d.ID.String(), &a.admin, a.ws, map[string]bool{"confirm": true}), 204)
	want(t, e.do("DELETE", base+"/departments/"+d.ID.String(), &a.admin, a.ws, map[string]bool{"confirm": true}), 404)
}

func TestNoDepartmentSeed(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("dept-seed")
	r := e.do("GET", base+"/departments", &a.member, a.ws, nil)
	want(t, r, 200)
	if string(r.body) != `{"items":[]}` {
		t.Fatalf("a new workspace has departments: %s", r.body)
	}
	if e.count(`SELECT count(*) FROM fos_departments WHERE workspace_id = $1`, a.ws) != 0 {
		t.Fatal("departments seeded")
	}
}

type fakeCatalog struct{ ids []string }

func (f fakeCatalog) Models(context.Context, string) ([]string, error) { return f.ids, nil }

type fakeConns map[string]settings.ConnectionStatus

func (f fakeConns) Status(_ context.Context, slug string) (settings.ConnectionStatus, error) {
	if s, ok := f[slug]; ok {
		return s, nil
	}
	return settings.ConnectionStatus{State: "not_set_up"}, nil
}

func TestModelResolutionOrder(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("models")
	env := map[string]string{}
	e.s.SetEnv(func(k string) string { return env[k] })
	ctx := scope(a.ws, a.owner, platform.RoleOwner)
	r, err := settings.ResolveModel(ctx, e.d, "cheap")
	if err != nil || r.Model != "claude-haiku-5-5" || r.ModelSource != "default" || r.Provider != "anthropic" || r.ProviderSource != "default" {
		t.Fatalf("default: %+v %v", r, err)
	}
	env["LLM_MODEL_CHEAP"], env["LLM_PROVIDER"] = "claude-sonnet-5-5", "openai_compat"
	if r, _ = settings.ResolveModel(ctx, e.d, "cheap"); r.Model != "claude-sonnet-5-5" || r.ModelSource != "install" || r.Provider != "openai_compat" || r.ProviderSource != "install" {
		t.Fatalf("install: %+v", r)
	}
	want(t, e.do("PUT", base+"/models", &a.admin, a.ws, map[string]any{"provider": "anthropic", "model_cheap": "claude-opus-5-5"}), 200)
	if r, _ = settings.ResolveModel(ctx, e.d, "cheap"); r.Model != "claude-opus-5-5" || r.ModelSource != "workspace" || r.Provider != "anthropic" || r.ProviderSource != "workspace" {
		t.Fatalf("workspace: %+v", r)
	}
	if r, _ = settings.ResolveModel(ctx, e.d, "agent"); r.Model != "claude-sonnet-5-5" || r.ModelSource != "default" {
		t.Fatalf("untouched role: %+v", r)
	}
	var m settings.Models
	resp := e.do("GET", base+"/models", &a.member, a.ws, nil)
	want(t, resp, 200)
	resp.json(t, &m)
	if m.Provider.Selected != "anthropic" || m.Roles["cheap"].Source != "workspace" || m.Roles["deep"].PriceIn == nil || m.Available != nil {
		t.Fatalf("GET models: %s", resp.body)
	}
	// A model without a price shows no rate rather than a guess.
	want(t, e.do("PUT", base+"/models", &a.admin, a.ws, map[string]any{"provider": "install", "model_agent": "some-unpriced-model"}), 200)
	e.do("GET", base+"/models", &a.member, a.ws, nil).json(t, &m)
	if m.Roles["agent"].PriceIn != nil || m.Roles["agent"].PriceOut != nil {
		t.Fatalf("unpriced model has a price: %+v", m.Roles["agent"])
	}
	// The fake model is named as fake, never Live.
	if !m.Provider.Fake || m.Provider.State == "live" {
		t.Fatalf("fake provider state %+v", m.Provider)
	}
}

func TestModelUnknown422(t *testing.T) {
	e := newEnv(t)
	settings.UseConnections(e.d, fakeConns{"llm": {State: "live", Usable: true}})
	settings.UseModelCatalog(e.d, fakeCatalog{ids: []string{"claude-haiku-5-5", "claude-sonnet-5-5"}})
	a := e.tenant("models-422")
	r := e.do("PUT", base+"/models", &a.admin, a.ws, map[string]any{"provider": "anthropic", "model_deep": "claude-made-up"})
	wantErr(t, r, 422, "model_unknown")
	var body struct {
		Error struct {
			Detail struct {
				Available []string `json:"available"`
			} `json:"detail"`
		} `json:"error"`
	}
	r.json(t, &body)
	if len(body.Error.Detail.Available) != 2 {
		t.Fatalf("422 without the live list: %s", r.body)
	}
	want(t, e.do("PUT", base+"/models", &a.admin, a.ws, map[string]any{"provider": "anthropic", "model_deep": "claude-sonnet-5-5"}), 200)
	var m settings.Models
	e.do("GET", base+"/models", &a.member, a.ws, nil).json(t, &m)
	if len(m.Available) != 2 || m.Provider.State != "live" {
		t.Fatalf("live list: %+v", m)
	}
	wantErr(t, e.do("PUT", base+"/models", &a.admin, a.ws, map[string]any{"provider": "anthropic", "model_deep": "bad model!"}), 400, "invalid_model")
	wantErr(t, e.do("PUT", base+"/models", &a.member, a.ws, map[string]any{"provider": "anthropic"}), 403, "role_required")
}
