package studio_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/demo/media"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

func fixtureManifest(t *testing.T, dir string) media.Manifest {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m media.Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

// TestDemoMediaFromManifest (W12-14, W12 §3.9): the demo's Studio takes its
// videos and posters from a media pack only when the pack matches its
// manifest's hashes.
//   - The committed manifest for the world's version (demo/media/manifests)
//     is well formed, and when its pack is on this machine
//     (.fos-data/demo-media/<world_version>/, never committed) every file
//     hashes to the committed value.
//   - With the fixture pack (testdata/demo-media: 2-second ffmpeg clips and
//     their manifest), every edit version is a pack tour of its frame and
//     every shoot clip the pack's footage (tagged, so no two objects share
//     bytes), and every version poster is a pack poster.
//   - A pack with one changed byte, a missing file or another manifest is
//     refused.
func TestDemoMediaFromManifest(t *testing.T) {
	// The committed pack.
	want, ok, err := media.Committed(world.Version)
	if err != nil {
		t.Fatalf("the committed manifest: %v", err)
	}
	if !ok {
		t.Fatalf("no committed manifest for world version %d (node scripts/fos/demo/build-media.mjs)", world.Version)
	}
	if dir := media.Dir(world.Version); dirExists(dir) {
		if _, err := media.Open(dir, want); err != nil {
			t.Fatalf("the pack in %s doesn't match the committed manifest: %v", dir, err)
		}
		t.Logf("the pack in %s matches the committed manifest (%d items)", dir, len(want.Items))
	} else {
		t.Logf("no pack in %s on this machine; the committed manifest is well formed (%d items)", dir, len(want.Items))
	}

	// The fixture pack.
	fixDir := filepath.Join("testdata", "demo-media")
	fix := fixtureManifest(t, fixDir)
	pack, err := media.Open(fixDir, fix)
	if err != nil {
		t.Fatalf("the fixture pack: %v", err)
	}
	clips := map[string][]byte{}
	var posters [][]byte
	for _, it := range fix.Items {
		b, err := pack.Read(it)
		if err != nil {
			t.Fatal(err)
		}
		switch it.Kind {
		case media.KindTour16x9:
			clips["16:9"] = b
		case media.KindTour9x16:
			clips["9:16"] = b
		case media.KindFootage:
			clips["footage"] = b
		case media.KindPoster:
			posters = append(posters, b[:len(b)-12]) // up to IEND
		}
	}

	// Refusals.
	tamper := func(name string, change func(dir string)) {
		dir := t.TempDir()
		for _, it := range fix.Items {
			b, _ := os.ReadFile(filepath.Join(fixDir, it.File))
			_ = os.WriteFile(filepath.Join(dir, it.File), b, 0o644)
		}
		b, _ := os.ReadFile(filepath.Join(fixDir, "manifest.json"))
		_ = os.WriteFile(filepath.Join(dir, "manifest.json"), b, 0o644)
		change(dir)
		if _, err := media.Open(dir, fix); err == nil {
			t.Errorf("%s: the pack was accepted", name)
		}
	}
	tamper("a changed byte", func(dir string) {
		p := filepath.Join(dir, fix.Items[0].File)
		b, _ := os.ReadFile(p)
		b[len(b)/2] ^= 1
		_ = os.WriteFile(p, b, 0o644)
	})
	tamper("a missing file", func(dir string) { _ = os.Remove(filepath.Join(dir, fix.Items[1].File)) })
	tamper("another manifest", func(dir string) {
		m := fixtureManifest(t, dir)
		m.Items[0].SHA256 = m.Items[1].SHA256
		b, _ := json.Marshal(m)
		_ = os.WriteFile(filepath.Join(dir, "manifest.json"), b, 0o644)
	})
	bad := fix
	bad.Items = append([]media.Item(nil), fix.Items...)
	bad.Items[2].Of = "nothing"
	if media.Validate(bad) == nil {
		t.Error("a poster of no tour validated")
	}

	// The demo's Studio from the fixture pack.
	demoPackForTest = pack
	defer func() { demoPackForTest = nil }()
	e, demo, _ := demoStudio(t)
	ctx := context.Background()
	st := storage.From(e.d)
	read := func(key string) []byte {
		t.Helper()
		rc, _, err := st.Get(ctx, key, nil)
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		defer rc.Close()
		b, _ := io.ReadAll(rc)
		return b
	}
	rows, err := e.pool.Query(ctx, `SELECT e.name, e.format, v.video_key, v.poster_key FROM fos_studio_versions v JOIN fos_studio_edits e ON e.id = v.edit_id WHERE v.workspace_id = $1`, demo)
	if err != nil {
		t.Fatal(err)
	}
	type row struct{ name, format, video, poster string }
	var vs []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.name, &r.format, &r.video, &r.poster); err != nil {
			t.Fatal(err)
		}
		vs = append(vs, r)
	}
	rows.Close()
	if len(vs) < 50 {
		t.Fatalf("only %d versions", len(vs))
	}
	seen := map[string]bool{}
	isPoster := func(b []byte) bool {
		for _, p := range posters {
			if bytes.HasPrefix(b, p[:len(p)-8]) && bytes.Contains(b, []byte("tEXtComment")) {
				return true
			}
		}
		return false
	}
	for _, r := range vs {
		aspect := "9:16"
		if r.format == "long-form" {
			aspect = "16:9"
		}
		v := read(r.video)
		if !bytes.HasPrefix(v, clips[aspect]) || len(v) == len(clips[aspect]) {
			t.Errorf("%s %s: not the %s pack clip, tagged", r.name, r.video, aspect)
		}
		if seen[string(v)] {
			t.Errorf("%s repeats another object's bytes", r.video)
		}
		seen[string(v)] = true
		if p := read(r.poster); !isPoster(p) {
			t.Errorf("%s: not a pack poster", r.poster)
		}
	}
	var loops, shootClips int
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM fos_studio_styles WHERE workspace_id = $1`, demo).Scan(&loops)
	keys, err := e.pool.Query(ctx, `SELECT storage_key FROM fos_studio_clips WHERE workspace_id = $1`, demo)
	if err != nil {
		t.Fatal(err)
	}
	for keys.Next() {
		var k string
		_ = keys.Scan(&k)
		if b := read(k); !bytes.HasPrefix(b, clips["footage"]) {
			t.Errorf("shoot clip %s: not the pack's footage", k)
		}
		shootClips++
	}
	keys.Close()
	t.Logf("%d versions, %d shoot clips and %d styles from the fixture pack", len(vs), shootClips, loops)
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

// demoPackForTest is the pack demoStudio seeds with; nil is the fixture
// media every other test uses.
var demoPackForTest *media.Pack
