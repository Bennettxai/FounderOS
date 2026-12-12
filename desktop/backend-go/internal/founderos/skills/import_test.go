package skills_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/skills"
)

// M08-B08: import (§6.7), driven by web/tests/fixtures/skills/import.

// seedRegistry imports call-notes exactly as the fixture has it (so it
// comes back unchanged) and an older weekly-update (so it comes back as an
// update).
func (e *env) seedRegistry(tn tenant, fx map[string]string) {
	e.t.Helper()
	seed := map[string]string{
		"seed/call-notes/SKILL.md":    fx["import/call-notes/SKILL.md"],
		"seed/call-notes/GROUP":       fx["import/call-notes/GROUP"],
		"seed/weekly-update/SKILL.md": skillDoc("weekly-update", "The old weekly update."),
		"seed/weekly-update/GROUP":    fx["import/weekly-update/GROUP"],
	}
	var c skills.ImportCreated
	r := e.importFolder(tn, &tn.manager, seed)
	want(e.t, r, http.StatusCreated)
	r.json(e.t, &c)
	want(e.t, e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{}), http.StatusOK)
}

func byResult(rep skills.Report) map[string]skills.ReportSkill {
	out := map[string]skills.ReportSkill{}
	for _, s := range rep.Skills {
		out[s.Slug] = s
	}
	return out
}

func TestImportDryRunReport(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("import")
	fx := fixtureFolder(t)
	e.seedRegistry(tn, fx)
	fx["import/.git/HEAD"] = "ref: refs/heads/main\n"
	fx["import/node_modules/x/SKILL.md"] = "---\nname: x\ndescription: ignored\n---\n"
	fx["import/.DS_Store"] = "\x00\x01"
	skillsBefore := e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws)
	r := e.importFolder(tn, &tn.manager, fx)
	want(t, r, http.StatusCreated)
	var c skills.ImportCreated
	r.json(t, &c)
	if strings.Contains(string(r.body), "storage_key") || strings.Contains(string(r.body), `"stored"`) {
		t.Fatal("the report leaks storage keys")
	}
	got := byResult(c.Report)
	wantRes := map[string]string{
		"brand-voice": "new", "tone-guide": "new", "weekly-update": "update", "call-notes": "unchanged", "broken": "invalid",
		"playbook": "new", "objections": "new", "loop-a": "new", "loop-b": "new",
	}
	if len(got) != len(wantRes) {
		t.Fatalf("%d report rows: %+v", len(got), c.Report.Skills)
	}
	for slug, res := range wantRes {
		if got[slug].Result != res {
			t.Fatalf("%s: %s, want %s (%v)", slug, got[slug].Result, res, got[slug].Reason)
		}
	}
	if bv := got["brand-voice"]; bv.Files != 3 || bv.Group != "Marketing/Voice" || strings.Join(bv.BuildsOn, ",") != "tone-guide" || bv.Size == 0 {
		t.Fatalf("brand-voice %+v", bv)
	}
	if pb, ob := got["playbook"], got["objections"]; pb.Files != 2 || ob.Files != 2 || ob.Dir != "import/playbook/objections" || strings.Join(ob.BuildsOn, ",") != "playbook" {
		t.Fatalf("nested: %+v %+v", pb, ob)
	}
	if b := got["broken"]; b.Reason == nil || !strings.Contains(*b.Reason, "description is required") {
		t.Fatalf("broken %+v", b)
	}
	lb := got["loop-b"]
	if len(lb.BuildsOn) != 0 || len(lb.Warnings) != 1 || !strings.Contains(lb.Warnings[0], "loop-b → loop-a → loop-b") {
		t.Fatalf("cycle edge kept: %+v", lb)
	}
	if strings.Join(got["loop-a"].BuildsOn, ",") != "loop-b" {
		t.Fatalf("loop-a %+v", got["loop-a"])
	}
	if c.Report.Counts["new"] != 6 || c.Report.Counts["update"] != 1 || c.Report.Counts["unchanged"] != 1 || c.Report.Counts["invalid"] != 1 || c.Report.IgnoredFiles != 3 {
		t.Fatalf("counts %+v ignored %d", c.Report.Counts, c.Report.IgnoredFiles)
	}
	if d := c.ExpiresAt.Sub(e.now); d != time.Hour {
		t.Fatalf("expires in %s", d)
	}
	// The dry run writes no skill.
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != skillsBefore {
		t.Fatal("the dry run wrote a skill")
	}
	// Commit with updates and a skip.
	var res skills.CommitResult
	cr := e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{"update_changed": true, "skip": []string{"loop-a"}})
	want(t, cr, http.StatusOK)
	cr.json(t, &res)
	if res.Created != 5 || res.Updated != 1 || res.Unchanged != 1 || res.Skipped != 1 || len(res.Failed) != 1 || res.Failed[0].Slug != "broken" {
		t.Fatalf("commit %+v", res)
	}
	bv := e.get(tn, "brand-voice")
	if bv.Status != "live" || bv.Source != "import" || strings.Join(bv.BuildsOn, ",") != "tone-guide" || len(bv.Files) != 3 {
		t.Fatalf("brand-voice after commit %+v %v", bv.SkillSummary, bv.BuildsOn)
	}
	if ob := e.get(tn, "objections"); strings.Join(ob.BuildsOn, ",") != "playbook" {
		t.Fatalf("objections deps %v", ob.BuildsOn)
	}
	if wu := e.get(tn, "weekly-update"); !strings.Contains(wu.Description, "CRM and Stripe") {
		t.Fatalf("weekly-update not updated: %q", wu.Description)
	}
}

func TestImportLimits(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("limits")
	big := strings.Repeat("x", 26<<20)
	want(t, e.importFolder(tn, &tn.manager, map[string]string{"f/a/SKILL.md": skillDoc("a", "A."), "f/a/big.bin": big}), http.StatusRequestEntityTooLarge)
	r := e.importFolder(tn, &tn.manager, map[string]string{"f/a/SKILL.md": skillDoc("a", "A."), "f/a/large.bin": strings.Repeat("y", (1<<20)+1)})
	want(t, r, http.StatusCreated)
	var c skills.ImportCreated
	r.json(t, &c)
	if a := byResult(c.Report)["a"]; a.Result != "invalid" || a.Reason == nil || !strings.Contains(*a.Reason, "over 1 MB") {
		t.Fatalf("1 MB file: %+v", a)
	}
	many := map[string]string{"f/m/SKILL.md": skillDoc("m", "M.")}
	for i := 0; i < 101; i++ {
		many[fmt.Sprintf("f/m/ref/%03d.md", i)] = "x"
	}
	r = e.importFolder(tn, &tn.manager, many)
	want(t, r, http.StatusCreated)
	r.json(t, &c)
	if m := byResult(c.Report)["m"]; m.Result != "invalid" || !strings.Contains(*m.Reason, "at most 100") {
		t.Fatalf("101 files: %+v", m)
	}
	lots := map[string]string{}
	for i := 0; i < 501; i++ {
		slug := fmt.Sprintf("s%04d", i)
		lots["f/"+slug+"/SKILL.md"] = skillDoc(slug, "S.")
	}
	wantErr(t, e.importFolder(tn, &tn.manager, lots), http.StatusBadRequest, "too_many_skills")
	for _, bad := range []string{"../x/SKILL.md", "/abs/SKILL.md", "a/../../SKILL.md"} {
		wantErr(t, e.importFolder(tn, &tn.manager, map[string]string{bad: skillDoc("x", "x")}), http.StatusBadRequest, "invalid_path")
	}
	wantErr(t, e.importFolder(tn, &tn.manager, map[string]string{"f/readme.md": "no skills here"}), http.StatusBadRequest, "nothing_to_import")
	wantErr(t, e.importFolder(tn, &tn.member, map[string]string{"f/a/SKILL.md": skillDoc("a", "A.")}), http.StatusForbidden, "role_required")
}

func TestImportCommitIdempotent(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("idem")
	r := e.importFolder(tn, &tn.manager, map[string]string{"f/one/SKILL.md": skillDoc("one", "One."), "f/two/SKILL.md": skillDoc("two", "Two.")})
	want(t, r, http.StatusCreated)
	var c skills.ImportCreated
	r.json(t, &c)
	var a, b skills.CommitResult
	path := api + "/skills/import/" + c.ImportID.String() + "/commit"
	e.do(http.MethodPost, path, &tn.manager, tn.ws, map[string]any{}).json(t, &a)
	e.do(http.MethodPost, path, &tn.manager, tn.ws, map[string]any{"update_changed": true}).json(t, &b)
	if a.Created != 2 || b.Created != 2 || b.Updated != 0 {
		t.Fatalf("first %+v second %+v", a, b)
	}
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 2 || e.count(`SELECT count(*) FROM fos_skill_versions WHERE workspace_id = $1`, tn.ws) != 2 {
		t.Fatal("the second commit wrote again")
	}
	// Re-importing the same folder finds both unchanged.
	r = e.importFolder(tn, &tn.manager, map[string]string{"f/one/SKILL.md": skillDoc("one", "One."), "f/two/SKILL.md": skillDoc("two", "Two.")})
	r.json(t, &c)
	if c.Report.Counts["unchanged"] != 2 {
		t.Fatalf("re-import %+v", c.Report.Counts)
	}
}

func TestImportUpdateOnlyWhenAsked(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("upd")
	e.create(tn, "changes", "Old.", "Ops", "Admin")
	before := e.get(tn, "changes").CurrentSHA
	folder := map[string]string{"f/changes/SKILL.md": skillDoc("changes", "New."), "f/changes/GROUP": "Ops/Admin\n"}
	var c skills.ImportCreated
	e.importFolder(tn, &tn.manager, folder).json(t, &c)
	if byResult(c.Report)["changes"].Result != "update" {
		t.Fatalf("report %+v", c.Report.Skills)
	}
	var res skills.CommitResult
	e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{"update_changed": false}).json(t, &res)
	if res.Updated != 0 || res.Skipped != 1 || e.get(tn, "changes").CurrentSHA != before {
		t.Fatalf("updated without the switch: %+v", res)
	}
	e.importFolder(tn, &tn.manager, folder).json(t, &c)
	e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{"update_changed": true}).json(t, &res)
	if res.Updated != 1 || e.get(tn, "changes").Description != "New." {
		t.Fatalf("not updated with the switch: %+v", res)
	}
}

func TestImportExpired410(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("expired")
	var c skills.ImportCreated
	e.importFolder(tn, &tn.manager, map[string]string{"f/late/SKILL.md": skillDoc("late", "Late.")}).json(t, &c)
	e.advance(time.Hour + time.Second)
	msg := wantErr(t, e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{}), http.StatusGone, "import_expired")
	if !strings.Contains(msg, "Run the import again") {
		t.Fatalf("message %q", msg)
	}
	wantErr(t, e.do(http.MethodPost, api+"/skills/import/"+c.ImportID.String()+"/commit", &tn.manager, tn.ws, map[string]any{}), http.StatusGone, "import_expired")
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 0 {
		t.Fatal("an expired import wrote")
	}
	if strings.Contains(strings.Join(e.files(), ","), "import-"+c.ImportID.String()) {
		t.Fatal("the expired upload is still stored")
	}
}
