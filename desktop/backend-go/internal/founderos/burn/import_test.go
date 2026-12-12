package burn_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
	_ "modernc.org/sqlite"
)

// W04-11: the GladOS usage history import, on a fixture SQLite snapshot.

func gladosSnapshot(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "glados.db")
	db, err := sql.Open("sqlite", p)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{
		`CREATE TABLE usage_daily (machine TEXT NOT NULL, plan TEXT NOT NULL, day TEXT NOT NULL, burn INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (machine, plan, day))`,
		`CREATE TABLE usage_readings (machine TEXT NOT NULL, plan TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, pushed_at TEXT NOT NULL, PRIMARY KEY (machine, plan, day, model))`,
		`INSERT INTO usage_daily VALUES ('studio-mbp', 'claude', '2026-02-19', 12700000, '2026-02-20T00:00:00Z')`,
		`INSERT INTO usage_daily VALUES ('studio-mbp', 'claude', '2026-02-20', 500, '2026-02-21T00:00:00Z')`,
		`INSERT INTO usage_daily VALUES ('studio-mbp', 'codex', '2026-02-20', 300, '2026-02-21T00:00:00Z')`,
		`INSERT INTO usage_daily VALUES ('studio-mbp', 'ollama', '2026-02-20', 999, '2026-02-21T00:00:00Z')`,
		`INSERT INTO usage_readings VALUES ('mac-mini', 'claude', '2026-02-20', 'claude-sonnet-4-5', 10, 20, 30, '2026-02-21T00:00:00Z')`,
		`INSERT INTO usage_readings VALUES ('mac-mini', 'ollama', '2026-02-20', 'llama3', 1, 1, 0, '2026-02-21T00:00:00Z')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	return p
}

func (e *env) runImport(t *testing.T, path string, apply bool) *importglados.Entity {
	t.Helper()
	src, err := importglados.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	ctx := platform.JobScope(context.Background(), e.ws, "import:glados")
	rep := &importglados.Entity{}
	err = burn.ImportGladOS(importglados.PluginInput{Source: src, Ctx: ctx, Workspace: e.ws, As: "owner", Apply: apply, Report: rep,
		Tx: func(fn func(ctx context.Context, tx pgx.Tx) error) error { return e.d.Tx(ctx, fn) }})
	if err != nil {
		t.Fatal(err)
	}
	return rep
}

func TestImportGladOSUsageIdempotent(t *testing.T) {
	e := newEnv(t)
	p := gladosSnapshot(t)
	dry := e.runImport(t, p, false)
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); dry.New != 4 || n != 0 {
		t.Fatalf("dry run: new %d, %d rows written", dry.New, n)
	}
	if dry.Skipped["ollama"] != 2 {
		t.Fatalf("ollama skipped %v", dry.Skipped)
	}
	rep := e.runImport(t, p, true)
	if rep.New != 4 {
		t.Fatalf("apply new %d", rep.New)
	}
	again := e.runImport(t, p, true)
	if again.New != 0 || again.Same != 4 {
		t.Fatalf("second run new %d same %d, want 0 and 4", again.New, again.Same)
	}
	if n := e.count(`SELECT count(*) FROM fos_burn_daily WHERE workspace_id = $1`, e.ws); n != 4 {
		t.Fatalf("rows %d", n)
	}
	var lane string
	var in *int64
	_ = e.pool.QueryRow(context.Background(), `SELECT lane, input_tokens FROM fos_burn_daily d JOIN fos_burn_machines m ON m.id = d.machine_ref WHERE m.source = 'import' AND d.day = '2026-02-19' AND d.workspace_id = $1`, e.ws).Scan(&lane, &in)
	if lane != "unknown" || in != nil {
		t.Fatalf("a day total: lane %q input %v", lane, in)
	}
	y, _ := e.s.Year(e.scope(e.ws), "2026-11-25")
	if y.Stats.Busiest == nil || y.Stats.Busiest.Day != "2026-02-19" || y.Stats.Busiest.Burn != 12_700_000 {
		t.Fatalf("busiest %+v: his real year shows on day one", y.Stats.Busiest)
	}
	if b := dayBurn(t, e, e.ws, "2026-02-20"); b == nil || *b != 500+300+60 {
		t.Fatalf("20 Feb %v, want 860 (two machines, ollama dropped)", b)
	}
}

func TestImportKeepsMaxAgainstLocal(t *testing.T) {
	e := newEnv(t)
	// The local reader already saw part of 20 Feb on the same Mac.
	if _, _, err := e.s.Store.Fold(e.scope(e.ws), burn.MachineKey{Source: burn.SourceLocal, Name: "studio-mbp"}, &burn.SourceFlags{Claude: true},
		[]burn.DayRow{detailed("claude", "2026-02-20", "opus", "terminal", 100, 100, 100, 0)}, e.now); err != nil {
		t.Fatal(err)
	}
	e.runImport(t, gladosSnapshot(t), true)
	// studio-mbp claude on 20 Feb: local 300, import 500. The day counts 500, not 800.
	if b := dayBurn(t, e, e.ws, "2026-02-20"); b == nil || *b != 500+300+60 {
		t.Fatalf("20 Feb %v, want 860: the larger reading of the one Mac, never both", b)
	}
	// And a bigger local reading wins over the import.
	if _, _, err := e.s.Store.Fold(e.scope(e.ws), burn.MachineKey{Source: burn.SourceLocal, Name: "studio-mbp"}, nil,
		[]burn.DayRow{detailed("claude", "2026-02-20", "opus", "terminal", 1000, 100, 100, 0)}, e.now); err != nil {
		t.Fatal(err)
	}
	if b := dayBurn(t, e, e.ws, "2026-02-20"); b == nil || *b != 1200+300+60 {
		t.Fatalf("20 Feb %v, want 1560", b)
	}
}

func TestImportRefusesLiveFile(t *testing.T) {
	p := gladosSnapshot(t)
	if err := os.WriteFile(p+"-wal", []byte("live"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := importglados.Open(p); !errors.Is(err, importglados.ErrRefused) {
		t.Fatalf("a live database (non-empty -wal) opened: %v", err)
	}
	// The plug-in is registered, so --only usage reaches it.
	found := false
	for _, n := range importglados.DefaultOnly() {
		found = found || n == "usage"
	}
	if !found {
		t.Fatal("usage isn't in the import's default set")
	}
}

// W04-33: every FOS_USAGE_* the code reads is in .env.example and SETUP.md.
func TestUsageEnvDocumented(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Dir(file)
	root := filepath.Join(dir, "..", "..", "..", "..", "..")
	re := regexp.MustCompile(`FOS_USAGE_[A-Z_]+`)
	used := map[string]bool{}
	var walk func(string)
	walk = func(d string) {
		ents, _ := os.ReadDir(d)
		for _, en := range ents {
			p := filepath.Join(d, en.Name())
			if en.IsDir() {
				if en.Name() != "testdata" {
					walk(p)
				}
				continue
			}
			if strings.HasSuffix(p, ".go") && !strings.HasSuffix(p, "_test.go") {
				b, _ := os.ReadFile(p)
				for _, m := range re.FindAllString(string(b), -1) {
					used[m] = true
				}
			}
		}
	}
	walk(dir)
	walk(filepath.Join(root, "desktop", "backend-go", "cmd", "fos-usage-push"))
	if len(used) < 3 {
		t.Fatalf("found %v", used)
	}
	var names []string
	for n := range used {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, doc := range []string{filepath.Join(root, ".env.example"), filepath.Join(root, "docs", "founderos", "SETUP.md")} {
		b, err := os.ReadFile(doc)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range names {
			if !strings.Contains(string(b), n) {
				t.Errorf("%s isn't documented in %s", n, doc)
			}
		}
	}
}
