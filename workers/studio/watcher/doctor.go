package watcher

// The Studio self-check (spec/modules/M02-studio.md 6.17, item M02-W03):
// `fos-worker doctor --json` reports {ok, version, failing[], caps[]}. The
// heartbeat carries its caps and version and adds its failing checks, so
// Go's release gate (6.4 check 6) sees them. The report is cached and run
// again after every job and every bundle install.

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// DoctorReport is what fos-worker doctor --json prints.
type DoctorReport struct {
	OK      bool     `json:"ok"`
	Version string   `json:"version"`
	Failing []string `json:"failing"`
	Caps    []string `json:"caps"`
}

// Doctor runs and caches the Studio self-check.
type Doctor struct {
	Cmd     []string
	Env     []string
	Every   time.Duration
	Timeout time.Duration
	Log     func(format string, args ...any)

	mu   sync.Mutex
	last *DoctorReport
	at   time.Time
	run  func(ctx context.Context) (DoctorReport, error)
}

// NewDoctor runs `<cmd> doctor --json` at most every 10 minutes.
func NewDoctor(cmd []string, env []string) *Doctor {
	return &Doctor{Cmd: cmd, Env: env, Every: 10 * time.Minute, Timeout: 3 * time.Minute, Log: func(string, ...any) {}}
}

// Invalidate makes the next report run the check again.
func (d *Doctor) Invalidate() {
	d.mu.Lock()
	d.last = nil
	d.mu.Unlock()
}

// Report is the cached self-check, refreshed when stale.
func (d *Doctor) Report(ctx context.Context) DoctorReport {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.last != nil && time.Since(d.at) < d.Every {
		return *d.last
	}
	run := d.run
	if run == nil {
		run = d.exec
	}
	r, err := run(ctx)
	if err != nil {
		if d.Log != nil {
			d.Log("watcher: self-check: %v", err)
		}
		name := "fos_worker"
		if !errors.Is(err, exec.ErrNotFound) && !errors.Is(err, os.ErrNotExist) {
			name = "fos_worker_doctor"
		}
		r = DoctorReport{OK: false, Failing: []string{name}, Caps: []string{}}
	}
	if r.Caps == nil {
		r.Caps = []string{}
	}
	if r.Failing == nil {
		r.Failing = []string{}
	}
	d.last, d.at = &r, time.Now()
	return r
}

func (d *Doctor) exec(ctx context.Context) (DoctorReport, error) {
	if len(d.Cmd) == 0 {
		return DoctorReport{}, exec.ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, d.Timeout)
	defer cancel()
	argv := append(append([]string{}, d.Cmd...), "doctor", "--json")
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = append(os.Environ(), d.Env...)
	out, err := cmd.Output()
	if err != nil {
		return DoctorReport{}, err
	}
	var r DoctorReport
	// The adapter prints one JSON line last; anything before it is log noise.
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &r); err != nil {
		return DoctorReport{}, err
	}
	return r, nil
}
