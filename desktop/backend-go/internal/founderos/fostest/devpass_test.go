package fostest

import (
	"os"
	"path/filepath"
	"testing"
)

// S-H-19: test URLs on the dev cluster take the password the backend .env
// holds for the same login, host and port, and nothing else.
func TestDevPasswordFromBackendEnv(t *testing.T) {
	env := filepath.Join(t.TempDir(), ".env")
	body := "MIGRATE_DATABASE_URL=postgres://postgres:migpw@127.0.0.1:25432/businessos_dev?sslmode=disable\n" +
		"DATABASE_URL=postgres://bos_app:bospw@127.0.0.1:25432/businessos_dev?sslmode=disable\n" +
		"FOS_DATABASE_URL=postgres://fos_app:fospw@127.0.0.1:25432/businessos_dev?sslmode=disable\n"
	if err := os.WriteFile(env, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	old := devEnvFile
	devEnvFile = func() string { return env }
	t.Cleanup(func() { devEnvFile = old })

	for _, c := range []struct{ in, want string }{
		{"postgres://postgres@127.0.0.1:25432/postgres?sslmode=disable", "postgres://postgres:migpw@127.0.0.1:25432/postgres?sslmode=disable"},
		{"postgres://postgres:given@127.0.0.1:25432/postgres", "postgres://postgres:given@127.0.0.1:25432/postgres"},
		{"postgres://postgres@127.0.0.1:25480/postgres", "postgres://postgres@127.0.0.1:25480/postgres"},
		{"postgres://someone@127.0.0.1:25432/postgres", "postgres://someone@127.0.0.1:25432/postgres"},
	} {
		if got := withDevPassword(c.in); got != c.want {
			t.Errorf("withDevPassword(%s) = %s, want %s", redact(c.in), redact(got), redact(c.want))
		}
	}
	if p := devPassword("fos_app", "127.0.0.1:25432"); p != "fospw" {
		t.Errorf("fos_app: got %q", p)
	}
	if p := devPassword("bos_app", "127.0.0.1:25480"); p != "" {
		t.Errorf("another port must not get the dev password")
	}
	t.Setenv("FOS_TEST_DATABASE_URL", "")
	t.Setenv("FOS_TEST_FOS_APP_PASSWORD", "")
	if u, want := RoleURL("x", RoleApp), "postgres://fos_app:fospw@127.0.0.1:25432/x?sslmode=disable"; u != want {
		t.Errorf("RoleURL = %s, want %s", redact(u), redact(want))
	}
}
