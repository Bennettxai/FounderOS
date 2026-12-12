package modules_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/modules"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// repoRoot is the repository root, from this file's path.
func repoRoot(t testing.TB) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..")
}

func readJSON(t testing.TB, path string) any {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return v
}

// P-01: 15 manifests, one per platform.Modules id, each valid.
func TestManifests(t *testing.T) {
	entries, err := fs.ReadDir(modules.EmbeddedFS(), modules.ManifestDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 15 {
		t.Fatalf("%d manifest files, want 15", len(entries))
	}
	for _, e := range entries {
		raw, _ := fs.ReadFile(modules.EmbeddedFS(), modules.ManifestDir+"/"+e.Name())
		var doc any
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("%s: %v", e.Name(), err)
		}
		if err := modules.ValidateDoc(doc); err != nil {
			t.Errorf("%s: %v", e.Name(), err)
		}
		if id, _ := doc.(map[string]any)["id"].(string); id+".json" != e.Name() {
			t.Errorf("%s: id %q does not match its file name", e.Name(), id)
		}
	}
	r := modules.Default()
	byFos := map[string]int{}
	for _, m := range r.All() {
		byFos[m.FosModule()]++
	}
	for _, id := range platform.Modules {
		if byFos[id] != 1 {
			t.Errorf("platform module %q has %d manifests, want exactly 1", id, byFos[id])
		}
	}
	// The drawer order is 2.1's sidebar order (§3).
	var ids []string
	for _, m := range r.All() {
		ids = append(ids, m.ID)
	}
	want := strings.Join(platform.Modules, ",")
	if got := strings.Join(ids, ","); got != want {
		t.Errorf("order %s, want %s", got, want)
	}
	// §5 totals: 50 routes, 15 module window pages, 3 native windows, 2 shareable module pages.
	routes, pages, natives, shareable := 0, 0, 0, 0
	for _, m := range r.All() {
		routes += len(m.Routes)
		for _, w := range m.Windows {
			if w.Kind == "module" {
				pages++
				if w.Shareable {
					shareable++
				}
				if w.Min == nil || w.Default.W < w.Min.W || w.Default.H < w.Min.H {
					t.Errorf("%s:%s default below min", m.ID, w.Page)
				}
				if w.LiveCost == "" {
					t.Errorf("%s:%s has no live_cost", m.ID, w.Page)
				}
			} else {
				natives++
			}
		}
	}
	if routes != 50 || pages != 15 || natives != 3 || shareable != 2 {
		t.Errorf("routes %d pages %d natives %d shareable %d, want 50 15 3 2", routes, pages, natives, shareable)
	}
	for _, id := range []string{"funnel:overview", "contentlab:breakouts"} {
		mod, page, _ := strings.Cut(id, ":")
		m, _ := r.Get(mod)
		if w, ok := m.WindowPage(page); !ok || !w.Shareable || len(w.GuestEdit) != 0 {
			t.Errorf("%s should be shareable, view only", id)
		}
	}
}

// P-01: a fixture with a bad kind fails, with the path of the rule.
func TestManifestBadKind(t *testing.T) {
	doc := readJSON(t, filepath.Join(repoRoot(t), "contracts/modules/fixtures/valid/manifest--funnel.json"))
	doc.(map[string]any)["windows"].([]any)[0].(map[string]any)["kind"] = "spreadsheet"
	err := modules.ValidateDoc(doc)
	if err == nil || !strings.Contains(err.Error(), "/windows/0/kind") {
		t.Fatalf("bad kind: %v", err)
	}
}

// The Go validator against the contract's own fixtures: valid ones pass,
// invalid ones fail at the path _expect.json names. This is the drift check
// between validate (hand-written) and contracts/modules/manifest.json.
func TestContractFixtures(t *testing.T) {
	dir := filepath.Join(repoRoot(t), "contracts/modules/fixtures")
	check := func(name string, doc any) error {
		if strings.HasPrefix(name, "manifest.list") {
			return modules.ValidateList(doc)
		}
		return modules.ValidateDoc(doc)
	}
	valid, _ := filepath.Glob(filepath.Join(dir, "valid", "*.json"))
	if len(valid) == 0 {
		t.Fatal("no valid fixtures")
	}
	for _, f := range valid {
		if err := check(filepath.Base(f), readJSON(t, f)); err != nil {
			t.Errorf("%s: %v", filepath.Base(f), err)
		}
	}
	expect := readJSON(t, filepath.Join(dir, "invalid", "_expect.json")).(map[string]any)
	invalid, _ := filepath.Glob(filepath.Join(dir, "invalid", "*.json"))
	n := 0
	for _, f := range invalid {
		name := filepath.Base(f)
		if name == "_expect.json" {
			continue
		}
		n++
		err := check(name, readJSON(t, f))
		if err == nil {
			t.Errorf("%s: accepted", name)
			continue
		}
		exp, _ := expect[name].(map[string]any)
		path, _ := exp["path"].(string)
		var ve *modules.ValidationError
		if !asValidation(err, &ve) {
			t.Errorf("%s: %v", name, err)
			continue
		}
		found := false
		for _, e := range ve.Errs {
			if e.Path == path {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: no error at %q: %v", name, path, err)
		}
	}
	if n != len(expect) {
		t.Errorf("%d invalid fixtures, _expect.json names %d", n, len(expect))
	}
}

func asValidation(err error, out **modules.ValidationError) bool {
	ve, ok := err.(*modules.ValidationError)
	if ok {
		*out = ve
	}
	return ok
}

// The schema files validate mirrors. A change to either fails here until
// manifest.go is reviewed against it and these hashes are updated.
func TestSchemaPinned(t *testing.T) {
	root := repoRoot(t)
	raw, err := os.ReadFile(filepath.Join(root, "contracts/modules/manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	const manifestSchema = "93e5837a9338ebdc53d694919c02974073426d574ec99d39f515cca80870b92a"
	if got := hex.EncodeToString(sum[:]); got != manifestSchema {
		t.Errorf("contracts/modules/manifest.json changed (sha256 %s): review modules/manifest.go's validate against it, then update the pin", got)
	}
	common := readJSON(t, filepath.Join(root, "contracts/common.json")).(map[string]any)["$defs"].(map[string]any)
	var parts []string
	for _, k := range []string{"window_kind", "wh", "extent", "live_cost"} {
		b, _ := json.Marshal(common[k])
		parts = append(parts, k+"="+string(b))
	}
	sum = sha256.Sum256([]byte(strings.Join(parts, "\n")))
	const commonDefs = "9a563fc59d227f717e4d2e7bb753750a4eaf878cc2b9226a17ff53867006d159"
	if got := hex.EncodeToString(sum[:]); got != commonDefs {
		t.Errorf("common.json $defs window_kind, wh, extent or live_cost changed (sha256 %s): review modules/manifest.go, then update the pin", got)
	}
	kinds := common["window_kind"].(map[string]any)["enum"].([]any)
	var got []string
	for _, k := range kinds {
		got = append(got, k.(string))
	}
	sort.Strings(got)
	want := append([]string(nil), modules.WindowKinds...)
	sort.Strings(want)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("window kinds %v, Go has %v", got, want)
	}
}

// P-02: x_fos is stripped when served; exactly studio and contentlab are
// private; every private_paths glob matches at least one file.
func TestXFOS(t *testing.T) {
	r := modules.Default()
	var private []string
	for _, m := range r.All() {
		if m.XFOS == nil {
			t.Errorf("%s has no x_fos block", m.ID)
			continue
		}
		body, _ := json.Marshal(m.Served("yes"))
		if strings.Contains(string(body), "x_fos") || strings.Contains(string(body), "private_paths") {
			t.Errorf("%s: served body carries x_fos: %s", m.ID, body)
		}
		if m.XFOS.Private {
			private = append(private, m.ID)
			if len(m.XFOS.PrivatePaths) == 0 {
				t.Errorf("%s is private with no private_paths", m.ID)
			}
		} else if len(m.XFOS.PrivatePaths) > 0 {
			t.Errorf("%s is public but lists private_paths", m.ID)
		}
		for _, g := range m.XFOS.PrivatePaths {
			if n := countGlob(t, repoRoot(t), g); n == 0 {
				t.Errorf("%s: private path %s matches no file", m.ID, g)
			}
		}
	}
	sort.Strings(private)
	if strings.Join(private, ",") != "contentlab,studio" {
		t.Errorf("private modules %v, want contentlab and studio", private)
	}
}

// countGlob counts files under root matching a "dir/**" or plain glob.
func countGlob(t testing.TB, root, g string) int {
	t.Helper()
	if base, ok := strings.CutSuffix(g, "/**"); ok {
		n := 0
		_ = filepath.WalkDir(filepath.Join(root, base), func(_ string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() {
				n++
			}
			return nil
		})
		return n
	}
	m, _ := filepath.Glob(filepath.Join(root, g))
	return len(m)
}
