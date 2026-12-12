package terminal

// FounderOS 2.1 W01-SEC-07d: the hosted build (-tags fos_hosted, the one-box
// API image) has no host PTY and no host files handlers. Checked on the file
// sets go itself compiles for each build, so a new file that starts a host
// shell, or an untagged copy of one, fails here. Run in both builds:
//
//	go test ./internal/terminal -run TestHostedBuildExcludesHostPTY
//	go test -tags fos_hosted ./internal/terminal -run TestHostedBuildExcludesHostPTY

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// goFiles is `go list -f GoFiles` for pkgs under tags, keyed by package
// directory relative to the module root.
func goFiles(t *testing.T, root, tags string, pkgs ...string) map[string][]string {
	t.Helper()
	args := []string{"list"}
	if tags != "" {
		args = append(args, "-tags", tags)
	}
	args = append(args, "-f", "{{.Dir}}|{{join .GoFiles \",\"}}")
	args = append(args, pkgs...)
	cmd := exec.Command("go", args...)
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	m := map[string][]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		dir, files, _ := strings.Cut(line, "|")
		rel, _ := filepath.Rel(root, dir)
		m[rel] = strings.Split(files, ",")
	}
	return m
}

func has(files []string, name string) bool {
	for _, f := range files {
		if f == name {
			return true
		}
	}
	return false
}

func TestHostedBuildExcludesHostPTY(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		t.Fatalf("module root not at %s: %v", root, err)
	}
	pkgs := []string{"./internal/terminal", "./internal/handlers"}
	local := goFiles(t, root, "", pkgs...)
	hosted := goFiles(t, root, "fos_hosted", pkgs...)
	term, hand := filepath.Join("internal", "terminal"), filepath.Join("internal", "handlers")

	// The local build has the host PTY and files; the tag really splits them
	// (otherwise the hosted checks below would prove nothing).
	if !has(local[term], "pty_host.go") || has(local[term], "pty_hosted.go") {
		t.Errorf("local build terminal files: %v", local[term])
	}
	if !has(local[hand], "filesystem_files.go") || !has(local[hand], "routes_host_files.go") || has(local[hand], "routes_host_files_hosted.go") {
		t.Errorf("local build handlers files lack the host files handlers: %v", local[hand])
	}

	// The hosted build: no host PTY file, no host files handler, the stubs in.
	if has(hosted[term], "pty_host.go") || !has(hosted[term], "pty_hosted.go") {
		t.Errorf("hosted build terminal files: %v", hosted[term])
	}
	for _, f := range hosted[hand] {
		if strings.HasPrefix(f, "filesystem") || f == "routes_host_files.go" {
			t.Errorf("hosted build compiles %s/%s (host files)", hand, f)
		}
	}
	if !has(hosted[hand], "routes_host_files_hosted.go") {
		t.Errorf("hosted build handlers files lack the stub: %v", hosted[hand])
	}

	// No file the hosted build compiles in these packages starts a process
	// on a PTY, runs a shell, or opens the server user's home.
	for dir, banned := range map[string][]string{
		term: {"pty.Start(", "exec.Command(", "os.UserHomeDir("},
		hand: {"FilesystemHandler", "pty.Start("},
	} {
		for _, f := range hosted[dir] {
			b, err := os.ReadFile(filepath.Join(root, dir, f))
			if err != nil {
				t.Fatal(err)
			}
			for _, s := range banned {
				if strings.Contains(string(b), s) {
					t.Errorf("hosted build: %s/%s contains %q", dir, f, s)
				}
			}
		}
	}

	// And the hosted build compiles (the stubs cover every caller).
	cmd := exec.Command("go", "build", "-tags", "fos_hosted", "./internal/terminal", "./internal/handlers")
	cmd.Dir = root
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build -tags fos_hosted: %v\n%s", err, out)
	}

}
