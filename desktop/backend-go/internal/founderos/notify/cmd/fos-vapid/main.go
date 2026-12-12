// Command fos-vapid makes FounderOS's Web Push keys (W14-23, make
// fos-push-keys). It writes FOS_PWA_PUSH_VAPID_PUBLIC_KEY,
// FOS_PWA_PUSH_VAPID_PRIVATE_KEY and FOS_PWA_PUSH_CONTACT into the env file
// (default .env.fos at the repo root), mode 600, and never prints the
// private key. Existing keys are kept unless -rotate is given (rotating
// unsubscribes every phone: each has to turn push on again).
// scripts/fos/dev.sh maps them onto upstream's VAPID_* in the backend .env.
//
//	go run ./internal/founderos/notify/cmd/fos-vapid -contact mailto:you@example.com
//	go run ./internal/founderos/notify/cmd/fos-vapid -check   # validate only
package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/notify"
)

const (
	keyPublic  = "FOS_PWA_PUSH_VAPID_PUBLIC_KEY"
	keyPrivate = "FOS_PWA_PUSH_VAPID_PRIVATE_KEY"
	keyContact = "FOS_PWA_PUSH_CONTACT"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "fos-vapid:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("fos-vapid", flag.ContinueOnError)
	file := fs.String("env", defaultEnvFile(), "the env file to write (mode 600)")
	contact := fs.String("contact", "", "who push services may contact: mailto:you@example.com or an https URL")
	rotate := fs.Bool("rotate", false, "replace existing keys (every phone must turn push on again)")
	check := fs.Bool("check", false, "only check the keys in the file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	vals, err := readEnv(*file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	c := strings.TrimSpace(*contact)
	if c == "" {
		c = vals[keyContact]
	}
	if c != "" && !strings.HasPrefix(c, "mailto:") && !strings.HasPrefix(c, "https://") {
		return fmt.Errorf("the contact must start with mailto: or https:// (got %q)", c)
	}
	have := vals[keyPublic] != "" && vals[keyPrivate] != ""
	if *check {
		if !have {
			return fmt.Errorf("%s has no push keys; run make fos-push-keys CONTACT=mailto:you@example.com", *file)
		}
		if err := notify.CheckPair(vals[keyPublic], vals[keyPrivate]); err != nil {
			return err
		}
		if err := mode600(*file); err != nil {
			return err
		}
		fmt.Fprintf(out, "Push keys in %s are a valid pair (public key %s).\n", *file, vals[keyPublic])
		return nil
	}
	if c == "" {
		return errors.New("give a contact the push services can reach: make fos-push-keys CONTACT=mailto:you@example.com")
	}
	if have && !*rotate {
		if err := notify.CheckPair(vals[keyPublic], vals[keyPrivate]); err != nil {
			return fmt.Errorf("the keys in %s don't work (%v); run with -rotate to replace them", *file, err)
		}
		if err := setEnv(*file, map[string]string{keyContact: c}); err != nil {
			return err
		}
		fmt.Fprintf(out, "Push keys already set in %s; kept them (public key %s). Use -rotate to replace them.\n", *file, vals[keyPublic])
		return nil
	}
	pub, priv, err := notify.GenerateKeys()
	if err != nil {
		return err
	}
	if err := setEnv(*file, map[string]string{keyPublic: pub, keyPrivate: priv, keyContact: c}); err != nil {
		return err
	}
	fmt.Fprintf(out, "Wrote new push keys to %s (mode 600). Public key %s. The private key stays in the file.\n", *file, pub)
	fmt.Fprintln(out, "Restart the stack (make fos-app) so dev.sh copies them into the backend as VAPID_*.")
	return nil
}

// defaultEnvFile is .env.fos at the repo root (this file is
// desktop/backend-go/internal/founderos/notify/cmd/fos-vapid/main.go; go run
// starts in desktop/backend-go).
func defaultEnvFile() string {
	if v := os.Getenv("FOS_ENV_FILE"); v != "" {
		return v
	}
	wd, _ := os.Getwd()
	for dir := wd; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, "desktop", "backend-go", "go.mod")); err == nil {
			return filepath.Join(dir, ".env.fos")
		}
		if filepath.Dir(dir) == dir {
			return filepath.Join(wd, ".env.fos")
		}
	}
}

func readEnv(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return map[string]string{}, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		out[strings.TrimSpace(strings.TrimPrefix(k, "export "))] = strings.Trim(strings.TrimSpace(v), `"'`)
	}
	return out, sc.Err()
}

// setEnv replaces or appends each key, keeping every other line, and leaves
// the file at mode 600 (written through a 600 temp file, then renamed).
func setEnv(path string, kv map[string]string) error {
	raw, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var lines []string
	if len(raw) > 0 {
		lines = strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	} else {
		lines = []string{"# FounderOS local stack secrets. Never commit."}
	}
	done := map[string]bool{}
	for i, l := range lines {
		k, _, ok := strings.Cut(strings.TrimSpace(l), "=")
		k = strings.TrimSpace(strings.TrimPrefix(k, "export "))
		if v, want := kv[k]; ok && want {
			lines[i] = k + "=" + v
			done[k] = true
		}
	}
	for _, k := range []string{keyPublic, keyPrivate, keyContact} {
		if v, want := kv[k]; want && !done[k] {
			lines = append(lines, k+"="+v)
		}
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".env.fos.tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.WriteString(strings.Join(lines, "\n") + "\n"); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	return os.Chmod(path, 0o600)
}

func mode600(path string) error {
	st, err := os.Stat(path)
	if err != nil {
		return err
	}
	if st.Mode().Perm() != 0o600 {
		return fmt.Errorf("%s is mode %o; it holds the push private key, so chmod 600 it", path, st.Mode().Perm())
	}
	return nil
}
