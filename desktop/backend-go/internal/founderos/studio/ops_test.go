package studio_test

import (
	"archive/zip"
	"bytes"
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// ---- M02-B17 calendar ----

func TestCalendarSlotFull(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < 2; i++ {
		want(t, e.call("POST", "/entries", e.manager, map[string]any{"edit_id": e.edit("Slot", "review", 1), "day": "2026-12-01"}), 201)
	}
	r := e.call("POST", "/entries", e.manager, map[string]any{"edit_id": e.edit("Third", "review", 1), "day": "2026-12-01"})
	if r.status != 409 || r.code() != "slot_full" || r.msg() != "That day already has 2 posts" {
		t.Fatalf("third: %s", r.raw)
	}
	wantErr(t, e.call("POST", "/entries", e.member, map[string]any{"edit_id": e.edit("M", "review", 1), "day": "2026-12-02"}), 403, "role_required")
	cal := e.call("GET", "/calendar?month=2026-12", e.member, nil)
	want(t, cal, 200)
	if n := len(cal.body["days"].([]any)); n != 31 {
		t.Fatalf("%d days", n)
	}
}

func TestAlreadyPlaced(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Once", "review", 1)
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"edit_id": ed, "day": "2026-12-03"}), 201)
	r := e.call("POST", "/entries", e.manager, map[string]any{"edit_id": ed, "day": "2026-12-04"})
	if r.code() != "already_placed" || r.msg() != "Already on the calendar" {
		t.Fatalf("twice: %s", r.raw)
	}
}

func TestPlatformNotConnectedOnlyWhenZernioLive(t *testing.T) {
	e := newEnv(t)
	e.s.FakeZernio().Accounts = map[string]fakes.ZernioAccount{"instagram": {ID: "ig", Name: "@ig"}}
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"edit_id": e.edit("Not live", "review", 1), "day": "2026-12-05", "platforms": []string{"facebook"}}), 201)
	e.d.Services.Register("zernio", "Zernio", func(context.Context) platform.ServiceHealth { return platform.ServiceHealth{State: platform.StateLive} })
	r := e.call("POST", "/entries", e.manager, map[string]any{"edit_id": e.edit("Live", "review", 1), "day": "2026-12-06", "platforms": []string{"facebook"}})
	if r.status != 409 || r.code() != "platform_not_connected: facebook" || r.msg() != "Facebook has no Zernio account" {
		t.Fatalf("live: %s", r.raw)
	}
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"edit_id": e.edit("Live tiktok", "review", 1), "day": "2026-12-06", "platforms": []string{"tiktok"}}), 201)
}

func TestAutofillMatchesPillar(t *testing.T) {
	e := newEnv(t)
	want(t, e.call("PUT", "/pillars", e.manager, map[string]any{"days": []map[string]any{{"weekday": 1, "name": "Tutorial", "colour_token": "chart-2", "feed": true}}}), 200)
	wantErr(t, e.call("PUT", "/pillars", e.manager, map[string]any{"days": []map[string]any{{"weekday": 1}, {"weekday": 1}}}), 400, "weekday_twice")
	want(t, e.call("POST", "/ideas", e.manager, map[string]any{"title": "How I edit", "pillar": "Tutorial"}), 201)
	want(t, e.call("POST", "/ideas", e.manager, map[string]any{"title": "Vlog", "pillar": "Vlog"}), 201)
	r := e.call("POST", "/entries/autofill", e.manager, map[string]any{"month": "2026-12"})
	want(t, r, 200)
	entries := r.body["entries"].([]any)
	if len(entries) != 1 {
		t.Fatalf("autofill %s", r.raw)
	}
	en := entries[0].(map[string]any)
	day, _ := time.Parse("2006-01-02", en["day"].(string))
	if day.Weekday() != time.Monday || en["draft"] != true || en["title"] != "How I edit" {
		t.Fatalf("entry %v", en)
	}
	want(t, e.call("POST", "/entries/confirm", e.manager, map[string]any{"month": "2026-12"}), 200)
	if d := e.scalar(`SELECT draft::text FROM fos_studio_entries WHERE id = $1`, en["id"]); d != "false" {
		t.Fatal("confirm kept the draft flag")
	}
}

// ---- M02-B18 Find angles ----

func TestAnglesReserveAndSettle(t *testing.T) {
	e := newEnv(t)
	r := e.call("POST", "/ideas", e.manager, map[string]any{"title": "AI editor", "hook": "I fired my editor"})
	idea := r.body["idea"].(map[string]any)["id"].(string)
	wantErr(t, e.call("POST", "/ideas/"+idea+"/angles", e.manager, map[string]any{}), 412, "confirm_required")
	r = e.call("POST", "/ideas/"+idea+"/angles", e.manager, map[string]any{"confirm": true})
	want(t, r, 202)
	run := r.body["run_id"].(string)
	got := e.call("GET", "/ideas/"+idea+"/angles/"+run, e.manager, nil)
	if got.body["status"] != "ready" || len(got.body["angles"].([]any)) != 3 {
		t.Fatalf("run %s", got.raw)
	}
	resv := e.scalar(`SELECT reservation_id::text FROM fos_studio_angle_runs WHERE id = $1`, run)
	if st := e.scalar(`SELECT state || ':' || settled_cents::int::text FROM fos_spend_reservations WHERE id = $1`, resv); st != "settled:5" {
		t.Fatalf("reservation %s", st)
	}
	want(t, e.call("POST", "/ideas/"+idea+"/angles/"+run+"/pick", e.manager, map[string]any{"angle": 2}), 200)
	if b := e.scalar(`SELECT body FROM fos_studio_ideas WHERE id = $1`, idea); !strings.Contains(b, "about 45 s") {
		t.Fatalf("body %q", b)
	}
}

type offApify struct{}

func (offApify) Configured() bool { return false }
func (offApify) Live() bool       { return false }
func (offApify) SearchInstagram(context.Context, string) ([]string, error) {
	return nil, platform.NotConfigured("Apify", "/connections#apify")
}

func TestAnglesNotConfigured503(t *testing.T) {
	e := newEnv(t)
	e.s.SetApify(offApify{})
	r := e.call("POST", "/ideas", e.manager, map[string]any{"title": "No apify"})
	wantErr(t, e.call("POST", "/ideas/"+r.body["idea"].(map[string]any)["id"].(string)+"/angles", e.manager, map[string]any{"confirm": true}), 503, "not_configured")
}

// ---- M02-B19 tracker ----

func TestTrackerCellsRejectReadOnly(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Tracked", "review", 1)
	r := e.call("PATCH", "/tracker/cells", e.manager, map[string]any{"cells": []map[string]any{
		{"row_id": ed, "column": "pillar", "value": "Tutorial"}, {"row_id": ed, "column": "video", "value": "Renamed"}}})
	want(t, r, 200)
	if r.body["applied"].(float64) != 1 || len(r.body["rejected"].([]any)) != 1 || r.body["rejected"].([]any)[0].(map[string]any)["reason"] != "This column is read only." {
		t.Fatalf("cells %s", r.raw)
	}
	if p := e.scalar(`SELECT pillar FROM fos_studio_edits WHERE id = $1`, ed); p != "Tutorial" {
		t.Fatalf("pillar %s", p)
	}
}

func TestTrackerExportCsvXlsx(t *testing.T) {
	e := newEnv(t)
	e.edit("Export me", "approved", 1)
	req := func(format string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/v1/fos/studio/tracker/export?sheet=videos&format="+format, nil)
		r.AddCookie(e.manager.Cookie())
		r.Header.Set(platform.WorkspaceHeader, e.ws.String())
		w := httptest.NewRecorder()
		e.engine.ServeHTTP(w, r)
		return w
	}
	csv := req("csv")
	if csv.Code != 200 {
		t.Fatalf("csv %d", csv.Code)
	}
	golden, err := os.ReadFile(filepath.Join("testdata", "tracker_videos_header.csv"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.SplitN(csv.Body.String(), "\r\n", 2)
	if lines[0]+"\r\n" != string(golden) || !strings.Contains(lines[1], "Export me") {
		t.Fatalf("csv:\n%s", csv.Body.String())
	}
	x := req("xlsx")
	zr, err := zip.NewReader(bytes.NewReader(x.Body.Bytes()), int64(x.Body.Len()))
	if err != nil {
		t.Fatalf("xlsx isn't a zip: %v", err)
	}
	found := false
	for _, f := range zr.File {
		if f.Name == "xl/worksheets/sheet1.xml" {
			found = true
		}
	}
	if !found {
		t.Fatal("no sheet1.xml")
	}
}

// ---- M02-B20 post runs ----

func (e *env) postable(name string) uuid.UUID {
	ed := e.edit(name, "review", 1)
	key := e.scalar(`SELECT video_key FROM fos_studio_versions WHERE edit_id = $1`, ed)
	if _, err := storage.From(e.d).Put(context.Background(), key, strings.NewReader("final mp4"), storage.PutOptions{}); err != nil {
		e.t.Fatal(err)
	}
	want(e.t, e.call("POST", "/edits/"+ed.String()+"/approve", e.manager, nil), 200)
	return ed
}

func TestPostRunNeedsApproval(t *testing.T) {
	e := newEnv(t)
	ed := e.postable("Post me")
	r := e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "New reel", "keyword": "FOUNDER", "platforms": []string{"instagram", "facebook"}, "when_mode": "now"})
	want(t, r, 202)
	ap := uuid.MustParse(r.body["approval_id"].(string))
	run := r.body["post_run"].(map[string]any)["id"].(string)
	if z := e.s.FakeZernio(); z.PostCount() != 0 {
		t.Fatal("posted before approval")
	}
	if st := e.scalar(`SELECT status FROM fos_approvals WHERE id = $1`, ap); st != "pending" {
		t.Fatalf("approval %s", st)
	}
	if _, err := e.d.Approvals.Approve(e.userCtx(e.manager, platform.RoleManager), ap, ""); err != nil {
		t.Fatal(err)
	}
	if st := e.scalar(`SELECT status FROM fos_studio_post_runs WHERE id = $1`, run); st != "posted" {
		t.Fatalf("run %s", st)
	}
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "posted" {
		t.Fatalf("edit %s", st)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_posts WHERE edit_id = $1 AND source = 'post_run'`, ed); n != "2" {
		t.Fatalf("%s posts", n)
	}
}

func TestPostRunIdempotentRetry(t *testing.T) {
	e := newEnv(t)
	ed := e.postable("Retry me")
	r := e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Retry", "platforms": []string{"instagram"}})
	want(t, r, 202)
	z := e.s.FakeZernio()
	run := r.body["post_run"].(map[string]any)["id"].(string)
	z.Set(fakes.ScenarioError)
	_, _ = e.d.Approvals.Approve(e.userCtx(e.manager, platform.RoleManager), uuid.MustParse(r.body["approval_id"].(string)), "")
	if st := e.scalar(`SELECT status FROM fos_studio_post_runs WHERE id = $1`, run); st != "failed" {
		t.Fatalf("run %s", st)
	}
	z.Set(fakes.ScenarioOK)
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 409)
	if st := e.scalar(`SELECT status FROM fos_studio_post_runs WHERE id = $1`, run); st != "posted" || z.PostCount() != 1 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestPostRunDryNeverCallsZernio(t *testing.T) {
	e := newEnv(t)
	ed := e.postable("Dry run")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Dry", "platforms": []string{"instagram"}, "dry": true}), 403, "role_required")
	r := e.call("POST", "/edits/"+ed.String()+"/post-runs", e.admin, map[string]any{"caption": "Dry", "platforms": []string{"instagram"}, "dry": true, "confirm": true})
	want(t, r, 202)
	run := r.body["post_run"].(map[string]any)["id"].(string)
	if st := e.scalar(`SELECT status FROM fos_studio_post_runs WHERE id = $1`, run); st != "posted" {
		t.Fatalf("dry run %s", st)
	}
	for _, c := range e.s.FakeZernio().Calls() {
		if c.Op != "accounts" {
			t.Fatalf("a dry run called Zernio %s", c.Op)
		}
	}
	if st := e.scalar(`SELECT decided_by FROM fos_approvals WHERE id = $1`, r.body["approval_id"]); st != e.admin.ID {
		t.Fatalf("decided by %s", st)
	}
}

func TestPostRunPlannedSchedules(t *testing.T) {
	e := newEnv(t)
	ed := e.postable("Planned")
	want(t, e.call("POST", "/entries", e.manager, map[string]any{"edit_id": ed, "day": "2026-12-24", "time": "18:30"}), 201)
	r := e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Planned", "platforms": []string{"instagram"}, "when_mode": "planned", "confirm": true})
	want(t, r, 202)
	pid := e.scalar(`SELECT zernio_post_id FROM fos_studio_post_runs WHERE edit_id = $1`, ed)
	p, ok := e.s.FakeZernio().Post(pid)
	if !ok || p.Scheduled != "2026-12-24T18:30:00Z" {
		t.Fatalf("post %+v %v", p, ok)
	}
}

func TestPostRefusalsOrder(t *testing.T) {
	e := newEnv(t)
	notApproved := e.edit("Review only", "review", 1)
	wantErr(t, e.call("POST", "/edits/"+notApproved.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_not_approved")
	noFile := e.edit("No file", "approved", 0)
	wantErr(t, e.call("POST", "/edits/"+noFile.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_no_file")
	ed := e.postable("Refusals")
	want(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 202)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_open_run")
	posted := e.postable("Already up")
	e.exec(`INSERT INTO fos_studio_posts (workspace_id, edit_id, platform, posted_on, source) VALUES ($1, $2, 'instagram', '2026-11-01', 'hand')`, e.ws, posted)
	wantErr(t, e.call("POST", "/edits/"+posted.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_already_posted")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"facebook"}}), 400, "instagram_required")
}

// ---- M02-B21 team ----

func (e *env) memberEdit(name string) uuid.UUID {
	ed := e.edit(name, "review", 1)
	e.exec(`UPDATE fos_studio_edits SET handoff = 'team', handoff_user_id = $2 WHERE id = $1`, ed, e.member.ID)
	return ed
}

func TestHandoffMoves(t *testing.T) {
	e := newEnv(t)
	ed := e.memberEdit("Member reel")
	want(t, e.call("POST", "/edits/"+ed.String()+"/handoff", e.member, map[string]any{"action": "send_for_approval"}), 200)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/handoff", e.member, map[string]any{"action": "take_over"}), 403, "role_required")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/handoff", e.manager, map[string]any{"action": "send_back"}), 400, "note_required")
	want(t, e.call("POST", "/edits/"+ed.String()+"/handoff", e.manager, map[string]any{"action": "send_back", "note": "Tighter hook"}), 200)
	r := e.call("POST", "/edits/"+ed.String()+"/handoff", e.manager, map[string]any{"action": "take_over"})
	want(t, r, 200)
	if r.body["handoff"] != "owner_only" {
		t.Fatalf("take over %s", r.raw)
	}
	team := e.call("GET", "/team", e.manager, nil)
	if n := len(team.body["log"].([]any)); n != 3 {
		t.Fatalf("log %d", n)
	}
	mine := e.call("GET", "/team", e.member, nil)
	want(t, mine, 200)
	if mine.body["log"] == nil || len(mine.body["members"].([]any)) != 0 {
		t.Fatalf("my work shows the team: %s", mine.raw)
	}
}

func TestMemberJobsNeverOnMac(t *testing.T) {
	e := newEnv(t)
	e.mac("Owner Mac", false)
	sh := e.shoot("Passed shoot")
	e.exec(`UPDATE fos_studio_shoots SET assignee_user_id = $2 WHERE id = $1`, sh, e.member.ID)
	r := e.call("POST", "/edits/begin", e.member, map[string]any{"shoot_ids": []uuid.UUID{sh}, "format": "short-form"})
	if r.status != 409 || r.msg() != "Team members' edits run on cloud workers. Ask an admin to add one." {
		t.Fatalf("member on a Mac: %s", r.raw)
	}
	e.cloud("Team cloud", ptrF(100), "running")
	r = e.call("POST", "/edits/begin", e.member, map[string]any{"shoot_ids": []uuid.UUID{sh}, "format": "short-form", "confirm": true})
	want(t, r, 201)
	if h := e.scalar(`SELECT handoff || ':' || handoff_user_id FROM fos_studio_edits WHERE id = $1`, r.body["edit_id"]); h != "team:"+e.member.ID {
		t.Fatalf("handoff %s", h)
	}
}

func (e *env) publishable(name string) uuid.UUID {
	ed := e.postable(name)
	e.exec(`UPDATE fos_studio_edits SET handoff = 'team', handoff_user_id = $2 WHERE id = $1`, ed, e.member.ID)
	return ed
}

func (e *env) publish(ed uuid.UUID, caption string) resp {
	pv := e.call("POST", "/edits/"+ed.String()+"/publish/preview", e.member, map[string]any{"platforms": []string{"instagram"}})
	want(e.t, pv, 200)
	acc := pv.body["accounts"].(map[string]any)["instagram"].(map[string]any)["id"]
	return e.call("POST", "/edits/"+ed.String()+"/publish", e.member, map[string]any{"platforms": []string{"instagram"}, "caption": caption,
		"confirmed_accounts": map[string]any{"instagram": acc}})
}

func TestMemberPublishLimits(t *testing.T) {
	e := newEnv(t)
	want(t, e.call("PATCH", "/settings", e.owner, map[string]any{"member_posts_per_hour": 1}), 200)
	want(t, e.publish(e.publishable("One"), "First"), 200)
	wantErr(t, e.publish(e.publishable("Two"), "Second"), 409, "member_rate_hour")
	pv := e.call("POST", "/edits/"+e.publishable("Three").String()+"/publish/preview", e.member, map[string]any{"platforms": []string{"instagram"}})
	if pv.body["used"].(map[string]any)["hour"].(float64) != 1 || pv.body["limits"].(map[string]any)["hour"].(float64) != 1 {
		t.Fatalf("preview %s", pv.raw)
	}
}

func TestMemberLinkHosts(t *testing.T) {
	e := newEnv(t)
	ed := e.publishable("Links")
	wantErr(t, e.publish(ed, "Buy at https://evil.example.com/x"), 400, "link_not_allowed")
	want(t, e.publish(ed, "Watch https://youtube.com/@me"), 200)
}

func TestPublishClaimOnce(t *testing.T) {
	e := newEnv(t)
	ed := e.publishable("Once only")
	want(t, e.publish(ed, "First"), 200)
	e.exec(`UPDATE fos_studio_edits SET stage = 'approved' WHERE id = $1`, ed)
	wantErr(t, e.publish(ed, "Again"), 409, "already_published")
	if n := e.s.FakeZernio().PostCount(); n != 1 {
		t.Fatalf("%d posts", n)
	}
}

func TestStaleClaimAfter20Min(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Stuck", "approved", 1)
	id := e.id(`INSERT INTO fos_studio_member_publishes (workspace_id, edit_id, platform, actor_user_id, caption_sha, created_at)
		VALUES ($1, $2, 'instagram', $3, repeat('0', 64), $4) RETURNING id`, e.ws, ed, e.member.ID, e.clock().Add(-21*time.Minute))
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status || ':' || error FROM fos_studio_member_publishes WHERE id = $1`, id); st != "failed:stale" {
		t.Fatalf("claim %s", st)
	}
}

// ---- M02-B22 sweep and activity ----

func TestSweepLoopsWorkspaces(t *testing.T) {
	e := newEnv(t)
	other := fostest.NewWorkspace(t, e.pool, e.owner, "second "+t.Name())
	e.s.OnlyWorkspaces(e.ws, other)
	for _, ws := range []uuid.UUID{e.ws, other} {
		e.exec(`INSERT INTO fos_studio_uploads (workspace_id, purpose, name, size_bytes, parts_total, storage_key, created_by_kind, expires_at)
			VALUES ($1, 'asset', 'x', 1, 1, 'k', 'user', $2)`, ws, e.clock().Add(-time.Minute))
	}
	e.s.SweepOnce(context.Background())
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_uploads WHERE state = 'aborted' AND workspace_id IN ($1, $2)`, e.ws, other); n != "2" {
		t.Fatalf("%s aborted", n)
	}
}

func TestSweepCancelsStaleProposals(t *testing.T) {
	e := newEnv(t)
	old := e.id(`INSERT INTO fos_approvals (workspace_id, kind, action_class, requested_by_kind, created_at, expires_at)
		VALUES ($1, 'studio.approve', 'write', 'agent', $2, $3) RETURNING id`, e.ws, e.clock().Add(-31*time.Minute), e.clock().Add(time.Hour))
	fresh := e.id(`INSERT INTO fos_approvals (workspace_id, kind, action_class, requested_by_kind, created_at, expires_at)
		VALUES ($1, 'studio.approve', 'write', 'agent', $2, $3) RETURNING id`, e.ws, e.clock().Add(-5*time.Minute), e.clock().Add(time.Hour))
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status || ':' || reason FROM fos_approvals WHERE id = $1`, old); st != "cancelled:stale" {
		t.Fatalf("old %s", st)
	}
	if st := e.scalar(`SELECT status FROM fos_approvals WHERE id = $1`, fresh); st != "pending" {
		t.Fatalf("fresh %s", st)
	}
}

func TestEveryStateChangeWritesActivity(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Activity Mac", false)
	r := e.call("POST", "/edits/begin", e.owner, map[string]any{"shoot_ids": []uuid.UUID{e.shoot("Activity shoot")}, "format": "short-form"})
	ed, job := r.body["edit_id"].(string), uuid.MustParse(r.body["job_id"].(string))
	want(t, e.claim(m, job), 200)
	vid := e.workerUpload(m, "v1.mp4", []byte("v"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": ed, "number": 1, "video_upload_id": vid, "duration_s": 3}), 201)
	want(t, e.wcall("POST", "/studio/jobs/"+job.String()+"/finish", m.token, map[string]any{"status": "done"}), 200)
	n := e.call("POST", "/edits/"+ed+"/notes", e.owner, map[string]any{"body": "Note"})
	want(t, e.call("POST", "/notes/"+n.body["id"].(string)+"/resolve", e.manager, nil), 200)
	want(t, e.call("POST", "/edits/"+ed+"/approve", e.manager, nil), 200)
	want(t, e.call("POST", "/queue/pause", e.manager, map[string]any{"paused": true}), 200)
	want(t, e.call("POST", "/rules", e.manager, map[string]any{"scope": "edit", "edit_id": ed, "body": "Keep it short"}), 201)
	for _, typ := range []string{"job.queued", "job.claimed", "version.created", "edit.stage", "job.done", "note.created", "note.updated", "queue.paused", "rule.saved", "worker.state", "upload.complete"} {
		if c := e.scalar(`SELECT count(*)::text FROM fos_activity WHERE workspace_id = $1 AND topic = 'studio' AND type = $2`, e.ws, typ); c == "0" {
			t.Errorf("no %s activity", typ)
		}
	}
}

// ---- M02-B23 export ----

func TestExportFinalUploadsToFolder(t *testing.T) {
	e := newEnv(t)
	want(t, e.call("PATCH", "/settings", e.owner, map[string]any{"export_drive_folder_id": "exportFolder01"}), 200)
	ed := e.postable("Export final")
	b, ok := e.s.FakeDrive().Uploaded(e.ws, "exportFolder01", "Export_final_v1.mp4")
	if !ok || string(b) != "final mp4" {
		t.Fatalf("exported %q %v", b, ok)
	}
	_ = ed
	_ = studio.Module
}
