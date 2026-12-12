package settings_test

import (
	"encoding/json"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// TestSettingsToolsClassesAndDenyList: exactly the §7 tools with their
// classes, and nothing an agent must not touch.
func TestSettingsToolsClassesAndDenyList(t *testing.T) {
	e := newEnv(t)
	got := map[string]platform.ActionClass{}
	for _, tl := range e.s.Tools() {
		got[tl.Name] = tl.Class
	}
	wantTools := map[string]platform.ActionClass{
		"settings_get_profile": platform.ClassRead, "settings_list_departments": platform.ClassRead,
		"settings_list_members": platform.ClassRead, "settings_setup_status": platform.ClassRead,
		"settings_propose_department": platform.ClassWrite,
	}
	if len(got) != len(wantTools) {
		t.Fatalf("tools %v", got)
	}
	for n, c := range wantTools {
		if got[n] != c {
			t.Fatalf("%s: class %q, want %q", n, got[n], c)
		}
	}
	deny := []string{"role", "invite", "session", "password", "module", "model", "danger", "secret", "key", "delete", "transfer", "leave"}
	for n := range got {
		for _, d := range deny {
			if strings.Contains(n, d) {
				t.Fatalf("tool %s touches %q, which agents never get", n, d)
			}
		}
	}
	// The matrix lists them; the platform index carries them for the switches.
	var names []string
	for _, ti := range e.d.Tools.All() {
		if ti.Module == "settings" {
			names = append(names, ti.Name)
		}
	}
	sort.Strings(names)
	if len(names) != 5 {
		t.Fatalf("declared %v", names)
	}

	a := e.tenant("tools")
	ctx := scope(a.ws, a.member, platform.RoleMember)
	tools := map[string]settings.Tool{}
	for _, tl := range e.s.Tools() {
		tools[tl.Name] = tl
	}
	out, err := tools["settings_list_members"].Run(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(out)
	if strings.Contains(string(b), "@") || !strings.Contains(string(b), `"role"`) {
		t.Fatalf("list_members gives more than name and role: %s", b)
	}
	// propose_department asks; an admin approves; then it exists.
	ap, err := tools["settings_propose_department"].Run(platform.AgentScope(ctx, "agent-1"), json.RawMessage(`{"name":"Research"}`))
	if err != nil {
		t.Fatal(err)
	}
	if e.count(`SELECT count(*) FROM fos_departments WHERE workspace_id = $1`, a.ws) != 0 {
		t.Fatal("the proposal created the department before approval")
	}
	id := ap.(platform.Approval).ID
	wantErr(t, e.do("POST", "/api/v1/fos/approvals/"+id.String()+"/approve", &a.member, a.ws, map[string]string{}), 403, "role_required")
	want(t, e.do("POST", "/api/v1/fos/approvals/"+id.String()+"/approve", &a.admin, a.ws, map[string]string{}), 200)
	if e.count(`SELECT count(*) FROM fos_departments WHERE workspace_id = $1 AND slug = 'research'`, a.ws) != 1 {
		t.Fatal("approved proposal didn't create the department")
	}
	// The matrix route answers for members.
	r := e.do("GET", base+"/roles/matrix", &a.member, a.ws, nil)
	want(t, r, 200)
	if !strings.Contains(string(r.body), `"perm":"settings.members.update"`) || !strings.Contains(string(r.body), `"tool":"settings_propose_department"`) {
		t.Fatalf("matrix %s", r.body[:200])
	}
}
