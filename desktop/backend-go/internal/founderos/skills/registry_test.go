package skills_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/skills"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"gopkg.in/yaml.v3"
)

// M08-B03: the registry service.

func TestCreateIsOneWrite(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("onewrite")
	acts := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'skills'`, tn.ws)
	files := len(e.files())
	sk := e.create(tn, "Weekly Update", "Write the weekly investor update from CRM numbers.", "Fundraising", "Updates")
	if sk.Slug != "weekly-update" || sk.Status != "draft" || sk.Domain != "Fundraising" || sk.Group != "Updates" || len(sk.CurrentSHA) != 64 || sk.Version != sk.CurrentSHA[:12] {
		t.Fatalf("created %+v", sk.SkillSummary)
	}
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 1 || e.count(`SELECT count(*) FROM fos_skill_versions WHERE workspace_id = $1`, tn.ws) != 1 {
		t.Fatal("not exactly one skill and one version")
	}
	if got := len(e.files()) - files; got != 2 {
		t.Fatalf("%d files stored, want SKILL.md and GROUP", got)
	}
	if !strings.Contains(sk.Body, "name: weekly-update") || !strings.HasSuffix(strings.TrimSpace(sk.Body), skills.DraftLine) {
		t.Fatalf("draft body:\n%s", sk.Body)
	}
	paths := []string{}
	for _, f := range sk.Files {
		paths = append(paths, f.Path)
	}
	if strings.Join(paths, ",") != "GROUP,SKILL.md" {
		t.Fatalf("files %v", paths)
	}
	// created plus indexed (the oe fake answers inline in tests)
	if got := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'skills' AND type = 'skills.created'`, tn.ws); got != 1 {
		t.Fatalf("%d created rows", got)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'skills'`, tn.ws)-acts > 2 {
		t.Fatal("create wrote more than its activity and the index outcome")
	}
	// Validation answers before any write.
	before := len(e.files())
	for _, c := range []struct {
		body map[string]any
		code string
	}{
		{map[string]any{"name": "!!!", "description": "x", "domain": "A", "group": "B"}, "invalid_name"},
		{map[string]any{"name": "ok-name", "description": "  ", "domain": "A", "group": "B"}, "description_required"},
		{map[string]any{"name": "ok-name", "description": "x", "domain": "", "group": "B"}, "placement_required"},
		{map[string]any{"name": "ok-name", "description": "x", "domain": "A/B", "group": "C"}, "placement_required"},
	} {
		wantErr(t, e.do(http.MethodPost, api+"/skills", &tn.manager, tn.ws, c.body), http.StatusBadRequest, c.code)
	}
	if len(e.files()) != before || e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 1 {
		t.Fatal("a refused create wrote something")
	}
}

func TestCreateCollision409(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("collide")
	e.create(tn, "brand-voice", "Write in the brand voice.", "Marketing", "Voice")
	msg := wantErr(t, e.do(http.MethodPost, api+"/skills", &tn.manager, tn.ws, map[string]any{"name": "Brand Voice", "description": "Again.", "domain": "M", "group": "V"}), http.StatusConflict, "skill_exists")
	if msg != `a skill named "brand-voice" already exists` {
		t.Fatalf("message %q", msg)
	}
	if e.count(`SELECT count(*) FROM fos_skills WHERE workspace_id = $1`, tn.ws) != 1 {
		t.Fatal("the collision wrote a row")
	}
}

func TestStaleVersion409(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("stale")
	sk := e.create(tn, "stale-one", "First description.", "Ops", "Admin")
	first := sk.CurrentSHA
	r := e.putBody(tn, sk.Slug, skillDoc("stale-one", "Second description."), first)
	want(t, r, http.StatusOK)
	var v2 skills.Skill
	r.json(t, &v2)
	if v2.CurrentSHA == first || v2.Description != "Second description." || r.hdr.Get("ETag") != `"`+v2.CurrentSHA+`"` {
		t.Fatalf("v2 %+v etag %s", v2.SkillSummary, r.hdr.Get("ETag"))
	}
	// GROUP carried over into the new version.
	if v2.Domain != "Ops" || len(v2.Files) != 2 {
		t.Fatalf("placement or files lost: %+v %v", v2.SkillSummary, v2.Files)
	}
	msg := wantErr(t, e.putBody(tn, sk.Slug, skillDoc("stale-one", "Third."), first), http.StatusConflict, "stale_version")
	if msg != skills.StaleVersionMsg {
		t.Fatalf("message %q", msg)
	}
	wantErr(t, e.putBody(tn, sk.Slug, skillDoc("renamed", "Third."), v2.CurrentSHA), http.StatusBadRequest, "invalid_frontmatter")
	wantErr(t, e.putBody(tn, sk.Slug, "no frontmatter", v2.CurrentSHA), http.StatusBadRequest, "invalid_frontmatter")
	wantErr(t, e.do(http.MethodPut, api+"/skills/"+sk.Slug+"/body", &tn.manager, tn.ws, map[string]any{"body": "x"}), http.StatusBadRequest, "if_match_required")
	want(t, e.putBody(tn, sk.Slug, skillDoc("stale-one", strings.Repeat("x", 10))+strings.Repeat("y", 210<<10), v2.CurrentSHA), http.StatusRequestEntityTooLarge)
	if n := e.count(`SELECT count(*) FROM fos_skill_versions WHERE skill_id = $1`, sk.ID); n != 2 {
		t.Fatalf("%d versions, want 2", n)
	}
}

func TestSameShaNoNewVersion(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("samesha")
	sk := e.create(tn, "same-sha", "Same.", "Ops", "Admin")
	r := e.putBody(tn, sk.Slug, sk.Body, sk.CurrentSHA)
	want(t, r, http.StatusOK)
	var out skills.Skill
	r.json(t, &out)
	if out.CurrentSHA != sk.CurrentSHA || e.count(`SELECT count(*) FROM fos_skill_versions WHERE skill_id = $1`, sk.ID) != 1 {
		t.Fatal("an identical save made a version")
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'skills.version_added'`, tn.ws) != 0 {
		t.Fatal("an identical save wrote activity")
	}
}

func TestStorageKeyStaysInside(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("keys")
	sk := e.create(tn, "keys-skill", "Keys.", "Ops", "Admin")
	for _, f := range e.files() {
		if !strings.HasPrefix(f, tn.ws.String()+"/skills/"+sk.ID.String()+"/") {
			t.Fatalf("a file sits outside the skill's folder: %s", f)
		}
	}
	var keys []string
	rows, _ := e.pool.Query(t.Context(), `SELECT f->>'storage_key' FROM fos_skill_versions, jsonb_array_elements(files) f WHERE skill_id = $1`, sk.ID)
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		keys = append(keys, k)
	}
	rows.Close()
	for _, k := range keys {
		p, err := storage.ParseKey(k)
		if err != nil || p.WorkspaceID != tn.ws || p.Module != "skills" || p.ID != sk.ID.String() {
			t.Fatalf("key %s: %+v %v", k, p, err)
		}
	}
	for _, bad := range []string{"../escape.md", "/abs.md", "a/../../x", "ok\\no"} {
		r := e.do(http.MethodPut, api+"/skills/"+sk.Slug+"/body", &tn.manager, tn.ws, map[string]any{"body": sk.Body + "\nmore\n",
			"files": []map[string]any{{"path": bad, "content_base64": "eA=="}}}, map[string]string{"If-Match": sk.CurrentSHA})
		wantErr(t, r, http.StatusBadRequest, "invalid_path")
	}
	// A legal extra file lands inside too, and the version lists it.
	r := e.do(http.MethodPut, api+"/skills/"+sk.Slug+"/body", &tn.manager, tn.ws, map[string]any{"body": sk.Body + "\nmore\n",
		"files": []map[string]any{{"path": "ref/notes.md", "content_base64": "aGVsbG8="}}}, map[string]string{"If-Match": sk.CurrentSHA})
	want(t, r, http.StatusOK)
	for _, f := range e.files() {
		if !strings.HasPrefix(f, tn.ws.String()+"/skills/") {
			t.Fatalf("outside: %s", f)
		}
	}
	c := e.do(http.MethodGet, api+"/skills/"+sk.Slug+"/files/content?path=ref/notes.md", &tn.member, tn.ws, nil)
	want(t, c, http.StatusOK)
	if !strings.Contains(string(c.body), `"content":"hello"`) {
		t.Fatalf("content %s", c.body)
	}
	wantErr(t, e.do(http.MethodGet, api+"/skills/"+sk.Slug+"/files/content?path=../SKILL.md", &tn.member, tn.ws, nil), http.StatusNotFound, "not_found")
}

func TestDescriptionJSONQuoted(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("quoted")
	desc := `"Leading quote": with a colon: and # a hash`
	sk := e.create(tn, "quoted-skill", desc, "Ops", "Admin")
	if !strings.Contains(sk.Body, "description: \"\\\"Leading quote\\\": with a colon: and # a hash\"") {
		t.Fatalf("not JSON-quoted:\n%s", sk.Body)
	}
	var fm map[string]any
	head := strings.SplitN(sk.Body, "---\n", 3)[1]
	if err := yaml.Unmarshal([]byte(head), &fm); err != nil || fm["description"] != desc {
		t.Fatalf("YAML read %v %q", err, fm["description"])
	}
	if sk.Description != desc {
		t.Fatalf("row description %q", sk.Description)
	}
}

func TestPatchPlacementAndArchive(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("patch")
	sk := e.create(tn, "patch-me", "Patch me.", "Ops", "Admin")
	r := e.do(http.MethodPatch, api+"/skills/"+sk.Slug, &tn.manager, tn.ws, map[string]any{"domain": "Sales", "description": "Patched: yes", "status": "live"})
	want(t, r, http.StatusOK)
	var out skills.Skill
	r.json(t, &out)
	if out.Domain != "Sales" || out.Group != "Admin" || out.Description != "Patched: yes" || out.Status != "live" || out.CurrentSHA == sk.CurrentSHA {
		t.Fatalf("patched %+v", out.SkillSummary)
	}
	wantErr(t, e.do(http.MethodPatch, api+"/skills/"+sk.Slug, &tn.manager, tn.ws, map[string]any{"status": "archived"}), http.StatusForbidden, "role_required")
	want(t, e.do(http.MethodPatch, api+"/skills/"+sk.Slug, &tn.admin, tn.ws, map[string]any{"status": "archived"}), http.StatusOK)
	wantErr(t, e.putBody(tn, sk.Slug, skillDoc("patch-me", "x"), out.CurrentSHA), http.StatusConflict, "archived")
	var list struct {
		Items []skills.SkillSummary `json:"items"`
	}
	e.do(http.MethodGet, api+"/skills", &tn.member, tn.ws, nil).json(t, &list)
	if len(list.Items) != 0 {
		t.Fatal("an archived skill is listed by default")
	}
	want(t, e.do(http.MethodPatch, api+"/skills/"+sk.Slug, &tn.admin, tn.ws, map[string]any{"status": "live"}), http.StatusOK)
}

// M08-B04: propose reads only.

func TestProposeWritesNothing(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("propose")
	e.create(tn, "cold-email", "Write cold email sequences for outbound.", "Sales", "Outbound")
	tables := []string{"fos_skills", "fos_skill_versions", "fos_agent_skills", "fos_skill_deps", "fos_skill_runs", "fos_skill_imports", "fos_activity", "fos_usage_events", "fos_idempotency"}
	before := map[string]int{}
	for _, tbl := range tables {
		before[tbl] = e.count(`SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, tn.ws)
	}
	files := strings.Join(e.files(), ",")
	calls := e.fake.Calls("/api/ingest")
	r := e.do(http.MethodPost, api+"/skills/propose", &tn.member, tn.ws, map[string]any{"description": "Draft a follow-up email sequence for outbound leads"})
	want(t, r, http.StatusOK)
	var out skills.ProposeResult
	r.json(t, &out)
	if out.Proposed.Key() != "Sales/Outbound" || out.Name == "" || out.Proposed.Path != "Sales/Outbound/"+out.Name || len(out.Alternates) > 2 {
		t.Fatalf("propose %+v", out)
	}
	for _, tbl := range tables {
		if tbl == "fos_idempotency" {
			continue // no key was sent
		}
		if got := e.count(`SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, tn.ws); got != before[tbl] {
			t.Fatalf("propose wrote to %s (%d -> %d)", tbl, before[tbl], got)
		}
	}
	if strings.Join(e.files(), ",") != files || e.fake.Calls("/api/ingest") != calls {
		t.Fatal("propose touched storage or OE")
	}
	// Empty catalogue: General / Uncategorised only.
	t2 := e.tenant("propose-empty")
	var empty skills.ProposeResult
	e.do(http.MethodPost, api+"/skills/propose", &t2.member, t2.ws, map[string]any{"description": "Summarise every sales call"}).json(t, &empty)
	if empty.Proposed.Key() != "General/Uncategorised" || len(empty.Alternates) != 0 {
		t.Fatalf("empty catalogue %+v", empty)
	}
}

func TestProposeCollisionSuggestion(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("suggest")
	desc := "Summarise sales calls into notes"
	name := skills.DeriveSkillName(desc)
	e.create(tn, name, desc, "Sales", "Calls")
	var out skills.ProposeResult
	e.do(http.MethodPost, api+"/skills/propose", &tn.member, tn.ws, map[string]any{"description": desc}).json(t, &out)
	if !out.Collision || out.Suggestion == nil || *out.Suggestion != name+"-2" {
		t.Fatalf("collision %+v", out)
	}
	e.create(tn, name+"-2", desc, "Sales", "Calls")
	e.do(http.MethodPost, api+"/skills/propose", &tn.member, tn.ws, map[string]any{"description": desc}).json(t, &out)
	if *out.Suggestion != name+"-3" {
		t.Fatalf("second suggestion %v", *out.Suggestion)
	}
}

// M08-B05: links and dependencies.

func TestLinkManyToMany(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("links")
	a1, a2 := e.agent(tn, "Writer", nil), e.agent(tn, "Editor", nil)
	s1 := e.create(tn, "voice", "Voice.", "M", "V")
	s2 := e.create(tn, "style", "Style.", "M", "V")
	for _, a := range []uuid.UUID{a1.ID, a2.ID} {
		for _, s := range []string{s1.Slug, s2.Slug} {
			e.link(tn, s, a, "")
		}
	}
	wantErr(t, e.do(http.MethodPost, api+"/skills/voice/agents", &tn.manager, tn.ws, map[string]any{"agent_id": a1.ID.String()}), http.StatusConflict, "already_linked")
	wantErr(t, e.do(http.MethodPost, api+"/skills/voice/agents", &tn.manager, tn.ws, map[string]any{"agent_id": uuid.NewString()}), http.StatusNotFound, "not_found")
	if got := e.get(tn, "voice"); len(got.UsedBy) != 2 || got.AgentsCount != 2 {
		t.Fatalf("used by %+v", got.UsedBy)
	}
	var ag struct {
		Skills []skills.AgentSkill `json:"skills"`
	}
	e.do(http.MethodGet, api+"/agents/"+a1.ID.String(), &tn.member, tn.ws, nil).json(t, &ag)
	if len(ag.Skills) != 2 || ag.Skills[0].Slug != "style" {
		t.Fatalf("agent skills %+v", ag.Skills)
	}
	var roster struct {
		Items []struct {
			ID          uuid.UUID `json:"id"`
			SkillsCount int       `json:"skills_count"`
		} `json:"items"`
	}
	e.do(http.MethodGet, api+"/agents", &tn.member, tn.ws, nil).json(t, &roster)
	for _, it := range roster.Items {
		if (it.ID == a1.ID || it.ID == a2.ID) && it.SkillsCount != 2 {
			t.Fatalf("skills_count %d", it.SkillsCount)
		}
	}
	var list struct {
		Items []skills.SkillSummary `json:"items"`
	}
	e.do(http.MethodGet, api+"/skills?agent_id="+a2.ID.String(), &tn.member, tn.ws, nil).json(t, &list)
	if len(list.Items) != 2 {
		t.Fatalf("by agent %d", len(list.Items))
	}
	want(t, e.do(http.MethodDelete, api+"/skills/voice/agents/"+a1.ID.String(), &tn.manager, tn.ws, nil), http.StatusNoContent)
	if got := e.get(tn, "voice"); len(got.UsedBy) != 1 || got.UsedBy[0].AgentID != a2.ID {
		t.Fatalf("after unlink %+v", got.UsedBy)
	}
	if e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'agents' AND type IN ('agents.skill_linked', 'agents.skill_unlinked')`, tn.ws) != 5 {
		t.Fatal("links aren't published on the agents topic")
	}
	e.do(http.MethodGet, api+"/skills?unused=true", &tn.member, tn.ws, nil).json(t, &list)
	if len(list.Items) != 0 {
		t.Fatalf("unused %d", len(list.Items))
	}
}

func TestPinnedShaServed(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("pinned")
	a := e.agent(tn, "Pinner", nil)
	sk := e.create(tn, "pin-me", "Version one.", "Ops", "Admin")
	v1 := sk.CurrentSHA
	e.link(tn, sk.Slug, a.ID, v1[:12])
	r := e.putBody(tn, sk.Slug, skillDoc("pin-me", "Version two."), v1)
	want(t, r, http.StatusOK)
	got := e.get(tn, sk.Slug)
	if got.UsedBy[0].PinnedSHA == nil || *got.UsedBy[0].PinnedSHA != v1 {
		t.Fatalf("pin %+v", got.UsedBy)
	}
	out, err := e.s.Load(tn.ctx(), a.ID, uuid.Nil, "", sk.Slug)
	if err != nil || out.Version != v1[:12] || !strings.Contains(out.Body, "Version one.") || !out.Pinned {
		t.Fatalf("pinned load %+v %v", out, err)
	}
	want(t, e.do(http.MethodDelete, api+"/skills/pin-me/agents/"+a.ID.String(), &tn.manager, tn.ws, nil), http.StatusNoContent)
	e.link(tn, sk.Slug, a.ID, "latest")
	out, _ = e.s.Load(tn.ctx(), a.ID, uuid.Nil, "", sk.Slug)
	if out.Version != got.Version || out.Pinned {
		t.Fatalf("latest load %+v", out)
	}
	wantErr(t, e.do(http.MethodPost, api+"/skills/pin-me/agents", &tn.manager, tn.ws, map[string]any{"agent_id": e.agent(tn, "Other", nil).ID.String(), "pinned_sha": strings.Repeat("0", 64)}), http.StatusBadRequest, "unknown_version")
}

func TestDependencyCycle409(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("cycle")
	for _, n := range []string{"a-skill", "b-skill", "c-skill"} {
		e.create(tn, n, n+".", "Ops", "Admin")
	}
	want(t, e.dep(tn, "a-skill", "b-skill"), http.StatusCreated)
	want(t, e.dep(tn, "b-skill", "c-skill"), http.StatusCreated)
	msg := wantErr(t, e.dep(tn, "c-skill", "a-skill"), http.StatusConflict, "dependency_cycle")
	if !strings.Contains(msg, "c-skill → a-skill → b-skill → c-skill") {
		t.Fatalf("cycle not named: %q", msg)
	}
	wantErr(t, e.dep(tn, "a-skill", "b-skill"), http.StatusConflict, "dependency_exists")
	wantErr(t, e.dep(tn, "a-skill", "a-skill"), http.StatusBadRequest, "self_dependency")
	wantErr(t, e.dep(tn, "a-skill", "nope"), http.StatusBadRequest, "unknown_skill")
	got := e.get(tn, "b-skill")
	if strings.Join(got.BuildsOn, ",") != "c-skill" || strings.Join(got.UsedIn, ",") != "a-skill" {
		t.Fatalf("lists %v %v", got.BuildsOn, got.UsedIn)
	}
	want(t, e.do(http.MethodDelete, api+"/skills/b-skill/deps/c-skill", &tn.manager, tn.ws, nil), http.StatusNoContent)
	want(t, e.dep(tn, "c-skill", "a-skill"), http.StatusCreated)
}

func TestFrontmatterDepsReplaceManualKept(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("fmdeps")
	for _, n := range []string{"top", "base-one", "base-two", "manual-base"} {
		e.create(tn, n, n+".", "Ops", "Admin")
	}
	want(t, e.dep(tn, "top", "manual-base"), http.StatusCreated)
	sk := e.get(tn, "top")
	r := e.putBody(tn, "top", skillDoc("top", "Top.", "builds_on: [base-one, missing-one]"), sk.CurrentSHA)
	want(t, r, http.StatusOK)
	got := e.get(tn, "top")
	if strings.Join(got.BuildsOn, ",") != "base-one,manual-base" {
		t.Fatalf("after v2 %v", got.BuildsOn)
	}
	if len(got.Warnings) != 1 || !strings.Contains(got.Warnings[0], "missing-one") {
		t.Fatalf("warnings %v", got.Warnings)
	}
	r = e.putBody(tn, "top", skillDoc("top", "Top.", "builds_on: [base-two]"), got.CurrentSHA)
	want(t, r, http.StatusOK)
	got = e.get(tn, "top")
	if strings.Join(got.BuildsOn, ",") != "base-two,manual-base" {
		t.Fatalf("frontmatter deps not replaced: %v", got.BuildsOn)
	}
	if e.count(`SELECT count(*) FROM fos_skill_deps WHERE skill_id = $1 AND source = 'manual'`, got.ID) != 1 {
		t.Fatal("the manual dependency was dropped")
	}
	// A frontmatter edge that closes a cycle refuses the save.
	b2 := e.get(tn, "base-two")
	wantErr(t, e.putBody(tn, "base-two", skillDoc("base-two", "Base.", "builds_on: [top]"), b2.CurrentSHA), http.StatusConflict, "dependency_cycle")
}
