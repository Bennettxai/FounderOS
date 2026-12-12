// Package fostest gives FounderOS tests a real Postgres database.
//
// It never touches the dev database. A template database (fos_test) is built
// on the local cluster with upstream's own boot path (EnsureAuthTables plus
// RunMigrations, so schema.sql, upstream migrations and every fos_ migration),
// and each test package gets its own clone of it (fos_test_<package>), made
// fresh at the start of the package's run. The template is rebuilt whenever
// schema.sql, auth_tables.go or any migration file changes.
//
// Connection: FOS_TEST_DATABASE_URL (any database on the cluster; the name is
// replaced), default postgres://postgres@127.0.0.1:25432/postgres. The tests
// fail, not skip, when the cluster is unreachable, so a missing database
// can't pass a gate. Set FOS_TEST_SKIP_DB=1 to skip database tests on purpose.
package fostest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/database"
)

const (
	defaultAdminURL = "postgres://postgres@127.0.0.1:25432/postgres?sslmode=disable"
	lockKey         = 7_165_169 // advisory lock id for template builds
)

// templateName is the template database and the prefix of every per-package
// clone. FOS_TEST_DB_PREFIX overrides it so two runs (an agent's work tree and
// a clean gate worktree) never drop each other's databases. Default fos_test.
var templateName = testDBPrefix()

func testDBPrefix() string {
	v := strings.TrimSpace(os.Getenv("FOS_TEST_DB_PREFIX"))
	if v == "" {
		return "fos_test"
	}
	for i, r := range v {
		ok := r == '_' || (r >= 'a' && r <= 'z') || (i > 0 && r >= '0' && r <= '9')
		if !ok || i >= 31 {
			panic("FOS_TEST_DB_PREFIX must match ^[a-z_][a-z0-9_]{0,30}$")
		}
	}
	return v
}

var (
	once    sync.Once
	pkgPool *pgxpool.Pool
	pkgErr  error
)

// AdminURL is the cluster URL used to create test databases.
func AdminURL() string {
	if v := strings.TrimSpace(os.Getenv("FOS_TEST_DATABASE_URL")); v != "" {
		return withDevPassword(v)
	}
	return withDevPassword(defaultAdminURL)
}

// URLFor returns AdminURL pointed at database name.
func URLFor(name string) string {
	u, err := url.Parse(AdminURL())
	if err != nil {
		return AdminURL()
	}
	u.Path = "/" + name
	return u.String()
}

// DB returns this package's database: a fresh clone of the migrated template,
// shared by every test in the package. Tests isolate themselves by creating
// their own workspaces.
func DB(t testing.TB) *pgxpool.Pool {
	t.Helper()
	if os.Getenv("FOS_TEST_SKIP_DB") == "1" {
		t.Skip("FOS_TEST_SKIP_DB=1")
	}
	once.Do(func() {
		pkgPool, pkgErr = clonePackageDB(context.Background(), packageDBName())
	})
	if pkgErr != nil {
		t.Fatalf("fostest: database not ready: %v", pkgErr)
	}
	return pkgPool
}

// FreshInstall builds a brand-new database exactly the way the server's boot
// does on an empty cluster, and drops it when the test ends. It does not use
// the template, so it proves what a real fresh install contains.
func FreshInstall(t testing.TB, suffix string) *pgxpool.Pool {
	t.Helper()
	if os.Getenv("FOS_TEST_SKIP_DB") == "1" {
		t.Skip("FOS_TEST_SKIP_DB=1")
	}
	ctx := context.Background()
	name := sanitize(packageDBName() + "_" + suffix)
	admin, err := pgx.Connect(ctx, AdminURL())
	if err != nil {
		t.Fatalf("fostest: connect admin: %v", err)
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, pgx.Identifier{name}.Sanitize())); err != nil {
		t.Fatalf("fostest: drop %s: %v", name, err)
	}
	if _, err := admin.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %s`, pgx.Identifier{name}.Sanitize())); err != nil {
		t.Fatalf("fostest: create %s: %v", name, err)
	}
	pool, err := newTestPool(ctx, URLFor(name))
	if err != nil {
		t.Fatalf("fostest: open %s: %v", name, err)
	}
	if err := boot(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("fostest: boot %s: %v", name, err)
	}
	t.Cleanup(func() {
		closeRolePools(name)
		pool.Close()
		c, err := pgx.Connect(context.Background(), AdminURL())
		if err == nil {
			_, _ = c.Exec(context.Background(), fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, pgx.Identifier{name}.Sanitize()))
			_ = c.Close(context.Background())
		}
	})
	return pool
}

// boot runs upstream's own startup schema path.
func boot(ctx context.Context, pool *pgxpool.Pool) error {
	if err := database.EnsureAuthTables(ctx, pool); err != nil {
		return fmt.Errorf("auth tables: %w", err)
	}
	if err := database.RunMigrations(ctx, pool); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	return nil
}

func clonePackageDB(ctx context.Context, name string) (*pgxpool.Pool, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()

	admin, err := pgx.Connect(ctx, AdminURL())
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w (is the local stack up? make dev-local-status)", redact(AdminURL()), err)
	}
	defer admin.Close(ctx)

	// One package at a time builds or clones the template.
	if _, err := admin.Exec(ctx, `SELECT pg_advisory_lock($1)`, lockKey); err != nil {
		return nil, fmt.Errorf("advisory lock: %w", err)
	}
	defer func() { _, _ = admin.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, lockKey) }()

	if err := ensureTemplate(ctx, admin); err != nil {
		return nil, err
	}
	ident := pgx.Identifier{name}.Sanitize()
	if _, err := admin.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, ident)); err != nil {
		return nil, fmt.Errorf("drop %s: %w", name, err)
	}
	if _, err := admin.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %s TEMPLATE %s`, ident, templateName)); err != nil {
		return nil, fmt.Errorf("clone %s: %w", name, err)
	}
	cfg, err := pgxpool.ParseConfig(URLFor(name))
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 16
	return pgxpool.NewWithConfig(ctx, cfg)
}

func ensureTemplate(ctx context.Context, admin *pgx.Conn) error {
	want, err := sourceHash()
	if err != nil {
		return err
	}
	var exists bool
	var comment *string
	err = admin.QueryRow(ctx, `
		SELECT true, shobj_description(oid, 'pg_database')
		FROM pg_database WHERE datname = $1`, templateName).Scan(&exists, &comment)
	if err != nil && err != pgx.ErrNoRows {
		return fmt.Errorf("probe template: %w", err)
	}
	if exists && comment != nil && *comment == "fos-template:"+want {
		return nil
	}
	if exists {
		if _, err := admin.Exec(ctx, fmt.Sprintf(`DROP DATABASE %s WITH (FORCE)`, templateName)); err != nil {
			return fmt.Errorf("drop stale template: %w", err)
		}
	}
	if _, err := admin.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %s`, templateName)); err != nil {
		return fmt.Errorf("create template: %w", err)
	}
	pool, err := newTestPool(ctx, URLFor(templateName))
	if err != nil {
		return err
	}
	bootErr := boot(ctx, pool)
	pool.Close()
	if bootErr != nil {
		_, _ = admin.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, templateName))
		return fmt.Errorf("build template: %w", bootErr)
	}
	if _, err := admin.Exec(ctx, fmt.Sprintf(`COMMENT ON DATABASE %s IS 'fos-template:%s'`, templateName, want)); err != nil {
		return fmt.Errorf("stamp template: %w", err)
	}
	return nil
}

// sourceHash fingerprints everything the template is built from.
func sourceHash() (string, error) {
	dbDir := databaseDir()
	files := []string{filepath.Join(dbDir, "schema.sql"), filepath.Join(dbDir, "auth_tables.go")}
	migs, err := filepath.Glob(filepath.Join(dbDir, "migrations", "*.sql"))
	if err != nil {
		return "", err
	}
	sort.Strings(migs)
	files = append(files, migs...)
	h := sha256.New()
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			return "", fmt.Errorf("hash %s: %w", f, err)
		}
		h.Write([]byte(filepath.Base(f)))
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil))[:24], nil
}

func databaseDir() string {
	_, file, _, _ := runtime.Caller(0)
	// file = .../internal/founderos/fostest/db.go
	return filepath.Join(filepath.Dir(file), "..", "..", "database")
}

var nonIdent = regexp.MustCompile(`[^a-z0-9_]+`)

func sanitize(s string) string {
	s = nonIdent.ReplaceAllString(strings.ToLower(s), "_")
	if len(s) > 60 {
		s = s[:60]
	}
	return s
}

func packageDBName() string {
	wd, err := os.Getwd()
	if err != nil {
		return templateName + "_pkg"
	}
	return sanitize(templateName + "_" + filepath.Base(wd))
}

func redact(u string) string {
	p, err := url.Parse(u)
	if err != nil {
		return "<db url>"
	}
	return p.Redacted()
}
