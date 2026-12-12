// Package hosting holds FounderOS's hosting checks (spec/v2/workstreams/
// W15-hosting.md): the production boot checks that founderos.Boot runs
// (W15-18), and, behind the onebox build tag, the loopback proofs of the
// one-box recipe in deploy/onebox (W15-17, W15-20).
//
// Nothing here deploys anything. Going live waits on Brody (master §10, D14);
// docs/founderos/HOSTING.md is the runbook for that day.
package hosting

import (
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

// ErrRefused wraps every production boot refusal.
var ErrRefused = errors.New("refusing to start in production")

// Result is what CheckProduction found: the refusals (any one stops the
// server) and the warnings (logged, the server starts).
type Result struct {
	Refusals []string
	Warnings []string
}

// Err is nil when nothing was refused, else one error naming every refusal.
func (r Result) Err() error {
	if len(r.Refusals) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %s", ErrRefused, strings.Join(r.Refusals, "; "))
}

// CheckProduction is W15-18: when ENVIRONMENT=production it refuses a
// configuration that would run a hosted server unsafely or lose its data.
// Outside production it checks nothing. getenv reads the process
// environment (os.Getenv); repoRoot is where FounderOS's default storage
// folder would sit (platform.RepoRoot()).
//
// Refused:
//   - FOS_FAKES set: a hosted server must never answer from fakes;
//   - BASE_URL or APP_URL that isn't https (unset counts: upstream defaults
//     BASE_URL to http://localhost:8001);
//   - CONTAINER_MANAGER_ENABLED true in a fos_hosted build: the hosted build
//     has no container sandbox for terminals, so the flag would only re-open
//     upstream's terminal routes;
//   - OPTIMAL_ENGINE_URL set without OPTIMAL_BOOTSTRAP_KEY: the engine runs
//     with auth on (W15-13), so the API couldn't reach it;
//   - FOS_STORAGE=local (the default) with FOS_STORAGE_DIR unset, or set
//     under the repo root: the default is <repo>/.fos-data/storage
//     (platform/config.go), which in a container is the image's own
//     filesystem, so every upload would vanish with the container.
//
// Warned: GIN_MODE not release (gin then runs in debug mode, printing its
// route table and debug warnings into the log; the CSRF cookie's Secure flag
// follows ENVIRONMENT since 2026-11-25); upstream's MIOSA_API_KEY set. Its routes are behind the route
// firewall (W01-SEC-01a) and FounderOS reads only FOS_MIOSA_API_KEY, so the
// key does nothing, but it shouldn't be on a hosted box.
func CheckProduction(getenv func(string) string, repoRoot string) Result {
	get := func(k string) string { return strings.TrimSpace(getenv(k)) }
	var r Result
	if get("ENVIRONMENT") != "production" {
		return r
	}
	refuse := func(format string, a ...any) { r.Refusals = append(r.Refusals, fmt.Sprintf(format, a...)) }

	if v := get("FOS_FAKES"); v != "" {
		refuse("FOS_FAKES is set (%d fake%s); a hosted server answers only from real services, so unset it", fakeCount(v), plural(fakeCount(v)))
	}
	for _, k := range []string{"BASE_URL", "APP_URL"} {
		v := get(k)
		switch {
		case v == "":
			refuse("%s is unset; set it to the public https origin (https://app.<domain>)", k)
		case !strings.HasPrefix(strings.ToLower(v), "https://"):
			refuse("%s is %s, not https; set it to the public https origin", k, schemeOf(v))
		}
	}
	if HostedBuild && truthy(get("CONTAINER_MANAGER_ENABLED")) {
		refuse("CONTAINER_MANAGER_ENABLED is true in the hosted build, which has no container sandbox; set it to false")
	}
	if get("OPTIMAL_ENGINE_URL") != "" && get("OPTIMAL_BOOTSTRAP_KEY") == "" {
		refuse("OPTIMAL_ENGINE_URL is set without OPTIMAL_BOOTSTRAP_KEY; the engine runs with auth on, so the API couldn't call it")
	}
	if storage := strings.ToLower(get("FOS_STORAGE")); storage == "" || storage == "local" {
		dir := get("FOS_STORAGE_DIR")
		switch {
		case dir == "":
			refuse("FOS_STORAGE is local with FOS_STORAGE_DIR unset, so uploads would go to %s inside the server's own filesystem; use FOS_STORAGE=s3, or point FOS_STORAGE_DIR at a mounted volume",
				filepath.Join(repoRoot, ".fos-data", "storage"))
		case repoRoot != "" && within(repoRoot, dir):
			refuse("FOS_STORAGE_DIR is under %s, the server's own folder; use FOS_STORAGE=s3, or a mounted volume outside it", repoRoot)
		}
	}

	if get("GIN_MODE") != "release" {
		r.Warnings = append(r.Warnings, "GIN_MODE isn't release, so gin runs in debug mode and prints its route table and debug warnings into the log; set GIN_MODE=release (deploy/onebox sets it)")
	}
	if get("MIOSA_API_KEY") != "" {
		r.Warnings = append(r.Warnings, "MIOSA_API_KEY (upstream's) is set; FounderOS reads only FOS_MIOSA_API_KEY and upstream's MIOSA routes are behind the route firewall, so remove it from the env file")
	}
	return r
}

func truthy(v string) bool {
	b, err := strconv.ParseBool(v)
	return err == nil && b
}

func fakeCount(v string) int {
	n := 0
	for _, f := range strings.Split(v, ",") {
		if strings.TrimSpace(f) != "" {
			n++
		}
	}
	return n
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

// schemeOf names a URL's scheme without echoing the URL (it may carry
// credentials).
func schemeOf(v string) string {
	if i := strings.Index(v, "://"); i > 0 {
		return v[:i]
	}
	return "not a URL"
}

// within reports whether dir is root or below it.
func within(root, dir string) bool {
	root, dir = filepath.Clean(root), filepath.Clean(dir)
	if !filepath.IsAbs(dir) {
		return true // relative to the working directory, which is the server's own folder
	}
	rel, err := filepath.Rel(root, dir)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
