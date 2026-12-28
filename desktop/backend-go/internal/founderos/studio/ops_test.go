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

// startRun posts ed at once, confirmed by a manager, and returns the run id.
func (e *env) startRun(ed uuid.UUID, platforms ...string) string {
	e.t.Helper()
	r := e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Go", "platforms": platforms, "confirm": true})
	if r.status == 202 {
		return r.body["post_run"].(map[string]any)["id"].(string)
	}
	return e.scalar(`SELECT id::text FROM fos_studio_post_runs WHERE edit_id = $1`, ed)
}

func (e *env) runStatus(run string) string {
	return e.scalar(`SELECT status FROM fos_studio_post_runs WHERE id = $1`, run)
}

func (e *env) zernioCalls(op string) int {
	n := 0
	for _, c := range e.s.FakeZernio().Calls() {
		if c.Op == op {
			n++
		}
	}
	return n
}

func TestPostRunWaitsForZernio(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Slow platform"), e.s.FakeZernio()
	z.Hold(true)
	run := e.startRun(ed, "instagram")
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("while Zernio publishes: %s", st)
	}
	z.Set(fakes.ScenarioError)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("no answer is not a failed post: %s", st)
	}
	z.Set(fakes.ScenarioOK)
	z.Hold(false)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || z.PostCount() != 1 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestPostRunRetriesOnlyWhatFailed(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Half up"), e.s.FakeZernio()
	z.FailOn(map[string]string{"facebook": "The Page needs a new login."})
	run := e.startRun(ed, "instagram", "facebook")
	msg := e.scalar(`SELECT status || ': ' || error FROM fos_studio_post_runs WHERE id = $1`, run)
	if msg != "failed: Zernio failed: facebook: The Page needs a new login. (already up on instagram)" {
		t.Fatalf("run %s", msg)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_posts WHERE edit_id = $1`, ed); n != "1" {
		t.Fatalf("%s posts: the one that is up is on record", n)
	}
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_already_posted")
	z.FailOn(nil)
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("after retry %s", st)
	}
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || z.PostCount() != 1 || e.zernioCalls("retry") != 1 || e.zernioCalls("post") != 1 {
		t.Fatalf("run %s, %d posts, %d retries", st, z.PostCount(), e.zernioCalls("retry"))
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_posts WHERE edit_id = $1`, ed); n != "2" {
		t.Fatalf("%s posts", n)
	}
}

func TestPostRunRetryRefusedKeepsTheReason(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Still down"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	z.Set(fakes.ScenarioError)
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 502, "upstream_failed")
	if st := e.scalar(`SELECT status || ': ' || error FROM fos_studio_post_runs WHERE id = $1`, run); st != "failed: Zernio failed: instagram: Too long." {
		t.Fatalf("run %s", st)
	}
	z.Set(fakes.ScenarioOK)
	z.FailOn(nil)
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" {
		t.Fatalf("run %s", st)
	}
}

func TestPostRunFindsThePostOfALostAnswer(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Lost answer"), e.s.FakeZernio()
	z.LoseAnswers(true)
	run := e.startRun(ed, "instagram")
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("Zernio may have it: %s", st)
	}
	e.advance(6 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || z.PostCount() != 1 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestPostRunThatStoppedCanBeRetried(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Server restarted"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	e.exec(`UPDATE fos_studio_post_runs SET status = 'running', zernio_post_id = NULL, zernio_media_url = NULL, steps = jsonb_set(jsonb_set(steps, '{1,state}', '"running"'), '{2,state}', '"waiting"') WHERE id = $1`, run)
	e.advance(10 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("a long upload is not a stopped one: %s", st)
	}
	e.advance(15 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "failed" {
		t.Fatalf("run %s", st)
	}
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	if st := e.runStatus(run); st != "posted" {
		t.Fatalf("run %s", st)
	}
}

func TestRetryNeverPostsAVideoThatWentUpElsewhere(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Two ways up"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	want(t, e.publish(ed, "By the member"), 200)
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 409, "post_already_posted")
	if st := e.runStatus(run); st != "failed" || e.zernioCalls("retry") != 0 {
		t.Fatalf("run %s, %d retries", st, e.zernioCalls("retry"))
	}
}

func TestMemberWaitsForAnOpenPostRun(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Manager first"), e.s.FakeZernio()
	z.Hold(true)
	e.startRun(ed, "instagram")
	wantErr(t, e.publish(ed, "Me too"), 409, "post_open_run")
	if z.PostCount() != 1 {
		t.Fatalf("%d posts", z.PostCount())
	}
}

func TestNothingStopsARetryHalfway(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Cancelled retry"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	e.advance(time.Hour)
	z.DuringRetry(func() {
		wantErr(t, e.call("POST", "/post-runs/"+run+"/cancel", e.manager, nil), 409, "post_run_state")
		wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 409, "post_run_state")
		wantErr(t, e.publish(ed, "Me too"), 409, "post_open_run")
		z.FailOn(map[string]string{"instagram": "Too long."})
		e.s.SweepOnce(context.Background())
		z.FailOn(nil)
		if st := e.runStatus(run); st != "running" {
			t.Fatalf("the sweep read the old failure: %s", st)
		}
	})
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || z.PostCount() != 1 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestARefusedKeyLeavesThePostToFollow(t *testing.T) {
	e := newEnv(t)
	ed, mine, z := e.postable("Key revoked"), e.publishable("Key revoked for a member"), e.s.FakeZernio()
	z.Hold(true)
	run := e.startRun(ed, "instagram")
	want(t, e.publish(mine, "Mine"), 200)
	e.advance(30 * time.Hour)
	z.RevokeKey(true)
	e.s.SweepOnce(context.Background())
	if st := e.scalar(`SELECT status || ': ' || error FROM fos_studio_post_runs WHERE id = $1`, run); !strings.HasPrefix(st, "running: Waiting for Zernio: ") {
		t.Fatalf("run %s", st)
	}
	if st := e.claimState(mine); st != "claimed::" {
		t.Fatalf("claim %s", st)
	}
	z.RevokeKey(false)
	e.s.SweepOnce(context.Background())
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_post_runs WHERE id = $1 AND status = 'running' AND error IS NULL`, run); n != "1" {
		t.Fatal("the note stays after the key works again")
	}
	z.Hold(false)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || !strings.HasPrefix(e.claimState(mine), "posted:") || z.PostCount() != 2 {
		t.Fatalf("run %s, claim %s, %d posts", st, e.claimState(mine), z.PostCount())
	}
}

func TestTheMaybeLiveWarningOutlivesOtherRuns(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Warned"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	create := func(u fostest.User, more map[string]any) resp {
		b := map[string]any{"caption": "x", "platforms": []string{"instagram"}}
		for k, v := range more {
			b[k] = v
		}
		return e.call("POST", "/edits/"+ed.String()+"/post-runs", u, b)
	}
	wantErr(t, create(e.manager, nil), 412, "confirm_required")
	wantErr(t, create(e.admin, map[string]any{"dry": true}), 412, "confirm_required")
	want(t, create(e.manager, map[string]any{"post_again": true}), 202)
	want(t, e.call("POST", "/post-runs/"+run+"/cancel", e.manager, nil), 200)
	wantErr(t, create(e.manager, nil), 412, "confirm_required")
	wantErr(t, e.publish(ed, "Me then"), 412, "confirm_required")
}

func TestADryRunKeepsTheMaybeLiveWarning(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Dry after a warning"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	want(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.admin, map[string]any{"caption": "x", "platforms": []string{"instagram"}, "dry": true, "post_again": true, "confirm": true}), 202)
	if n := z.PostCount(); n != 1 {
		t.Fatalf("a dry run made a post: %d", n)
	}
	if st := e.runStatus(run); st == "failed" {
		t.Fatalf("the dry run did not run: %s", st)
	}
	wantErr(t, e.publish(ed, "Mine"), 412, "confirm_required")
}

func TestAnOlderErrorNeverHidesTheMaybeLiveWarning(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Hidden"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	want(t, e.publish(ed, "Mine"), 200)
	z.FailOn(nil)
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 412, "confirm_required")
	e.advance(time.Minute)
	want(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}, "post_again": true}), 202)
	want(t, e.call("POST", "/post-runs/"+run+"/cancel", e.manager, nil), 200)
	wantErr(t, e.publish(ed, "Mine again"), 412, "confirm_required")
}

func TestANewErrorNeverErasesTheMaybeLiveWarning(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Overwritten"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	run := e.startRun(ed, "instagram")
	z.FailOn(map[string]string{"instagram": "Too long."})
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, map[string]any{"confirm": true}), 200)
	e.s.SweepOnce(context.Background())
	if msg := e.scalar(`SELECT status || ': ' || error FROM fos_studio_post_runs WHERE id = $1`, run); !strings.HasPrefix(msg, "failed: ") || !strings.Contains(msg, "Too long.") {
		t.Fatalf("run %s", msg)
	}
	wantErr(t, e.publish(ed, "Mine"), 412, "confirm_required")
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 412, "confirm_required")
}

func TestAPostMovedToDraftAsksBeforeAnother(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Drafted"), e.s.FakeZernio()
	z.Hold(true)
	run := e.startRun(ed, "instagram")
	z.SetStatus(e.scalar(`SELECT zernio_post_id FROM fos_studio_post_runs WHERE id = $1`, run), "draft")
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "failed" {
		t.Fatalf("run %s", st)
	}
	wantErr(t, e.publish(ed, "Mine"), 412, "confirm_required")
}

func TestARetryWithoutAnAnswerIsGivenTime(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Lost retry"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	pid := e.scalar(`SELECT zernio_post_id FROM fos_studio_post_runs WHERE id = $1`, run)
	z.LoseAnswers(true)
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 200)
	z.SetStatus(pid, "failed")
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "running" {
		t.Fatalf("Zernio may take it yet: %s", st)
	}
	z.FailOn(nil)
	z.SetStatus(pid, "publishing")
	e.advance(6 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.runStatus(run); st != "posted" || z.PostCount() != 1 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestRetryAsksWhenThePostMayBeLive(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Maybe live"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	run := e.startRun(ed, "instagram")
	z.FailOn(nil)
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 412, "confirm_required")
	if st := e.runStatus(run); st != "failed" || e.zernioCalls("retry") != 0 {
		t.Fatalf("run %s", st)
	}
	want(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, map[string]any{"confirm": true}), 200)
	if e.zernioCalls("retry") != 1 {
		t.Fatal("confirmed, and not sent again")
	}
}

func TestRetryNeverPostsAVideoPostedByHand(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("By hand"), e.s.FakeZernio()
	want(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Go", "platforms": []string{"instagram"}}), 202)
	run := e.scalar(`SELECT id::text FROM fos_studio_post_runs WHERE edit_id = $1`, ed)
	e.exec(`UPDATE fos_studio_post_runs SET status = 'failed', error = 'upload failed' WHERE id = $1`, run)
	want(t, e.call("POST", "/edits/"+ed.String()+"/posts", e.manager, map[string]any{"platform": "instagram", "url": "https://instagram.com/p/hand", "account": "main", "post_type": "main", "posted_on": "2026-12-01"}), 201)
	wantErr(t, e.call("POST", "/post-runs/"+run+"/retry", e.manager, nil), 409, "post_already_posted")
	if z.PostCount() != 0 {
		t.Fatalf("%d posts", z.PostCount())
	}
}

func TestNewVersionNeverRepeatsAPlatformThatIsUp(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Facebook is up"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	e.startRun(ed, "instagram", "facebook")
	z.FailOn(nil)
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram", "facebook"}}), 409, "post_already_posted")
	e.startRun(ed, "instagram")
	if st := e.scalar(`SELECT status FROM fos_studio_post_runs WHERE edit_id = $1`, ed); st != "posted" || z.PostCount() != 2 {
		t.Fatalf("run %s, %d posts", st, z.PostCount())
	}
}

func TestLostAnswerOfAFailedPostKeepsItsReason(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Lost and failed"), e.s.FakeZernio()
	z.LoseAnswers(true)
	z.FailOn(map[string]string{"instagram": "It may have been published anyway."})
	want(t, e.publish(ed, "First"), 200)
	z.LoseAnswers(false)
	e.advance(21 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.claimState(ed); !strings.Contains(st, "may have been published anyway") {
		t.Fatalf("claim %s", st)
	}
	wantErr(t, e.publish(ed, "Again"), 412, "confirm_required")
}

func TestNewPostRunForgetsTheFailedPost(t *testing.T) {
	e := newEnv(t)
	ed, z := e.postable("Second go"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	run := e.startRun(ed, "instagram")
	first := e.scalar(`SELECT zernio_post_id FROM fos_studio_post_runs WHERE id = $1`, run)
	z.FailOn(nil)
	want(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "Shorter", "platforms": []string{"instagram"}}), 202)
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_post_runs WHERE id = $1 AND zernio_post_id IS NULL`, run); n != "1" {
		t.Fatal("the new run still points at the failed post")
	}
	if _, err := e.d.Approvals.Approve(e.userCtx(e.manager, platform.RoleManager), uuid.MustParse(e.scalar(`SELECT approval_id::text FROM fos_studio_post_runs WHERE id = $1`, run)), ""); err != nil {
		t.Fatal(err)
	}
	if again := e.scalar(`SELECT status || ':' || zernio_post_id FROM fos_studio_post_runs WHERE id = $1`, run); !strings.HasPrefix(again, "posted:") || again == "posted:"+first {
		t.Fatalf("run %s, first post %s", again, first)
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

func (e *env) claimState(ed uuid.UUID) string {
	return e.scalar(`SELECT status || ':' || coalesce(url, '') || ':' || coalesce(error, '') FROM fos_studio_member_publishes WHERE edit_id = $1 ORDER BY created_at DESC LIMIT 1`, ed)
}

func TestMemberPublishSettlesInTheSweep(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Slow member post"), e.s.FakeZernio()
	z.Hold(true)
	r := e.publish(ed, "First")
	want(t, r, 200)
	if st := r.body["publishes"].([]any)[0].(map[string]any)["status"]; st != "claimed" {
		t.Fatalf("before Zernio publishes: %v", st)
	}
	wantErr(t, e.publish(ed, "Again"), 409, "already_published")
	wantErr(t, e.call("POST", "/edits/"+ed.String()+"/post-runs", e.manager, map[string]any{"caption": "x", "platforms": []string{"instagram"}}), 409, "post_open_run")
	e.advance(21 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.claimState(ed); st != "claimed::" {
		t.Fatalf("a post Zernio still has is not stale: %s", st)
	}
	if st := e.scalar(`SELECT stage FROM fos_studio_edits WHERE id = $1`, ed); st != "approved" {
		t.Fatalf("edit %s before it is up", st)
	}
	z.Hold(false)
	e.s.SweepOnce(context.Background())
	e.s.SweepOnce(context.Background())
	if st := e.claimState(ed); !strings.HasPrefix(st, "posted:https://") {
		t.Fatalf("claim %s", st)
	}
	if st := e.scalar(`SELECT e.stage || ':' || (SELECT count(*) FROM fos_studio_posts p WHERE p.edit_id = e.id AND p.source = 'member') FROM fos_studio_edits e WHERE id = $1`, ed); st != "posted:1" {
		t.Fatalf("edit and posts %s", st)
	}
}

func TestMemberPublishFindsThePostOfALostAnswer(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Lost member answer"), e.s.FakeZernio()
	z.LoseAnswers(true)
	want(t, e.publish(ed, "First"), 200)
	if st := e.claimState(ed); st != "claimed::" {
		t.Fatalf("claim %s", st)
	}
	e.advance(21 * time.Minute)
	e.s.SweepOnce(context.Background())
	if st := e.claimState(ed); !strings.HasPrefix(st, "posted:https://") || z.PostCount() != 1 {
		t.Fatalf("claim %s, %d posts", st, z.PostCount())
	}
}

func TestMemberPublishFailureFreesTheVideo(t *testing.T) {
	e := newEnv(t)
	ed, z := e.publishable("Refused member post"), e.s.FakeZernio()
	z.FailOn(map[string]string{"instagram": "Too long."})
	want(t, e.publish(ed, "First"), 200)
	if st := e.claimState(ed); st != "failed::Zernio failed: instagram: Too long." {
		t.Fatalf("claim %s", st)
	}
	if st := e.scalar(`SELECT stage || ':' || (SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1) FROM fos_studio_edits WHERE id = $1`, ed); st != "approved:0" {
		t.Fatalf("edit and posts %s", st)
	}
	z.FailOn(nil)
	e.advance(time.Minute)
	want(t, e.publish(ed, "Shorter"), 200)
	if st := e.claimState(ed); !strings.HasPrefix(st, "posted:https://") {
		t.Fatalf("claim %s", st)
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
