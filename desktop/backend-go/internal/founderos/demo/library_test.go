package demo_test

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

// hashes is the sha256 of every stored object under a workspace's prefix.
func (e *env) hashes(ws string) map[string]string {
	out := map[string]string{}
	root := filepath.Join(e.d.Config.StorageDir, ws)
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		b, err := os.ReadFile(p)
		if err == nil {
			h := sha256.Sum256(b)
			out[hex.EncodeToString(h[:])] = p
		}
		return nil
	})
	return out
}

// TestDemoHasNoRealLibrary (W12-22, D23): the demo workspace's styles,
// assets and media are generated; none shares a sha256 with the real
// workspace's library, and the demo writes nothing under the real prefix.
func TestDemoHasNoRealLibrary(t *testing.T) {
	e := newEnv(t)
	// The real workspace's own library: a style's media and an asset.
	real := filepath.Join(e.d.Config.StorageDir, e.ws.String(), "studio", "real-style")
	if err := os.MkdirAll(real, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"v1.mp4": "the owner's own style, version 1", "logo.png": "the owner's own logo"} {
		if err := os.WriteFile(filepath.Join(real, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	before := e.hashes(e.ws.String())
	d := e.turnOn()
	demo := e.hashes(d.String())
	if len(demo) < 40 {
		t.Fatalf("the demo workspace stores only %d objects", len(demo))
	}
	for h, p := range demo {
		if q, ok := before[h]; ok {
			t.Errorf("demo object %s is the real library's %s", p, q)
		}
	}
	after := e.hashes(e.ws.String())
	if len(after) != len(before) {
		t.Fatalf("the real prefix changed: %d objects, was %d", len(after), len(before))
	}
	if n := e.count(`SELECT count(*) FROM fos_import_runs WHERE workspace_id = $1`, d); n != 0 {
		t.Fatal("the demo workspace ran an import")
	}
}
