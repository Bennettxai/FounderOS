package studio_test

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// ---- M02-B11 cloud provisioning ----

func (e *env) cloudEnv(bundle []byte) {
	env := e.s.EnvNow()
	env.WorkerPublicURL = "https://fos.example.test"
	env.BundleDir = e.t.TempDir()
	if bundle != nil {
		if err := os.WriteFile(filepath.Join(env.BundleDir, env.Release()+".tgz"), bundle, 0o644); err != nil {
			e.t.Fatal(err)
		}
	}
	e.s.SetEnv(env)
}

func TestProvisionNeedsConfirmWithRate(t *testing.T) {
	e := newEnv(t)
	wantErr(t, e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 1, "size": "medium"}), 503, "not_configured")
	e.cloudEnv(nil)
	r := e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 2, "size": "medium"})
	if r.status != 412 || !strings.HasPrefix(r.msg(), "2 × medium") {
		t.Fatalf("412: %s", r.raw)
	}
	e.cloud("Known medium", ptrF(100), "running")
	r = e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 2, "size": "medium"})
	if r.status != 412 || r.msg() != "2 × medium ≈ $2.00/h while running" {
		t.Fatalf("412 with a rate: %s", r.raw)
	}
	wantErr(t, e.call("POST", "/workers/cloud", e.manager, map[string]any{"count": 1, "size": "medium"}), 403, "role_required")
	wantErr(t, e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 21, "size": "medium", "confirm": true}), 400, "invalid_count")
}

func TestProvisionTokensNeverReturned(t *testing.T) {
	e := newEnv(t)
	e.cloudEnv(nil)
	r := e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 1, "preset_id": "light", "confirm": true})
	want(t, r, 201)
	if strings.Contains(r.raw, "fosw_") || strings.Contains(r.raw, "FOS_WORKER_TOKEN") {
		t.Fatalf("a token left Go: %s", r.raw)
	}
	made := r.body["made"].([]any)
	if len(made) != 1 {
		t.Fatalf("made %s", r.raw)
	}
	cid := uuid.MustParse(made[0].(map[string]any)["computer_id"].(string))
	sys := compute.SystemActor("test")
	sys.Module = studio.Module
	b, err := compute.From(e.d).Files(sys, cid).Get(e.ownerCtx(), "/workspace/.fos/secrets.env")
	if err != nil || !bytes.Contains(b, []byte("FOS_WORKER_TOKEN=fosw_")) {
		t.Fatalf("secrets file: %q %v", b, err)
	}
	if st := e.scalar(`SELECT setup_step::text FROM fos_studio_workers WHERE computer_id = $1`, cid); st != "7" {
		t.Fatalf("setup step %s", st)
	}
}

func TestBundleWrittenIn6MBPieces(t *testing.T) {
	e := newEnv(t)
	bundle := bytes.Repeat([]byte("b"), 13<<20)
	e.cloudEnv(bundle)
	r := e.call("POST", "/workers/cloud", e.owner, map[string]any{"count": 1, "size": "small", "confirm": true})
	want(t, r, 201)
	cid := uuid.MustParse(r.body["made"].([]any)[0].(map[string]any)["computer_id"].(string))
	sys := compute.SystemActor("test")
	sys.Module = studio.Module
	files := compute.From(e.d).Files(sys, cid)
	var total int
	for i, want := range []int{6 << 20, 6 << 20, 1 << 20} {
		b, err := files.Get(e.ownerCtx(), "/workspace/fos-bundle.00"+string(rune('0'+i)))
		if err != nil || len(b) != want {
			t.Fatalf("piece %d: %d bytes, %v", i, len(b), err)
		}
		total += len(b)
	}
	if total != len(bundle) {
		t.Fatalf("total %d", total)
	}
}

func TestResizeFollowsNewId(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("Resizer")
	r := e.call("POST", "/workers/"+sb.worker.String()+"/resize", e.owner, map[string]any{"size": "large"})
	wantErr(t, r, 412, "confirm_required")
	r = e.call("POST", "/workers/"+sb.worker.String()+"/resize", e.owner, map[string]any{"size": "large", "confirm": true})
	want(t, r, 200)
	w := r.body["worker"].(map[string]any)
	now := e.scalar(`SELECT computer_id::text FROM fos_studio_workers WHERE id = $1`, sb.worker)
	if w["computer_id"] != now || e.scalar(`SELECT coalesce(deleted_at::text, '') FROM fos_computers WHERE id = $1`, now) != "" {
		t.Fatalf("profile points at %s (reply %v)", now, w["computer_id"])
	}
	if (now != sb.computer.String()) != r.body["restarted"].(bool) {
		t.Fatalf("restarted %v but computer %s -> %s", r.body["restarted"], sb.computer, now)
	}
	wantErr(t, e.call("POST", "/workers/"+e.mac("Not resizable", false).worker.String()+"/resize", e.owner, map[string]any{"size": "large", "confirm": true}), 409, "wrong_kind")
}

func TestDeleteCloudNeedsApproval(t *testing.T) {
	e := newEnv(t)
	sb := e.sandbox("Doomed")
	r := e.call("DELETE", "/workers/"+sb.worker.String(), e.owner, nil)
	want(t, r, 202)
	ap := uuid.MustParse(r.body["approval_id"].(string))
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_workers WHERE id = $1`, sb.worker); n != "1" {
		t.Fatal("deleted before approval")
	}
	if st := e.scalar(`SELECT statement FROM fos_approvals WHERE id = $1`, ap); st != "Destroys Doomed and its disk." {
		t.Fatalf("loss %q", st)
	}
	if _, err := e.d.Approvals.Approve(e.userCtx(e.admin, platform.RoleAdmin), ap, ""); err != nil {
		t.Fatal(err)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_workers WHERE id = $1`, sb.worker); n != "0" {
		t.Fatalf("profile survived the approval: %s", e.scalar(`SELECT coalesce(exec_error, status) FROM fos_approvals WHERE id = $1`, ap))
	}
}

// ---- M02-B12 release gate, bundle, skills ----

func TestReleaseGateArmedOnlyWithSha(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Gate Mac", false)
	e.beat(m, []string{"edit", "render"}, "something-else", nil, false, "ffmpeg")
	j := e.job("start_edit", ptrU(e.edit("Gate cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200) // unarmed: no SHA pinned
	e.exec(`UPDATE fos_studio_jobs SET status = 'cancelled' WHERE id = $1`, j)
	e.exec(`UPDATE fos_studio_workers SET current_job_id = NULL WHERE id = $1`, m.worker)
	env := e.s.EnvNow()
	env.ShaSet = true
	e.s.SetEnv(env)
	j2 := e.job("start_edit", ptrU(e.edit("Gate cut 2", "in_edit", 0)), nil)
	if r := e.claim(m, j2); r.status != 409 || !contains(r.msg(), "failed its self-check: ffmpeg") {
		t.Fatalf("armed: %s", r.raw)
	}
	wantErr(t, e.call("GET", "/bundle", e.owner, nil), 503, "not_configured")
}

func TestBehindWorkerGetsUpdate(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Behind Mac", false)
	env := e.s.EnvNow()
	env.ShaSet = true
	e.s.SetEnv(env)
	e.beat(m, []string{"edit", "render"}, "fake-0.0.1", nil, true)
	r := e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	if r.body["update"] != studio.FakeRelease() || r.body["paused"] != true {
		t.Fatalf("poll: %s", r.raw)
	}
	e.beat(m, []string{"edit", "render"}, studio.FakeRelease(), nil, true)
	r = e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	if _, ok := r.body["update"]; ok || r.body["paused"] != false {
		t.Fatalf("current worker: %s", r.raw)
	}
}

func TestSkillsSyncVersions(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Skills Mac", false)
	sync := func(skills ...map[string]any) resp {
		return e.wcall("POST", "/studio/skills", m.token, map[string]any{"skills": skills})
	}
	sk := func(slug, ver, body string) map[string]any {
		return map[string]any{"slug": slug, "name": slug, "description": "d", "version": ver, "body": body}
	}
	r := sync(sk("captions", "aaaaaaaaaaaa", "v1"), sk("broll", "bbbbbbbbbbbb", "b1"))
	want(t, r, 200)
	if r.body["added"].(float64) != 2 {
		t.Fatalf("first sync %s", r.raw)
	}
	r = sync(sk("captions", "cccccccccccc", "v2"))
	if r.body["changed"].(float64) != 1 || r.body["removed"].(float64) != 1 || r.body["added"].(float64) != 0 {
		t.Fatalf("second sync %s", r.raw)
	}
	got := e.call("GET", "/skills/captions", e.member, nil)
	want(t, got, 200)
	if got.body["version"] != "cccccccccccc" || got.body["body"] != "v2" || len(got.body["versions"].([]any)) != 2 {
		t.Fatalf("skill %s", got.raw)
	}
	if n := len(e.call("GET", "/skills", e.member, nil).body["items"].([]any)); n != 1 {
		t.Fatalf("listed %d skills (removed ones hide)", n)
	}
	wantErr(t, sync(sk("bad slug!", "aaaaaaaaaaaa", "")), 400, "invalid_skill")
}

func TestSkillChangedFailsJob(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Skill Mac", false)
	want(t, e.wcall("POST", "/studio/skills", m.token, map[string]any{"skills": []map[string]any{{"slug": "motion", "version": "111111111111", "body": "x"}}}), 200)
	j := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, skills) VALUES ($1, 'start_edit', '[{"slug": "motion", "version": "222222222222"}]') RETURNING id`, e.ws)
	r := e.claim(m, j)
	if r.status != 409 || r.msg() != "motion changed since this was queued. Queue it again to use the new version" {
		t.Fatalf("claim: %s", r.raw)
	}
	if got := e.scalar(`SELECT status || ':' || reason FROM fos_studio_jobs WHERE id = $1`, j); !strings.HasPrefix(got, "failed:motion changed") {
		t.Fatalf("job %s", got)
	}
}

// ---- M02-B13 sources, Drive scan, dump ----

func TestDriveScanStableAfterTwoScans(t *testing.T) {
	e := newEnv(t)
	r := e.call("POST", "/sources", e.owner, map[string]any{"kind": "dump_folder", "drive_folder_id": "dumpfolder01", "name": "Phone dump"})
	want(t, r, 201)
	src := r.body["id"].(string)
	wantErr(t, e.call("POST", "/sources", e.owner, map[string]any{"kind": "dump_folder", "drive_folder_id": "dumpfolder01", "name": "Again"}), 409, "source_exists")
	e.s.FakeDrive().Add(e.ws, "dumpfolder01", "fileA000001", "IMG_0001.MOV", []byte("video"), e.clock())
	scan := func() resp { r := e.call("POST", "/sources/"+src+"/scan", e.manager, nil); want(t, r, 202); return r }
	if scan().body["added"].(float64) != 1 {
		t.Fatal("first scan added nothing")
	}
	stable := func() string {
		return e.scalar(`SELECT coalesce(stable_at::text, '') FROM fos_studio_clips WHERE drive_file_id = 'fileA000001'`)
	}
	scan() // md5 appears on the second listing: still not stable
	if stable() != "" {
		t.Fatal("stable on the scan that first saw its md5")
	}
	e.advance(11 * time.Minute)
	scan()
	if stable() == "" {
		t.Fatal("not stable after two unchanged scans 10 min apart")
	}
	e.s.FakeDrive().Remove(e.ws, "fileA000001")
	scan()
	if st := e.scalar(`SELECT dump_state FROM fos_studio_clips WHERE drive_file_id = 'fileA000001'`); st != "gone" {
		t.Fatalf("removed file reads %s", st)
	}
}

func (e *env) dumpClips(n int) (uuid.UUID, []uuid.UUID) {
	src := e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'dump_folder', 'Dump', 'dumpfolder99') RETURNING id`, e.ws)
	var ids []uuid.UUID
	for i := 0; i < n; i++ {
		ids = append(ids, e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, drive_file_id, filename, md5, dump_state, stable_at, captured_at)
			VALUES ($1, $2, 'drive', 'dfile' || $3::int::text, 'C000' || $3::int::text || '.MP4', md5($3::int::text), 'waiting', now(), '2026-11-19T20:00:00Z') RETURNING id`, e.ws, src, i))
	}
	return src, ids
}

func TestDumpNothingStable409(t *testing.T) {
	e := newEnv(t)
	src := e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'dump_folder', 'Dump', 'dumpfolder98') RETURNING id`, e.ws)
	e.exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, drive_file_id, filename, dump_state) VALUES ($1, $2, 'drive', 'half1', 'C0001.MP4', 'waiting')`, e.ws, src)
	r := e.call("POST", "/dump/plans", e.manager, map[string]any{"source_id": src})
	if r.status != 409 || r.code() != "dump_nothing_stable" || r.msg() != "Nothing has finished uploading yet" {
		t.Fatalf("plan: %s", r.raw)
	}
}

func TestDumpApplyUndo24h(t *testing.T) {
	e := newEnv(t)
	src, ids := e.dumpClips(3)
	r := e.call("POST", "/dump/plans", e.manager, map[string]any{"source_id": src})
	want(t, r, 201)
	plan := r.body["id"].(string)
	groups := r.body["body"].(map[string]any)["groups"].([]any)
	if len(groups) != 1 || groups[0].(map[string]any)["family"] != "Sony" {
		t.Fatalf("groups %v", groups)
	}
	key := groups[0].(map[string]any)["key"].(string)
	want(t, e.call("PATCH", "/dump/plans/"+plan, e.manager, map[string]any{"op": "retarget", "key": key, "title": "Austin night walk"}), 200)
	want(t, e.call("POST", "/dump/plans/"+plan+"/apply", e.manager, nil), 200)
	if got := e.scalar(`SELECT s.title || ':' || c.dump_state FROM fos_studio_clips c JOIN fos_studio_shoots s ON s.id = c.shoot_id WHERE c.id = $1`, ids[0]); got != "Austin night walk:organized" {
		t.Fatalf("applied: %s", got)
	}
	want(t, e.call("POST", "/dump/plans/"+plan+"/undo", e.manager, nil), 200)
	if got := e.scalar(`SELECT dump_state || ':' || coalesce(shoot_id::text, '') FROM fos_studio_clips WHERE id = $1`, ids[0]); got != "waiting:" {
		t.Fatalf("undone: %s", got)
	}
	r = e.call("POST", "/dump/plans", e.manager, map[string]any{"source_id": src})
	plan = r.body["id"].(string)
	want(t, e.call("POST", "/dump/plans/"+plan+"/apply", e.manager, nil), 200)
	e.advance(25 * time.Hour)
	wantErr(t, e.call("POST", "/dump/plans/"+plan+"/undo", e.manager, nil), 409, "undo_expired")
}

func TestUndoBlockedByEdit(t *testing.T) {
	e := newEnv(t)
	src, ids := e.dumpClips(2)
	r := e.call("POST", "/dump/plans", e.manager, map[string]any{"source_id": src})
	plan := r.body["id"].(string)
	want(t, e.call("POST", "/dump/plans/"+plan+"/apply", e.manager, nil), 200)
	shoot := e.id(`SELECT shoot_id FROM fos_studio_clips WHERE id = $1`, ids[0])
	ed := e.edit("Uses the shoot", "in_edit", 0)
	e.exec(`INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id) VALUES ($1, $2, $3)`, e.ws, ed, shoot)
	r = e.call("POST", "/dump/plans/"+plan+"/undo", e.manager, nil)
	if r.status != 409 || r.code() != "undo_blocked" || !strings.HasSuffix(r.msg(), "already has an edit") {
		t.Fatalf("undo: %s", r.raw)
	}
}

func TestAssignFootageMovesClips(t *testing.T) {
	e := newEnv(t)
	src, ids := e.dumpClips(3)
	sh := e.shoot("Target shoot")
	r := e.call("POST", "/shoots/"+sh.String()+"/clips", e.manager, map[string]any{"clip_ids": ids[:2]})
	want(t, r, 200)
	if r.body["moved"].(float64) != 2 {
		t.Fatalf("moved %s", r.raw)
	}
	if got := e.scalar(`SELECT dump_state FROM fos_studio_clips WHERE id = $1`, ids[0]); got != "organized" {
		t.Fatalf("state %s", got)
	}
	want(t, e.call("POST", "/dump/plans", e.manager, map[string]any{"source_id": src}), 201)
	wantErr(t, e.call("POST", "/shoots/"+sh.String()+"/clips", e.manager, map[string]any{"clip_ids": ids[2:]}), 409, "clip_in_open_plan")
	wantErr(t, e.call("POST", "/shoots/"+sh.String()+"/clips", e.member, map[string]any{"clip_ids": ids[2:]}), 403, "role_required")
}

// ---- M02-B14 index, tag, OE ----

type fixtureTagger struct {
	res func([]studio.Shot) []studio.TagResult
}

func (f fixtureTagger) Tag(_ context.Context, shots []studio.Shot, _ bool) ([]studio.TagResult, error) {
	return f.res(shots), nil
}

func TestIndexRejectsShotOver20s(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Indexer", false)
	c := e.clip(e.shoot("Index shoot"), "long.mp4")
	r := e.wcall("POST", "/studio/footage/"+c.String()+"/index", m.token, map[string]any{"probe": map[string]any{"duration_ms": 30000},
		"shots": []map[string]any{{"t_in_ms": 0, "t_out_ms": 21000, "keyframe_upload_ids": []string{}}}})
	wantErr(t, r, 400, "shot_too_long")
	kf := e.workerUpload(m, "k1.jpg", []byte("jpg"))
	r = e.wcall("POST", "/studio/footage/"+c.String()+"/index", m.token, map[string]any{"probe": map[string]any{"duration_ms": 30000, "width": 1080, "height": 1920},
		"shots":      []map[string]any{{"t_in_ms": 0, "t_out_ms": 15000, "keyframe_upload_ids": []uuid.UUID{kf, kf, kf}}, {"t_in_ms": 15000, "t_out_ms": 30000, "keyframe_upload_ids": []uuid.UUID{}}},
		"transcript": []map[string]any{{"t_in_ms": 1000, "t_out_ms": 4000, "text": "walking in Austin"}}})
	want(t, r, 200)
	shots := r.body["shots"].([]any)
	if len(shots) != 2 || shots[0].(map[string]any)["orientation"] != "portrait" || shots[0].(map[string]any)["thumb_url"] == nil {
		t.Fatalf("shots %s", r.raw)
	}
}

func TestPhotoIndexOneThumb(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Photo indexer", false)
	c := e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) VALUES ($1, $2, 'upload', 'k', 'IMG_1.jpg', 'photo') RETURNING id`, e.ws, e.source())
	thumb := e.workerUpload(m, "thumb.jpg", []byte("small"))
	r := e.wcall("POST", "/studio/footage/"+c.String()+"/index", m.token, map[string]any{"probe": map[string]any{"width": 4000, "height": 3000}, "photo": map[string]any{"thumb_upload_id": thumb}})
	want(t, r, 200)
	if r.body["photo"] == nil || r.body["photo"].(map[string]any)["thumb_url"] == nil {
		t.Fatalf("photo %s", r.raw)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_photos WHERE clip_id = $1`, c); n != "1" {
		t.Fatalf("%s photos", n)
	}
}

func TestTagRejectsOffTaxonomy(t *testing.T) {
	e := newEnv(t)
	c := e.clip(e.shoot("Tag shoot"), "C0001.MP4")
	e.exec(`UPDATE fos_studio_clips SET fps = 120, index_state = 'indexed' WHERE id = $1`, c)
	shot := e.id(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms) VALUES ($1, $2, 0, 5000) RETURNING id`, e.ws, c)
	e.s.SetTagger(fixtureTagger{res: func(s []studio.Shot) []studio.TagResult {
		return []studio.TagResult{{ShotID: s[0].ID, Caption: strings.Repeat("word ", 20), Setting: "on the moon", TimeOfDay: "night",
			Activity: []string{"walking", "juggling"}, ShotType: []string{"wide"}, Energy: "calm"}}
	}})
	if err := e.s.TagClip(e.jobCtx(), c); err != nil {
		t.Fatal(err)
	}
	var setting, tod *string
	var activity, shotType, suggested []string
	var caption string
	if err := e.pool.QueryRow(context.Background(), `SELECT setting, time_of_day, activity, shot_type, suggested, caption FROM fos_studio_shots WHERE id = $1`, shot).
		Scan(&setting, &tod, &activity, &shotType, &suggested, &caption); err != nil {
		t.Fatal(err)
	}
	if setting != nil || deref(tod) != "night" || strings.Join(activity, ",") != "walking" || len(strings.Fields(caption)) != 15 {
		t.Fatalf("setting %v tod %v activity %v caption %q", setting, tod, activity, caption)
	}
	if strings.Join(suggested, ",") != "activity:juggling,setting:on the moon" || !strings.Contains(strings.Join(shotType, ","), "slow motion") {
		t.Fatalf("suggested %v shot_type %v", suggested, shotType)
	}
	if st := e.scalar(`SELECT index_state FROM fos_studio_clips WHERE id = $1`, c); st != "tagged" {
		t.Fatalf("clip %s", st)
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func TestTagSpendGated(t *testing.T) {
	e := newEnv(t)
	c := e.clip(e.shoot("Gated shoot"), "C0002.MP4")
	e.exec(`UPDATE fos_studio_clips SET index_state = 'indexed' WHERE id = $1`, c)
	e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, transcript) VALUES ($1, $2, 0, 5000, 'hello')`, e.ws, c)
	// The llm budget is already spent past its hard cap (the stub's own calls
	// cost 0, so the gate trips on what was spent before).
	e.exec(`INSERT INTO fos_usage_events (workspace_id, kind, unit, quantity, cost_cents) VALUES ($1, 'llm', 'tokens', 1, 500)`, e.ws)
	e.exec(`INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, hard_stop) VALUES ($1, 'kind', 'llm', 100, true)`, e.ws)
	err := e.s.TagClip(e.jobCtx(), c)
	if err == nil || platform.AsError(err).Code != "budget_exceeded" {
		t.Fatalf("tagging past a hard-stop llm budget: %v", err)
	}
	if got := e.scalar(`SELECT index_state || ':' || coalesce(index_error, '') FROM fos_studio_clips WHERE id = $1`, c); !strings.HasPrefix(got, "indexed:Tagging parked") {
		t.Fatalf("clip %s", got)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_shots WHERE clip_id = $1 AND tagged_at IS NOT NULL`, c); n != "0" {
		t.Fatal("a refused call saved tags")
	}
}

// Real bad output still parks with a reason: a reply that records tags in
// the wrong shape (here forced through the stub's trigger) never saves.
func TestTagUnreadableReplyParks(t *testing.T) {
	e := newEnv(t)
	c := e.clip(e.shoot("Prose shoot"), "C0003.MP4")
	e.exec(`UPDATE fos_studio_clips SET index_state = 'indexed' WHERE id = $1`, c)
	e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, transcript) VALUES ($1, $2, 0, 5000, $3)`, e.ws, c,
		`[[tool:record_shot_tags {"shots":[{"bogus":1}]}]]`)
	if err := e.s.TagClip(e.jobCtx(), c); err == nil {
		t.Fatal("an unreadable reply tagged the clip")
	}
	if got := e.scalar(`SELECT index_state || ':' || index_error FROM fos_studio_clips WHERE id = $1`, c); got != "indexed:Tagging parked: The model's tags weren't readable (not the tag shape), so the shots stay untagged." {
		t.Fatalf("clip %q", got)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_shots WHERE clip_id = $1 AND tagged_at IS NOT NULL`, c); n != "0" {
		t.Fatal("a bad reply saved tags")
	}
}

// fos-studio-tag end to end on the stub: the indexer lands a clip with its
// contact sheet, tagging asks for structured output and the stub answers
// with its fixture, the clip goes to the footage index (the OE fake), and
// studio_search_footage finds the shot by its tags.
func TestIndexTagIngestSearch(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Index Mac", false)
	c := e.clip(e.shoot("Austin Nov 19"), "C4934.MP4")
	sheet := e.workerUpload(m, "sheet-000.jpg", []byte("jpg"))
	body := map[string]any{"probe": map[string]any{"duration_ms": 16000, "width": 1920, "height": 1080},
		"shots":            []map[string]any{{"t_in_ms": 0, "t_out_ms": 4000}, {"t_in_ms": 4000, "t_out_ms": 8000}, {"t_in_ms": 8000, "t_out_ms": 12000}, {"t_in_ms": 12000, "t_out_ms": 16000}},
		"transcript":       []map[string]any{{"t_in_ms": 500, "t_out_ms": 3000, "text": "here we go"}},
		"sheet_upload_ids": []uuid.UUID{sheet}}
	want(t, e.wcall("POST", "/studio/footage/"+c.String()+"/index", m.token, body), 200)
	if n := e.scalar(`SELECT cardinality(sheet_keys)::text FROM fos_studio_clips WHERE id = $1`, c); n != "1" {
		t.Fatalf("%s contact sheets kept, want 1", n)
	}
	if err := e.s.TagClip(e.jobCtx(), c); err != nil {
		t.Fatal(err)
	}
	if got := e.scalar(`SELECT index_state || ':' || coalesce(index_error, '') FROM fos_studio_clips WHERE id = $1`, c); got != "tagged:" {
		t.Fatalf("clip %s", got)
	}
	if got := e.scalar(`SELECT string_agg(time_of_day, ',' ORDER BY t_in_ms) FROM fos_studio_shots WHERE clip_id = $1`, c); got != "night,afternoon,golden hour,midday" {
		t.Fatalf("tags %s", got)
	}
	if st := e.scalar(`SELECT state FROM fos_studio_oe_docs WHERE clip_id = $1`, c); st != "ingested" {
		t.Fatalf("OE doc %q", st)
	}
	if n := oe.From(e.d).FakeOE.Calls("/api/ingest"); n != 1 {
		t.Fatalf("%d ingests", n)
	}
	d := e.runTool(e.owner, platform.RoleOwner, nil, "idx", "studio_search_footage", map[string]any{"tod": "night", "activity": "walking"})
	card, _ := d["card"].(map[string]any)
	items, _ := card["items"].([]any)
	if cardKind(d) != "shots" || len(items) != 1 || items[0].(map[string]any)["clip_id"] != c.String() {
		t.Fatalf("search %v", d)
	}
}

// sheetRecorder is the stub that keeps every turn it was sent.
type sheetRecorder struct {
	mu    sync.Mutex
	turns []llm.Turn
}

func (*sheetRecorder) Name() string { return "stub" }
func (*sheetRecorder) Live() bool   { return false }
func (r *sheetRecorder) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	r.mu.Lock()
	r.turns = append(r.turns, t)
	r.mu.Unlock()
	return llm.Stub{}.Complete(ctx, t, onText)
}

// fos-studio-tag sends the clip's contact sheets as image blocks with the
// structured-output call (X36): a real sheet reaches the model before the
// shot list, each shot on it names its sheet and cell, and a sheet that
// isn't an image is left out (its shot is tagged from text).
func TestTagSendsContactSheets(t *testing.T) {
	e := newEnv(t)
	rec := &sheetRecorder{}
	llm.From(e.d).UseProvider(rec)
	m := e.mac("Sheet Mac", false)
	c := e.clip(e.shoot("Sheets"), "C5000.MP4")
	var jb bytes.Buffer
	if err := jpeg.Encode(&jb, image.NewRGBA(image.Rect(0, 0, 96, 96)), nil); err != nil {
		t.Fatal(err)
	}
	good := e.workerUpload(m, "sheet-000.jpg", jb.Bytes())
	bad := e.workerUpload(m, "sheet-001.jpg", []byte("not a jpeg"))
	var shots []map[string]any
	for i := 0; i < 10; i++ {
		shots = append(shots, map[string]any{"t_in_ms": i * 1000, "t_out_ms": (i + 1) * 1000})
	}
	body := map[string]any{"probe": map[string]any{"duration_ms": 10000, "width": 1920, "height": 1080}, "shots": shots, "sheet_upload_ids": []uuid.UUID{good, bad}}
	want(t, e.wcall("POST", "/studio/footage/"+c.String()+"/index", m.token, body), 200)
	if err := e.s.TagClip(e.jobCtx(), c); err != nil {
		t.Fatal(err)
	}
	if got := e.scalar(`SELECT index_state || ':' || count(s.*) FILTER (WHERE s.tagged_at IS NOT NULL) FROM fos_studio_clips c JOIN fos_studio_shots s ON s.clip_id = c.id WHERE c.id = $1 GROUP BY c.index_state`, c); got != "tagged:10" {
		t.Fatalf("clip %s", got)
	}
	rec.mu.Lock()
	defer rec.mu.Unlock()
	if len(rec.turns) == 0 {
		t.Fatal("no model call")
	}
	content := rec.turns[0].Messages[0].Content
	if len(content) != 2 || content[0].Type != llm.BlockImage || content[0].MediaType != "image/jpeg" || !bytes.Equal(content[0].Data, jb.Bytes()) ||
		content[0].Title != "contact sheet 1" || content[1].Type != llm.BlockText {
		t.Fatalf("the tagging call sent %d blocks: %+v", len(content), content)
	}
	text := content[1].Text
	if !strings.Contains(text, "contact sheets") || strings.Count(text, "[sheet 1 cell ") != 9 || !strings.Contains(text, "[sheet 1 cell 9]") || strings.Contains(text, "[sheet 2") {
		t.Fatalf("shot list:\n%s", text)
	}
	if !strings.Contains(rec.turns[0].Tools[0].Name, "record_shot_tags") {
		t.Fatalf("tools %+v", rec.turns[0].Tools)
	}
}

func (e *env) taggedClip(caption string) uuid.UUID {
	sh := e.shoot("OE shoot")
	c := e.clip(sh, "C0100.MP4")
	e.exec(`UPDATE fos_studio_clips SET index_state = 'tagged' WHERE id = $1`, c)
	e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, caption, time_of_day, search_text, tagged_at) VALUES ($1, $2, 0, 4000, $3, 'night', $3, now())`, e.ws, c, caption)
	return c
}

func TestOEIngestOncePerContentSha(t *testing.T) {
	e := newEnv(t)
	c := e.taggedClip("Brody walks at night")
	for i, wantSent := range []bool{true, false} {
		sent, err := e.s.IngestOE(e.ownerCtx(), c)
		if err != nil || sent != wantSent {
			t.Fatalf("ingest %d: sent %v err %v", i, sent, err)
		}
	}
	e.exec(`UPDATE fos_studio_shots SET caption = 'Brody runs at night' WHERE clip_id = $1`, c)
	if sent, err := e.s.IngestOE(e.ownerCtx(), c); err != nil || !sent {
		t.Fatalf("changed content: %v %v", sent, err)
	}
	if n := oe.From(e.d).FakeOE.Calls("/api/ingest"); n != 2 {
		t.Fatalf("%d ingests", n)
	}
}

func TestFootageLevelPerSource(t *testing.T) {
	e := newEnv(t)
	e.taggedClip("Indexed")
	files := e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'drive_folder', 'Untagged', 'folderlevel1') RETURNING id`, e.ws)
	e.exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, drive_file_id, filename) VALUES ($1, $2, 'drive', 'lv1', 'a.mp4')`, e.ws, files)
	levels := func() map[string]string {
		r := e.call("GET", "/status", e.member, nil)
		out := map[string]string{}
		for _, x := range r.body["footage"].(map[string]any)["by_source"].([]any) {
			m := x.(map[string]any)
			out[m["name"].(string)] = m["level"].(string)
		}
		return out
	}
	if l := levels(); l["Uploads"] != "index" || l["Untagged"] != "files" {
		t.Fatalf("levels %v", l)
	}
	want(t, e.call("PATCH", "/settings", e.owner, map[string]any{"index_footage": false}), 200)
	if l := levels(); l["Uploads"] != "files" {
		t.Fatalf("index off: %v", l)
	}
}

// ---- M02-B15 search ----

func TestSearchFacetsExact(t *testing.T) {
	e := newEnv(t)
	c := e.clip(e.shoot("Austin"), "C1.MP4")
	e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, caption, time_of_day, setting, activity, shot_type, search_text)
		VALUES ($1, $2, 0, 5000, 'Brody walking downtown', 'night', 'outdoor', '{walking}', '{wide}', 'Brody walking downtown night'),
		       ($1, $2, 5000, 9000, 'Coffee at the cafe', 'morning', 'indoor', '{drinking}', '{close-up}', 'coffee cafe morning')`, e.ws, c)
	r := e.call("GET", "/footage/search?time_of_day=night&shot_type=wide", e.manager, nil)
	want(t, r, 200)
	items := r.body["items"].([]any)
	if len(items) != 1 || r.body["mode"] != "keyword" {
		t.Fatalf("facets: %s", r.raw)
	}
	it := items[0].(map[string]any)
	if it["edl_clip"].(map[string]any)["src"] != c.String() || it["edl_clip"].(map[string]any)["out"].(float64) != 5 {
		t.Fatalf("edl_clip %v", it["edl_clip"])
	}
	r = e.call("GET", "/footage/search?q=coffee", e.manager, nil)
	if n := len(r.body["items"].([]any)); n != 1 {
		t.Fatalf("text: %d", n)
	}
}

func TestSearchRRF(t *testing.T) {
	e := newEnv(t)
	c := e.taggedClip("Drone over the lake")
	e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, caption, search_text, tagged_at) VALUES ($1, $2, 4000, 8000, 'Sunset pier', 'Sunset pier', now())`, e.ws, c)
	if _, err := e.s.IngestOE(e.ownerCtx(), c); err != nil {
		t.Fatal(err)
	}
	r := e.call("GET", "/footage/search?q=drone&semantic=1", e.manager, nil)
	want(t, r, 200)
	if r.body["mode"] != "hybrid" || len(r.body["items"].([]any)) != 2 {
		t.Fatalf("fused: %s", r.raw)
	}
	first := r.body["items"].([]any)[0].(map[string]any)
	if first["caption"] != "Drone over the lake" {
		t.Fatalf("the shot both lists rank should lead: %v", first["caption"])
	}
}

func TestSearchKeywordWhenOEDown(t *testing.T) {
	e := newEnv(t)
	e.taggedClip("Drone shot")
	oe.From(e.d).FakeOE.FailRoute("/api/search", 500)
	r := e.call("GET", "/footage/search?q=drone&semantic=1", e.manager, nil)
	want(t, r, 200)
	if r.body["mode"] != "keyword" || len(r.body["items"].([]any)) != 1 {
		t.Fatalf("down: %s", r.raw)
	}
}

func TestPhotoSearchFacets(t *testing.T) {
	e := newEnv(t)
	src := e.source()
	for _, x := range []struct{ setting, caption string }{{"outdoor", "Beach at dusk"}, {"indoor", "Studio desk"}} {
		c := e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) VALUES ($1, $2, 'upload', 'k', 'p.jpg', 'photo') RETURNING id`, e.ws, src)
		e.exec(`INSERT INTO fos_studio_photos (workspace_id, clip_id, setting, caption, search_text) VALUES ($1, $2, $3, $4, $4)`, e.ws, c, x.setting, x.caption)
	}
	r := e.call("GET", "/photos/search?setting=outdoor", e.manager, nil)
	want(t, r, 200)
	if items := r.body["items"].([]any); len(items) != 1 || items[0].(map[string]any)["caption"] != "Beach at dusk" {
		t.Fatalf("photos %s", r.raw)
	}
}

// ---- M02-B16 library ----

func TestStyleLifecycle(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Trainer", false)
	r := e.call("POST", "/styles/train", e.manager, map[string]any{"purpose": "Fast cuts with bold captions", "test_footage": "talking", "worker_id": m.worker,
		"sources": []map[string]any{{"kind": "link", "url": "https://www.instagram.com/reel/abc"}}})
	want(t, r, 201)
	style, job := r.body["style_id"].(string), uuid.MustParse(r.body["job_id"].(string))
	want(t, e.claim(m, job), 200)
	demo := e.edit("Demo", "review", 1)
	want(t, e.wcall("POST", "/studio/styles/"+style+"/demo", m.token, map[string]any{"version": 1, "edit_id": demo, "gate_report": map[string]any{"ok": true}}), 200)
	st := func() string { return e.scalar(`SELECT status FROM fos_studio_styles WHERE id = $1`, style) }
	if st() != "review" {
		t.Fatalf("after demo %s", st())
	}
	wantErr(t, e.call("POST", "/styles/"+style+"/approve", e.manager, nil), 403, "role_required")
	want(t, e.call("POST", "/styles/"+style+"/approve", e.admin, nil), 200)
	wantErr(t, e.call("POST", "/styles/"+style+"/approve", e.admin, nil), 409, "style_not_in_review")
	want(t, e.call("POST", "/styles/"+style+"/archive", e.admin, nil), 200)
	want(t, e.call("POST", "/styles/"+style+"/restore", e.admin, nil), 200)
	if st() != "ready" {
		t.Fatalf("restored %s", st())
	}
	r = e.call("POST", "/styles/"+style+"/versions/1/reject", e.admin, map[string]any{"lines": []string{"Captions too small", "Too many zooms"}})
	want(t, r, 200)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_rules WHERE style_id = $1 AND source = 'reject'`, style); n != "2" {
		t.Fatalf("%s reject rules", n)
	}
	if e.scalar(`SELECT kind FROM fos_studio_edits WHERE id = $1`, demo) != "style_demo" {
		t.Fatal("demo edit not hidden as style_demo")
	}
}

func TestSourceHostAllowList(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Host trainer", false)
	wantErr(t, e.call("POST", "/styles/train", e.manager, map[string]any{"purpose": "Something good here", "test_footage": "both", "worker_id": m.worker,
		"sources": []map[string]any{{"kind": "link", "url": "https://evil.example.com/v.mp4"}}}), 400, "source_host_not_allowed")
	want(t, e.call("POST", "/styles/train", e.manager, map[string]any{"purpose": "Something good here", "test_footage": "both", "worker_id": m.worker,
		"sources": []map[string]any{{"kind": "link", "url": "https://youtu.be/xyz"}}}), 201)
}

func TestStyleOver3h409(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Long trainer", false)
	sources := []map[string]any{}
	for i := 0; i < 13; i++ {
		ed := e.edit("Long source", "approved", 0)
		e.exec(`INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, duration_s) VALUES ($1, $2, 1, 'k', 900)`, e.ws, ed)
		sources = append(sources, map[string]any{"kind": "edit", "edit_id": ed})
	}
	wantErr(t, e.call("POST", "/styles/train", e.manager, map[string]any{"purpose": "Three hours plus", "test_footage": "faceless", "worker_id": m.worker, "sources": sources}), 409, "style_over_3h")
}

func TestRuleSuggestedAtTwoEdits(t *testing.T) {
	e := newEnv(t)
	a, b := e.edit("A", "review", 1), e.edit("B", "review", 1)
	want(t, e.call("POST", "/edits/"+a.String()+"/notes", e.owner, map[string]any{"body": "too slow", "lesson": "Cut dead air!"}), 201)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_rules WHERE status = 'suggested' AND workspace_id = $1`, e.ws); n != "0" {
		t.Fatal("suggested after one edit")
	}
	want(t, e.call("POST", "/edits/"+b.String()+"/notes", e.owner, map[string]any{"body": "slow again", "lesson": "cut dead air"}), 201)
	if got := e.scalar(`SELECT status || ':' || seen_count FROM fos_studio_rules WHERE source = 'note' AND workspace_id = $1`, e.ws); got != "suggested:2" {
		t.Fatalf("rule %s", got)
	}
	id := e.scalar(`SELECT id::text FROM fos_studio_rules WHERE source = 'note' AND workspace_id = $1`, e.ws)
	want(t, e.call("POST", "/rules/"+id+"/promote", e.admin, nil), 200)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_rule_events WHERE rule_id = $1`, id); n != "2" {
		t.Fatalf("%s rule events", n)
	}
}

func (e *env) briefFor(skills string, notes int) string {
	e.t.Helper()
	m := e.mac("Brief Mac", false)
	ed := e.edit("Brief cut", "review", 1)
	ids := []uuid.UUID{}
	for i := 0; i < notes; i++ {
		ids = append(ids, e.note(ed, 1, ms(i*1000), strings.Repeat("n", 1000), "sent"))
	}
	j := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, skills, payload) VALUES ($1, 'revise', $2, $3::jsonb,
		jsonb_build_object('note_ids', $4::uuid[], 'owner_user_id', 'owner-x', 'format', 'short-form')) RETURNING id`, e.ws, ed, skills, ids)
	e.exec(`INSERT INTO fos_studio_skills (workspace_id, slug, version) VALUES ($1, 'captions', '000000000001') ON CONFLICT DO NOTHING`, e.ws)
	r := e.claim(m, j)
	want(e.t, r, 200)
	return r.body["job"].(map[string]any)["brief"].(string)
}

func TestSkillScopedRuleInBrief(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, skill_slug, body, source) VALUES ($1, 'skill', 'captions', 'Captions stay off the face', 'manual'),
		($1, 'skill', 'music', 'Music ducks under speech', 'manual')`, e.ws)
	b := e.briefFor(`[{"slug": "captions", "version": "000000000001"}]`, 0)
	if !strings.Contains(b, "Captions stay off the face") || strings.Contains(b, "Music ducks") {
		t.Fatalf("brief: %s", b)
	}
}

func TestHardRulesUnderMust(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, body, source, hard) VALUES ($1, 'universal', 'Never use stock music', 'manual', true),
		($1, 'universal', 'Prefer jump cuts', 'manual', false)`, e.ws)
	b := e.briefFor(`[]`, 0)
	if !strings.Contains(b, "Must:\n- Never use stock music") || !strings.Contains(b, "Prefer:\n- Prefer jump cuts") {
		t.Fatalf("brief: %s", b)
	}
}

func TestBannedAssetNeverInPayload(t *testing.T) {
	e := newEnv(t)
	ok := e.id(`INSERT INTO fos_studio_assets (workspace_id, kind, name, storage_key, tags) VALUES ($1, 'music', 'Good track', $1::uuid::text || '/studio/asset-a/a.mp3', '{chill}') RETURNING id`, e.ws)
	bad := e.id(`INSERT INTO fos_studio_assets (workspace_id, kind, name, storage_key, tags) VALUES ($1, 'music', 'Bad track', $1::uuid::text || '/studio/asset-b/b.mp3', '{cheesy}') RETURNING id`, e.ws)
	want(t, e.call("POST", "/assets/"+bad.String()+"/ban", e.admin, map[string]any{"scope": "tag", "tag": "cheesy"}), 200)
	m := e.mac("Asset Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Asset cut", "in_edit", 0)), nil)
	r := e.claim(m, j)
	want(t, r, 200)
	assets := r.body["job"].(map[string]any)["assets"].([]any)
	if len(assets) != 1 || assets[0].(map[string]any)["id"] != ok.String() {
		t.Fatalf("assets %v", assets)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_rules WHERE source = 'ban' AND scope = 'universal' AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("%s ban rules", n)
	}
}

func TestBriefCap12000NotesCutFirst(t *testing.T) {
	e := newEnv(t)
	b := e.briefFor(`[]`, 15)
	if n := len([]rune(b)); n > studio.BriefCap {
		t.Fatalf("brief is %d chars", n)
	}
	if !strings.Contains(b, "Owner: owner-x") || !strings.Contains(b, "Editing notes:") || strings.Count(b, "nnnnnnnnnn") >= 15*100 {
		t.Fatalf("head kept, notes cut: %d notes", strings.Count(b, "- ["))
	}
	if strings.Count(b, "- [") >= 15 {
		t.Fatal("no note was cut")
	}
}
