package watcher

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

const testToken = "fosw_0123456789abcdef0123456789abcdef_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0"

// TestHelperWorker is the child process the Studio loop starts in these
// tests (the os/exec helper-process pattern): `fos-worker run --job <id>`.
func TestHelperWorker(t *testing.T) {
	if os.Getenv("FOS_HELPER") != "1" {
		return
	}
	args := os.Args
	for i, a := range args {
		if a == "--" {
			args = args[i+1:]
			break
		}
	}
	if len(args) != 3 || args[0] != "run" || args[1] != "--job" {
		fmt.Println("bad args", args)
		os.Exit(2)
	}
	dir := filepath.Join(os.Getenv("FOS_WORKER_STATE"), "jobs", args[2])
	if _, err := os.Stat(filepath.Join(dir, "claim.json")); err != nil {
		fmt.Println("no claim.json")
		os.Exit(2)
	}
	switch os.Getenv("FOS_HELPER_MODE") {
	case "done":
		_ = os.WriteFile(filepath.Join(dir, "result.json"), []byte(`{"status":"done","claude_session_s":3.5}`), 0o600)
	case "fail":
		_ = os.WriteFile(filepath.Join(dir, "result.json"), []byte(`{"status":"failed","reason":"the cut QA failed"}`), 0o600)
	case "exit3":
		fmt.Println("ffmpeg: conform failed on clip C4934")
		os.Exit(3)
	case "hang":
		gc := exec.Command("sleep", "300")
		_ = gc.Start()
		_ = os.WriteFile(filepath.Join(dir, "pids"), []byte(fmt.Sprintf("%d %d", os.Getpid(), gc.Process.Pid)), 0o600)
		time.Sleep(5 * time.Minute)
	}
	os.Exit(0)
}

type fakeGo struct {
	t         *testing.T
	mu        sync.Mutex
	jobs      []string
	cancel    []string
	update    *string
	claimed   []string
	claim409  bool
	finishes  []map[string]any
	dropNext  int // finish calls to drop (connection closed)
	notStudio bool
	auth      []string
}

func (f *fakeGo) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	if r.Header.Get("Authorization") != "Bearer "+testToken {
		http.Error(w, `{"error":{"code":"token_invalid"}}`, 401)
		return
	}
	p := strings.TrimPrefix(r.URL.Path, studioPrefix)
	switch {
	case p == "/jobs" && r.Method == http.MethodGet:
		if f.notStudio {
			http.Error(w, `{"error":{"code":"not_a_studio_worker"}}`, 404)
			return
		}
		jobs := []map[string]string{}
		for _, id := range f.jobs {
			jobs = append(jobs, map[string]string{"id": id, "kind": "start_edit"})
		}
		out := map[string]any{"jobs": jobs, "paused": false, "cancel": append([]string{}, f.cancel...), "poll_every_s": 10}
		if f.update != nil {
			out["update"] = *f.update
		}
		_ = json.NewEncoder(w).Encode(out)
	case strings.HasSuffix(p, "/claim"):
		id := strings.Split(p, "/")[2]
		if f.claim409 {
			w.WriteHeader(409)
			_, _ = io.WriteString(w, `{"error":{"code":"claim_refused","message":"the queue is paused"}}`)
			return
		}
		f.claimed = append(f.claimed, id)
		f.jobs = nil
		_, _ = fmt.Fprintf(w, `{"job":{"id":%q,"ref":7,"kind":"start_edit","run_id":"r1","inputs":[]}}`, id)
	case strings.HasSuffix(p, "/finish"):
		if f.dropNext > 0 {
			f.dropNext--
			hj, _ := w.(http.Hijacker)
			conn, _, _ := hj.Hijack()
			conn.Close()
			return
		}
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		b["_id"] = strings.Split(p, "/")[2]
		f.finishes = append(f.finishes, b)
		_, _ = io.WriteString(w, `{}`)
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeGo) snapshot() (claimed []string, finishes []map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.claimed...), append([]map[string]any{}, f.finishes...)
}

type logBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *logBuf) Logf(format string, args ...any) {
	l.mu.Lock()
	fmt.Fprintf(&l.b, format+"\n", args...)
	l.mu.Unlock()
}

func (l *logBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

func newStudioEnv(t *testing.T, mode string) (*Studio, *fakeGo, *logBuf) {
	t.Helper()
	f := &fakeGo{t: t}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	logs := &logBuf{}
	st := NewStudio(Config{APIURL: srv.URL, Token: testToken}, filepath.Join(t.TempDir(), "worker.json"), t.TempDir())
	st.WorkerCmd = []string{os.Args[0], "-test.run=^TestHelperWorker$", "--"}
	st.Env = []string{"FOS_HELPER=1", "FOS_HELPER_MODE=" + mode}
	st.KillGrace = 2 * time.Second
	st.Log = logs.Logf
	t.Cleanup(func() {
		st.stopRunning()
		if strings.Contains(logs.String(), testToken) {
			t.Errorf("the machine token reached the log:\n%s", logs.String())
		}
	})
	return st, f, logs
}

func waitIdle(t *testing.T, st *Studio) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for st.RunningJob() != nil {
		if time.Now().After(deadline) {
			t.Fatal("the job never ended")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

const jobA = "aaaaaaaa-0000-4000-8000-000000000001"

func TestStudioLoopClaimsRunsAndFinishes(t *testing.T) {
	st, f, _ := newStudioEnv(t, "done")
	f.jobs = []string{jobA}
	if _, err := st.Once(context.Background()); err != nil {
		t.Fatal(err)
	}
	if id := st.RunningJob(); id == nil || *id != jobA {
		t.Fatalf("running %v", id)
	}
	waitIdle(t, st)
	claimed, fin := f.snapshot()
	if len(claimed) != 1 || len(fin) != 1 || fin[0]["status"] != "done" || fin[0]["_id"] != jobA {
		t.Fatalf("claimed %v finishes %v", claimed, fin)
	}
	if u, _ := fin[0]["usage"].(map[string]any); u["claude_session_s"] != 3.5 {
		t.Fatalf("usage %v", fin[0]["usage"])
	}
	info, err := os.Stat(filepath.Join(st.StateDir, "jobs", jobA, "claim.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("claim.json %v %v", info, err)
	}
	if n := st.Settle(context.Background()); n != 0 {
		t.Fatalf("%d still pending", n)
	}
}

func TestStudioLoopFailedResultCarriesReason(t *testing.T) {
	st, f, _ := newStudioEnv(t, "fail")
	f.jobs = []string{jobA}
	_, _ = st.Once(context.Background())
	waitIdle(t, st)
	_, fin := f.snapshot()
	if len(fin) != 1 || fin[0]["status"] != "failed" || fin[0]["reason"] != "the cut QA failed" {
		t.Fatalf("finishes %v", fin)
	}
}

func TestStudioLoopNoResultUsesLastLogLine(t *testing.T) {
	st, f, _ := newStudioEnv(t, "exit3")
	f.jobs = []string{jobA}
	_, _ = st.Once(context.Background())
	waitIdle(t, st)
	_, fin := f.snapshot()
	if len(fin) != 1 || fin[0]["status"] != "failed" || fin[0]["reason"] != "ffmpeg: conform failed on clip C4934" {
		t.Fatalf("finishes %v", fin)
	}
}

func TestStudioLoopDroppedConnectionResendsPendingFinish(t *testing.T) {
	st, f, _ := newStudioEnv(t, "done")
	f.jobs = []string{jobA}
	f.dropNext = 1
	_, _ = st.Once(context.Background())
	waitIdle(t, st)
	_, fin := f.snapshot()
	if len(fin) != 0 {
		t.Fatalf("the dropped finish arrived anyway: %v", fin)
	}
	raw, err := os.ReadFile(filepath.Join(st.StateDir, "pending.json"))
	if err != nil || !strings.Contains(string(raw), `"status": "done"`) {
		t.Fatalf("pending.json %s %v", raw, err)
	}
	// The watcher restarts (a new loop on the same state folder): the first poll re-sends it.
	again := NewStudio(st.Config, st.ConfigPath, st.StateDir)
	again.Log = st.Log
	if _, err := again.Once(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, fin = f.snapshot()
	if len(fin) != 1 || fin[0]["status"] != "done" || fin[0]["_id"] != jobA {
		t.Fatalf("finishes %v", fin)
	}
	if again.Settle(context.Background()) != 0 {
		t.Fatal("still pending after Go took it")
	}
}

func TestStudioLoopCancelKillsTheProcessGroup(t *testing.T) {
	st, f, _ := newStudioEnv(t, "hang")
	f.jobs = []string{jobA}
	_, _ = st.Once(context.Background())
	pidFile := filepath.Join(st.StateDir, "jobs", jobA, "pids")
	var pids []int
	for i := 0; i < 500 && len(pids) < 2; i++ {
		if b, err := os.ReadFile(pidFile); err == nil {
			pids = nil
			for _, s := range strings.Fields(string(b)) {
				n, _ := strconv.Atoi(s)
				pids = append(pids, n)
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if len(pids) != 2 {
		t.Fatal("the helper never started its grandchild")
	}
	f.mu.Lock()
	f.cancel = []string{jobA}
	f.mu.Unlock()
	_, _ = st.Once(context.Background())
	waitIdle(t, st)
	for _, pid := range pids {
		gone := false
		for i := 0; i < 250; i++ {
			if err := syscall.Kill(pid, 0); errors.Is(err, syscall.ESRCH) {
				gone = true
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if !gone {
			_ = syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("process %d outlived the cancel", pid)
		}
	}
	_, fin := f.snapshot()
	if len(fin) != 1 || fin[0]["status"] != "cancelled" {
		t.Fatalf("finishes %v", fin)
	}
}

func TestStudioLoopClosesACancelledJobNotRunningHere(t *testing.T) {
	st, f, _ := newStudioEnv(t, "done")
	f.cancel = []string{jobA}
	_, _ = st.Once(context.Background())
	_, fin := f.snapshot()
	if len(fin) != 1 || fin[0]["status"] != "cancelled" || !strings.Contains(fin[0]["reason"].(string), "nothing was running it") {
		t.Fatalf("finishes %v", fin)
	}
}

func TestStudioLoopUpdatesOnlyBetweenJobs(t *testing.T) {
	st, f, _ := newStudioEnv(t, "hang")
	var updates []string
	st.Update = func(_ context.Context, r string) error { updates = append(updates, r); return nil }
	f.jobs = []string{jobA}
	_, _ = st.Once(context.Background())
	rel := "974cc95-0.1.0"
	f.mu.Lock()
	f.update = &rel
	f.mu.Unlock()
	_, _ = st.Once(context.Background()) // a job is running: no update
	if len(updates) != 0 {
		t.Fatalf("updated mid-job: %v", updates)
	}
	f.mu.Lock()
	f.cancel = []string{jobA}
	f.mu.Unlock()
	_, _ = st.Once(context.Background())
	waitIdle(t, st)
	f.mu.Lock()
	f.cancel = nil
	f.jobs = []string{"bbbbbbbb-0000-4000-8000-000000000002"}
	f.mu.Unlock()
	_, _ = st.Once(context.Background()) // idle: update first, no claim this round
	claimed, _ := f.snapshot()
	if len(updates) != 1 || updates[0] != rel || len(claimed) != 1 {
		t.Fatalf("updates %v claimed %v", updates, claimed)
	}
}

func TestStudioLoopRefusedClaimStartsNothing(t *testing.T) {
	st, f, logs := newStudioEnv(t, "done")
	f.jobs = []string{jobA}
	f.claim409 = true
	if _, err := st.Once(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st.RunningJob() != nil || !strings.Contains(logs.String(), "the queue is paused") {
		t.Fatalf("running %v log %s", st.RunningJob(), logs.String())
	}
}

func TestStudioLoopWithoutAStudioProfile(t *testing.T) {
	st, f, _ := newStudioEnv(t, "done")
	f.notStudio = true
	if _, err := st.Once(context.Background()); !errors.Is(err, ErrNotStudio) {
		t.Fatalf("err %v", err)
	}
}

func TestStudioLoopRevokedTokenStops(t *testing.T) {
	st, _, _ := newStudioEnv(t, "done")
	st.Config.Token = "fosw_ffffffffffffffffffffffffffffffff_revoked"
	if err := st.Run(context.Background()); !errors.Is(err, ErrRevoked) {
		t.Fatalf("err %v", err)
	}
}

// ---------- doctor and bundle ----------

func TestDoctorFeedsTheHeartbeat(t *testing.T) {
	w := New(Config{APIURL: "http://x", Token: testToken})
	w.Checks = nil
	w.Doctor = &Doctor{Every: time.Hour, run: func(context.Context) (DoctorReport, error) {
		return DoctorReport{OK: false, Version: "974cc95-0.1.0", Failing: []string{"ffmpeg"}, Caps: []string{"edit"}}, nil
	}}
	b := w.beat(context.Background())
	if b.BundleVersion != "974cc95-0.1.0" || b.SelfCheck.OK || strings.Join(b.SelfCheck.Failing, ",") != "ffmpeg" || strings.Join(b.Caps, ",") != "edit" {
		t.Fatalf("beat %+v", b)
	}
	missing := &Doctor{Cmd: []string{filepath.Join(t.TempDir(), "no-such-fos-worker")}, Every: time.Hour, Timeout: time.Second}
	if r := missing.Report(context.Background()); r.OK || strings.Join(r.Failing, ",") != "fos_worker" || len(r.Caps) != 0 {
		t.Fatalf("report %+v", r)
	}
}

func writeScript(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
}

func makeTgz(t *testing.T, files map[string]string, modes map[string]int64) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		mode := int64(0o644)
		if m, ok := modes[name]; ok {
			mode = m
		}
		_ = tw.WriteHeader(&tar.Header{Name: name, Mode: mode, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

func TestWatcherInstallsBundle(t *testing.T) {
	release := "974cc95-0.1.0"
	tgz := makeTgz(t, map[string]string{
		"RELEASE":                                     release + "\n",
		"boot.sh":                                     "#!/bin/sh\n",
		"fos-worker/pyproject.toml":                   "[project]\nname = \"fos-worker\"\n",
		"fos-worker/fos_worker/__init__.py":           "VERSION = \"0.1.0\"\n",
		"glassjaw/glassjaw/live.py":                   "",
		"glassjaw/skills/brody-dialogue-cut/SKILL.md": "---\nname: cut\n---\n",
	}, map[string]int64{"boot.sh": 0o755})
	var mediaAuth []string
	mux := http.NewServeMux()
	mux.HandleFunc(studioPrefix+"/bundle", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+testToken {
			http.Error(w, "no", 401)
			return
		}
		http.Redirect(w, r, "/api/v1/fos/media/v1.signed.link", http.StatusFound)
	})
	mux.HandleFunc("/api/v1/fos/media/", func(w http.ResponseWriter, r *http.Request) {
		mediaAuth = append(mediaAuth, r.Header.Get("Authorization"))
		_, _ = w.Write(tgz)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	state, bin := t.TempDir(), t.TempDir()
	uvLog := filepath.Join(bin, "uv.log")
	writeScript(t, filepath.Join(bin, "uv"), `echo "$@" >> "`+uvLog+`"`+"\n")
	writeScript(t, filepath.Join(bin, "fos-worker"), `
case "$1" in
  doctor)
    if [ -f "$FOS_WORKER_STATE/bundle/current/RELEASE" ]; then
      echo "loading..."
      printf '{"ok": true, "version": "%s", "failing": [], "caps": ["edit", "render"]}\n' "$(cat "$FOS_WORKER_STATE/bundle/current/RELEASE")"
    else
      echo '{"ok": false, "version": "dev-0.1.0", "failing": ["glassjaw"], "caps": []}'
    fi ;;
  setup|sync-skills) echo "$@" >> "$FOS_WORKER_STATE/calls.log" ;;
esac
`)
	env := []string{"FOS_WORKER_STATE=" + state}
	cfg := Config{APIURL: srv.URL, Token: testToken}
	doc := NewDoctor([]string{filepath.Join(bin, "fos-worker")}, env)
	w := New(cfg)
	w.Checks = nil
	w.Doctor = doc
	before := w.beat(context.Background())
	if len(before.Caps) != 0 || before.BundleVersion != "dev-0.1.0" || before.SelfCheck.OK {
		t.Fatalf("before %+v", before)
	}
	inst := NewInstaller(cfg, state, []string{filepath.Join(bin, "fos-worker")})
	inst.UV, inst.Env = filepath.Join(bin, "uv"), env
	inst.AfterInstall = func(string) { doc.Invalidate() }
	if err := inst.Install(context.Background(), release); err != nil {
		t.Fatal(err)
	}
	after := w.beat(context.Background())
	if strings.Join(after.Caps, ",") != "edit,render" || after.BundleVersion != release || !after.SelfCheck.OK {
		t.Fatalf("after %+v", after)
	}
	if inst.Current() != release {
		t.Fatalf("current %q", inst.Current())
	}
	uv, _ := os.ReadFile(uvLog)
	if strings.TrimSpace(string(uv)) != "tool install --force "+filepath.Join(state, "bundle", release, "fos-worker") {
		t.Fatalf("uv %q", uv)
	}
	calls, _ := os.ReadFile(filepath.Join(state, "calls.log"))
	if !strings.Contains(string(calls), "setup --bundle "+filepath.Join(state, "bundle", release)) || !strings.Contains(string(calls), "sync-skills --root") {
		t.Fatalf("calls %q", calls)
	}
	if fi, err := os.Stat(filepath.Join(state, "bundle", "current", "boot.sh")); err != nil || fi.Mode().Perm()&0o100 == 0 {
		t.Fatalf("boot.sh %v %v", fi, err)
	}
	if len(mediaAuth) != 1 || mediaAuth[0] != "" {
		t.Fatalf("the machine token went to the signed link: %q", mediaAuth)
	}
	// Installing the same release again is a no-op; a different one than Go serves is refused.
	if err := inst.Install(context.Background(), release); err != nil {
		t.Fatal(err)
	}
	if err := inst.Install(context.Background(), "abcdef0-0.2.0"); err == nil || !strings.Contains(err.Error(), "the release is abcdef0-0.2.0") {
		t.Fatalf("err %v", err)
	}
}

func TestBundleUntarRefusesEscapesAndLinks(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.tgz")
	_ = os.WriteFile(bad, makeTgz(t, map[string]string{"../evil": "x"}, nil), 0o600)
	if err := untar(bad, filepath.Join(dir, "out")); err == nil || !strings.Contains(err.Error(), "outside") {
		t.Fatalf("err %v", err)
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "l", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"})
	_ = tw.Close()
	_ = gz.Close()
	link := filepath.Join(dir, "link.tgz")
	_ = os.WriteFile(link, buf.Bytes(), 0o600)
	if err := untar(link, filepath.Join(dir, "out2")); err == nil || !strings.Contains(err.Error(), "link") {
		t.Fatalf("err %v", err)
	}
}

func TestBundleNotBuiltIs503(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(503)
		_, _ = io.WriteString(w, `{"error":{"code":"not_configured","message":"The release bundle isn't built yet (974cc95-0.1.0)."}}`)
	}))
	defer srv.Close()
	inst := NewInstaller(Config{APIURL: srv.URL, Token: testToken}, t.TempDir(), nil)
	if err := inst.Install(context.Background(), ""); err == nil || !strings.Contains(err.Error(), "isn't built yet") {
		t.Fatalf("err %v", err)
	}
}
