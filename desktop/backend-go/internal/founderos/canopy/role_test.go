//go:build !fos_hosted

package canopy_test

// W13-25: scripts/fos/canopy-db.sh makes a login for Canopy that can't reach
// FounderOS's database and holds no power over it. Run against the test
// cluster with a role and database named for this test, dropped after.

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestCanopyRoleIsolated(t *testing.T) {
	owner := fostest.DB(t)
	ctx := context.Background()
	var fosDB string
	if err := owner.QueryRow(ctx, `SELECT current_database()`).Scan(&fosDB); err != nil {
		t.Fatal(err)
	}
	admin, err := url.Parse(fostest.AdminURL())
	if err != nil {
		t.Fatal(err)
	}
	suffix := strings.ReplaceAll(uuid.NewString()[:8], "-", "")
	role, db := "fos_w13_canopy_app_"+suffix, "fos_w13_canopy_"+suffix
	script := filepath.Join(platform.RepoRoot(), "scripts/fos/canopy-db.sh")
	superuser := admin.User.Username()
	if superuser == "" {
		superuser = "postgres"
	}
	// S-H-19: the dev cluster takes passwords, so the script needs the
	// superuser's, and the role gets one of its own (dev.sh passes
	// CANOPY_DB_PASSWORD the same way).
	superPW, _ := admin.User.Password()
	rolePW := strings.ReplaceAll(uuid.NewString(), "-", "")
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command(script, args...)
		cmd.Env = append(os.Environ(),
			"CANOPY_PG_HOST="+admin.Hostname(), "CANOPY_PG_PORT="+admin.Port(), "CANOPY_PG_SUPERUSER="+superuser,
			"CANOPY_DB_NAME="+db, "CANOPY_DB_ROLE="+role, "FOS_DB_NAME="+fosDB,
			"CANOPY_DB_PASSWORD="+rolePW)
		if superPW != "" { // else keep an inherited PGPASSWORD
			cmd.Env = append(cmd.Env, "PGPASSWORD="+superPW)
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("canopy-db.sh %v: %v\n%s", args, err, out)
		}
		return string(out)
	}
	t.Cleanup(func() {
		_, _ = owner.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %s WITH (FORCE)`, pgx.Identifier{db}.Sanitize()))
		_, _ = owner.Exec(ctx, fmt.Sprintf(`DROP OWNED BY %s`, pgx.Identifier{role}.Sanitize()))
		_, _ = owner.Exec(ctx, fmt.Sprintf(`DROP ROLE IF EXISTS %s`, pgx.Identifier{role}.Sanitize()))
	})
	run()

	var super, bypass, createRole, createDB, login bool
	if err := owner.QueryRow(ctx, `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = $1`, role).
		Scan(&super, &bypass, &createRole, &createDB, &login); err != nil {
		t.Fatal(err)
	}
	if super || bypass || createRole || createDB || !login {
		t.Fatalf("role: super %v bypassrls %v createrole %v createdb %v login %v", super, bypass, createRole, createDB, login)
	}
	var memberships []string
	rows, err := owner.Query(ctx, `SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = $1`, role)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var g string
		_ = rows.Scan(&g)
		memberships = append(memberships, g)
	}
	rows.Close()
	if len(memberships) != 0 {
		t.Fatalf("%s is a member of %v (fos_app, bos_app and the migrator must not be among them; none should be)", role, memberships)
	}
	// Nobody else is a member of it either.
	var inherited int
	_ = owner.QueryRow(ctx, `SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE r.rolname = $1`, role).Scan(&inherited)
	if inherited != 0 {
		t.Fatalf("%d roles are members of %s", inherited, role)
	}

	connect := func(dbname string) error {
		u := *admin
		u.User = url.UserPassword(role, rolePW)
		u.Path = "/" + dbname
		c, err := pgx.Connect(ctx, u.String())
		if err == nil {
			defer c.Close(ctx)
			var one int
			err = c.QueryRow(ctx, `SELECT 1`).Scan(&one)
		}
		return err
	}
	// CONNECT on FounderOS's database is refused.
	if err := connect(fosDB); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("connecting to FounderOS's database: %v", err)
	}
	// fos_app (and the migrator) still connect after the revoke.
	if err := fostest.AppFor(t, owner).Ping(ctx); err != nil {
		t.Fatalf("fos_app lost CONNECT: %v", err)
	}
	// Its own database works, owned by it, with vector.
	if err := connect(db); err != nil {
		t.Fatalf("connecting to its own database: %v", err)
	}
	var dbOwner string
	_ = owner.QueryRow(ctx, `SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = $1`, db).Scan(&dbOwner)
	if dbOwner != role {
		t.Fatalf("%s is owned by %s", db, dbOwner)
	}
	u := *admin
	u.Path = "/" + db
	c, err := pgx.Connect(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	var hasVector bool
	_ = c.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector')`).Scan(&hasVector)
	c.Close(ctx)
	if !hasVector {
		t.Fatal("no vector extension in Canopy's database")
	}
	// Idempotent, and --check agrees.
	run()
	run("--check")
}
