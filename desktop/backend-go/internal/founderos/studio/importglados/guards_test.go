package importglados_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
	"golang.org/x/sys/unix"
)

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	b, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// treeState is every file under root: path, size, mode, mtime and xattrs.
func treeState(t *testing.T, root string) string {
	t.Helper()
	var lines []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		buf := make([]byte, 256)
		n, _ := unix.Getxattr(p, importglados.DriveIDAttr, buf)
		x := ""
		if n > 0 {
			x = string(buf[:n])
		}
		lines = append(lines, fmt.Sprintf("%s %d %v %d %s", rel, info.Size(), info.Mode(), info.ModTime().UnixNano(), x))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(lines)
	return strings.Join(lines, "\n")
}

// TestReadOnlyGuards (W09-41).
func TestReadOnlyGuards(t *testing.T) {
	t.Run("ro and query_only", func(t *testing.T) {
		db, _ := buildFixture(t)
		src, err := importglados.Open(db)
		if err != nil {
			t.Fatal(err)
		}
		defer src.Close()
		if n, err := src.QueryOnly(); err != nil || n != 1 {
			t.Fatalf("query_only %d %v", n, err)
		}
		if err := src.RawExec(`INSERT INTO crm_contacts (name) VALUES ('x')`); err == nil {
			t.Fatal("the connection wrote")
		}
		if err := src.RawExec(`PRAGMA query_only = 0`); err == nil {
			if err := src.RawExec(`INSERT INTO crm_contacts (name) VALUES ('x')`); err == nil {
				t.Fatal("mode=ro didn't hold once query_only was off")
			}
		}
		rows, err := src.Query(context.Background(), `SELECT count(*) AS n FROM crm_contacts`)
		if err != nil || fmt.Sprint(rows[0]["n"]) != "1" {
			t.Fatalf("rows %v %v", rows, err)
		}
	})
	t.Run("statement guard", func(t *testing.T) {
		for _, ok := range []string{"SELECT 1", "select name from pragma_table_info('cc_ideas')", "WITH a AS (SELECT 1) SELECT * FROM a",
			"SELECT ';' AS x", "SELECT 'insert into x' AS words", "SELECT 1;", "/* lead */ SELECT updated_at FROM cc_ideas"} {
			if err := importglados.Guard(ok); err != nil {
				t.Errorf("%q refused: %v", ok, err)
			}
		}
		for _, bad := range []string{"INSERT INTO cc_ideas (title) VALUES ('x')", "PRAGMA journal_mode = WAL", "SELECT 1; DELETE FROM cc_ideas",
			"ATTACH 'x.db' AS y", "  update cc_ideas set title = 'x'", "SELECT load_extension('x')", "VACUUM INTO '/tmp/x.db'",
			"WITH x AS (SELECT 1) DELETE FROM cc_ideas", "REPLACE INTO cc_ideas (id) VALUES (1)", "", "-- just a comment",
			"SELECT * FROM pragma_table_info('x'); PRAGMA writable_schema = 1"} {
			if err := importglados.Guard(bad); !errors.Is(err, importglados.ErrRefused) {
				t.Errorf("%q passed: %v", bad, err)
			}
		}
		db, _ := buildFixture(t)
		src, err := importglados.Open(db)
		if err != nil {
			t.Fatal(err)
		}
		defer src.Close()
		if _, err := src.Query(context.Background(), `DELETE FROM crm_contacts`); !errors.Is(err, importglados.ErrRefused) {
			t.Fatalf("delete through Query: %v", err)
		}
		if _, _, err := src.Table(context.Background(), "crm_contacts", "id"); err == nil {
			t.Fatal("the import read a table outside research 02 §1.1")
		}
	})
	t.Run("WAL refusal", func(t *testing.T) {
		db, _ := buildFixture(t)
		if err := os.WriteFile(db+"-wal", nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := importglados.CheckPath(db); err != nil {
			t.Fatalf("an empty -wal refused: %v", err)
		}
		if err := os.WriteFile(db+"-wal", []byte("live pages"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := importglados.Open(db); !errors.Is(err, importglados.ErrRefused) || !strings.Contains(err.Error(), "-wal") {
			t.Fatalf("a live database: %v", err)
		}
	})
	t.Run("git tree refusal", func(t *testing.T) {
		db, _ := buildFixture(t)
		repo := t.TempDir()
		git := func(args ...string) {
			cmd := exec.Command("git", append([]string{"-C", repo}, args...)...)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v %s", args, err, out)
			}
		}
		git("init", "-q")
		inside := filepath.Join(repo, "data", "glados.db")
		copyFile(t, db, inside)
		if _, err := importglados.CheckPath(inside); !errors.Is(err, importglados.ErrRefused) || !strings.Contains(err.Error(), "git work tree") {
			t.Fatalf("inside a work tree: %v", err)
		}
		// D21: FounderOS's ignored .import/ folder is allowed.
		ignored := filepath.Join(repo, ".import", "glados.db")
		copyFile(t, db, ignored)
		if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("/.import/\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := importglados.CheckPath(ignored); err != nil {
			t.Fatalf("an ignored snapshot: %v", err)
		}
		// Anything under the frozen repo is refused, ignored or not.
		frozen := importglados.FrozenRepo
		importglados.FrozenRepo = func() string { return repo }
		defer func() { importglados.FrozenRepo = frozen }()
		if _, err := importglados.CheckPath(ignored); !errors.Is(err, importglados.ErrRefused) || !strings.Contains(err.Error(), "frozen") {
			t.Fatalf("under ~/projects/glados: %v", err)
		}
		if _, err := importglados.CheckPath(filepath.Join(repo, "missing.db")); !errors.Is(err, importglados.ErrRefused) {
			t.Fatalf("a missing file: %v", err)
		}
	})
	t.Run("library untouched", func(t *testing.T) {
		e := newEnv(t)
		before := treeState(t, e.lib)
		e.run(true)
		e.run(true)
		if after := treeState(t, e.lib); after != before {
			t.Fatalf("the Library changed:\n%s\n---\n%s", before, after)
		}
		b, _ := os.ReadFile(e.db)
		sum := sha256.Sum256(b)
		if got := e.scalar(`SELECT string_agg(DISTINCT source_sha256, ',') FROM fos_import_runs WHERE workspace_id = $1`, e.ws); got != hex.EncodeToString(sum[:]) {
			t.Fatalf("source sha %s", got)
		}
	})
}
