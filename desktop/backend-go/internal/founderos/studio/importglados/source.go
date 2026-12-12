// Package importglados is fos-import-glados (W09 §7, D12, D21): a read-only
// import of Brody's GladOS Studio library (styles and their versions,
// training sources, the skills mirror, assets, rules, ideas, and on request
// edits) from a .backup snapshot of glados.db plus the Content Library on
// Drive, into one FounderOS workspace.
//
// The source is opened read-only twice over (mode=ro and PRAGMA
// query_only) behind a statement guard that lets through SELECT only; a
// live database (a non-empty -wal beside it), a file git tracks, and
// anything under ~/projects/glados are refused. Writes go through
// platform.WithWorkspaceTx as fos_app with FORCE RLS, ids are UUIDv5 of the
// GladOS ids, and fos_import_items makes re-runs idempotent. Without
// --apply nothing but the run row is written.
package importglados

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	_ "modernc.org/sqlite"
)

// ErrRefused is a guard refusal: the source can't be read safely.
var ErrRefused = errors.New("refused")

func refused(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrRefused, fmt.Sprintf(format, args...))
}

// Source is the guarded, read-only snapshot. It is the only handle on the
// file: the importer and every plug-in read through Query.
type Source struct {
	lite *sql.DB
	path string
	sha  string
}

// FrozenRepo is glados-private's checkout, which nothing here may read from
// directly (W09 §3, run rule 2).
var FrozenRepo = func() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "projects", "glados")
}

// CheckPath applies the path guards (W09-41) without opening anything:
//   - the file exists and is a regular file;
//   - it isn't under ~/projects/glados (the frozen repo);
//   - it has no non-empty -wal beside it (a live database);
//   - it isn't inside a git work tree, unless that repo ignores it (D21's
//     snapshot lives at .import/glados.db, which FounderOS's .gitignore
//     ignores and git never tracks).
func CheckPath(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", refused("the snapshot path %q isn't usable: %v", p, err)
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", refused("the snapshot %q doesn't exist", abs)
	}
	st, err := os.Stat(real)
	if err != nil || !st.Mode().IsRegular() {
		return "", refused("the snapshot %q isn't a file", real)
	}
	for _, frozen := range []string{FrozenRepo(), evalOr(FrozenRepo())} {
		if within(real, frozen) {
			return "", refused("%q is inside ~/projects/glados, which is frozen. Copy a .backup snapshot out of it first (docs/founderos/IMPORT-GLADOS.md)", real)
		}
	}
	if wal, err := os.Stat(real + "-wal"); err == nil && wal.Size() > 0 {
		return "", refused("%q has a non-empty -wal beside it, so it's a live database. Use sqlite3's .backup to make a snapshot", real)
	}
	if top := gitTop(filepath.Dir(real)); top != "" && !gitIgnored(top, real) {
		return "", refused("%q is inside the git work tree %q and isn't ignored there. Put the snapshot outside any repo, or in FounderOS's ignored .import/ folder", real, top)
	}
	return real, nil
}

func evalOr(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

// within reports whether p is root or under it.
func within(p, root string) bool {
	if root == "" {
		return false
	}
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// gitTop finds the work tree a directory is in (a .git dir or file above it).
func gitTop(dir string) string {
	for d := dir; ; {
		if _, err := os.Stat(filepath.Join(d, ".git")); err == nil {
			return d
		}
		up := filepath.Dir(d)
		if up == d {
			return ""
		}
		d = up
	}
}

// gitIgnored asks the work tree whether it ignores p (check-ignore never
// writes, and an ignored file is untracked by definition).
func gitIgnored(top, p string) bool {
	cmd := exec.Command("git", "-C", top, "check-ignore", "-q", "--", p)
	// Only what git needs: never the server's environment and its keys.
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "GIT_OPTIONAL_LOCKS=0", "GIT_CONFIG_NOSYSTEM=1"}
	return cmd.Run() == nil
}

// Open checks the path, hashes the file and opens it read-only.
func Open(p string) (*Source, error) {
	real, err := CheckPath(p)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(real)
	if err != nil {
		return nil, err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	_ = f.Close()
	if err != nil {
		return nil, err
	}
	u := url.URL{Scheme: "file", Path: real, RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Source{lite: db, path: real, sha: hex.EncodeToString(h.Sum(nil))}
	var qo int
	if err := db.QueryRow(`PRAGMA query_only`).Scan(&qo); err != nil || qo != 1 {
		_ = db.Close()
		return nil, refused("the snapshot couldn't be opened with query_only on")
	}
	return s, nil
}

// Close closes the snapshot.
func (s *Source) Close() error { return s.lite.Close() }

// SHA256 is the snapshot's content hash, recorded on the run.
func (s *Source) SHA256() string { return s.sha }

// Path is the snapshot's resolved path.
func (s *Source) Path() string { return s.path }

var (
	sqlComment = regexp.MustCompile(`(?s)/\*.*?\*/|--[^\n]*`)
	sqlString  = regexp.MustCompile(`'(?:[^']|'')*'`)
	sqlIdent   = regexp.MustCompile(`"(?:[^"]|"")*"`)
	forbidden  = map[string]bool{"insert": true, "update": true, "delete": true, "replace": true, "upsert": true, "attach": true, "detach": true,
		"pragma": true, "vacuum": true, "create": true, "drop": true, "alter": true, "reindex": true, "analyze": true, "begin": true, "commit": true,
		"rollback": true, "savepoint": true, "release": true, "into": true, "load_extension": true, "writefile": true}
)

// Guard is the statement guard (W09-41): one statement, a SELECT (or a
// WITH that selects), and none of the write or file keywords outside
// string literals. pragma_table_info(...) is a table-valued function in a
// SELECT and passes; a bare PRAGMA doesn't.
func Guard(q string) error {
	body := sqlComment.ReplaceAllString(q, " ")
	body = sqlString.ReplaceAllString(body, "''")
	body = sqlIdent.ReplaceAllString(body, `""`)
	body = strings.TrimSpace(body)
	body = strings.TrimSuffix(body, ";")
	if strings.Contains(body, ";") {
		return refused("one statement at a time")
	}
	words := strings.FieldsFunc(strings.ToLower(body), func(r rune) bool { return !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_') })
	if len(words) == 0 || (words[0] != "select" && words[0] != "with") {
		return refused("only SELECT reads the snapshot (got %q)", firstWord(words))
	}
	for _, w := range words {
		if forbidden[w] {
			return refused("%q isn't allowed in a snapshot read", w)
		}
	}
	return nil
}

func firstWord(ws []string) string {
	if len(ws) == 0 {
		return ""
	}
	return ws[0]
}

// Row is one source row by column name.
type Row map[string]any

// Query runs a guarded SELECT and returns its rows.
func (s *Source) Query(ctx context.Context, q string, args ...any) ([]Row, error) {
	if err := Guard(q); err != nil {
		return nil, err
	}
	rows, err := s.lite.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []Row
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		r := Row{}
		for i, c := range cols {
			if b, ok := vals[i].([]byte); ok {
				vals[i] = string(b)
			}
			r[c] = vals[i]
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Columns lists a table's columns (empty when the table isn't there, so an
// older snapshot is reported, not fatal).
func (s *Source) Columns(ctx context.Context, table string) (map[string]bool, error) {
	rows, err := s.Query(ctx, `SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		return nil, err
	}
	out := map[string]bool{}
	for _, r := range rows {
		out[fmt.Sprint(r["name"])] = true
	}
	return out, nil
}

// Table reads every row of a table the importer knows (the research 02
// §1.1 tables only), ordered by its key.
func (s *Source) Table(ctx context.Context, table, order string) ([]Row, bool, error) {
	if !knownTables[table] {
		return nil, false, fmt.Errorf("importglados: %s isn't one of the tables the import reads", table)
	}
	cols, err := s.Columns(ctx, table)
	if err != nil || len(cols) == 0 {
		return nil, false, err
	}
	rows, err := s.Query(ctx, `SELECT * FROM "`+table+`" ORDER BY `+order)
	return rows, true, err
}

// knownTables are research 02 §1.1's tables: the import reads nothing else
// (the snapshot also holds CRM, finances and brand deals).
var knownTables = map[string]bool{
	"glassjaw_styles": true, "glassjaw_style_sources": true, "glassjaw_skills": true, "glassjaw_edits": true, "glassjaw_versions": true,
	"glassjaw_notes": true, "glassjaw_assets": true, "glassjaw_rules": true, "glassjaw_rule_events": true,
	"cc_ideas": true, "cc_idea_shoots": true, "cc_angle_runs": true, "cc_entries": true, "cc_links": true,
}
