package founderos_test

// S-H-10 (S §3 H7, I7): the hosted Go build (-tags fos_hosted, the one-box
// API image) carries no harness, daemon or importer code path.
//
// In Go that means: the HarnessBridge socket (CR68, bridge_local.go) isn't
// compiled into the hosted build and its route isn't mounted; the server's
// hosted dependency graph has no package for a harness, a PTY daemon or the
// importer's file readers (those are Electron main's, never Go's); and the
// one answer to "may harnesses run here" (HarnessesAllowed, S-H-09) is off
// in the hosted build even with a fully local operator mode installed. The
// Go K10 import route stays in both builds on purpose: it stores records
// (CONTRACTS K10 says they're portable), reads no file, and needs local
// operator mode, which HarnessesAllowed and the bridge refuse there.
//
//	go test ./internal/founderos -run TestHostedBuildHasNoHarnessOrImporter
//
// Without the tag this test runs the tagged half itself
// (TestHostedRouteTableHasNoHarness in s22_hosted_routes_test.go) with
// `go test -tags fos_hosted`, so the plain command proves both builds.

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const modPath = "github.com/rhl/businessos-backend"

func goList(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("go", append([]string{"list"}, args...)...)
	cmd.Dir = filepath.Join(platform.RepoRoot(), "desktop", "backend-go")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go list %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func TestHostedBuildHasNoHarnessOrImporter(t *testing.T) {
	// 1. The bridge's socket is a local-build file only.
	hosted := strings.Fields(strings.Trim(goList(t, "-tags", "fos_hosted", "-f", "{{.GoFiles}}", modPath+"/internal/founderos/terminals"), "[]\n"))
	local := strings.Fields(strings.Trim(goList(t, "-f", "{{.GoFiles}}", modPath+"/internal/founderos/terminals"), "[]\n"))
	has := func(files []string, f string) bool {
		for _, x := range files {
			if x == f {
				return true
			}
		}
		return false
	}
	if has(hosted, "bridge_local.go") || !has(hosted, "bridge_hosted.go") {
		t.Errorf("the hosted build of terminals compiles %v: want bridge_hosted.go and never bridge_local.go", hosted)
	}
	if !has(local, "bridge_local.go") {
		t.Fatalf("the local build lost bridge_local.go (%v): is this test still looking at the right file?", local)
	}
	// No other hosted file mounts the bridge's path or upgrades a socket for it.
	dir := filepath.Join(platform.RepoRoot(), "desktop", "backend-go", "internal", "founderos", "terminals")
	for _, f := range hosted {
		b, err := os.ReadFile(filepath.Join(dir, f))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), "HandlePublic(") || strings.Contains(string(b), `"/local/harness`) {
			t.Errorf("%s, compiled into the hosted build, mounts the harness bridge", f)
		}
	}

	// 2. The hosted server's dependency graph: no harness, PTY daemon or
	// importer package (Electron main owns those; Go never grows one).
	deps := goList(t, "-tags", "fos_hosted", "-deps", modPath+"/cmd/server")
	for _, line := range strings.Split(deps, "\n") {
		if !strings.HasPrefix(line, modPath+"/") {
			continue
		}
		p := strings.TrimPrefix(line, modPath+"/")
		for _, bad := range []string{"harness", "pty-daemon", "ptydaemon", "daemon", "terminals/importer", "terminals/import"} {
			if strings.Contains(p, bad) {
				t.Errorf("the hosted server depends on %s", p)
			}
		}
	}
	if !strings.Contains(deps, modPath+"/internal/founderos/terminals\n") {
		t.Fatal("the hosted server lost the terminals package: is go list reading the right module?")
	}

	// 3. The route table and HarnessesOn under the tag.
	if hosting.HostedBuild {
		return // TestHostedRouteTableHasNoHarness runs in this binary
	}
	cmd := exec.Command("go", "test", "-tags", "fos_hosted", "-count=1", "-v", "-run", "^TestHostedRouteTableHasNoHarness$", "./internal/founderos")
	cmd.Dir = filepath.Join(platform.RepoRoot(), "desktop", "backend-go")
	cmd.Env = append(os.Environ(), "FOS_TEST_SKIP_DB=1")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: TestHostedRouteTableHasNoHarness") {
		t.Fatalf("the hosted half failed: %v\n%s", err, out)
	}
}
