package watcher

// The Studio loop (spec/modules/M02-studio.md 6.17, item M02-W02): poll
// GET /api/v1/fos-worker/studio/jobs?queue=1 every 10 s, claim the first
// job, run `fos-worker run --job <id>` as its own process group, and finish
// it. A cancel in the poll's cancel[] stops the process group. The final
// status is written to pending.json first and re-sent on every poll until Go
// has it (Go keeps finish idempotent). Bundle updates (the poll's update)
// install only between jobs.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const studioPrefix = "/api/v1/fos-worker/studio"

// Finish is the body of POST /jobs/:id/finish.
type Finish struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	Usage  *struct {
		ClaudeSessionS float64 `json:"claude_session_s"`
	} `json:"usage,omitempty"`
}

// pollReply is GET /jobs?queue=1 (Go's studio.PollReply).
type pollReply struct {
	Jobs []struct {
		ID   string `json:"id"`
		Kind string `json:"kind"`
	} `json:"jobs"`
	Paused     bool     `json:"paused"`
	Cancel     []string `json:"cancel"`
	Update     *string  `json:"update"`
	PollEveryS int      `json:"poll_every_s"`
}

type runningJob struct {
	id        string
	cmd       *exec.Cmd
	cancelled bool
	done      chan struct{}
}

// Studio runs the job loop next to the heartbeat.
type Studio struct {
	Config     Config
	ConfigPath string
	HTTP       *http.Client
	// StateDir holds pending.json, jobs/<id>/{claim,result}.json and run logs.
	StateDir string
	// WorkerCmd is how to start the adapter; "run --job <id>" is appended.
	WorkerCmd []string
	// Env is added to the child's environment.
	Env []string
	// PollEvery is the poll period until Go says otherwise (10 s).
	PollEvery time.Duration
	// KillGrace is how long a cancelled job gets between SIGTERM and SIGKILL.
	KillGrace time.Duration
	// Update installs a release between jobs (the bundle installer); nil skips updates.
	Update func(ctx context.Context, release string) error
	// AfterJob runs when a job ends (the watcher refreshes its self-check).
	AfterJob func()
	Log      func(format string, args ...any)

	mu      sync.Mutex // guards running
	pmu     sync.Mutex // guards pending.json (held across finish calls, so never with mu)
	running *runningJob
	sleep   func(context.Context, time.Duration) error
}

// NewStudio builds the loop with the defaults.
func NewStudio(c Config, configPath, stateDir string) *Studio {
	cmd := c.WorkerCmd
	if len(cmd) == 0 {
		cmd = []string{"fos-worker"}
	}
	return &Studio{Config: c, ConfigPath: configPath, HTTP: &http.Client{Timeout: 30 * time.Second}, StateDir: stateDir,
		WorkerCmd: cmd, PollEvery: 10 * time.Second, KillGrace: 10 * time.Second, Log: func(string, ...any) {}}
}

// RunningJob is the heartbeat's running_job_id.
func (s *Studio) RunningJob() *string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running == nil {
		return nil
	}
	id := s.running.id
	return &id
}

// ErrNotStudio means this machine has no Studio profile (Go answers 404).
var ErrNotStudio = errors.New("this machine isn't a Studio worker yet (no Studio profile)")

func (s *Studio) call(ctx context.Context, method, path string, body any, out any) (int, error) {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, s.Config.APIURL+path, rd)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+s.Config.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return 0, fmt.Errorf("%s %s: %w", method, path, scrub(err, s.Config.Token))
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode == http.StatusUnauthorized {
		return resp.StatusCode, ErrRevoked
	}
	if resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("%s %s: HTTP %d: %s", method, path, resp.StatusCode, errMessage(raw))
	}
	if out != nil {
		if b, ok := out.(*[]byte); ok {
			*b = raw
		} else if err := json.Unmarshal(raw, out); err != nil {
			return resp.StatusCode, fmt.Errorf("%s %s: %w", method, path, err)
		}
	}
	return resp.StatusCode, nil
}

func errMessage(raw []byte) string {
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &e) == nil && (e.Error.Code != "" || e.Error.Message != "") {
		return strings.TrimSpace(e.Error.Code + " " + e.Error.Message)
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// scrub keeps the token out of an error (a URL error can echo the request).
func scrub(err error, token string) error {
	if token == "" || !strings.Contains(err.Error(), token) {
		return err
	}
	return errors.New(strings.ReplaceAll(err.Error(), token, "fosw_…"))
}

// ---------- pending finishes ----------

func (s *Studio) pendingPath() string { return filepath.Join(s.StateDir, "pending.json") }

func (s *Studio) loadPending() map[string]Finish {
	out := map[string]Finish{}
	b, err := os.ReadFile(s.pendingPath())
	if err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return out
}

func (s *Studio) savePending(p map[string]Finish) error {
	b, _ := json.MarshalIndent(p, "", "  ")
	return writePrivate(s.pendingPath(), b)
}

// Record writes a job's final status locally first, then tries to send it.
func (s *Studio) Record(ctx context.Context, id string, f Finish) {
	s.pmu.Lock()
	p := s.loadPending()
	p[id] = f
	err := s.savePending(p)
	s.pmu.Unlock()
	if err != nil {
		s.Log("studio: writing pending.json: %v", err)
	}
	s.Settle(ctx)
}

// Settle re-sends every pending finish. Go's 200 (or any 4xx but 408 and 429:
// the job was closed some other way) clears it; a network error or 5xx keeps
// it for the next poll. It returns how many are still pending.
func (s *Studio) Settle(ctx context.Context) int {
	s.pmu.Lock()
	defer s.pmu.Unlock()
	p := s.loadPending()
	if len(p) == 0 {
		return 0
	}
	changed := false
	for id, f := range p {
		code, err := s.call(ctx, http.MethodPost, studioPrefix+"/jobs/"+id+"/finish", f, nil)
		switch {
		case err == nil:
			s.Log("studio: finished %s %s", id, f.Status)
			delete(p, id)
			changed = true
		case code >= 400 && code < 500 && code != 401 && code != 408 && code != 429:
			s.Log("studio: finish %s dropped: %v", id, err)
			delete(p, id)
			changed = true
		default:
			s.Log("studio: finish %s kept for the next try: %v", id, err)
		}
	}
	if changed {
		if err := s.savePending(p); err != nil {
			s.Log("studio: writing pending.json: %v", err)
		}
	}
	return len(p)
}

// ---------- the loop ----------

// Run polls until ctx ends or the token is refused.
func (s *Studio) Run(ctx context.Context) error {
	sleep := s.sleep
	if sleep == nil {
		sleep = sleepCtx
	}
	backoff := time.Duration(0)
	for {
		next, err := s.Once(ctx)
		switch {
		case errors.Is(err, ErrRevoked):
			s.stopRunning()
			return ErrRevoked
		case errors.Is(err, ErrNotStudio):
			next = 5 * time.Minute
		case err != nil:
			if backoff == 0 {
				backoff = s.PollEvery
			} else {
				backoff *= 2
			}
			if backoff > 5*time.Minute {
				backoff = 5 * time.Minute
			}
			s.Log("studio: %v; next poll in %s", err, backoff)
			next = backoff
		default:
			backoff = 0
		}
		if err := sleep(ctx, next); err != nil {
			s.stopRunning()
			return nil
		}
	}
}

// Once settles pending finishes, polls, honours cancels, and (idle) either
// updates the bundle or claims and starts the first job offered.
func (s *Studio) Once(ctx context.Context) (time.Duration, error) {
	s.Settle(ctx)
	var r pollReply
	code, err := s.call(ctx, http.MethodGet, studioPrefix+"/jobs?queue=1", nil, &r)
	if code == http.StatusNotFound {
		return 0, ErrNotStudio
	}
	if err != nil {
		return 0, err
	}
	next := s.PollEvery
	if r.PollEveryS > 0 {
		next = time.Duration(r.PollEveryS) * time.Second
	}
	s.cancel(ctx, r.Cancel)
	if s.RunningJob() != nil {
		return next, nil
	}
	if r.Update != nil && *r.Update != "" && s.Update != nil {
		s.Log("studio: updating to %s between jobs", *r.Update)
		if err := s.Update(ctx, *r.Update); err != nil {
			s.Log("studio: update to %s failed: %v", *r.Update, err)
		}
		return next, nil
	}
	if r.Paused || len(r.Jobs) == 0 {
		return next, nil
	}
	if err := s.claimAndStart(ctx, r.Jobs[0].ID); err != nil {
		if errors.Is(err, ErrRevoked) {
			return 0, err
		}
		s.Log("studio: %v", err)
	}
	return next, nil
}

func (s *Studio) jobDir(id string) string { return filepath.Join(s.StateDir, "jobs", id) }

func (s *Studio) claimAndStart(ctx context.Context, id string) error {
	if strings.ContainsAny(id, "/.\\") || id == "" {
		return fmt.Errorf("refusing job id %q", id)
	}
	var claim []byte
	if _, err := s.call(ctx, http.MethodPost, studioPrefix+"/jobs/"+id+"/claim", nil, &claim); err != nil {
		return fmt.Errorf("claim %s: %w", id, err)
	}
	dir := s.jobDir(id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// The claim holds signed footage links (capabilities): private to this user.
	if err := writePrivate(filepath.Join(dir, "claim.json"), claim); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(dir, "result.json"))
	logf, err := os.OpenFile(filepath.Join(dir, "run.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	argv := append(append([]string{}, s.WorkerCmd...), "run", "--job", id)
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Stdout, cmd.Stderr = logf, logf
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Env = append(append(os.Environ(), "FOS_WORKER_CONFIG="+s.ConfigPath, "FOS_WORKER_STATE="+s.StateDir), s.Env...)
	if err := cmd.Start(); err != nil {
		logf.Close()
		s.Record(ctx, id, Finish{Status: "failed", Reason: clip("the worker adapter didn't start: "+err.Error(), 300)})
		return nil
	}
	job := &runningJob{id: id, cmd: cmd, done: make(chan struct{})}
	s.mu.Lock()
	s.running = job
	s.mu.Unlock()
	s.Log("studio: claimed %s; running it (pid %d)", id, cmd.Process.Pid)
	go func() {
		werr := cmd.Wait()
		logf.Close()
		f := s.result(job, werr)
		// The finish is recorded (and sent once) before the job stops counting as running here.
		s.Record(context.WithoutCancel(ctx), id, f)
		s.mu.Lock()
		s.running = nil
		s.mu.Unlock()
		close(job.done)
		if s.AfterJob != nil {
			s.AfterJob()
		}
	}()
	return nil
}

// result reads result.json, or works the status out from how the child ended.
func (s *Studio) result(job *runningJob, werr error) Finish {
	var f Finish
	if b, err := os.ReadFile(filepath.Join(s.jobDir(job.id), "result.json")); err == nil && json.Unmarshal(b, &f) == nil {
		var u struct {
			ClaudeSessionS *float64 `json:"claude_session_s"`
		}
		if json.Unmarshal(b, &u) == nil && u.ClaudeSessionS != nil {
			f.Usage = &struct {
				ClaudeSessionS float64 `json:"claude_session_s"`
			}{*u.ClaudeSessionS}
		}
		switch f.Status {
		case "done", "cancelled":
			return f
		case "failed":
			if strings.TrimSpace(f.Reason) == "" {
				f.Reason = "the job failed"
			}
			f.Reason = clip(f.Reason, 300)
			return f
		}
	}
	s.mu.Lock()
	cancelled := job.cancelled
	s.mu.Unlock()
	switch {
	case cancelled:
		return Finish{Status: "cancelled", Reason: "stopped by a cancel"}
	case werr == nil:
		return Finish{Status: "done"}
	}
	reason := "the worker adapter exited: " + werr.Error()
	if tail := lastLine(filepath.Join(s.jobDir(job.id), "run.log")); tail != "" {
		reason = tail
	}
	return Finish{Status: "failed", Reason: clip(reason, 300)}
}

// cancel stops the process group of a cancelled job running here, and closes
// at once a cancelled job this machine holds but isn't running.
func (s *Studio) cancel(ctx context.Context, ids []string) {
	for _, id := range ids {
		s.mu.Lock()
		job := s.running
		s.mu.Unlock()
		s.pmu.Lock()
		pending := s.loadPending()
		s.pmu.Unlock()
		if job != nil && job.id == id {
			s.kill(job)
			continue
		}
		if _, ok := pending[id]; ok {
			continue
		}
		s.Log("studio: cancel %s (not running here): closing it", id)
		s.Record(ctx, id, Finish{Status: "cancelled", Reason: "stopped from the Queue; nothing was running it"})
	}
}

func (s *Studio) kill(job *runningJob) {
	s.mu.Lock()
	already := job.cancelled
	job.cancelled = true
	s.mu.Unlock()
	if already || job.cmd.Process == nil {
		return
	}
	pgid := job.cmd.Process.Pid
	s.Log("studio: cancel %s: stopping its process group", job.id)
	_ = syscall.Kill(-pgid, syscall.SIGTERM)
	go func() {
		select {
		case <-job.done:
		case <-time.After(s.KillGrace):
			_ = syscall.Kill(-pgid, syscall.SIGKILL)
		}
	}()
}

// stopRunning ends a running job when the watcher itself stops; its finish
// stays in pending.json for the next start.
func (s *Studio) stopRunning() {
	s.mu.Lock()
	job := s.running
	s.mu.Unlock()
	if job == nil {
		return
	}
	s.kill(job)
	select {
	case <-job.done:
	case <-time.After(s.KillGrace + time.Second):
	}
}

func lastLine(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	last := ""
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		if t := strings.TrimSpace(sc.Text()); t != "" {
			last = t
		}
	}
	return last
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

func writePrivate(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
