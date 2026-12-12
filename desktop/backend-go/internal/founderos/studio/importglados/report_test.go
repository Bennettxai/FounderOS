package importglados_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

// TestReportGolden (W09-46): the dry run's report on the fixture, as JSON
// and markdown, against testdata/report.golden.{json,md}. The run id, the
// times and the snapshot hash change per run and are fixed before comparing.
// FOS_UPDATE_GOLDEN=1 rewrites the files.
func TestReportGolden(t *testing.T) {
	e := newEnv(t)
	rep := e.run(false, func(o *importglados.Options) { o.With = []string{"edits"} })
	rep.RunID, rep.SourceSHA = "00000000-0000-0000-0000-000000000000", "fixture"
	rep.StartedAt, rep.FinishedAt = time.Time{}, time.Time{}
	gotJSON, gotMD := rep.JSON(), []byte(rep.Markdown())
	if !rep.Blocked() {
		t.Fatal("the fixture's 70-character name, bad slug and 9,000-character body block an apply")
	}
	for name, got := range map[string][]byte{"report.golden.json": gotJSON, "report.golden.md": gotMD} {
		p := filepath.Join("testdata", name)
		if os.Getenv("FOS_UPDATE_GOLDEN") == "1" {
			if err := os.WriteFile(p, got, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(p)
		if err != nil {
			t.Fatalf("%s: %v (FOS_UPDATE_GOLDEN=1 writes it)", p, err)
		}
		if string(want) != string(got) {
			t.Fatalf("%s differs (FOS_UPDATE_GOLDEN=1 rewrites it after a reviewed change):\n%s", p, got)
		}
	}
	// The stored report is the same JSON.
	var stored map[string]any
	if err := json.Unmarshal([]byte(e.scalar(`SELECT report::text FROM fos_import_runs WHERE workspace_id = $1`, e.ws)), &stored); err != nil {
		t.Fatal(err)
	}
	if stored["mode"] != "dry" || stored["blocking"] == nil {
		t.Fatalf("stored %v", stored["mode"])
	}
}
