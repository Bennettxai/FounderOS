package compute_test

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"gopkg.in/yaml.v3"
)

// TestRoutesMatchContract (M06-A01): every compute route, the worker routes
// included, is in docs/founderos/openapi.yaml with its class and role, and
// the contract documents no compute route that doesn't exist.
func TestRoutesMatchContract(t *testing.T) {
	e := newEnv(t)
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]struct {
			Class string `yaml:"x-action-class"`
			Role  string `yaml:"x-min-role"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	param := regexp.MustCompile(`:([A-Za-z_]+)`)
	ours := map[string]bool{}
	for _, r := range e.d.Routes.All() {
		if r.Module != "compute" {
			continue
		}
		p := param.ReplaceAllString(r.Path, "{$1}")
		ours[r.Method+" "+p] = true
		op, ok := doc.Paths[p][strings.ToLower(r.Method)]
		if !ok {
			t.Errorf("%s %s isn't in the contract", r.Method, p)
			continue
		}
		if op.Class != string(r.Class) {
			t.Errorf("%s %s: class %q, route %q", r.Method, p, op.Class, r.Class)
		}
		if r.Kind == platform.KindSession && op.Role != r.MinRole.String() {
			t.Errorf("%s %s: role %q, route %q", r.Method, p, op.Role, r.MinRole)
		}
	}
	for p, ops := range doc.Paths {
		if !strings.HasPrefix(p, "/api/v1/fos/compute") && p != "/api/v1/fos-worker/heartbeat" && p != "/api/v1/fos-worker/install.sh" {
			continue
		}
		for m := range ops {
			if !ours[strings.ToUpper(m)+" "+p] {
				t.Errorf("the contract documents %s %s, which doesn't exist", strings.ToUpper(m), p)
			}
		}
	}
	if len(ours) < 25 {
		t.Fatalf("only %d compute routes", len(ours))
	}
}

// TestComputePermissionMatrix (M06-A02): every route by every role, §5.6.
// "Own" is a machine assigned to the caller.
func TestComputePermissionMatrix(t *testing.T) {
	e := newEnv(t)
	e.makeOperator(e.owner) // W01-SEC-12c: the import cells need the owner to be the install operator
	others, _ := e.cloudComputer("theirs", "stopped")
	mine, _ := e.cloudComputer("mine", "stopped", "person", e.member.ID)
	sb := e.sandbox("matrix-sb")
	mac := e.call(http.MethodPost, api+"/machines", &e.member, map[string]any{"name": "Member Mac"})
	macID := mac.body["computer"].(map[string]any)["id"].(string)

	type cell struct {
		method, path string
		body         any
		key          bool
		// want per role: viewer, member, manager, admin, owner. 0 means "not
		// refused by role": any status but 401/403.
		want [5]int
	}
	allowed := 0
	cells := []cell{
		{http.MethodGet, api + "/computers", nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodGet, api + "/computers/" + others.String(), nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodGet, api + "/summary", nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodGet, api + "/picker", nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodPatch, api + "/computers/" + others.String(), map[string]any{"idle_stop_min": 10}, false, [5]int{403, 403, 200, 200, 200}},
		{http.MethodPatch, api + "/computers/" + others.String(), map[string]any{"always_on": false}, false, [5]int{403, 403, 403, 200, 200}},
		// Start someone else's computer: managers and up (412 asks for the confirm).
		{http.MethodPost, api + "/computers/" + others.String() + "/actions/start", map[string]any{}, true, [5]int{403, 403, 412, 412, 412}},
		// Start your own: members too.
		{http.MethodPost, api + "/computers/" + mine.String() + "/actions/start", map[string]any{}, true, [5]int{403, 412, 412, 412, 412}},
		// Extend: admin and up.
		{http.MethodPost, api + "/computers/" + sb.ID.String() + "/actions/extend", map[string]any{"ttl_sec": 3600}, true, [5]int{403, 403, 403, 412, 412}},
		{http.MethodGet, api + "/computers/" + mine.String() + "/viewer", nil, false, [5]int{403, 409, 409, 409, 409}},
		{http.MethodGet, api + "/computers/" + others.String() + "/viewer", nil, false, [5]int{403, 403, 409, 409, 409}},
		{http.MethodPost, api + "/machines", map[string]any{"name": "Matrix Mac"}, false, [5]int{403, 201, 201, 201, 201}},
		// Rotate a Mac's token: its own person, or admin and up.
		{http.MethodPost, api + "/computers/" + macID + "/token", nil, false, [5]int{403, 201, 403, 201, 201}},
		// P6: create, resize and delete are admin and up; assign is manager; exec
		// and files are manager (409: the machine isn't running); import is owner.
		{http.MethodPost, api + "/computers", map[string]any{"kind": "miosa_sandbox", "name": "m", "size": "xs"}, true, [5]int{403, 403, 403, 412, 412}},
		{http.MethodPost, api + "/computers/" + others.String() + "/actions/resize", map[string]any{"size": "medium"}, true, [5]int{403, 403, 403, 412, 412}},
		{http.MethodDelete, api + "/computers/" + others.String(), map[string]any{}, true, [5]int{403, 403, 403, 412, 412}},
		{http.MethodPut, api + "/computers/" + others.String() + "/assignment", map[string]any{"kind": "none"}, false, [5]int{403, 403, 200, 200, 200}},
		{http.MethodGet, api + "/computers/" + others.String() + "/history", nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodPost, api + "/computers/" + others.String() + "/exec", map[string]any{"command": "echo hi"}, false, [5]int{403, 403, 409, 409, 409}},
		{http.MethodGet, api + "/computers/" + others.String() + "/files", nil, false, [5]int{403, 403, 409, 409, 409}},
		{http.MethodGet, api + "/computers/" + others.String() + "/files/content?path=/workspace/a", nil, false, [5]int{403, 403, 409, 409, 409}},
		{http.MethodGet, api + "/catalog", nil, false, [5]int{403, 200, 200, 200, 200}},
		{http.MethodGet, api + "/import", nil, false, [5]int{403, 403, 403, 403, 200}},
		{http.MethodPost, api + "/import", map[string]any{"provider_ids": []string{"none"}}, false, [5]int{403, 403, 403, 403, 400}},
	}
	users := []*fostest.User{&e.viewer, &e.member, &e.manager, &e.admin, &e.owner}
	for _, c := range cells {
		for i, u := range users {
			var r resp
			if c.key {
				r = e.call(c.method, c.path, u, c.body, "Idempotency-Key", "matrix-"+u.ID+c.path)
			} else {
				r = e.call(c.method, c.path, u, c.body)
			}
			if r.status != c.want[i] {
				t.Errorf("%s %s as %d: %d, want %d (%s)", c.method, c.path, i, r.status, c.want[i], r.raw)
			}
			if r.status < 400 || r.status == 412 || r.status == 409 {
				allowed++
			}
		}
	}
	// Revoke last (it ends the Mac): a manager can't, the owner of the Mac can.
	if r := e.call(http.MethodDelete, api+"/computers/"+macID+"/token", &e.manager, nil); r.status != 403 {
		t.Errorf("manager revoked a member's Mac: %d", r.status)
	}
	if r := e.call(http.MethodDelete, api+"/computers/"+macID+"/token", &e.member, nil); r.status != 204 {
		t.Errorf("member revoking their Mac: %d %s", r.status, r.raw)
	}
	if allowed == 0 {
		t.Fatal("nothing was allowed")
	}
}
