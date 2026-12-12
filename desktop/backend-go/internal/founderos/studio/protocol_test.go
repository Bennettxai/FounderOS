package studio_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// Protocol gaps the worker's end-to-end run found (2026-11-23).

// The cloud-to-Mac grade handoff end to end: the Mac sends graded.tgz to the
// upload FounderOS opened at claim without knowing its size (a full part and
// a short last one), the grade can't be done before it lands, and the parent
// then gets the graded link with the same bytes.
func TestGradeHandoffEndToEnd(t *testing.T) {
	e := newEnv(t)
	cloud, mac, parent := e.gradeSetup()
	jobTgz := e.workerUpload(cloud, "job.tgz", []byte("the job folder"))
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent, "job_upload_id": jobTgz})
	want(t, r, 201)
	g := r.body["id"].(string)
	cl := e.claim(mac, uuid.MustParse(g))
	want(t, cl, 200)
	h := cl.body["job"].(map[string]any)["handoff"].(map[string]any)
	if h["job_url"] == nil || h["graded_put_upload_id"] == nil {
		t.Fatalf("handoff %v", h)
	}
	up := h["graded_put_upload_id"].(string)
	wantErr(t, e.wcall("POST", "/studio/jobs/"+g+"/finish", mac.token, map[string]any{"status": "done"}), 409, "graded_missing")

	graded := bytes.Repeat([]byte("g"), studio.ChunkBytes+7)
	want(t, e.wcall("PUT", "/studio/uploads/"+up+"/parts/1", mac.token, graded[:studio.ChunkBytes]), 200)
	want(t, e.wcall("PUT", "/studio/uploads/"+up+"/parts/2", mac.token, graded[studio.ChunkBytes:]), 200)
	sum := sha256.Sum256(graded)
	done := e.wcall("POST", "/studio/uploads/"+up+"/complete", mac.token, map[string]any{"sha256": hex.EncodeToString(sum[:])})
	want(t, done, 200)
	if got := e.scalar(`SELECT size_bytes::text || ':' || parts_total || ':' || size_open || ':' || state FROM fos_studio_uploads WHERE id = $1`, up); got != "52428807:2:false:complete" {
		t.Fatalf("settled upload %s", got)
	}
	want(t, e.wcall("POST", "/studio/jobs/"+g+"/finish", mac.token, map[string]any{"status": "done"}), 200)
	if h := e.scalar(`SELECT coalesce(hold, 'none') || ':' || status FROM fos_studio_jobs WHERE id = $1`, parent); h != "none:running" {
		t.Fatalf("parent %s", h)
	}
	in := e.wcall("GET", "/studio/jobs/"+parent.String()+"/inputs", cloud.token, nil)
	want(t, in, 200)
	if hh, _ := in.body["handoff"].(map[string]any); hh == nil || hh["graded_url"] == nil {
		t.Fatalf("the parent has no graded link: %s", in.raw)
	}
	key := e.scalar(`SELECT storage_key FROM fos_studio_uploads WHERE id = $1`, up)
	rc, _, err := storage.From(e.d).Get(context.Background(), key, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, graded) {
		t.Fatalf("graded.tgz came back as %d bytes, want %d", len(got), len(graded))
	}
}

// An open-ended upload still refuses a short part that isn't the last, and
// a gap.
func TestOpenUploadRules(t *testing.T) {
	e := newEnv(t)
	cloud, mac, parent := e.gradeSetup()
	r := e.wcall("POST", "/studio/jobs", cloud.token, map[string]any{"kind": "grade", "parent_id": parent})
	want(t, r, 201)
	cl := e.claim(mac, uuid.MustParse(r.body["id"].(string)))
	want(t, cl, 200)
	up := cl.body["job"].(map[string]any)["handoff"].(map[string]any)["graded_put_upload_id"].(string)
	want(t, e.wcall("PUT", "/studio/uploads/"+up+"/parts/2", mac.token, []byte("tail")), 200)
	wantErr(t, e.wcall("POST", "/studio/uploads/"+up+"/complete", mac.token, map[string]any{}), 409, "upload_incomplete")
	want(t, e.wcall("PUT", "/studio/uploads/"+up+"/parts/1", mac.token, []byte("short")), 200)
	wantErr(t, e.wcall("POST", "/studio/uploads/"+up+"/complete", mac.token, map[string]any{}), 400, "upload_part_size")
	// One short part alone is a whole file.
	e.exec(`DELETE FROM fos_studio_upload_parts WHERE upload_id = $1 AND n = 2`, up)
	want(t, e.wcall("POST", "/studio/uploads/"+up+"/complete", mac.token, map[string]any{}), 200)
	if got := e.scalar(`SELECT size_bytes::text || ':' || parts_total FROM fos_studio_uploads WHERE id = $1`, up); got != "5:1" {
		t.Fatalf("settled %s", got)
	}
}

// The claim carries the edit's current version so the worker registers N+1.
func TestClaimCarriesLatestVersion(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Version Mac", false)
	ed := e.edit("Versioned cut", "review", 3)
	e.note(ed, 3, ms(1000), "fix", "open")
	r := e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{"ask": "tighter"})
	want(t, r, 201)
	cl := e.claim(m, uuid.MustParse(r.body["job_id"].(string)))
	want(t, cl, 200)
	if v := cl.body["job"].(map[string]any)["latest_version"]; v != float64(3) {
		t.Fatalf("latest_version %v", v)
	}
	fresh := e.job("start_edit", ptrU(e.edit("Fresh cut", "in_edit", 0)), nil)
	cl = e.claim(e.mac("Second Mac", false), fresh)
	want(t, cl, 200)
	if v, ok := cl.body["job"].(map[string]any)["latest_version"]; !ok || v != nil {
		t.Fatalf("a first edit's latest_version is %v (present %v), want null", v, ok)
	}
}

// A progress post that asks a question always gets through, like a step
// change.
func TestAskBypassesThrottle(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Ask Mac", false)
	j := e.job("start_edit", ptrU(e.edit("Ask cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	p := map[string]any{"job_id": j, "phase": "Hook", "unit": "steps", "done": 1, "total": 4}
	want(t, e.wcall("POST", "/studio/progress", m.token, p), 200)
	p["done"] = 2
	wantErr(t, e.wcall("POST", "/studio/progress", m.token, p), 429, "progress_throttled")
	p["ask"] = "Use the drone shot as the hook?"
	want(t, e.wcall("POST", "/studio/progress", m.token, p), 200)
	if q := e.scalar(`SELECT question FROM fos_studio_runs WHERE job_id = $1`, j); q != "Use the drone shot as the hook?" {
		t.Fatalf("question %q", q)
	}
}

// Boot joins only the numbered pieces: on a reboot the joined .tgz beside
// them isn't read back in, and with no pieces the unpacked fos/ runs as is.
func TestBootJoinsOnlyPieces(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("no bash")
	}
	root := t.TempDir()
	src := filepath.Join(t.TempDir(), "src")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(src, 0o755))
	must(os.MkdirAll(filepath.Join(root, ".fos"), 0o700))
	must(os.WriteFile(filepath.Join(root, ".fos", "secrets.env"), []byte("X=1\n"), 0o644))
	must(os.WriteFile(filepath.Join(src, "boot.sh"), []byte("#!/usr/bin/env bash\necho booted >> \""+root+"/boots\"\n"), 0o755))
	tgz := filepath.Join(t.TempDir(), "bundle.tgz")
	if out, err := exec.Command("tar", "-czf", tgz, "-C", src, "boot.sh").CombinedOutput(); err != nil {
		t.Fatalf("tar: %v %s", err, out)
	}
	b, _ := os.ReadFile(tgz)
	half := len(b) / 2
	must(os.WriteFile(filepath.Join(root, "fos-bundle.000"), b[:half], 0o644))
	must(os.WriteFile(filepath.Join(root, "fos-bundle.001"), b[half:], 0o644))
	run := func() {
		t.Helper()
		if out, err := exec.Command("bash", "-c", studio.BootCommand(root)).CombinedOutput(); err != nil {
			t.Fatalf("boot: %v %s", err, out)
		}
	}
	run()
	run() // the reboot: fos-bundle.tgz now sits beside the pieces
	joined, _ := os.ReadFile(filepath.Join(root, "fos-bundle.tgz"))
	if !bytes.Equal(joined, b) {
		t.Fatalf("the reboot joined %d bytes, want %d (the .tgz was read back in)", len(joined), len(b))
	}
	must(os.Remove(filepath.Join(root, "fos-bundle.000")))
	must(os.Remove(filepath.Join(root, "fos-bundle.001")))
	run() // no pieces: the unpacked fos/ runs as it is
	boots, _ := os.ReadFile(filepath.Join(root, "boots"))
	if string(boots) != "booted\nbooted\nbooted\n" {
		t.Fatalf("boots %q", boots)
	}
	if fi, err := os.Stat(filepath.Join(root, "fos-bundle.tgz")); err != nil || fi.Size() != int64(len(b)) {
		t.Fatal("a boot with no pieces truncated the joined bundle")
	}
}

// A training claim carries what the trainer needs: the demo edit (edit_id,
// kind style_demo), style_version and the sources (links as they are,
// uploads and past edits as signed file links). A revision renders into the
// same demo edit as its next version.
func TestTrainingClaimCarriesSources(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Trainer Mac", false)
	past := e.edit("Past reel", "posted", 1)
	r := e.call("POST", "/uploads", e.manager, map[string]any{"purpose": "style_source", "name": "ref.mp4", "size_bytes": 3})
	want(t, r, 201)
	up := r.body["id"].(string)
	want(t, e.call("PUT", "/uploads/"+up+"/parts/1", e.manager, []byte("ref")), 200)
	want(t, e.call("POST", "/uploads/"+up+"/complete", e.manager, map[string]any{}), 200)
	r = e.call("POST", "/styles/train", e.manager, map[string]any{"name": "Bold cuts", "purpose": "Fast cuts with bold captions", "test_footage": "talking", "worker_id": m.worker,
		"sources": []map[string]any{{"kind": "link", "url": "https://www.instagram.com/reel/abc"}, {"kind": "edit", "edit_id": past}, {"kind": "upload", "upload_id": up}}})
	want(t, r, 201)
	style, job := r.body["style_id"].(string), uuid.MustParse(r.body["job_id"].(string))
	cl := e.claim(m, job)
	want(t, cl, 200)
	strict(t, cl.raw, &studio.ClaimPayload{})
	j := cl.body["job"].(map[string]any)
	demo, _ := j["edit_id"].(string)
	if demo == "" || j["style_version"] != float64(1) || j["latest_version"] != nil || j["edit_name"] != "Bold cuts demo" {
		t.Fatalf("training claim %v", j)
	}
	if k := e.scalar(`SELECT kind FROM fos_studio_edits WHERE id = $1`, demo); k != "style_demo" {
		t.Fatalf("demo edit kind %s", k)
	}
	srcs := j["sources"].([]any)
	if len(srcs) != 3 {
		t.Fatalf("sources %v", srcs)
	}
	byKind := map[string]map[string]any{}
	for _, x := range srcs {
		byKind[x.(map[string]any)["kind"].(string)] = x.(map[string]any)
	}
	if l := byKind["link"]; l["url"] != "https://www.instagram.com/reel/abc" || l["file_url"] != nil {
		t.Fatalf("link source %v", l)
	}
	if ed := byKind["edit"]; ed["file_url"] == nil || ed["name"] != "Past reel" {
		t.Fatalf("edit source %v", ed)
	}
	if u := byKind["upload"]; u["file_url"] == nil || u["name"] != "ref.mp4" {
		t.Fatalf("upload source %v", u)
	}
	// The trainer registers v1 on the demo edit and posts the demo.
	vid := e.workerUpload(m, "demo.mp4", []byte("mp4"))
	want(t, e.wcall("POST", "/studio/versions", m.token, map[string]any{"edit_id": demo, "number": 1, "video_upload_id": vid, "duration_s": 1, "job_id": job}), 201)
	want(t, e.wcall("POST", "/studio/styles/"+style+"/demo", m.token, map[string]any{"version": 1, "edit_id": demo, "gate_report": map[string]any{"ok": true}}), 200)
	want(t, e.wcall("POST", "/studio/jobs/"+job.String()+"/finish", m.token, map[string]any{"status": "done"}), 200)
	if r := e.call("GET", "/edits/search?q=Bold", e.owner, nil); len(r.body["items"].([]any)) != 0 {
		t.Fatalf("the demo edit shows in search: %s", r.raw)
	}
	r = e.call("POST", "/styles/"+style+"/revise", e.manager, map[string]any{"ask": "Bigger captions"})
	want(t, r, 201)
	cl = e.claim(m, uuid.MustParse(r.body["job_id"].(string)))
	want(t, cl, 200)
	j = cl.body["job"].(map[string]any)
	if j["edit_id"] != demo || j["style_version"] != float64(2) || j["latest_version"] != float64(1) || len(j["sources"].([]any)) != 3 {
		t.Fatalf("revise claim %v", j)
	}
}

// An upload source finished after the style was made frees the training
// job: it waits, then claims once the upload completes.
func TestUploadSourceReleasesTraining(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Waiting trainer", false)
	r := e.call("POST", "/uploads", e.manager, map[string]any{"purpose": "style_source", "name": "late.mp4", "size_bytes": 4})
	want(t, r, 201)
	up := r.body["id"].(string)
	r = e.call("POST", "/styles/train", e.manager, map[string]any{"purpose": "Slow and moody cuts", "test_footage": "faceless", "worker_id": m.worker,
		"sources": []map[string]any{{"kind": "upload", "upload_id": up}}})
	want(t, r, 201)
	job := uuid.MustParse(r.body["job_id"].(string))
	if cl := e.claim(m, job); cl.status != 409 || cl.msg() != "New style waits for its uploads to finish" {
		t.Fatalf("claim before the upload: %s", cl.raw)
	}
	want(t, e.call("PUT", "/uploads/"+up+"/parts/1", e.manager, []byte("late")), 200)
	want(t, e.call("POST", "/uploads/"+up+"/complete", e.manager, map[string]any{}), 200)
	cl := e.claim(m, job)
	want(t, cl, 200)
	src := cl.body["job"].(map[string]any)["sources"].([]any)[0].(map[string]any)
	if src["state"] != "fetched" || src["file_url"] == nil {
		t.Fatalf("source %v", src)
	}
}

// The dock restores on reload (§3.4): GET /threads/:id/player gives back
// what PUT saved, only to the thread's owner, and null once the edit is gone.
func TestPlayerRestores(t *testing.T) {
	e := newEnv(t)
	ed := e.edit("Docked reel", "review", 2)
	th := e.thread(e.owner, nil)
	r := e.call("GET", "/threads/"+th.String()+"/player", e.owner, nil)
	want(t, r, 200)
	if r.body["player"] != nil {
		t.Fatalf("nothing docked yet: %s", r.raw)
	}
	want(t, e.call("PUT", "/threads/"+th.String()+"/player", e.owner, map[string]any{"edit_id": ed, "version": 2, "at_ms": 14000}), 204)
	r = e.call("GET", "/threads/"+th.String()+"/player", e.owner, nil)
	want(t, r, 200)
	strict(t, r.raw, &studio.ThreadPlayer{})
	p, _ := r.body["player"].(map[string]any)
	if p["edit_id"] != ed.String() || p["version"] != float64(2) || p["at_ms"] != float64(14000) {
		t.Fatalf("player %s", r.raw)
	}
	wantErr(t, e.call("GET", "/threads/"+th.String()+"/player", e.manager, nil), 404, "not_found")
	e.exec(`DELETE FROM fos_studio_edits WHERE id = $1`, ed)
	if r := e.call("GET", "/threads/"+th.String()+"/player", e.owner, nil); r.body["player"] != nil {
		t.Fatalf("a gone edit still docks: %s", r.raw)
	}
}
