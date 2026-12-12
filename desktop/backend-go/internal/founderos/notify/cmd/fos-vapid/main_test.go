package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/notify"
)

// TestFosVapidWritesMode600NeverPrintsPrivate (W14-23): the keys land in the
// file at mode 600 as a valid pair, other lines are kept, the private key is
// never printed, a second run keeps the keys, and -rotate replaces them.
func TestFosVapidWritesMode600NeverPrintsPrivate(t *testing.T) {
	file := filepath.Join(t.TempDir(), ".env.fos")
	if err := os.WriteFile(file, []byte("OPTIMAL_BOOTSTRAP_KEY=oe_a_b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := run([]string{"-env", file}, &out); err == nil {
		t.Fatal("ran without a contact")
	}
	if err := run([]string{"-env", file, "-contact", "push@example.com"}, &out); err == nil {
		t.Fatal("accepted a contact without mailto:")
	}
	out.Reset()
	if err := run([]string{"-env", file, "-contact", "mailto:push@example.invalid"}, &out); err != nil {
		t.Fatal(err)
	}
	vals, _ := readEnv(file)
	if vals["OPTIMAL_BOOTSTRAP_KEY"] != "oe_a_b" || vals[keyContact] != "mailto:push@example.invalid" {
		t.Fatalf("lines lost: %v", vals)
	}
	if err := notify.CheckPair(vals[keyPublic], vals[keyPrivate]); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), vals[keyPrivate]) {
		t.Fatal("printed the private key")
	}
	if st, _ := os.Stat(file); st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %o", st.Mode().Perm())
	}
	first := vals[keyPrivate]
	out.Reset()
	if err := run([]string{"-env", file}, &out); err != nil {
		t.Fatal(err)
	}
	if v, _ := readEnv(file); v[keyPrivate] != first {
		t.Fatal("a second run replaced the keys")
	}
	if err := run([]string{"-env", file, "-check"}, &out); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"-env", file, "-rotate"}, &out); err != nil {
		t.Fatal(err)
	}
	if v, _ := readEnv(file); v[keyPrivate] == first || notify.CheckPair(v[keyPublic], v[keyPrivate]) != nil {
		t.Fatal("-rotate kept or broke the keys")
	}
	_ = os.Chmod(file, 0o644)
	if err := run([]string{"-env", file, "-check"}, &out); err == nil {
		t.Fatal("-check passed a world-readable file")
	}
	// A new file is created at 600.
	fresh := filepath.Join(t.TempDir(), ".env.fos")
	if err := run([]string{"-env", fresh, "-contact", "https://example.invalid/contact"}, &out); err != nil {
		t.Fatal(err)
	}
	if st, _ := os.Stat(fresh); st.Mode().Perm() != 0o600 {
		t.Fatalf("new file mode %o", st.Mode().Perm())
	}
}
