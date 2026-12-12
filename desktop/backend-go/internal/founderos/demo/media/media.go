// Package media is the demo workspace's filming media pack (W12 §3.9,
// W12-14): scripted screen tours of the demo workspace's own screens,
// recorded from a production build by scripts/fos/demo/build-media.mjs, cut
// into 16:9 and 9:16 edits with title cards, with posters and thumbnails.
//
// The pack lives in .fos-data/demo-media/<world_version>/ on the Mac that
// built it and is never committed. Its manifest is (manifests/v<N>.json,
// embedded here): every item's id, kind, duration and sha256. A pack is used
// only when every file it lists is present and hashes to the committed
// value, so a changed or partial pack is never written into a workspace.
// Without one, the demo's Studio keeps its generated fixture media.
package media

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The kinds of item a pack holds.
const (
	KindTour16x9  = "tour_16x9" // a screen tour, 16:9, with its title card
	KindTour9x16  = "tour_9x16" // the same tour, 9:16
	KindPoster    = "poster"    // a full-size still from a tour (PNG)
	KindThumbnail = "thumbnail" // a small still from a tour (JPEG)
	KindFootage   = "footage"   // a clip from FOS_DEMO_MEDIA_DIR, normalised to 9:16
)

var kinds = map[string]bool{KindTour16x9: true, KindTour9x16: true, KindPoster: true, KindThumbnail: true, KindFootage: true}

// Item is one file in the pack.
type Item struct {
	ID       string  `json:"id"`
	Kind     string  `json:"kind"`
	File     string  `json:"file"`
	Of       string  `json:"of,omitempty"` // a still's tour
	Title    string  `json:"title,omitempty"`
	Duration float64 `json:"duration_s,omitempty"`
	Width    int     `json:"width"`
	Height   int     `json:"height"`
	Bytes    int64   `json:"bytes"`
	SHA256   string  `json:"sha256"`
}

// Manifest is a pack's manifest.json, and the committed copy.
type Manifest struct {
	WorldVersion int    `json:"world_version"`
	BuiltAt      string `json:"built_at"`
	Items        []Item `json:"items"`
}

var (
	idPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	hexPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	filePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)
)

// Validate checks a manifest's shape: unique ids and files, known kinds, a
// duration on every video, a tour behind every still, both aspects of every
// tour, and plain file names (no folders, no "..").
func Validate(m Manifest) error {
	if m.WorldVersion < 1 {
		return fmt.Errorf("world_version %d", m.WorldVersion)
	}
	if len(m.Items) == 0 {
		return fmt.Errorf("no items")
	}
	ids, files := map[string]Item{}, map[string]bool{}
	for _, it := range m.Items {
		switch {
		case !idPattern.MatchString(it.ID):
			return fmt.Errorf("id %q", it.ID)
		case ids[it.ID].ID != "":
			return fmt.Errorf("id %q twice", it.ID)
		case !kinds[it.Kind]:
			return fmt.Errorf("%s: kind %q", it.ID, it.Kind)
		case !filePattern.MatchString(it.File) || strings.Contains(it.File, ".."):
			return fmt.Errorf("%s: file %q", it.ID, it.File)
		case files[it.File]:
			return fmt.Errorf("%s: file %q twice", it.ID, it.File)
		case !hexPattern.MatchString(it.SHA256):
			return fmt.Errorf("%s: sha256 %q", it.ID, it.SHA256)
		case it.Bytes <= 0 || it.Width <= 0 || it.Height <= 0:
			return fmt.Errorf("%s: size %d bytes, %dx%d", it.ID, it.Bytes, it.Width, it.Height)
		case IsVideo(it.Kind) && it.Duration <= 0:
			return fmt.Errorf("%s: a video with no duration", it.ID)
		}
		ids[it.ID], files[it.File] = it, true
	}
	tours := map[string]map[string]bool{}
	for _, it := range m.Items {
		switch it.Kind {
		case KindTour16x9, KindTour9x16:
			if it.Kind == KindTour16x9 && it.Width <= it.Height || it.Kind == KindTour9x16 && it.Height <= it.Width {
				return fmt.Errorf("%s: %dx%d isn't %s", it.ID, it.Width, it.Height, it.Kind)
			}
			if tours[it.Title] == nil {
				tours[it.Title] = map[string]bool{}
			}
			tours[it.Title][it.Kind] = true
		case KindPoster, KindThumbnail:
			if of, ok := ids[it.Of]; !ok || !IsVideo(of.Kind) {
				return fmt.Errorf("%s: a still of %q, which isn't a video in the pack", it.ID, it.Of)
			}
		}
	}
	if len(tours) == 0 {
		return fmt.Errorf("no screen tours")
	}
	for title, k := range tours {
		if !k[KindTour16x9] || !k[KindTour9x16] {
			return fmt.Errorf("tour %q lacks an aspect", title)
		}
	}
	return nil
}

// IsVideo reports whether kind is a video kind.
func IsVideo(kind string) bool {
	return kind == KindTour16x9 || kind == KindTour9x16 || kind == KindFootage
}

//go:embed manifests
var committed embed.FS

// Committed is the committed manifest for a world version, if the pack was
// built for it.
func Committed(worldVersion int) (Manifest, bool, error) {
	b, err := committed.ReadFile(fmt.Sprintf("manifests/v%d.json", worldVersion))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return Manifest{}, false, nil
		}
		return Manifest{}, false, err
	}
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return Manifest{}, false, err
	}
	return m, true, Validate(m)
}

// Dir is where the pack for a world version lives: FOS_DEMO_MEDIA_PACK, or
// <repo>/.fos-data/demo-media/<world_version>.
func Dir(worldVersion int) string {
	if v := strings.TrimSpace(os.Getenv("FOS_DEMO_MEDIA_PACK")); v != "" {
		return v
	}
	return filepath.Join(platform.RepoRoot(), ".fos-data", "demo-media", fmt.Sprint(worldVersion))
}

// Pack is a verified pack on disk.
type Pack struct {
	Dir      string
	Manifest Manifest
}

// Open verifies the pack in dir against want: its manifest.json lists the
// same items, and every file is there with want's sha256 and size.
func Open(dir string, want Manifest) (*Pack, error) {
	if err := Validate(want); err != nil {
		return nil, fmt.Errorf("the expected manifest: %w", err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, err
	}
	var got Manifest
	if err := json.Unmarshal(b, &got); err != nil {
		return nil, fmt.Errorf("manifest.json: %w", err)
	}
	if got.WorldVersion != want.WorldVersion || len(got.Items) != len(want.Items) {
		return nil, fmt.Errorf("the pack's manifest (world %d, %d items) isn't the expected one (world %d, %d items)", got.WorldVersion, len(got.Items), want.WorldVersion, len(want.Items))
	}
	byID := map[string]Item{}
	for _, it := range got.Items {
		byID[it.ID] = it
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	for _, it := range want.Items {
		if g, ok := byID[it.ID]; !ok || g.SHA256 != it.SHA256 || g.File != it.File {
			return nil, fmt.Errorf("%s: the pack's manifest differs from the expected one", it.ID)
		}
		data, err := root.ReadFile(it.File)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", it.ID, err)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != it.SHA256 || int64(len(data)) != it.Bytes {
			return nil, fmt.Errorf("%s: %s doesn't hash to the expected sha256", it.ID, it.File)
		}
	}
	return &Pack{Dir: dir, Manifest: want}, nil
}

// Load opens the committed pack for a world version from Dir, or returns
// nil with the reason when there is none or it doesn't verify. Under go test
// it returns nil unless FOS_DEMO_MEDIA_PACK names a pack: tests use fixture
// media (W12 §3.9), whatever pack this machine holds.
func Load(worldVersion int) (*Pack, string) {
	if testing.Testing() && strings.TrimSpace(os.Getenv("FOS_DEMO_MEDIA_PACK")) == "" {
		return nil, "tests use fixture media"
	}
	want, ok, err := Committed(worldVersion)
	if err != nil {
		return nil, "the committed manifest: " + err.Error()
	}
	if !ok {
		return nil, fmt.Sprintf("no media pack was built for world version %d", worldVersion)
	}
	p, err := Open(Dir(worldVersion), want)
	if err != nil {
		return nil, err.Error()
	}
	return p, ""
}

// Items returns the pack's items of kind, in manifest order.
func (p *Pack) Items(kind string) []Item {
	var out []Item
	for _, it := range p.Manifest.Items {
		if it.Kind == kind {
			out = append(out, it)
		}
	}
	return out
}

// Read returns an item's bytes.
func (p *Pack) Read(it Item) ([]byte, error) {
	root, err := os.OpenRoot(p.Dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.ReadFile(it.File)
}
