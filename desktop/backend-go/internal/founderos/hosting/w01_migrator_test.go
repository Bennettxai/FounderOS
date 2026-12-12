package hosting

// W01, before a customer (BLOCKERS "One-box migrator", cleared 2026-11-25):
// the one box migrates as an ordinary owner, not the superuser.
//
// A scratch cluster stands in for an empty volume: initdb (SCRAM on every
// network login, no socket), the founderos database, then the recipe's own
// bootstrap, the only step that runs as the superuser
// (deploy/onebox/postgres/init/01-extensions.sql and 02-roles.sh). Then every
// migration runs through database.RunMigrations logged in as fos_migrator,
// which isn't a superuser and has no CREATEROLE, CREATEDB or REPLICATION (it
// keeps BYPASSRLS; 02-roles.sh says why). The result must be the three-login
// model W01-SEC-03a describes, with the sign-up gate still finding invites.
//
// The cluster listens on a free loopback port (FOS_MIGRATOR_PG_PORT to fix
// one) and is stopped and deleted after the test. It skips, and says why,
// when Postgres isn't at BUSINESSOS_PG_BIN (default Homebrew's postgresql@18).

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/database"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestOneBoxMigratorNotSuperuser(t *testing.T) {
	pgBin := os.Getenv("BUSINESSOS_PG_BIN")
	if pgBin == "" {
		pgBin = "/opt/homebrew/opt/postgresql@18/bin"
	}
	if _, err := os.Stat(filepath.Join(pgBin, "initdb")); err != nil {
		t.Skipf("Postgres isn't at %s (set BUSINESSOS_PG_BIN); this test needs a scratch cluster", pgBin)
	}
	root := platform.RepoRoot()
	port := os.Getenv("FOS_MIGRATOR_PG_PORT")
	if port == "" {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port = fmt.Sprint(l.Addr().(*net.TCPAddr).Port)
		_ = l.Close()
	}
	dir := t.TempDir()
	run := func(env []string, name string, args ...string) string {
		t.Helper()
		cmd := exec.Command(name, args...)
		cmd.Dir = dir
		if env != nil {
			cmd.Env = env
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s %s: %v\n%s", filepath.Base(name), strings.Join(args, " "), err, out)
		}
		return string(out)
	}

	// 1. An empty volume: the image's superuser, SCRAM, no socket.
	superPW, migPW, bosPW, fosPW := migratorPW(t), migratorPW(t), migratorPW(t), migratorPW(t)
	pwFile := filepath.Join(dir, "pw")
	if err := os.WriteFile(pwFile, []byte(superPW+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pgData := filepath.Join(dir, "pg")
	run(nil, filepath.Join(pgBin, "initdb"), "-D", pgData, "-U", "postgres", "--pwfile", pwFile,
		"--auth-host=scram-sha-256", "--auth-local=reject", "-E", "UTF8", "--no-instructions")
	opts := fmt.Sprintf("-p %s -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c max_connections=30", port)
	run(nil, filepath.Join(pgBin, "pg_ctl"), "-D", pgData, "-l", filepath.Join(dir, "postgres.log"), "-w", "-t", "60", "-o", opts, "start")
	t.Cleanup(func() {
		_ = exec.Command(filepath.Join(pgBin, "pg_ctl"), "-D", pgData, "-m", "immediate", "-w", "stop").Run()
	})
	superEnv := append(os.Environ(), "PGPASSWORD="+superPW)
	psql := func(db string, args ...string) string {
		t.Helper()
		return run(superEnv, filepath.Join(pgBin, "psql"), append([]string{"-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", db, "-XAtq", "-v", "ON_ERROR_STOP=1"}, args...)...)
	}
	psql("postgres", "-c", "CREATE DATABASE founderos")

	// 2. The recipe's bootstrap, as the superuser, once.
	dsn := func(user, pw string) string {
		return fmt.Sprintf("postgres://%s:%s@127.0.0.1:%s/founderos?sslmode=disable", user, pw, port)
	}
	psql("founderos", "-f", filepath.Join(root, "deploy/onebox/postgres/init/01-extensions.sql"))
	out := run(append(superEnv,
		"PSQL="+filepath.Join(pgBin, "psql")+" -h 127.0.0.1 -p "+port+" -v ON_ERROR_STOP=1 --username postgres --no-password",
		"POSTGRES_DB=founderos",
		"MIGRATE_DATABASE_URL="+dsn("fos_migrator", migPW),
		"DATABASE_URL="+dsn("bos_app", bosPW),
		"FOS_DATABASE_URL="+dsn("fos_app", fosPW)),
		"/bin/sh", filepath.Join(root, "deploy/onebox/postgres/init/02-roles.sh"))
	for _, pw := range []string{superPW, migPW, bosPW, fosPW} {
		if strings.Contains(out, pw) {
			t.Fatal("02-roles.sh printed a password")
		}
	}

	// 3. Upstream's auth tables and every migration, as the ordinary owner.
	// Twice: a reboot is a no-op.
	ctx := context.Background()
	pool := func(user, pw string) *pgxpool.Pool {
		t.Helper()
		cfg, err := pgxpool.ParseConfig(dsn(user, pw))
		if err != nil {
			t.Fatal(err)
		}
		cfg.MaxConns = 2
		p, err := pgxpool.NewWithConfig(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(p.Close)
		return p
	}
	mig := pool("fos_migrator", migPW)
	for i := 0; i < 2; i++ {
		// The server's own boot order (cmd/server/bootstrap.go).
		if err := database.EnsureAuthTables(ctx, mig); err != nil {
			t.Fatalf("auth tables as fos_migrator (run %d): %v", i+1, err)
		}
		if err := database.RunMigrations(ctx, mig); err != nil {
			t.Fatalf("migrations as fos_migrator (run %d): %v", i+1, err)
		}
	}

	files, err := filepath.Glob(filepath.Join(root, "desktop/backend-go/internal/database/migrations/*.sql"))
	if err != nil || len(files) == 0 {
		t.Fatalf("migration files: %v (%d)", err, len(files))
	}
	var applied int
	if err := mig.QueryRow(ctx, `SELECT count(*) FROM schema_migrations`).Scan(&applied); err != nil {
		t.Fatal(err)
	}
	if applied != len(files) {
		t.Fatalf("schema_migrations has %d rows, the tree has %d migrations", applied, len(files))
	}

	// 4. The migrator: not a superuser, no CREATEROLE, CREATEDB or
	// REPLICATION, a member of nothing, the owner of everything. It keeps
	// BYPASSRLS (02-roles.sh says why): the SECURITY DEFINER functions run as
	// it and read across workspaces, as they did under the superuser.
	var super, bypass, createRole, createDB, repl bool
	if err := mig.QueryRow(ctx, `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = current_user`).
		Scan(&super, &bypass, &createRole, &createDB, &repl); err != nil {
		t.Fatal(err)
	}
	if super || !bypass || createRole || createDB || repl {
		t.Fatalf("fos_migrator: superuser=%v bypassrls=%v createrole=%v createdb=%v replication=%v", super, bypass, createRole, createDB, repl)
	}
	var definers, notMine int
	if err := mig.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE p.proowner <> (SELECT oid FROM pg_roles WHERE rolname = 'fos_migrator'))
		FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef`).Scan(&definers, &notMine); err != nil {
		t.Fatal(err)
	}
	if definers == 0 || notMine != 0 {
		t.Errorf("SECURITY DEFINER functions: %d, %d not owned by fos_migrator", definers, notMine)
	}
	// What a plain owner would lose: the sign-up gate (fos_signup_allowed,
	// a definer function) finds an invite by its token in fos_invites, which
	// has forced RLS and no owner policy. TestOneBoxLoopback's
	// second_signup_needs_invite failed this way before BYPASSRLS.
	owner := fostest.NewUser(t, mig, "owner")
	ws := fostest.NewWorkspace(t, mig, owner, "Migrator check")
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	if _, err := mig.Exec(ctx, `INSERT INTO fos_invites (workspace_id, token_sha256, role, created_by, expires_at)
		VALUES ($1, sha256($2::bytea), 'member', $3, now() + interval '1 day')`, ws, secret, owner.ID); err != nil {
		t.Fatalf("seed invite: %v", err)
	}
	token := ws.String() + "." + base64.RawURLEncoding.EncodeToString(secret)
	memberOf := func(role string) []string {
		t.Helper()
		var got []string
		if err := mig.QueryRow(ctx, `
			WITH RECURSIVE up(oid) AS (
				SELECT m.roleid FROM pg_auth_members m WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = $1)
				UNION SELECT m.roleid FROM pg_auth_members m JOIN up ON m.member = up.oid)
			SELECT coalesce(array_agg(r.rolname::text), '{}') FROM up JOIN pg_roles r ON r.oid = up.oid`, role).Scan(&got); err != nil {
			t.Fatal(err)
		}
		return got
	}
	for _, role := range []string{"fos_migrator", "fos_app", "bos_app"} {
		if got := memberOf(role); len(got) > 0 {
			t.Errorf("%s reaches roles %v through membership", role, got)
		}
	}
	var notOwned []string
	if err := mig.QueryRow(ctx, `
		SELECT coalesce(array_agg(c.relname::text ORDER BY c.relname), '{}')
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
		  AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = 'fos_migrator')
		  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`).Scan(&notOwned); err != nil {
		t.Fatal(err)
	}
	if len(notOwned) > 0 {
		t.Errorf("relations in public not owned by fos_migrator: %v", notOwned)
	}

	// 5. The two app logins: what TestRoleCatalog asks of them.
	for _, role := range []string{"fos_app", "bos_app"} {
		var super, bypass, createRole, createDB, repl, inherit, login bool
		var owns int
		if err := mig.QueryRow(ctx, `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolcanlogin,
			(SELECT count(*) FROM pg_class WHERE relowner = r.oid) FROM pg_roles r WHERE rolname = $1`, role).
			Scan(&super, &bypass, &createRole, &createDB, &repl, &inherit, &login, &owns); err != nil {
			t.Fatalf("%s: %v", role, err)
		}
		if super || bypass || createRole || createDB || repl || inherit || !login || owns != 0 {
			t.Errorf("%s: superuser=%v bypassrls=%v createrole=%v createdb=%v replication=%v inherit=%v login=%v owns=%d",
				role, super, bypass, createRole, createDB, repl, inherit, login, owns)
		}
	}
	app := pool("fos_app", fosPW)
	var verdict string
	if err := app.QueryRow(ctx, `SELECT fos_signup_allowed($1, 'invited@test.invalid')`, token).Scan(&verdict); err != nil || verdict != "invite" {
		t.Errorf("the sign-up gate with a live invite: %q (%v), want invite", verdict, err)
	}
	var n int
	if err := app.QueryRow(ctx, `SELECT count(*) FROM fos_threads`).Scan(&n); err != nil {
		t.Fatalf("fos_app reading a fos_ table: %v", err)
	}
	if _, err := app.Exec(ctx, `SET ROLE fos_migrator`); err == nil {
		t.Error("fos_app could SET ROLE fos_migrator")
	}
	up := pool("bos_app", bosPW)
	if err := up.QueryRow(ctx, `SELECT count(*) FROM "user"`).Scan(&n); err != nil {
		t.Fatalf("bos_app reading upstream's user table: %v", err)
	}
	if err := up.QueryRow(ctx, `SELECT count(*) FROM fos_threads`).Scan(&n); err == nil {
		t.Error("bos_app read a fos_ table")
	}
}

func migratorPW(t *testing.T) string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}
