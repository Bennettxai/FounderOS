package watcher

// The Studio bundle on this machine (spec/modules/M02-studio.md 6.17, item
// M02-W10). GET /api/v1/fos-worker/studio/bundle answers 302 to a signed
// link; the bundle is fetched from it without the machine token, unpacked
// under <state>/bundle/<release>/, its adapter installed with
// `uv tool install`, the pipeline's own dependencies set up, and
// <state>/bundle/current switched to it. The next self-check then reports
// the Studio caps and the new release.

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var releaseRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`)

// Installer fetches and installs bundles.
type Installer struct {
	Config    Config
	HTTP      *http.Client
	StateDir  string
	UV        string
	WorkerCmd []string
	Env       []string
	// MaxBytes caps a download (2 GB).
	MaxBytes int64
	Log      func(format string, args ...any)
	// AfterInstall runs once a release is current (the watcher refreshes its self-check).
	AfterInstall func(release string)
}

// NewInstaller builds an installer with the defaults.
func NewInstaller(c Config, stateDir string, workerCmd []string) *Installer {
	return &Installer{Config: c, HTTP: &http.Client{Timeout: 15 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}, StateDir: stateDir, UV: "uv", WorkerCmd: workerCmd, MaxBytes: 2 << 30, Log: func(string, ...any) {}}
}

func (i *Installer) bundleRoot() string { return filepath.Join(i.StateDir, "bundle") }

// Current is the installed release, or "" before the first install.
func (i *Installer) Current() string {
	b, err := os.ReadFile(filepath.Join(i.bundleRoot(), "current", "RELEASE"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// Install fetches the release bundle and makes it current. want is the
// release the poll named ("" on first start: whatever Go serves).
func (i *Installer) Install(ctx context.Context, want string) error {
	if want != "" && want == i.Current() {
		return nil
	}
	loc, err := i.location(ctx)
	if err != nil {
		return err
	}
	tgz, err := i.download(ctx, loc)
	if err != nil {
		return err
	}
	defer os.Remove(tgz)
	staging := filepath.Join(i.bundleRoot(), ".staging-"+randHex(6))
	defer os.RemoveAll(staging)
	if err := untar(tgz, staging); err != nil {
		return fmt.Errorf("unpacking the bundle: %w", err)
	}
	relb, err := os.ReadFile(filepath.Join(staging, "RELEASE"))
	if err != nil {
		return errors.New("the bundle has no RELEASE file")
	}
	release := strings.TrimSpace(string(relb))
	if !releaseRe.MatchString(release) {
		return fmt.Errorf("the bundle's release %q isn't valid", release)
	}
	if want != "" && release != want {
		return fmt.Errorf("FounderOS served %s; the release is %s", release, want)
	}
	dest := filepath.Join(i.bundleRoot(), release)
	_ = os.RemoveAll(dest)
	if err := os.Rename(staging, dest); err != nil {
		return err
	}
	if err := i.run(ctx, i.UV, "tool", "install", "--force", filepath.Join(dest, "fos-worker")); err != nil {
		return fmt.Errorf("uv tool install: %w", err)
	}
	if len(i.WorkerCmd) > 0 {
		if err := i.run(ctx, i.WorkerCmd[0], append(i.WorkerCmd[1:], "setup", "--bundle", dest)...); err != nil {
			i.Log("watcher: setting up %s: %v (the self-check names what's missing)", release, err)
		}
	}
	cur := filepath.Join(i.bundleRoot(), "current")
	tmp := cur + ".tmp"
	_ = os.Remove(tmp)
	if err := os.Symlink(release, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, cur); err != nil {
		return err
	}
	i.Log("watcher: installed the Studio bundle %s", release)
	if len(i.WorkerCmd) > 0 {
		if err := i.run(ctx, i.WorkerCmd[0], append(i.WorkerCmd[1:], "sync-skills", "--root", filepath.Join(dest, "glassjaw", "skills"))...); err != nil {
			i.Log("watcher: skills sync: %v", err)
		}
	}
	i.prune(release)
	if i.AfterInstall != nil {
		i.AfterInstall(release)
	}
	return nil
}

// location asks Go for the bundle link (a 302 it never follows with the token).
func (i *Installer) location(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, i.Config.APIURL+studioPrefix+"/bundle", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+i.Config.Token)
	resp, err := i.HTTP.Do(req)
	if err != nil {
		return "", scrub(err, i.Config.Token)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return "", ErrRevoked
	case resp.StatusCode >= 300 && resp.StatusCode < 400:
		loc := resp.Header.Get("Location")
		if loc == "" {
			return "", errors.New("the bundle route redirected nowhere")
		}
		base, _ := url.Parse(i.Config.APIURL + "/")
		u, err := base.Parse(loc)
		if err != nil {
			return "", err
		}
		return u.String(), nil
	}
	return "", fmt.Errorf("GET bundle: HTTP %d: %s", resp.StatusCode, errMessage(raw))
}

func (i *Installer) download(ctx context.Context, link string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return "", err
	}
	resp, err := i.HTTP.Do(req) // no Authorization: a signed link is its own capability
	if err != nil {
		return "", fmt.Errorf("downloading the bundle: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("downloading the bundle: HTTP %d", resp.StatusCode)
	}
	if err := os.MkdirAll(i.bundleRoot(), 0o700); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(i.bundleRoot(), ".download-*.tgz")
	if err != nil {
		return "", err
	}
	n, err := io.Copy(f, io.LimitReader(resp.Body, i.MaxBytes+1))
	f.Close()
	if err == nil && n > i.MaxBytes {
		err = errors.New("the bundle is over the size limit")
	}
	if err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

func (i *Installer) run(ctx context.Context, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), i.Env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		tail := strings.TrimSpace(string(out))
		if len(tail) > 300 {
			tail = tail[len(tail)-300:]
		}
		return fmt.Errorf("%w: %s", err, tail)
	}
	return nil
}

// prune keeps the current release and the one before it.
func (i *Installer) prune(current string) {
	ents, err := os.ReadDir(i.bundleRoot())
	if err != nil {
		return
	}
	type rel struct {
		name string
		mod  time.Time
	}
	var rels []rel
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || e.Name() == current {
			continue
		}
		if info, err := e.Info(); err == nil {
			rels = append(rels, rel{e.Name(), info.ModTime()})
		}
	}
	for len(rels) > 1 {
		oldest := 0
		for k := range rels {
			if rels[k].mod.Before(rels[oldest].mod) {
				oldest = k
			}
		}
		_ = os.RemoveAll(filepath.Join(i.bundleRoot(), rels[oldest].name))
		rels = append(rels[:oldest], rels[oldest+1:]...)
	}
}

// untar unpacks regular files and folders only, never outside dest.
func untar(path, dest string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	root, _ := filepath.Abs(dest)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return err
	}
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		name := filepath.Clean(strings.TrimPrefix(h.Name, "./"))
		if name == "." {
			continue
		}
		target := filepath.Join(root, name)
		if filepath.IsAbs(name) || (target != root && !strings.HasPrefix(target, root+string(os.PathSeparator))) {
			return fmt.Errorf("%s would land outside the bundle folder", h.Name)
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			mode := os.FileMode(0o644)
			if h.FileInfo().Mode()&0o111 != 0 {
				mode = 0o755
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
			if err != nil {
				return err
			}
			_, err = io.Copy(out, io.LimitReader(tr, 4<<30))
			out.Close()
			if err != nil {
				return err
			}
		case tar.TypeXGlobalHeader, tar.TypeXHeader:
		default:
			return fmt.Errorf("%s is a link or device; refused", h.Name)
		}
	}
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
