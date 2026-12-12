package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M05-A02: every P5 route answers its documented shape. M05-A03: the §5.1
// role matrix, for each route and each role.

func TestM05Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t, func(c *platform.Config) { c.Fakes = map[string]bool{"llm": true, "miosa": true} })
	tn := e.tenant("shapes-p5")
	a := e.agent(tn, "Shaper", "Shapes", "")
	b := e.agent(tn, "Second", "Helps", "")
	want(t, e.do(http.MethodPatch, api+"/agents/"+b.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": a.ID}), http.StatusOK)
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_unset"}, agents.GrantInput{ToolName: "agents_test_read"})
	run := e.runTask(tn, a.ID, "Shape the brief")
	team := e.team(tn, tn.member)
	box := e.sandbox(tn, "shapebox")
	var dept uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Shape', 'shape') RETURNING id`, tn.ws).Scan(&dept); err != nil {
		t.Fatal(err)
	}
	sch := e.schedule(tn, map[string]any{"agent_id": a.ID, "prompt": "Shape", "cron": "0 9 * * 1", "timezone": "UTC"})
	tk := e.task(tn, a.ID, "Second task")

	m, mgr := tn.member, tn.manager
	id := a.ID.String()
	type probe struct {
		method, path, specPath, code string
		user                         fostest.User
		body                         any
	}
	probes := []probe{
		{"GET", "/agents/stats", "/agents/stats", "200", m, nil},
		{"GET", "/agents/models", "/agents/models", "200", m, nil},
		{"GET", "/agents/activity", "/agents/activity", "200", m, nil},
		{"POST", "/agents/people", "/agents/people", "201", mgr, map[string]any{"department_id": dept, "user_id": tn.member.ID, "title": "Lead"}},
		{"GET", "/agents/people", "/agents/people", "200", m, nil},
		{"GET", "/agents/tasks", "/agents/tasks", "200", m, nil},
		{"POST", "/agents/tasks", "/agents/tasks", "201", m, map[string]any{"owner_kind": "me", "title": "Mine", "due_at": "2026-12-01T09:00:00Z"}},
		{"PATCH", "/agents/tasks/" + tk.ID.String(), "/agents/tasks/{id}", "200", mgr, map[string]any{"priority": "high"}},
		{"POST", "/agents/tasks/" + tk.ID.String() + "/run", "/agents/tasks/{id}/run", "202", m, nil},
		{"GET", "/agents/schedules", "/agents/schedules", "200", m, nil},
		{"GET", "/agents/schedules/preview?cron=0+9+*+*+*&timezone=UTC", "/agents/schedules/preview", "200", m, nil},
		{"POST", "/agents/schedules", "/agents/schedules", "201", mgr, map[string]any{"agent_id": a.ID, "task_id": tk.ID, "cron": "*/30 * * * *", "timezone": "UTC"}},
		{"PATCH", "/agents/schedules/" + sch.ID.String(), "/agents/schedules/{id}", "200", mgr, map[string]any{"enabled": false}},
		{"GET", "/agents/deliverables", "/agents/deliverables", "200", m, nil},
		{"POST", "/agents/broadcast", "/agents/broadcast", "202", mgr, map[string]any{"message": "Shape up"}},
		{"GET", "/agents/broadcasts", "/agents/broadcasts", "200", m, nil},
		{"POST", "/agents/dispatch", "/agents/dispatch", "201", m, map[string]any{"target": map[string]any{"kind": "agent", "id": a.ID}, "request": "Shape it", "thread_id": team.ID}},
		{"POST", "/agents/dispatch", "/agents/dispatch", "201", mgr, map[string]any{"target": map[string]any{"kind": "computer", "id": box.ID}, "request": "echo shape"}},
		{"GET", "/agents/runs/" + run.String(), "/agents/runs/{run_id}", "200", m, nil},
		{"GET", "/agents/" + id + "/runs", "/agents/{id}/runs", "200", m, nil},
		{"POST", "/agents/" + id + "/run", "/agents/{id}/run", "202", m, map[string]any{"prompt": "Go"}},
		{"GET", "/agents/" + b.ID.String() + "/works-with?depth=2", "/agents/{id}/works-with", "200", m, nil},
		{"GET", "/agents/" + id + "/connected", "/agents/{id}/connected", "200", m, nil},
		{"GET", "/threads/dock", "/threads/dock", "200", m, nil},
		{"PUT", "/threads/dock", "/threads/dock", "200", m, map[string]any{"width": 480}},
		{"POST", "/threads/" + team.ID.String() + "/messages", "/threads/{id}/messages", "202", m, map[string]any{"content": "/dispatch @shaper One more"}},
	}
	for _, p := range probes {
		r := e.do(p.method, api+p.path, &p.user, tn.ws, p.body)
		if r.code != atoi(p.code) {
			t.Errorf("%s %s: %d %s", p.method, p.path, r.code, r.body)
			continue
		}
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response("/api/v1/fos"+p.specPath, p.method, p.code), v, p.method+" "+p.specPath) {
			t.Error(msg)
		}
	}
	// The attachment upload (multipart).
	r := e.upload(tn, tn.member, map[string][]byte{"a.txt": []byte("hi")})
	want(t, r, http.StatusCreated)
	var v any
	_ = json.Unmarshal(r.body, &v)
	for _, msg := range sp.check(sp.response("/api/v1/fos/threads/attachments", "POST", "201"), v, "POST attachments") {
		t.Error(msg)
	}
	e.s.Wait()
	// With work done, the lists carry rows: check them again.
	for _, p := range []probe{
		{"GET", "/agents/activity", "/agents/activity", "200", m, nil},
		{"GET", "/agents/deliverables?status=all", "/agents/deliverables", "200", m, nil},
		{"GET", "/agents/broadcasts", "/agents/broadcasts", "200", m, nil},
		{"GET", "/agents/tasks", "/agents/tasks", "200", m, nil},
	} {
		r := e.do(p.method, api+p.path, &p.user, tn.ws, nil)
		var v any
		_ = json.Unmarshal(r.body, &v)
		if items, _ := v.(map[string]any)["items"].([]any); len(items) == 0 {
			t.Errorf("%s: no rows to check", p.path)
		}
		for _, msg := range sp.check(sp.response("/api/v1/fos"+p.specPath, p.method, p.code), v, p.method+" "+p.specPath) {
			t.Error(msg)
		}
	}
}

// TestM05RoleMatrix calls every M05 route as each role. Below the route's
// minimum the answer is 403; at or above it, never 403. The minimums are
// §5.1's: read and own work for members; agents, grants, people,
// schedules and broadcast for managers; archive and auto-approve on write
// tools for admins (checked in the service).
func TestM05RoleMatrix(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("matrix")
	a := e.agent(tn, "Matrix", "Checks roles", "")
	team := e.team(tn, tn.member)
	run := e.runTask(tn, a.ID, "Matrix task")
	var dept uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Matrix', 'matrix') RETURNING id`, tn.ws).Scan(&dept); err != nil {
		t.Fatal(err)
	}
	var person uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO fos_department_people (workspace_id, department_id, user_id) VALUES ($1, $2, $3) RETURNING id`, tn.ws, dept, tn.admin.ID).Scan(&person); err != nil {
		t.Fatal(err)
	}
	// A member's own task (its creator can change it), an agent task, a schedule.
	r := e.do(http.MethodPost, api+"/agents/tasks", &tn.member, tn.ws, map[string]any{"owner_kind": "me", "title": "Own"})
	want(t, r, http.StatusCreated)
	var own agents.Task
	r.json(t, &own)
	sch := e.schedule(tn, map[string]any{"agent_id": a.ID, "prompt": "Matrix", "cron": "0 9 * * *", "timezone": "UTC"})

	expected := map[string]platform.Role{
		"GET /api/v1/fos/agents":                           platform.RoleMember,
		"POST /api/v1/fos/agents":                          platform.RoleManager,
		"GET /api/v1/fos/agents/tools":                     platform.RoleMember,
		"GET /api/v1/fos/agents/stats":                     platform.RoleMember,
		"GET /api/v1/fos/agents/runners/health":            platform.RoleMember, // 2.2 A-23
		"GET /api/v1/fos/agents/runs":                      platform.RoleMember, // 2.2 A-26
		"GET /api/v1/fos/agents/costs":                     platform.RoleMember, // 2.2 A-26
		"GET /api/v1/fos/agents/needs-you":                 platform.RoleMember, // 2.2 A-28
		"GET /api/v1/fos/agents/models":                    platform.RoleMember,
		"GET /api/v1/fos/agents/activity":                  platform.RoleMember,
		"GET /api/v1/fos/agents/people":                    platform.RoleMember,
		"POST /api/v1/fos/agents/people":                   platform.RoleManager,
		"DELETE /api/v1/fos/agents/people/:id":             platform.RoleManager,
		"GET /api/v1/fos/agents/tasks":                     platform.RoleMember,
		"POST /api/v1/fos/agents/tasks":                    platform.RoleMember,
		"PATCH /api/v1/fos/agents/tasks/:id":               platform.RoleMember,
		"POST /api/v1/fos/agents/tasks/:id/run":            platform.RoleMember,
		"GET /api/v1/fos/agents/schedules":                 platform.RoleMember,
		"GET /api/v1/fos/agents/schedules/preview":         platform.RoleMember,
		"POST /api/v1/fos/agents/schedules":                platform.RoleManager,
		"PATCH /api/v1/fos/agents/schedules/:id":           platform.RoleManager,
		"GET /api/v1/fos/agents/deliverables":              platform.RoleMember,
		"POST /api/v1/fos/agents/broadcast":                platform.RoleManager,
		"GET /api/v1/fos/agents/broadcasts":                platform.RoleMember,
		"POST /api/v1/fos/agents/dispatch":                 platform.RoleMember,
		"GET /api/v1/fos/agents/runs/:run_id":              platform.RoleMember,
		"GET /api/v1/fos/agents/:id":                       platform.RoleMember,
		"PATCH /api/v1/fos/agents/:id":                     platform.RoleManager,
		"PUT /api/v1/fos/agents/:id/tools":                 platform.RoleManager,
		"GET /api/v1/fos/agents/avatars/catalog":           platform.RoleMember,
		"PUT /api/v1/fos/agents/:id/avatar":                platform.RoleManager,
		"DELETE /api/v1/fos/agents/:id/avatar":             platform.RoleManager,
		"GET /api/v1/fos/agents/:id/creature":              platform.RoleMember,  // 2.2 B (B-53)
		"PUT /api/v1/fos/agents/:id/creature":              platform.RoleManager, // 2.2 B (B-53)
		"GET /api/v1/fos/agents/:id/runs":                  platform.RoleMember,
		"POST /api/v1/fos/agents/:id/run":                  platform.RoleMember,
		"GET /api/v1/fos/agents/:id/works-with":            platform.RoleMember,
		"GET /api/v1/fos/agents/:id/connected":             platform.RoleMember,
		"GET /api/v1/fos/threads":                          platform.RoleMember,
		"POST /api/v1/fos/threads":                         platform.RoleMember,
		"GET /api/v1/fos/threads/team":                     platform.RoleMember,
		"GET /api/v1/fos/threads/context":                  platform.RoleMember,
		"GET /api/v1/fos/threads/dock":                     platform.RoleMember,
		"PUT /api/v1/fos/threads/dock":                     platform.RoleMember,
		"POST /api/v1/fos/threads/attachments":             platform.RoleMember,
		"PATCH /api/v1/fos/threads/:id":                    platform.RoleManager, // the team thread: manager (§5.3)
		"DELETE /api/v1/fos/threads/:id":                   platform.RoleMember,
		"GET /api/v1/fos/threads/:id/messages":             platform.RoleMember,
		"POST /api/v1/fos/threads/:id/messages":            platform.RoleMember,
		"PATCH /api/v1/fos/threads/:id/messages/:mid":      platform.RoleMember,
		"POST /api/v1/fos/threads/:id/messages/:mid/retry": platform.RoleMember,
		"GET /api/v1/fos/threads/:id/stream":               platform.RoleMember,
		"POST /api/v1/fos/threads/:id/runs/:run_id/cancel": platform.RoleMember,
		"POST /api/v1/fos/threads/:id/commit":              platform.RoleMember,
	}
	seen := map[string]bool{}
	params := map[string]string{
		":id": "", ":mid": uuid.NewString(), ":run_id": run.String(),
	}
	for _, ri := range e.d.Routes.All() {
		if ri.Module != agents.Module && ri.Module != agents.ChatModule {
			continue
		}
		key := ri.Method + " " + ri.Path
		min, ok := expected[key]
		if !ok {
			t.Errorf("%s isn't in the M05 role matrix", key)
			continue
		}
		seen[key] = true
		// The gate the route declares.
		declared := min
		if key == "PATCH /api/v1/fos/threads/:id" {
			declared = platform.RoleMember // the service raises it for the team thread
		}
		if ri.MinRole != declared {
			t.Errorf("%s declares %s, want %s", key, ri.MinRole, declared)
		}
		if strings.HasSuffix(ri.Path, "/stream") || key == "POST /api/v1/fos/threads/attachments" {
			continue // long-lived or multipart: the declared gate is checked above
		}
		path := ri.Path
		switch {
		case strings.HasPrefix(path, "/api/v1/fos/agents/people/"):
			params[":id"] = person.String()
		case strings.HasPrefix(path, "/api/v1/fos/agents/tasks/"):
			params[":id"] = own.ID.String()
		case strings.HasPrefix(path, "/api/v1/fos/agents/schedules/"):
			params[":id"] = sch.ID.String()
		case strings.HasPrefix(path, "/api/v1/fos/threads/"):
			params[":id"] = team.ID.String()
		default:
			params[":id"] = a.ID.String()
		}
		for k, v := range params {
			path = strings.ReplaceAll(path, k, v)
		}
		body := map[string]any{}
		switch key {
		case "PATCH /api/v1/fos/agents/:id":
			body = map[string]any{"role": "Checks roles"}
		case "PUT /api/v1/fos/agents/:id/tools":
			body = map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_read"}}}
		case "PUT /api/v1/fos/agents/:id/avatar":
			body = map[string]any{"character": "pip", "palette": "cat-7"}
		case "PUT /api/v1/fos/agents/:id/creature":
			body = map[string]any{"swatch": 1}
		case "PATCH /api/v1/fos/threads/:id":
			body = map[string]any{"title": "Team"}
		}
		for _, role := range []struct {
			u    fostest.User
			role platform.Role
		}{{tn.member, platform.RoleMember}, {tn.manager, platform.RoleManager}, {tn.admin, platform.RoleAdmin}, {tn.owner, platform.RoleOwner}} {
			var rb any = body
			if ri.Method == http.MethodGet || ri.Method == http.MethodDelete {
				rb = nil
			}
			r := e.do(ri.Method, path, &role.u, tn.ws, rb)
			allowed := role.role.AtLeast(min)
			if allowed && r.code == http.StatusForbidden {
				t.Errorf("%s as %s: 403 (%s), want allowed", key, role.role, r.body)
			}
			if !allowed && r.code != http.StatusForbidden {
				t.Errorf("%s as %s: %d, want 403", key, role.role, r.code)
			}
			// A deleted seat is gone for the next role: put it back.
			if key == "DELETE /api/v1/fos/agents/people/:id" {
				_, _ = e.pool.Exec(context.Background(), `INSERT INTO fos_department_people (id, workspace_id, department_id, user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, person, tn.ws, dept, tn.admin.ID)
			}
		}
	}
	for k := range expected {
		if !seen[k] {
			t.Errorf("%s is in the matrix but has no route", k)
		}
	}
	e.s.Wait()
	// Service-level rules of §5.1: archive and auto-approve on write tools need admin;
	// auto-approve on send and destroy is refused for every role.
	wantErr(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"state": "archived"}), http.StatusForbidden, "role_required")
	wantErr(t, e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.manager, tn.ws, map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_write", "auto_approve": true}}}), http.StatusForbidden, "role_required")
	want(t, e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.admin, tn.ws, map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_write", "auto_approve": true}}}), http.StatusOK)
	wantErr(t, e.do(http.MethodPut, api+"/agents/"+a.ID.String()+"/tools", &tn.owner, tn.ws, map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_send", "auto_approve": true}}}), http.StatusBadRequest, "auto_approve_not_allowed")
	wantErr(t, e.do(http.MethodPost, api+"/agents/tasks", &tn.member, tn.ws, map[string]any{"owner_kind": "agent", "agent_id": a.ID, "title": "x"}), http.StatusForbidden, "role_required")
	want(t, e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.admin, tn.ws, map[string]any{"state": "archived"}), http.StatusOK)
}
