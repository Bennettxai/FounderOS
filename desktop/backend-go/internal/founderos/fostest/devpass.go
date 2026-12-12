package fostest

import (
	"net/url"
	"path/filepath"
)

// S-H-19 (SPEC D59): the dev cluster takes passwords, not trust, once
// scripts/fos/pg-scram has run. A test URL that names a login on the dev
// cluster without a password gets it from the backend's own env file
// (desktop/backend-go/.env, 0600), where db-roles and pg-scram keep the
// three DSNs, and only when that DSN names the same login, host and port.
// On a cluster that still trusts loopback the password is simply unused.
// The password is never logged: redact() hides it in every error.

// devEnvFile is the backend's env file (a variable for this package's tests).
var devEnvFile = func() string { return filepath.Join(repoRoot(), "desktop", "backend-go", ".env") }

// devPassword returns the password the backend .env holds for user at
// host:port, or "".
func devPassword(user, hostport string) string {
	env := devEnvFile()
	for _, k := range []string{"MIGRATE_DATABASE_URL", "DATABASE_URL", "FOS_DATABASE_URL"} {
		u, err := url.Parse(envFileValue(env, k))
		if err != nil || u.User == nil || u.User.Username() != user || u.Host != hostport {
			continue
		}
		if p, ok := u.User.Password(); ok && p != "" {
			return p
		}
	}
	return ""
}

// withDevPassword adds the dev .env's password to a URL that has none.
func withDevPassword(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User == nil {
		return raw
	}
	if _, ok := u.User.Password(); ok {
		return raw
	}
	if p := devPassword(u.User.Username(), u.Host); p != "" {
		u.User = url.UserPassword(u.User.Username(), p)
		return u.String()
	}
	return raw
}
