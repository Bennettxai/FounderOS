package terminals_test

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

func v7() string { return uuid.Must(uuid.NewV7()).String() }

// importBody is one import as Electron main sends it: two projects, three
// workspaces (one archived), one preset, and the preview's counts.
func (e *tenv) importBody(names ...string) map[string]any {
	name, branch := "Launch site", "hero-copy"
	if len(names) == 2 {
		name, branch = names[0], names[1]
	}
	p1, p2 := v7(), v7()
	return map[string]any{
		"machine_id": e.macA,
		"projects": []map[string]any{
			{"id": p1, "machine_id": e.macA, "source": "paradev-v2", "source_id": "proj_1", "name": name, "repo_path": "/Users/fixture/.paradev/projects/launch-site", "remote_url": "https://github.com/acme/launch-site", "default_branch": "main"},
			{"id": p2, "machine_id": e.macA, "source": "orca", "source_id": "repo_9", "name": "Docs", "repo_path": "/Users/fixture/orca/projects/docs", "color": "#3b82f6"},
		},
		"workspaces": []map[string]any{
			{"id": v7(), "project_id": p1, "source": "paradev-v2", "source_id": "ws_1", "kind": "worktree", "path": "/Users/fixture/.paradev/worktrees/launch-site/" + branch, "branch": branch, "archived": false},
			{"id": v7(), "project_id": p1, "source": "paradev-v2", "source_id": "ws_2", "kind": "local", "path": "/Users/fixture/.paradev/projects/launch-site", "branch": "main", "archived": false},
			{"id": v7(), "project_id": p2, "source": "orca", "source_id": "repo_9::/Users/fixture/orca/workspaces/docs/old", "kind": "worktree", "path": "/Users/fixture/orca/workspaces/docs/old", "branch": "old", "archived": true},
		},
		"presets": []map[string]any{
			{"id": v7(), "source": "paradev-v2", "label": "Claude Code", "command": "claude", "args": []string{}, "prompt_transport": "argument", "session_id_args": []string{"--session-id"}, "resume_args": []string{"--resume"}},
		},
		"counts": map[string]any{
			"paradev-v2": map[string]any{"projects": 1, "workspaces": 2, "presets": 1, "skipped": map[string]int{"deleted": 1}},
			"orca":       map[string]any{"projects": 1, "workspaces": 1, "presets": 0},
		},
	}
}

// T-46: re-import is idempotent on (machine_id, source, source_id); a name
// or branch change updates the row, and nothing vanishes.
func TestImportIdempotent(t *testing.T) {
	e := newEnv(t)
	post := func(body map[string]any) terminals.ImportResult {
		t.Helper()
		r := e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/import", body)
		want(t, r, http.StatusOK)
		var out terminals.ImportResult
		r.json(t, &out)
		return out
	}
	first := post(e.importBody())
	if first.Created != (terminals.ImportTally{Projects: 2, Workspaces: 3, Presets: 1}) || first.Updated != (terminals.ImportTally{}) {
		t.Fatalf("first %+v", first)
	}
	again := post(e.importBody())
	if again.Created != (terminals.ImportTally{}) || again.Updated != (terminals.ImportTally{Projects: 2, Workspaces: 3, Presets: 1}) {
		t.Fatalf("again %+v", again)
	}
	renamed := post(e.importBody("Launch site v2", "hero-copy-2"))
	if renamed.Created.Projects != 0 || renamed.Updated.Workspaces != 3 {
		t.Fatalf("renamed %+v", renamed)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1`, e.ws); n != 2 {
		t.Fatalf("%d projects", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1 AND name = 'Launch site v2'`, e.ws); n != 1 {
		t.Fatal("the rename didn't land")
	}
	if n := e.count(`SELECT count(*) FROM fos_term_workspaces WHERE workspace_id = $1 AND source_id = 'ws_1' AND branch = 'hero-copy-2'`, e.ws); n != 1 {
		t.Fatal("the branch change didn't land")
	}
	// Archived rows come in archived; a raw hex colour isn't kept (tokens only).
	if n := e.count(`SELECT count(*) FROM fos_term_workspaces WHERE workspace_id = $1 AND archived_at IS NOT NULL`, e.ws); n != 1 {
		t.Fatalf("%d archived", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1 AND color IS NOT NULL`, e.ws); n != 0 {
		t.Fatal("a raw colour was stored")
	}
	// A smaller import deletes nothing.
	small := e.importBody()
	small["workspaces"] = []map[string]any{}
	small["presets"] = []map[string]any{}
	post(small)
	if n := e.count(`SELECT count(*) FROM fos_term_workspaces WHERE workspace_id = $1`, e.ws); n != 3 {
		t.Fatalf("%d workspaces after a smaller import", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_imports WHERE workspace_id = $1`, e.ws); n != 4 {
		t.Fatalf("%d import runs", n)
	}
	// Only the operator, on the machine the records name.
	want(t, e.do(e.as(e.member).on(e.macA), http.MethodPost, api+"/import", e.importBody()), http.StatusForbidden)
	want(t, e.do(e.as(e.owner).on(e.macB), http.MethodPost, api+"/import", e.importBody()), http.StatusForbidden)
}

// CR82: re-importing a project the owner removed from Terminals restores
// it: deleted_at is cleared, it is listed again, and it counts as restored
// (with its existing workspaces), not as added or updated. An import that
// doesn't carry it, and a rename, leave it removed.
func TestImportRestoresRemovedProject(t *testing.T) {
	e := newEnv(t)
	op := e.as(e.owner).on(e.macA)
	body := e.importBody()
	post := func(b map[string]any) terminals.ImportResult {
		t.Helper()
		r := e.do(op, http.MethodPost, api+"/import", b)
		want(t, r, http.StatusOK)
		var out terminals.ImportResult
		r.json(t, &out)
		return out
	}
	listed := func() map[string]bool {
		t.Helper()
		r := e.do(op, http.MethodGet, api+"/projects", nil)
		want(t, r, http.StatusOK)
		var ps []terminals.Project
		r.json(t, &ps)
		out := map[string]bool{}
		for _, p := range ps {
			out[p.Name] = true
		}
		return out
	}
	post(body)
	var launch uuid.UUID
	if err := e.pool.QueryRow(t.Context(), `SELECT id FROM fos_term_projects WHERE workspace_id = $1 AND source_id = 'proj_1'`, e.ws).Scan(&launch); err != nil {
		t.Fatal(err)
	}
	// Remove from Terminals (termProjectsDelete).
	want(t, e.do(op, http.MethodDelete, api+"/projects/"+launch.String(), nil), http.StatusOK)
	if got := listed(); got["Launch site"] || !got["Docs"] {
		t.Fatalf("after remove: %v", got)
	}
	// An import that doesn't carry it, and a rename through PATCH, leave it removed.
	without := e.importBody()
	without["projects"] = without["projects"].([]map[string]any)[1:]
	without["workspaces"] = without["workspaces"].([]map[string]any)[2:]
	if r := post(without); r.Restored != (terminals.ImportTally{}) {
		t.Fatalf("an import without it restored %+v", r.Restored)
	}
	want(t, e.do(op, http.MethodPatch, api+"/projects/"+launch.String(), map[string]any{"name": "Launch site"}), http.StatusOK)
	if listed()["Launch site"] {
		t.Fatal("something other than a re-import restored it")
	}
	// The operator ticks it again: restored, with its two workspaces.
	again := post(body)
	if again.Restored != (terminals.ImportTally{Projects: 1, Workspaces: 2}) {
		t.Fatalf("restored %+v", again.Restored)
	}
	if again.Created != (terminals.ImportTally{}) || again.Updated != (terminals.ImportTally{Projects: 1, Workspaces: 1, Presets: 1}) {
		t.Fatalf("created %+v updated %+v", again.Created, again.Updated)
	}
	if got := listed(); !got["Launch site"] || !got["Docs"] {
		t.Fatalf("after re-import: %v", got)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1 AND deleted_at IS NOT NULL`, e.ws); n != 0 {
		t.Fatalf("%d still removed", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1`, e.ws); n != 2 {
		t.Fatalf("%d project rows (a restore must reuse the row)", n)
	}
	// Once restored, the next import is a plain update again.
	if next := post(body); next.Restored != (terminals.ImportTally{}) || next.Updated.Projects != 2 {
		t.Fatalf("next %+v", next)
	}
	// The activity entry carries the restored count, as numbers only.
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'terminals.imported'
		AND data->'restored' = '{"projects": 1, "workspaces": 2, "presets": 0}'::jsonb`, e.ws); n != 1 {
		t.Fatalf("%d activity entries with the restored count", n)
	}
}

func (e *tenv) importRefused(t *testing.T, mutate func(b map[string]any)) {
	t.Helper()
	b := e.importBody()
	mutate(b)
	r := e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/import", b)
	want(t, r, http.StatusBadRequest)
	if code, _ := r.errOf(t); code != "invalid" {
		t.Fatalf("code %q", code)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_projects WHERE workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("a refused import wrote %d projects", n)
	}
}

func setFirst(b map[string]any, list, key string, v any) {
	b[list].([]map[string]any)[0][key] = v
}

// T-46, S-I-10: an env value anywhere is refused, and nothing is written.
func TestImportRejectsEnvValue(t *testing.T) {
	e := newEnv(t)
	for name, m := range map[string]func(map[string]any){
		"assignment arg":  func(b map[string]any) { setFirst(b, "presets", "args", []string{"FIXTURE_API_KEY=not-real"}) },
		"env field":       func(b map[string]any) { setFirst(b, "presets", "env", map[string]string{"A": "b"}) },
		"env_json field":  func(b map[string]any) { setFirst(b, "presets", "env_json", "{}") },
		"token arg":       func(b map[string]any) { setFirst(b, "presets", "args", []string{"--key", "sk-abcdefghijklmnop"}) },
		"github token":    func(b map[string]any) { setFirst(b, "projects", "name", "ghp_abcdefghijklmnop") },
		"jwt":             func(b map[string]any) { setFirst(b, "workspaces", "branch", "eyJhbGciOiJIUzI1NiJ9.e30.x") },
		"proxy url":       func(b map[string]any) { setFirst(b, "presets", "args", []string{"--proxy", "http://proxy.local:8080"}) },
		"ssh remote":      func(b map[string]any) { setFirst(b, "projects", "remote_url", "ssh://git@github.com/acme/x") },
		"userinfo remote": func(b map[string]any) { setFirst(b, "projects", "remote_url", "https://user:pass@github.com/acme/x") },
		"relative path":   func(b map[string]any) { setFirst(b, "workspaces", "path", "worktrees/x") },
		"unknown project": func(b map[string]any) { setFirst(b, "workspaces", "project_id", v7()) },
		"other machine":   func(b map[string]any) { setFirst(b, "projects", "machine_id", e.macB) },
		"string in counts": func(b map[string]any) {
			b["counts"] = map[string]any{"orca": map[string]any{"skipped": map[string]any{"/Users/x": 1}}}
		},
	} {
		t.Run(name, func(t *testing.T) { e.importRefused(t, m) })
	}
}

// T-46, S-I-10: an email anywhere is refused.
func TestImportRejectsEmail(t *testing.T) {
	e := newEnv(t)
	for name, m := range map[string]func(map[string]any){
		"project name":   func(b map[string]any) { setFirst(b, "projects", "name", "brody@example.com") },
		"source id":      func(b map[string]any) { setFirst(b, "projects", "source_id", "acct:brody@example.com") },
		"account field":  func(b map[string]any) { setFirst(b, "projects", "account", "x") },
		"preset label":   func(b map[string]any) { setFirst(b, "presets", "label", "Codex (brody@example.com)") },
		"branch":         func(b map[string]any) { setFirst(b, "workspaces", "branch", "fix/brody@example.com") },
		"path":           func(b map[string]any) { setFirst(b, "workspaces", "path", "/Users/x/brody@example.com") },
		"codex accounts": func(b map[string]any) { b["codexManagedAccounts"] = []map[string]string{{"email": "a@b.co"}} },
	} {
		t.Run(name, func(t *testing.T) { e.importRefused(t, m) })
	}
}

// T-41: the activity log and the run's row carry counts, never a path or a
// name.
func TestImportActivityCountsOnly(t *testing.T) {
	e := newEnv(t)
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/import", e.importBody()), http.StatusOK)
	var data, summary string
	if err := e.pool.QueryRow(t.Context(), `SELECT data::text, summary FROM fos_activity WHERE workspace_id = $1 AND type = 'terminals.imported'`, e.ws).Scan(&data, &summary); err != nil {
		t.Fatal(err)
	}
	var counts string
	_ = e.pool.QueryRow(t.Context(), `SELECT counts::text FROM fos_term_imports WHERE workspace_id = $1`, e.ws).Scan(&counts)
	for _, s := range []string{data, summary, counts} {
		for _, leak := range []string{"/Users", "fixture", "Launch site", "Docs", "hero-copy", "claude", "Claude", "launch-site", "github"} {
			if strings.Contains(s, leak) {
				t.Fatalf("%q leaked into %s", leak, s)
			}
		}
	}
	if !strings.Contains(summary, "2 projects") || !strings.Contains(counts, `"deleted": 1`) {
		t.Fatalf("summary %q counts %s", summary, counts)
	}
	// GET /imports: the operator only, counts only.
	r := e.do(e.as(e.owner).on(e.macA), http.MethodGet, api+"/imports", nil)
	want(t, r, http.StatusOK)
	if strings.Contains(string(r.body), "/Users") {
		t.Fatal("a path in /imports")
	}
	want(t, e.do(e.as(e.member), http.MethodGet, api+"/imports", nil), http.StatusForbidden)
}

// K10: the contract's valid fixtures parse and every invalid one is refused,
// so the Go validator and contracts/import/records.json can't drift.
func TestRecordsMatchContractFixtures(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "contracts", "import", "fixtures")
	parse := func(name string, raw json.RawMessage) error {
		def := strings.SplitN(strings.TrimSuffix(name, ".json"), "--", 2)[0]
		switch def {
		case "records.project":
			_, err := terminals.ParseProject(raw)
			return err
		case "records.workspace":
			_, err := terminals.ParseWorkspace(raw)
			return err
		case "records.preset":
			_, err := terminals.ParsePreset(raw)
			return err
		case "records.preview":
			_, err := terminals.ParsePreview(raw)
			return err
		case "records":
			return terminals.ParseAnyRecord(raw)
		}
		t.Fatalf("fixture %s names no K10 shape", name)
		return nil
	}
	seen := 0
	for _, kind := range []string{"valid", "invalid"} {
		files, err := os.ReadDir(filepath.Join(dir, kind))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			if strings.HasPrefix(f.Name(), "_") {
				continue
			}
			raw, err := os.ReadFile(filepath.Join(dir, kind, f.Name()))
			if err != nil {
				t.Fatal(err)
			}
			err = parse(f.Name(), raw)
			if kind == "valid" && err != nil {
				t.Errorf("valid %s refused: %v", f.Name(), err)
			}
			if kind == "invalid" && err == nil {
				t.Errorf("invalid %s accepted", f.Name())
			}
			seen++
		}
	}
	if seen < 20 {
		t.Fatalf("only %d fixtures", seen)
	}
}
