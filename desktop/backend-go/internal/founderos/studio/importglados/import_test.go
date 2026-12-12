package importglados_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

var studioTables = []string{"fos_studio_styles", "fos_studio_style_versions", "fos_studio_style_sources", "fos_studio_skills", "fos_studio_skill_versions",
	"fos_studio_edits", "fos_studio_versions", "fos_studio_notes", "fos_studio_rules", "fos_studio_rule_events", "fos_studio_assets", "fos_studio_asset_uses",
	"fos_studio_ideas", "fos_studio_idea_links", "fos_studio_angle_runs", "fos_studio_entries", "fos_import_items", "fos_usage_events"}

func (e *env) snapshot() map[string]int {
	out := map[string]int{}
	for _, tb := range studioTables {
		out[tb] = e.count(tb)
	}
	return out
}

func storageFiles(t *testing.T, dir string) int {
	n := 0
	_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			n++
		}
		return nil
	})
	return n
}

// TestDryRunWritesOnlyRunRow (W09-43).
func TestDryRunWritesOnlyRunRow(t *testing.T) {
	e := newEnv(t)
	before := e.snapshot()
	rep := e.run(false, func(o *importglados.Options) { o.With = []string{"edits"} })
	if after := e.snapshot(); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Fatalf("a dry run wrote:\n%v\n%v", before, after)
	}
	if n := storageFiles(t, e.d.Config.StorageDir); n != 0 {
		t.Fatalf("a dry run stored %d files", n)
	}
	if got := e.scalar(`SELECT mode || ':' || count(*) FROM fos_import_runs WHERE workspace_id = $1 GROUP BY mode`, e.ws); got != "dry:1" {
		t.Fatalf("runs %s", got)
	}
	if got := e.scalar(`SELECT (report->>'mode') || ':' || (counts->'styles'->>'new') || ':' || (finished_at IS NOT NULL)::text FROM fos_import_runs WHERE workspace_id = $1`, e.ws); got != "dry:3:true" {
		t.Fatalf("run row %s", got)
	}
	if rep.Entities["styles"].New != 3 || rep.Media.FilesToCopy == 0 || rep.Media.Copied != 0 {
		t.Fatalf("plan %+v %+v", rep.Entities["styles"], rep.Media)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_activity WHERE workspace_id = $1 AND type = 'library.imported'`, e.ws); n != "0" {
		t.Fatal("a dry run announced an import")
	}
}

// TestDeterministicIDs (W09-42): id = uuidv5(NS_GLADOS, ws/entity/glados id).
func TestDeterministicIDs(t *testing.T) {
	want := uuid.NewSHA1(uuid.NameSpaceURL, []byte("founderos:import:glados"))
	if importglados.NSGlados != want {
		t.Fatalf("NS_GLADOS %s", importglados.NSGlados)
	}
	ws := uuid.MustParse("00000000-0000-4000-8000-000000000001")
	if got := importglados.ID(ws, "styles", "vlog"); got != uuid.NewSHA1(want, []byte(ws.String()+"/styles/vlog")) || got.Version() != 5 {
		t.Fatalf("id %s", got)
	}
	if importglados.ID(ws, "styles", "vlog") == importglados.ID(uuid.New(), "styles", "vlog") || importglados.ID(ws, "styles", "1") == importglados.ID(ws, "rules", "1") {
		t.Fatal("ids collide across workspaces or entities")
	}
	e := newEnv(t)
	e.run(true)
	if got := e.scalar(`SELECT id::text FROM fos_studio_styles WHERE workspace_id = $1 AND slug = 'vlog'`, e.ws); got != id(e.ws, "styles", "vlog") {
		t.Fatalf("style id %s", got)
	}
	if got := e.scalar(`SELECT target_id || '|' || target_table FROM fos_import_items WHERE workspace_id = $1 AND entity = 'ideas' AND source_id = '3'`, e.ws); got != id(e.ws, "ideas", "3")+"|fos_studio_ideas" {
		t.Fatalf("item %s", got)
	}
}

// TestRerunZeroWrites (W09-42): an unchanged source makes no write at all
// and bumps no updated_at; storage gets nothing new.
func TestRerunZeroWrites(t *testing.T) {
	e := newEnv(t)
	with := func(o *importglados.Options) { o.With = []string{"edits"} }
	e.run(true, with)
	stamp := func() string {
		return e.scalar(`SELECT concat_ws('|', (SELECT max(updated_at)::text FROM fos_studio_styles WHERE workspace_id = $1), (SELECT max(updated_at)::text FROM fos_studio_ideas WHERE workspace_id = $1),
			(SELECT max(updated_at)::text FROM fos_studio_assets WHERE workspace_id = $1), (SELECT max(updated_at)::text FROM fos_studio_rules WHERE workspace_id = $1),
			(SELECT max(updated_at)::text FROM fos_studio_edits WHERE workspace_id = $1), (SELECT max(imported_at)::text FROM fos_import_items WHERE workspace_id = $1),
			(SELECT max(xmin::text::bigint)::text FROM fos_studio_styles WHERE workspace_id = $1))`, e.ws)
	}
	before, rows, files := stamp(), e.snapshot(), storageFiles(t, e.d.Config.StorageDir)
	rep := e.run(true, with)
	for name, ent := range rep.Entities {
		if ent.New+ent.Update+ent.Conflict != 0 {
			t.Errorf("%s re-ran with %+v", name, ent)
		}
	}
	if after := stamp(); after != before {
		t.Fatalf("a re-run touched rows:\n%s\n%s", before, after)
	}
	if fmt.Sprint(e.snapshot()) != fmt.Sprint(rows) {
		t.Fatal("a re-run added rows")
	}
	if storageFiles(t, e.d.Config.StorageDir) != files || rep.Media.Copied != 0 || rep.Media.FilesToCopy != 0 {
		t.Fatalf("a re-run copied: %+v", rep.Media)
	}
}

// TestConflictPolicy (W09-42): a changed source over an untouched target
// updates it; both changed is a conflict kept as FounderOS has it, unless
// --prefer source.
func TestConflictPolicy(t *testing.T) {
	e := newEnv(t)
	e.run(true)
	sid := id(e.ws, "styles", "vlog")
	// GladOS changes vlog's notes; FounderOS hasn't touched it: update.
	e.source(`UPDATE glassjaw_styles SET notes = 'cold open, days, payoff' WHERE id = 'vlog'`)
	rep := e.run(true)
	if s := rep.Entities["styles"]; s.Update != 1 || s.Conflict != 0 {
		t.Fatalf("styles %+v", s)
	}
	if n := e.scalar(`SELECT notes FROM fos_studio_styles WHERE id = $1`, sid); n != "cold open, days, payoff" {
		t.Fatalf("notes %q", n)
	}
	// Both change: kept as FounderOS has it, and reported.
	e.exec(`UPDATE fos_studio_styles SET description = 'Edited in FounderOS' WHERE id = $1`, sid)
	e.source(`UPDATE glassjaw_styles SET description = 'Edited in GladOS' WHERE id = 'vlog'`)
	rep = e.run(true)
	if s := rep.Entities["styles"]; s.Conflict != 1 || s.Update != 0 || !strings.Contains(strings.Join(s.Notes, "\n"), "vlog: changed in both") {
		t.Fatalf("styles %+v", s)
	}
	if d := e.scalar(`SELECT description FROM fos_studio_styles WHERE id = $1`, sid); d != "Edited in FounderOS" {
		t.Fatalf("description %q", d)
	}
	// --prefer source takes GladOS's.
	rep = e.run(true, func(o *importglados.Options) { o.Prefer = "source" })
	if d := e.scalar(`SELECT description FROM fos_studio_styles WHERE id = $1`, sid); d != "Edited in GladOS" || rep.Entities["styles"].Conflict != 1 {
		t.Fatalf("prefer source: %q %+v", d, rep.Entities["styles"])
	}
	// A row deleted in FounderOS isn't brought back.
	iid := id(e.ws, "ideas", "4")
	e.exec(`DELETE FROM fos_studio_ideas WHERE id = $1`, iid)
	e.source(`UPDATE cc_ideas SET notes = 'changed' WHERE id = 4`)
	rep = e.run(true)
	if rep.Entities["ideas"].Skipped["deleted_in_founderos"] != 1 || e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE id = $1`, iid) != "0" {
		t.Fatalf("ideas %+v", rep.Entities["ideas"])
	}
}

// TestImportTenancy (W09-47): every write runs as fos_app under FORCE RLS in
// the run's workspace; workspace B can't read A's imported rows.
func TestImportTenancy(t *testing.T) {
	e := newEnv(t)
	e.run(true, func(o *importglados.Options) { o.With = []string{"edits"} })
	other := fostest.NewUser(t, e.pool, "imp-other")
	wsB := fostest.NewWorkspace(t, e.pool, other, "other workspace")
	app := fostest.AppFor(t, e.pool)
	visible := func(ws uuid.UUID, table string) int {
		var n int
		err := platform.WithWorkspaceTx(platform.JobScope(context.Background(), ws, "test"), app, func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM `+pgx.Identifier{table}.Sanitize()).Scan(&n)
		})
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	for _, tb := range []string{"fos_studio_styles", "fos_studio_assets", "fos_studio_ideas", "fos_studio_rules", "fos_import_items", "fos_import_runs", "fos_studio_edits"} {
		if visible(e.ws, tb) == 0 {
			t.Errorf("%s: nothing imported in A", tb)
		}
		if n := visible(wsB, tb); n != 0 {
			t.Errorf("%s: workspace B sees %d rows", tb, n)
		}
	}
	// The rows were written by fos_app with the job scope.
	if got := e.scalar(`SELECT actor || '|' || created_by FROM fos_import_runs r, fos_studio_styles s WHERE r.workspace_id = $1 AND s.workspace_id = $1 LIMIT 1`, e.ws); got != e.owner.ID+"|"+e.owner.ID {
		t.Fatalf("actor %s", got)
	}
	// Imported into B as B's owner: A's ids don't collide.
	o := e.opts(true)
	o.Workspace, o.As = wsB, other.ID
	if _, err := importglados.Run(context.Background(), e.d, o); err != nil {
		t.Fatal(err)
	}
	if visible(wsB, "fos_studio_styles") != visible(e.ws, "fos_studio_styles") {
		t.Fatal("B's import differs")
	}
}

// TestRefusesDemoWorkspace (W09-48, D23): a demo workspace is refused.
func TestRefusesDemoWorkspace(t *testing.T) {
	e := newEnv(t)
	e.run(false)
	// The real flag (W01's migration 223, CR6): fos_app can't write it, so
	// the test marks the workspace as the generator's definer would.
	e.exec(`INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, true, 'demo.generate')`, e.ws)
	before := e.count("fos_import_runs")
	_, err := importglados.Run(context.Background(), e.d, e.opts(true))
	if !errors.Is(err, importglados.ErrRefused) || !strings.Contains(err.Error(), "demo") {
		t.Fatalf("demo workspace: %v", err)
	}
	if e.count("fos_import_runs") != before || e.count("fos_studio_styles") != 0 {
		t.Fatal("a refused run wrote")
	}
}

// TestSkillsMirrorOnce (W09-49, D22): the import writes the skill versions
// always and the mirror only when no worker has synced one, marked import.
func TestSkillsMirrorOnce(t *testing.T) {
	e := newEnv(t)
	e.run(true)
	if got := e.scalar(`SELECT string_agg(slug || ':' || origin || ':' || coalesce(removed_at::text, '-'), ',' ORDER BY slug) FROM fos_studio_skills WHERE workspace_id = $1`, e.ws); !strings.HasPrefix(got, "brody-dialogue-cut:import:-,old-skill:import:2026") {
		t.Fatalf("mirror %s", got)
	}
	// The mirror's versions plus the trained style's v2 snapshot (its folder hash).
	if got := e.scalar(`SELECT string_agg(slug, ',' ORDER BY slug) FROM fos_studio_skill_versions WHERE workspace_id = $1`, e.ws); got != "brody-dialogue-cut,old-skill,talking-head-reel" {
		t.Fatalf("versions %s", got)
	}
	snap := e.scalar(`SELECT version FROM fos_studio_skill_versions WHERE workspace_id = $1 AND slug = 'talking-head-reel'`, e.ws)
	if pin := e.scalar(`SELECT skill_version FROM fos_studio_style_versions WHERE style_id = $1 AND number = 2`, id(e.ws, "styles", "talking-head-reel")); pin != snap || len(snap) != 12 {
		t.Fatalf("pin %s snapshot %s", pin, snap)
	}
	if body := e.scalar(`SELECT body FROM fos_studio_skill_versions WHERE workspace_id = $1 AND slug = 'talking-head-reel'`, e.ws); !strings.HasPrefix(body, "# Talking head reel") {
		t.Fatalf("snapshot body %q", body)
	}
	// A worker sync takes over: the next import leaves the mirror alone.
	e.exec(`UPDATE fos_studio_skills SET origin = 'worker', version = 'dddddddddddd', body = 'synced' WHERE workspace_id = $1 AND slug = 'brody-dialogue-cut'`, e.ws)
	e.source(`UPDATE glassjaw_skills SET version = 'eeeeeeeeeeee', body = '# newer in GladOS' WHERE slug = 'brody-dialogue-cut'`)
	rep := e.run(true)
	if got := e.scalar(`SELECT origin || ':' || version || ':' || body FROM fos_studio_skills WHERE workspace_id = $1 AND slug = 'brody-dialogue-cut'`, e.ws); got != "worker:dddddddddddd:synced" {
		t.Fatalf("the import overwrote the worker's mirror: %s", got)
	}
	if !strings.Contains(strings.Join(rep.Entities["skills"].Notes, " "), "worker-synced") {
		t.Fatalf("notes %v", rep.Entities["skills"].Notes)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_skill_versions WHERE workspace_id = $1 AND slug = 'brody-dialogue-cut'`, e.ws); n != "2" {
		t.Fatalf("the new version wasn't kept: %s", n)
	}
}

// TestImportEmitsEvent (W09-50): an applied run emits one library.imported
// on the studio topic with its counts; the run is readable by admins.
func TestImportEmitsEvent(t *testing.T) {
	e := newEnv(t)
	rep := e.run(true)
	got := e.scalar(`SELECT count(*)::text || '|' || max(topic) || '|' || max(subject_id) || '|' || max((data->'counts'->'styles'->>'new')) FROM fos_activity WHERE workspace_id = $1 AND type = 'library.imported'`, e.ws)
	if got != "1|studio|"+rep.RunID+"|3" {
		t.Fatalf("event %s", got)
	}
	e.run(true)
	if n := e.scalar(`SELECT count(*)::text FROM fos_activity WHERE workspace_id = $1 AND type = 'library.imported'`, e.ws); n != "2" {
		t.Fatalf("%s events after two applies", n)
	}
}

// TestEditsImport (W09-51): --with edits maps stages, handoffs and note
// statuses, links Finals to Drive, sets aside stale edits and counts what
// lands in Needs you.
func TestEditsImport(t *testing.T) {
	e := newEnv(t)
	rep := e.run(false)
	if rep.Edits != nil || rep.Entities["edits"] != nil {
		t.Fatal("edits imported without --with edits")
	}
	with := func(o *importglados.Options) { o.With = []string{"edits"} }
	rep = e.run(false, with)
	if rep.Edits == nil || rep.Edits.Imported != 3 || rep.Edits.NeedsYou != 1 || rep.Edits.SetAside != 1 || rep.Edits.AsideDays != 14 {
		t.Fatalf("forecast %+v", rep.Edits)
	}
	rep = e.run(true, with)
	got := e.scalar(`SELECT string_agg(name || ':' || stage || ':' || handoff || ':' || set_aside::text || ':' || format, ',' ORDER BY name) FROM fos_studio_edits WHERE workspace_id = $1 AND kind = 'video'`, e.ws)
	if got != "Old cut:in_edit:team:true:short-form,Posted one:posted:owner_only:false:long-form,The reel:review:owner_only:false:short-form" {
		t.Fatalf("edits %s", got)
	}
	// The Final links to Drive; the one without a Drive id is skipped and reported.
	reel := id(e.ws, "edits", "e-reel")
	if k := e.scalar(`SELECT video_key || '|' || poster_key FROM fos_studio_versions WHERE edit_id = $1`, reel); k != e.ws.String()+"/drive/1ReelFinalDriveId0000000000000001/reel-v1.mp4|"+e.ws.String()+"/drive/1ReelPosterDriveId000000000000002/reel-v1.jpg" {
		t.Fatalf("linked keys %s", k)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_versions WHERE edit_id = $1`, id(e.ws, "edits", "e-old")); n != "0" {
		t.Fatal("a Final without a Drive id imported")
	}
	found := false
	for _, f := range rep.Entities["versions"].Files {
		found = found || (f.Row == "e-old@v1" && f.Code == "missing_file" && f.Reason == "no_drive_id")
	}
	if !found {
		t.Fatalf("no no_drive_id finding: %+v", rep.Entities["versions"].Files)
	}
	notes := e.scalar(`SELECT string_agg(body || ':' || status || ':' || version || ':' || coalesce(category, '-') || ':' || (rule_id IS NOT NULL)::text || ':' || (reason IS NOT NULL)::text, ',' ORDER BY body) FROM fos_studio_notes WHERE workspace_id = $1`, e.ws)
	if notes != "Louder music:open:1:-:false:false,Swap the B-roll:cant_do:1:-:true:true,The hook drags:sent:1:pacing:false:false" {
		t.Fatalf("notes %s", notes)
	}
	// Edit-scoped rules, edit sources, calendar pieces and asset uses follow their edit.
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_rules WHERE workspace_id = $1 AND scope = 'edit' AND edit_id = $2`, e.ws, reel); n != "1" {
		t.Fatal("the edit-scoped rule didn't import")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_entries WHERE workspace_id = $1 AND edit_id = $2`, e.ws, reel); n != "1" {
		t.Fatal("the calendar piece didn't import with its edit")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_asset_uses WHERE edit_id = $1 AND asset_id = $2`, reel, id(e.ws, "assets", "a1")); n != "1" {
		t.Fatal("the asset use didn't import")
	}
	if got := e.scalar(`SELECT edit_id::text FROM fos_studio_ideas WHERE id = $1`, id(e.ws, "ideas", "5")); got != reel {
		t.Fatalf("the idea's made edit %s", got)
	}
}

// TestIdeasImport (W09-52): ideas arrive as source import with their GladOS
// id; fingerprint collisions are reported, not merged; angle runs bring
// links; calendar collisions are reported and never overwrite; bodies over
// 8,000 are reported, never cut.
func TestIdeasImport(t *testing.T) {
	e := newEnv(t)
	// FounderOS already has "Why I left the agency" and a post on 2026-12-05 slot 1.
	mine := e.scalar(`INSERT INTO fos_studio_ideas (workspace_id, title, hook) VALUES ($1, 'Why I left the agency!', 'margins') RETURNING id::text`, e.ws)
	other := e.scalar(`INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Mine on the 5th') RETURNING id::text`, e.ws)
	e.exec(`INSERT INTO fos_studio_entries (workspace_id, idea_id, day, position, platforms) VALUES ($1, $2, '2026-12-05', 1, '{instagram}')`, e.ws, other)
	rep := e.run(true)
	i1 := id(e.ws, "ideas", "1")
	got := e.scalar(`SELECT source || '|' || (captured_from->>'kind') || '|' || (captured_from->>'id') || '|' || array_to_string(platforms, ',') || '|' || day::text || '|' || pillar || '|' || length_s FROM fos_studio_ideas WHERE id = $1`, i1)
	if got != "import|glados_idea|1|instagram|2026-12-01|Lifestyle|45" {
		t.Fatalf("idea 1 %s", got)
	}
	ent := rep.Entities["ideas"]
	notes := strings.Join(ent.Notes, "\n")
	if !strings.Contains(notes, `3: the same idea as FounderOS's "Why I left the agency!"`) {
		t.Fatalf("collision not reported: %v", ent.Notes)
	}
	if e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE workspace_id = $1 AND merged_into IS NOT NULL`, e.ws) != "0" || e.scalar(`SELECT title FROM fos_studio_ideas WHERE id = $1`, mine) != "Why I left the agency!" {
		t.Fatal("a collision merged")
	}
	// The 9,000-character body: reported, not cut, not imported; the apply exits non-zero.
	if e.scalar(`SELECT count(*)::text FROM fos_studio_ideas WHERE id = $1`, id(e.ws, "ideas", "2")) != "0" || len(ent.Limits) != 1 || ent.Limits[0].Field != "body" || ent.Limits[0].Length != 9000 || !rep.Blocked() {
		t.Fatalf("long body %+v blocked=%v", ent.Limits, rep.Blocked())
	}
	// Archived keeps its time; the odd type falls back and says so.
	if got := e.scalar(`SELECT archived::text || '|' || (archived_at IS NOT NULL)::text FROM fos_studio_ideas WHERE id = $1`, id(e.ws, "ideas", "4")); got != "true|true" {
		t.Fatalf("archived %s", got)
	}
	if got := e.scalar(`SELECT type FROM fos_studio_ideas WHERE id = $1`, id(e.ws, "ideas", "6")); got != "other" {
		t.Fatalf("type %s", got)
	}
	// The angle run: 3 angles, the picked Lab idea as its index, the GladOS extras, and a link.
	run := id(e.ws, "angle_runs", "1")
	if got := e.scalar(`SELECT status || '|' || jsonb_array_length(angles) || '|' || picked || '|' || pool || '|' || hook_index || '|' || step_note || '|' || (angles->0->>'hook') FROM fos_studio_angle_runs WHERE id = $1`, run); got != "ready|3|2|40|1|Wrote 3 angles|Hook A" {
		t.Fatalf("angle run %s", got)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'angle_run' AND ref = $2`, i1, run); n != "1" {
		t.Fatal("no angle_run link")
	}
	// Calendar: idea 1 placed; idea 3's slot is taken in FounderOS, so it's reported and not written.
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_entries WHERE idea_id = $1 AND day = '2026-12-01' AND position = 1`, i1); n != "1" {
		t.Fatal("entry 1")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_entries WHERE workspace_id = $1 AND day = '2026-12-05'`, e.ws); n != "1" || e.scalar(`SELECT idea_id::text FROM fos_studio_entries WHERE workspace_id = $1 AND day = '2026-12-05'`, e.ws) != other {
		t.Fatal("an import overwrote a calendar slot")
	}
	if !strings.Contains(strings.Join(rep.Entities["entries"].Notes, "\n"), "2026-12-05 slot 1 is taken") {
		t.Fatalf("entries %v", rep.Entities["entries"].Notes)
	}
}

// TestPluginGetsGuardedSource (W09-63): a registered entity runs with the
// guarded source and the run's scope; its write attempt on the snapshot is
// refused. W04-11 registers the real usage plug-in (burn.ImportGladOS), so a
// dry run reports it ran; the fixture snapshot has no usage tables.
func TestPluginGetsGuardedSource(t *testing.T) {
	e := newEnv(t)
	rep := e.run(false)
	if rep.Plugins["usage"] != "ran" {
		t.Fatalf("plugins %v", rep.Plugins)
	}
	var writeErr, readErr error
	var scoped uuid.UUID
	var rows int
	importglados.Register("usage", func(in importglados.PluginInput) error {
		_, writeErr = in.Source.Query(in.Ctx, `DELETE FROM cc_ideas`)
		var r []importglados.Row
		r, readErr = in.Source.Query(in.Ctx, `SELECT count(*) AS n FROM cc_ideas`)
		rows = len(r)
		sc, _ := platform.ScopeFrom(in.Ctx)
		scoped = sc.WorkspaceID
		in.Report.Notes = append(in.Report.Notes, "fake usage plug-in ran")
		return in.Tx(func(ctx context.Context, tx pgx.Tx) error {
			var n int
			return tx.QueryRow(ctx, `SELECT count(*) FROM fos_import_runs`).Scan(&n)
		})
	})
	defer importglados.Unregister("usage")
	if !strings.Contains(strings.Join(importglados.DefaultOnly(), ","), "usage") {
		t.Fatal("a registered plug-in didn't join the default set")
	}
	rep = e.run(true)
	if !errors.Is(writeErr, importglados.ErrRefused) || readErr != nil || rows != 1 || scoped != e.ws || rep.Plugins["usage"] != "ran" {
		t.Fatalf("write %v read %v rows %d scope %s plugins %v", writeErr, readErr, rows, scoped, rep.Plugins)
	}
	if rep.Entities["usage"] == nil || rep.Entities["usage"].Notes[0] != "fake usage plug-in ran" {
		t.Fatal("the plug-in's report section")
	}
	src, err := importglados.Open(e.db)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	if r, _ := src.Query(context.Background(), `SELECT count(*) AS n FROM cc_ideas`); fmt.Sprint(r[0]["n"]) != "6" {
		t.Fatal("the snapshot changed")
	}
}
