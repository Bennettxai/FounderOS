package modules

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"sort"
	"strings"
	"sync"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The 15 manifests, one per platform.Modules id (§5). Go can't embed files
// outside its module, so they live here; the web tests read them from disk.
//
//go:embed manifests/*.json
var manifestFS embed.FS

// ManifestDir is where the embedded manifests sit inside manifestFS.
const ManifestDir = "manifests"

// Publisher is the only publisher 2.2 loads (D52).
const Publisher = "founderos"

// ReservedKinds are the K2 kinds whose available is reserved in 2.2 (D52):
// they render "Not available yet" and the server refuses to create them
// (CP-P5). registry_test.go checks this against contracts/canvas/kinds.json.
var ReservedKinds = map[string]bool{"whatsapp": true, "user_module": true}

// Reserved reports whether kind is reserved in 2.2. M's op validator in
// canvassync calls it for every win.create and answers invalid when true
// (CR40, CP-P5).
func Reserved(kind string) bool { return ReservedKinds[kind] }

// Registry is the loaded, validated set of manifests, in drawer order.
type Registry struct {
	list []Manifest
	byID map[string]int
}

// Load reads every *.json under dir in fsys, validates each against K8
// (and the registry's own rules) and returns them sorted by order then id.
// getenv reads FOS_MODULES_USER; any value but off logs one warning and is
// treated as off. The first problem is returned with the file name, so the
// caller can stop the server with it (§4.2).
func Load(fsys fs.FS, dir string, getenv func(string) string, log *slog.Logger) (*Registry, error) {
	if log == nil {
		log = slog.Default()
	}
	if getenv == nil {
		getenv = os.Getenv
	}
	if v := strings.TrimSpace(getenv("FOS_MODULES_USER")); v != "" && v != "off" {
		log.Warn("User modules aren't available in 2.2", "FOS_MODULES_USER", v)
	}
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, fmt.Errorf("modules: read %s: %w", dir, err)
	}
	r := &Registry{byID: map[string]int{}}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		file := path.Join(dir, e.Name())
		raw, err := fs.ReadFile(fsys, file)
		if err != nil {
			return nil, fmt.Errorf("modules: %s: %w", file, err)
		}
		m, err := parse(raw)
		if err != nil {
			return nil, fmt.Errorf("modules: %s: %w", file, err)
		}
		if m.Publisher != Publisher {
			// D52: FOS_MODULES_USER is always off in 2.2.
			return nil, fmt.Errorf("modules: %s: publisher %q refused: only %q modules load in 2.2 (D52)", file, m.Publisher, Publisher)
		}
		if _, dup := r.byID[m.ID]; dup {
			return nil, fmt.Errorf("modules: %s: duplicate id %q", file, m.ID)
		}
		r.byID[m.ID] = len(r.list)
		r.list = append(r.list, m)
	}
	sort.SliceStable(r.list, func(i, j int) bool {
		oi, oj := orderOf(r.list[i]), orderOf(r.list[j])
		if oi != oj {
			return oi < oj
		}
		return r.list[i].ID < r.list[j].ID
	})
	for i, m := range r.list {
		r.byID[m.ID] = i
	}
	return r, nil
}

func orderOf(m Manifest) int {
	if m.Order == nil {
		return 1 << 30
	}
	return *m.Order
}

// parse validates raw against the K8 rules and the registry's own, then
// decodes it.
func parse(raw []byte) (Manifest, error) {
	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return Manifest{}, fmt.Errorf("not JSON: %w", err)
	}
	if err := ValidateDoc(doc); err != nil {
		return Manifest{}, fmt.Errorf("schema: %w", err)
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, err
	}
	pages := map[string]bool{}
	for _, w := range m.Windows {
		if pages[w.Page] {
			return Manifest{}, fmt.Errorf("window page %q is listed twice", w.Page)
		}
		pages[w.Page] = true
		if w.Min != nil && (w.Default.W < w.Min.W || w.Default.H < w.Min.H) {
			return Manifest{}, fmt.Errorf("window page %q: default %gx%g is smaller than min %gx%g", w.Page, w.Default.W, w.Default.H, w.Min.W, w.Min.H)
		}
	}
	if m.XFOS != nil && m.XFOS.FosModule != "" && !platform.KnownModule(m.XFOS.FosModule) {
		return Manifest{}, fmt.Errorf("x_fos.fos_module %q is not a fos_modules id", m.XFOS.FosModule)
	}
	return m, nil
}

// All returns every manifest in drawer order (the stored form, x_fos kept).
func (r *Registry) All() []Manifest { return append([]Manifest(nil), r.list...) }

// Get returns one manifest by id.
func (r *Registry) Get(id string) (Manifest, bool) {
	i, ok := r.byID[id]
	if !ok {
		return Manifest{}, false
	}
	return r.list[i], true
}

// FosModule is the fos_modules id a manifest's switch state lives under.
func (m Manifest) FosModule() string {
	if m.XFOS != nil && m.XFOS.FosModule != "" {
		return m.XFOS.FosModule
	}
	return m.ID
}

var (
	defOnce sync.Once
	defReg  *Registry
	defErr  error
)

// Default is the embedded registry, loaded once with os.Getenv. A bad
// manifest is a build error, so Default panics with the file name and the
// schema error; Register calls it at boot, which stops the server (§4.2).
func Default() *Registry {
	defOnce.Do(func() {
		defReg, defErr = Load(manifestFS, ManifestDir, os.Getenv, slog.Default())
	})
	if defErr != nil {
		panic(defErr)
	}
	return defReg
}

// EmbeddedFS exposes the embedded manifests (tests and tools).
func EmbeddedFS() fs.FS { return manifestFS }
