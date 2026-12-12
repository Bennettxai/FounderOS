package terminals_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// T-24: a project is made only by the operator, on an own_machine row of
// this workspace named by X-FOS-Machine-ID.
func TestProjectNeedsOwnMachine(t *testing.T) {
	e := newEnv(t)
	body := map[string]any{"name": "App", "repo_path": "/Users/brody/app"}
	for name, c := range map[string]struct {
		r      req
		status int
		code   string
	}{
		"no operator":         {e.as(e.owner), 403, "operator_required"},
		"member with machine": {e.as(e.member).on(e.macA), 403, "operator_required"},
		"no machine header":   {e.as(e.owner).operator(), 403, "machine_required"},
		"cloud computer":      {e.as(e.owner).on(e.cloud), 403, "machine_required"},
		"unknown machine":     {e.as(e.owner).on(uuid.New()), 403, "machine_required"},
	} {
		r := e.do(c.r, http.MethodPost, api+"/projects", body)
		if r.code != c.status {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
		if code, _ := r.errOf(t); code != c.code {
			t.Fatalf("%s: code %q", name, code)
		}
	}
	r := e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/projects", body)
	want(t, r, http.StatusCreated)
	if got := r.m(t)["machine_id"]; got != e.macA.String() {
		t.Fatalf("machine %v", got)
	}
	// A relative or unclean path is refused.
	for _, p := range []string{"app", "/Users/brody/../etc", "/Users/brody/app/", ""} {
		r := e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/projects", map[string]any{"name": "X", "repo_path": p})
		want(t, r, http.StatusBadRequest)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1`, e.ws); n != 1 {
		t.Fatalf("%d projects", n)
	}
}

// T-24: repo_path is served only to the operator on the project's machine.
func TestPathNullForOtherMachine(t *testing.T) {
	e := newEnv(t)
	id := e.project(e.macA, "app", "/Users/brody/app")
	e.workspace(e.macA, id, "local", "/Users/brody/app", "main")
	pathOf := func(r req, route string) any {
		t.Helper()
		res := e.do(r, http.MethodGet, api+route, nil)
		want(t, res, http.StatusOK)
		var rows []map[string]any
		res.json(t, &rows)
		if len(rows) != 1 {
			t.Fatalf("%d rows", len(rows))
		}
		if strings.HasSuffix(route, "projects") {
			return rows[0]["repo_path"]
		}
		return rows[0]["path"]
	}
	if got := pathOf(e.as(e.owner).on(e.macA), "/projects"); got != "/Users/brody/app" {
		t.Fatalf("same machine: %v", got)
	}
	if got := pathOf(e.as(e.owner).on(e.macB), "/projects"); got != nil {
		t.Fatalf("other machine sees %v", got)
	}
	if got := pathOf(e.as(e.owner).on(e.macB), "/workspaces"); got != nil {
		t.Fatalf("other machine sees workspace path %v", got)
	}
	// Writes from the other Mac are refused.
	r := e.do(e.as(e.owner).on(e.macB), http.MethodPatch, api+"/projects/"+id, map[string]any{"name": "renamed"})
	want(t, r, http.StatusForbidden)
}

// T-24: without operator mode (a browser, a phone, another member) every
// path is null, the list still answers.
func TestPathNullWithoutOperator(t *testing.T) {
	e := newEnv(t)
	id := e.project(e.macA, "app", "/Users/brody/app")
	e.workspace(e.macA, id, "worktree", "/Users/brody/FounderOS/worktrees/app/feature", "feature")
	for name, r := range map[string]req{
		"owner without the secret":     e.as(e.owner),
		"owner, machine but no secret": {u: e.owner, ws: e.ws, machine: e.macA},
		"member":                       e.as(e.member),
		"member with the secret":       e.as(e.member).on(e.macA),
	} {
		for _, route := range []string{"/projects", "/workspaces"} {
			res := e.do(r, http.MethodGet, api+route, nil)
			want(t, res, http.StatusOK)
			if strings.Contains(string(res.body), "/Users/brody") {
				t.Fatalf("%s %s: a path leaked: %s", name, route, res.body)
			}
		}
	}
}
