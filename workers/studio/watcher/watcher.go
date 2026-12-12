// Package watcher is the FounderOS Mac watcher's heartbeat loop and
// self-check (spec/modules/M06-compute.md §6.4 step 4). Macs call Go, never
// the other way round: every 15 s the watcher posts a heartbeat to
// /api/v1/fos-worker/heartbeat with its machine token, backs off on 5xx, and
// exits on 401 (the token was revoked or rotated). M02 adds claim, progress
// and run on top.
package watcher

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
	"time"
)

// Version is the watcher's version, reported in every beat.
const Version = "0.1.0"

// Config is worker.json, written by the install script or the desktop app.
type Config struct {
	APIURL        string   `json:"api_url"`
	Token         string   `json:"token"`
	Caps          []string `json:"caps,omitempty"`
	BundleVersion string   `json:"bundle_version,omitempty"`
	// WorkerCmd starts the Studio adapter (default: fos-worker on PATH).
	WorkerCmd []string `json:"worker_cmd,omitempty"`
	// Fake names a fake worker scenario (SPEC 6.13; tests only).
	Fake string `json:"fake,omitempty"`
}

// LoadConfig reads worker.json and refuses one other users can read.
func LoadConfig(path string) (Config, error) {
	st, err := os.Stat(path)
	if err != nil {
		return Config{}, err
	}
	if st.Mode().Perm()&0o077 != 0 {
		return Config{}, fmt.Errorf("%s is readable by others (mode %o); run chmod 600 on it", path, st.Mode().Perm())
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	if c.APIURL == "" || !strings.HasPrefix(c.Token, "fosw_") {
		return Config{}, errors.New("worker.json needs api_url and a fosw_ token")
	}
	c.APIURL = strings.TrimRight(c.APIURL, "/")
	return c, nil
}

// SelfCheck is what the watcher reports about itself.
type SelfCheck struct {
	OK      bool     `json:"ok"`
	Failing []string `json:"failing"`
}

// Check is one self-check; it returns a short failing name, or "".
type Check func() string

// DefaultChecks are the thin self-checks: enough disk, and the tools each
// declared capability needs.
func DefaultChecks(caps []string) []Check {
	checks := []Check{func() string {
		if gb, err := diskFreeGB(os.TempDir()); err == nil && gb < 5 {
			return "disk_low"
		}
		return ""
	}}
	need := map[string][]string{"edit": {"ffmpeg"}, "render": {"ffmpeg"}}
	for _, c := range caps {
		for _, bin := range need[c] {
			bin := bin
			checks = append(checks, func() string {
				if _, err := exec.LookPath(bin); err != nil {
					return "missing_" + bin
				}
				return ""
			})
		}
		if c == "grade" {
			checks = append(checks, func() string {
				if _, err := os.Stat("/Applications/DaVinci Resolve/DaVinci Resolve.app"); err != nil {
					return "missing_resolve"
				}
				return ""
			})
		}
	}
	return checks
}

func diskFreeGB(path string) (float64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(path, &s); err != nil {
		return 0, err
	}
	return float64(s.Bavail) * float64(s.Bsize) / (1 << 30), nil
}

func runChecks(checks []Check) SelfCheck {
	sc := SelfCheck{OK: true, Failing: []string{}}
	for _, c := range checks {
		if f := c(); f != "" {
			sc.OK = false
			sc.Failing = append(sc.Failing, f)
		}
	}
	return sc
}

// Beat is the heartbeat body (M06 §5.3).
type Beat struct {
	Hostname       string    `json:"hostname"`
	Platform       string    `json:"platform"`
	Arch           string    `json:"arch"`
	WatcherVersion string    `json:"watcher_version"`
	BundleVersion  string    `json:"bundle_version"`
	SelfCheck      SelfCheck `json:"self_check"`
	Caps           []string  `json:"caps"`
	RunningJobID   *string   `json:"running_job_id"`
	Resources      struct {
		CPUCount   int     `json:"cpu_count"`
		MemoryMB   int     `json:"memory_mb"`
		DiskFreeGB float64 `json:"disk_free_gb"`
	} `json:"resources"`
}

// Reply is the server's answer.
type Reply struct {
	ComputerID string `json:"computer_id"`
	Status     string `json:"status"`
	NextBeatMS int    `json:"next_beat_ms"`
}

// ErrRevoked ends the loop: the server answered 401.
var ErrRevoked = errors.New("the machine token was refused (revoked or rotated); add this Mac again from Compute")

// Watcher runs the heartbeat loop.
type Watcher struct {
	Config Config
	HTTP   *http.Client
	Checks []Check
	// Job reports the running job id (M02 sets it); nil means idle.
	Job func() *string
	// Doctor is the Studio self-check (fos-worker doctor); when set it gives
	// the beat its caps and bundle version and adds its failing checks.
	Doctor *Doctor
	// Interval is the beat period until the server says otherwise (15 s).
	Interval time.Duration
	// MaxBackoff caps the wait after 5xx or network errors (5 min).
	MaxBackoff time.Duration
	Log        func(format string, args ...any)
	sleep      func(context.Context, time.Duration) error
}

// New builds a watcher with the defaults.
func New(c Config) *Watcher {
	return &Watcher{Config: c, HTTP: &http.Client{Timeout: 20 * time.Second}, Checks: DefaultChecks(c.Caps),
		Interval: 15 * time.Second, MaxBackoff: 5 * time.Minute, Log: func(string, ...any) {}}
}

func (w *Watcher) beat(ctx context.Context) Beat {
	b := Beat{Platform: runtime.GOOS, Arch: runtime.GOARCH, WatcherVersion: Version, BundleVersion: w.Config.BundleVersion,
		SelfCheck: runChecks(w.Checks), Caps: w.Config.Caps}
	if w.Doctor != nil {
		r := w.Doctor.Report(ctx)
		b.Caps = r.Caps
		if r.Version != "" {
			b.BundleVersion = r.Version
		}
		for _, f := range r.Failing {
			b.SelfCheck.Failing = append(b.SelfCheck.Failing, f)
		}
		b.SelfCheck.OK = b.SelfCheck.OK && r.OK && len(b.SelfCheck.Failing) == 0
	}
	if b.Caps == nil {
		b.Caps = []string{}
	}
	b.Hostname, _ = os.Hostname()
	b.Resources.CPUCount = runtime.NumCPU()
	if gb, err := diskFreeGB(os.TempDir()); err == nil {
		b.Resources.DiskFreeGB = float64(int(gb*10)) / 10
	}
	if w.Job != nil {
		b.RunningJobID = w.Job()
	}
	return b
}

// Once sends one heartbeat. It returns ErrRevoked on 401, a retryable error
// on 5xx or a network failure, and the server's next interval otherwise.
func (w *Watcher) Once(ctx context.Context) (time.Duration, error) {
	body, _ := json.Marshal(w.beat(ctx))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.Config.APIURL+"/api/v1/fos-worker/heartbeat", bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+w.Config.Token)
	resp, err := w.HTTP.Do(req)
	if err != nil {
		return 0, fmt.Errorf("heartbeat: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return 0, ErrRevoked
	case resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests:
		return 0, fmt.Errorf("heartbeat: HTTP %d", resp.StatusCode)
	case resp.StatusCode >= 400:
		return 0, fmt.Errorf("heartbeat refused: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var r Reply
	if err := json.Unmarshal(raw, &r); err == nil && r.NextBeatMS > 0 {
		return time.Duration(r.NextBeatMS) * time.Millisecond, nil
	}
	return w.Interval, nil
}

// Run beats until ctx ends or the token is refused. On 5xx or a network
// error it backs off (doubling from the interval, capped at MaxBackoff).
func (w *Watcher) Run(ctx context.Context) error {
	sleep := w.sleep
	if sleep == nil {
		sleep = func(ctx context.Context, d time.Duration) error {
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-t.C:
				return nil
			}
		}
	}
	backoff := time.Duration(0)
	for {
		next, err := w.Once(ctx)
		switch {
		case errors.Is(err, ErrRevoked):
			w.Log("watcher: %v", err)
			return ErrRevoked
		case err != nil:
			if backoff == 0 {
				backoff = w.Interval
			} else {
				backoff *= 2
			}
			if backoff > w.MaxBackoff {
				backoff = w.MaxBackoff
			}
			w.Log("watcher: %v; retrying in %s", err, backoff)
			next = backoff
		default:
			backoff = 0
		}
		if err := sleep(ctx, next); err != nil {
			return nil
		}
	}
}
