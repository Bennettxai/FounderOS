// Command fos-watcher is the FounderOS worker watcher (M06 §6.4, M02 §6.17).
// It beats every 15 s with the machine token from worker.json, and runs the
// Studio loop next to it: poll, claim, `fos-worker run --job <id>` as a
// process group, finish (re-sent until Go has it), cancel from the poll, and
// bundle updates between jobs. It exits 0 when the token is refused, so
// launchd (KeepAlive SuccessfulExit false) doesn't restart a revoked Mac.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/founderos/workers/studio/watcher"
)

func main() {
	home, _ := os.UserHomeDir()
	cfgPath := flag.String("config", defaultConfigPath(home), "worker.json path")
	state := flag.String("state", envOr("FOS_WORKER_STATE", filepath.Join(home, ".fos-worker")), "state folder (pending finishes, job logs, bundles)")
	noStudio := flag.Bool("no-studio", false, "only beat; don't take Studio work")
	flag.Parse()
	cfg, err := watcher.LoadConfig(*cfgPath)
	if err != nil {
		log.Fatalf("fos-watcher: %v", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	w := watcher.New(cfg)
	w.Log = log.Printf
	log.Printf("fos-watcher %s: beating to %s", watcher.Version, cfg.APIURL)
	if *noStudio {
		exit(w.Run(ctx))
		return
	}
	widenPath(home)
	workerCmd := resolveWorkerCmd(cfg, home)
	env := []string{"FOS_WORKER_CONFIG=" + *cfgPath, "FOS_WORKER_STATE=" + *state}
	if cfg.Fake != "" {
		env = append(env, "FOS_WORKER_FAKE="+cfg.Fake)
	}
	doc := watcher.NewDoctor(workerCmd, env)
	doc.Log = log.Printf
	st := watcher.NewStudio(cfg, *cfgPath, *state)
	st.WorkerCmd, st.Env, st.Log, st.AfterJob = workerCmd, env, log.Printf, doc.Invalidate
	inst := watcher.NewInstaller(cfg, *state, workerCmd)
	inst.Env, inst.Log, inst.UV = env, log.Printf, envOr("FOS_UV", lookOr("uv"))
	inst.AfterInstall = func(string) { doc.Invalidate() }
	st.Update = inst.Install
	w.Doctor, w.Job = doc, st.RunningJob

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if cfg.Fake == "" {
		go firstInstall(ctx, inst)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for _, loop := range []func(context.Context) error{w.Run, st.Run} {
		wg.Add(1)
		go func(run func(context.Context) error) {
			defer wg.Done()
			err := run(ctx)
			errs <- err
			cancel()
		}(loop)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if errors.Is(err, watcher.ErrRevoked) {
			exit(err)
			return
		}
	}
}

// firstInstall fetches the Studio bundle on a machine that has none yet, and
// tries again every 30 min until Go has one to give (M02 §6.17 Mac setup).
func firstInstall(ctx context.Context, inst *watcher.Installer) {
	for inst.Current() == "" {
		if err := inst.Install(ctx, ""); err != nil {
			log.Printf("fos-watcher: no Studio bundle yet: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(30 * time.Minute):
		}
	}
}

func exit(err error) {
	if errors.Is(err, watcher.ErrRevoked) {
		log.Printf("fos-watcher: %v", err)
		os.Exit(0)
	}
}

func defaultConfigPath(home string) string {
	if p := os.Getenv("FOS_WORKER_CONFIG"); p != "" {
		return p
	}
	if runtime.GOOS == "darwin" {
		return filepath.Join(home, "Library", "Application Support", "FounderOS", "worker.json")
	}
	return filepath.Join(home, ".config", "founderos", "worker.json")
}

// resolveWorkerCmd: worker.json's worker_cmd, FOS_WORKER_CMD, fos-worker on
// PATH, then uv's tool folder (launchd's PATH is short).
func resolveWorkerCmd(cfg watcher.Config, home string) []string {
	if len(cfg.WorkerCmd) > 0 {
		return cfg.WorkerCmd
	}
	if v := strings.Fields(os.Getenv("FOS_WORKER_CMD")); len(v) > 0 {
		return v
	}
	if p, err := exec.LookPath("fos-worker"); err == nil {
		return []string{p}
	}
	p := filepath.Join(home, ".local", "bin", "fos-worker")
	if _, err := os.Stat(p); err == nil {
		return []string{p}
	}
	return []string{"fos-worker"}
}

// widenPath adds the folders uv, Homebrew and fnm install into: launchd
// starts the watcher with only /usr/bin:/bin:/usr/sbin:/sbin, and the
// adapter's children need ffmpeg, node and claude.
func widenPath(home string) {
	have := map[string]bool{}
	parts := filepath.SplitList(os.Getenv("PATH"))
	for _, p := range parts {
		have[p] = true
	}
	for _, p := range []string{filepath.Join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"} {
		if !have[p] {
			parts = append(parts, p)
		}
	}
	_ = os.Setenv("PATH", strings.Join(parts, string(os.PathListSeparator)))
}

func lookOr(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	return name
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
