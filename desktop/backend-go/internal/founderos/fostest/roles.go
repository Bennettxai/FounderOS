package fostest

// The login roles (W01-SEC-03a, migration 220). Production runs FounderOS on
// fos_app (FOS_DATABASE_URL) and upstream on bos_app (DATABASE_URL), with the
// migrator owning the tables. Tests do the same: DB(t) is the owner (for
// seeding upstream tables and reading the catalog), App and Upstream are the
// two app logins on the same database.
//
// Roles are cluster-wide; their passwords are not changed here. The dev
// cluster trusts loopback (scripts/dev-local.sh), so no password is needed;
// on a cluster that asks for one, set FOS_TEST_FOS_APP_PASSWORD and
// FOS_TEST_BOS_APP_PASSWORD (scripts/fos/db-roles writes them).

import (
	"context"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// The login roles.
const (
	RoleApp      = "fos_app"
	RoleUpstream = "bos_app"
)

var (
	roleMu    sync.Mutex
	rolePools = map[string]*pgxpool.Pool{} // "<db>/<role>"
)

// App is a pool on the package database logged in as fos_app.
func App(t testing.TB) *pgxpool.Pool { return AppFor(t, DB(t)) }

// Upstream is a pool on the package database logged in as bos_app.
func Upstream(t testing.TB) *pgxpool.Pool { return UpstreamFor(t, DB(t)) }

// AppFor is a fos_app pool on the same database as owner (DB or FreshInstall).
func AppFor(t testing.TB, owner *pgxpool.Pool) *pgxpool.Pool {
	t.Helper()
	return rolePool(t, owner, RoleApp)
}

// UpstreamFor is a bos_app pool on the same database as owner.
func UpstreamFor(t testing.TB, owner *pgxpool.Pool) *pgxpool.Pool {
	t.Helper()
	return rolePool(t, owner, RoleUpstream)
}

// RoleURL is the URL of database name logged in as role.
func RoleURL(name, role string) string {
	u, err := url.Parse(URLFor(name))
	if err != nil {
		return URLFor(name)
	}
	pw := ""
	switch role {
	case RoleApp:
		pw = os.Getenv("FOS_TEST_FOS_APP_PASSWORD")
	case RoleUpstream:
		pw = os.Getenv("FOS_TEST_BOS_APP_PASSWORD")
	}
	if pw == "" {
		pw = devPassword(role, u.Host) // S-H-19: the dev .env's, when unset
	}
	if pw != "" {
		u.User = url.UserPassword(role, pw)
	} else {
		u.User = url.User(role)
	}
	return u.String()
}

func rolePool(t testing.TB, owner *pgxpool.Pool, role string) *pgxpool.Pool {
	t.Helper()
	if owner == nil {
		t.Fatalf("fostest: no owner pool for %s", role)
	}
	name := owner.Config().ConnConfig.Database
	key := name + "/" + role
	roleMu.Lock()
	defer roleMu.Unlock()
	if p, ok := rolePools[key]; ok {
		return p
	}
	cfg, err := pgxpool.ParseConfig(RoleURL(name, role))
	if err != nil {
		t.Fatalf("fostest: %s url: %v", role, err)
	}
	cfg.MaxConns = testMaxConns()
	p, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err == nil {
		err = p.Ping(context.Background())
	}
	if err != nil {
		t.Fatalf("fostest: log in as %s on %s: %v (migration 220 makes it a login; on a password cluster set FOS_TEST_%s_PASSWORD)",
			role, name, err, strings.ToUpper(role))
	}
	var who string
	if err := p.QueryRow(context.Background(), `SELECT session_user::text`).Scan(&who); err != nil || who != role {
		p.Close()
		t.Fatalf("fostest: %s pool logged in as %q (%v)", role, who, err)
	}
	rolePools[key] = p
	return p
}

// closeRolePools closes the role pools of one database (FreshInstall cleanup).
func closeRolePools(name string) {
	roleMu.Lock()
	defer roleMu.Unlock()
	for _, role := range []string{RoleApp, RoleUpstream} {
		if p, ok := rolePools[name+"/"+role]; ok {
			p.Close()
			delete(rolePools, name+"/"+role)
		}
	}
}
