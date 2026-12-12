package video

// V-01 (D50, D54): the Remotion licence emails are drafts that Brody sends.
// The build never sends mail, and no source file reaches Remotion's address.

import (
	"bufio"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const draftHeader = "Status: draft. Brody sends it. The build never sends mail."

// remotionHost is split so this file doesn't contain the address it looks for.
var remotionHost = "remotion" + ".dev"

var licenceDrafts = []string{
	"docs/founderos/licences/remotion-01-own-projects.md",
	"docs/founderos/licences/remotion-02-company-licence.md",
}

// repoRoot walks up from the package directory to the checkout's root.
func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "spec", "v3", "SPEC.md")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("repo root (spec/v3/SPEC.md) not found above the test directory")
		}
		dir = parent
	}
}

func firstLine(t *testing.T, text string) string {
	t.Helper()
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		if line := strings.TrimSpace(sc.Text()); line != "" {
			return line
		}
	}
	return ""
}

func TestLicenceDraftsAreDrafts(t *testing.T) {
	root := repoRoot(t)

	t.Run("each draft opens with the status line and names the recipient", func(t *testing.T) {
		for _, rel := range licenceDrafts {
			body, err := os.ReadFile(filepath.Join(root, rel))
			if err != nil {
				t.Fatalf("%s: %v", rel, err)
			}
			text := string(body)
			if got := firstLine(t, text); got != draftHeader {
				t.Errorf("%s: first line is %q, want %q", rel, got, draftHeader)
			}
			if !regexp.MustCompile(`(?m)^To: hi@` + regexp.QuoteMeta(remotionHost) + `$`).MatchString(text) {
				t.Errorf("%s: no \"To: hi@%s\" line", rel, remotionHost)
			}
			if strings.ContainsRune(text, '—') || strings.ContainsRune(text, '–') {
				t.Errorf("%s: has an em or en dash", rel)
			}
		}
	})

	t.Run("the own-projects draft asks the four questions", func(t *testing.T) {
		body, err := os.ReadFile(filepath.Join(root, licenceDrafts[0]))
		if err != nil {
			t.Fatal(err)
		}
		text := string(body)
		for i, want := range []string{"machines FounderOS runs", "customer's own Mac", "into the Player", "editor in our sandbox"} {
			if !regexp.MustCompile(`(?m)^`+string(rune('1'+i))+`\. \*\*`).MatchString(text) || !strings.Contains(text, want) {
				t.Errorf("question %d (%s) is missing", i+1, want)
			}
		}
	})

	t.Run("the company draft weighs Automators against Creators and leaves the headcount to Brody", func(t *testing.T) {
		body, err := os.ReadFile(filepath.Join(root, licenceDrafts[1]))
		if err != nil {
			t.Fatal(err)
		}
		text := string(body)
		for _, want := range []string{"Remotion for Automators", "$100 monthly minimum", "Remotion for Creators", "$25 a seat", "[headcount: Brody fills in]"} {
			if !strings.Contains(text, want) {
				t.Errorf("missing %q", want)
			}
		}
	})

	t.Run("no source file under desktop/, web/src/ or workers/ names the address", func(t *testing.T) {
		skipDirs := map[string]bool{"node_modules": true, ".git": true, "dist": true, "out": true, "build": true, ".venv": true, "venv": true, "__pycache__": true, ".vite": true, "coverage": true, "test-results": true}
		sourceExt := map[string]bool{".go": true, ".ts": true, ".tsx": true, ".js": true, ".jsx": true, ".mjs": true, ".cjs": true, ".py": true, ".sh": true, ".json": true, ".html": true, ".css": true}
		var hits []string
		for _, top := range []string{"desktop", filepath.Join("web", "src"), "workers"} {
			base := filepath.Join(root, top)
			if _, err := os.Stat(base); err != nil {
				continue
			}
			err := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
				if err != nil {
					return nil // unreadable entries can't hold source we ship
				}
				if d.IsDir() {
					if skipDirs[d.Name()] {
						return filepath.SkipDir
					}
					return nil
				}
				if !sourceExt[filepath.Ext(path)] {
					return nil
				}
				body, err := os.ReadFile(path)
				if err != nil {
					return nil
				}
				if strings.Contains(string(body), remotionHost) {
					rel, _ := filepath.Rel(root, path)
					hits = append(hits, rel)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		if len(hits) > 0 {
			t.Errorf("source files name %s (only the drafts may): %s", remotionHost, strings.Join(hits, ", "))
		}
	})
}
