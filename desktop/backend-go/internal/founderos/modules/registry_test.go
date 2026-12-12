package modules_test

import (
	"bytes"
	"io/fs"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/rhl/businessos-backend/internal/founderos/modules"
)

// embedded copies the 15 shipped manifests into a map FS a test may add to.
func embedded(t *testing.T) fstest.MapFS {
	t.Helper()
	out := fstest.MapFS{}
	entries, _ := fs.ReadDir(modules.EmbeddedFS(), modules.ManifestDir)
	for _, e := range entries {
		raw, _ := fs.ReadFile(modules.EmbeddedFS(), modules.ManifestDir+"/"+e.Name())
		out["m/"+e.Name()] = &fstest.MapFile{Data: raw}
	}
	return out
}

func env(kv ...string) func(string) string {
	m := map[string]string{}
	for i := 0; i+1 < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return func(k string) string { return m[k] }
}

func logger() (*slog.Logger, *bytes.Buffer) {
	var buf bytes.Buffer
	return slog.New(slog.NewTextHandler(&buf, nil)), &buf
}

// P-03: the registry loads all 15 at start.
func TestRegistryLoads(t *testing.T) {
	log, buf := logger()
	r, err := modules.Load(embedded(t), "m", env(), log)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(r.All()); n != 15 {
		t.Fatalf("%d modules, want 15", n)
	}
	if buf.Len() != 0 {
		t.Errorf("unexpected log: %s", buf)
	}
}

// P-03: an invalid file stops start-up with its file name and the rule.
func TestRegistryInvalidStops(t *testing.T) {
	fsys := embedded(t)
	fsys["m/broken.json"] = &fstest.MapFile{Data: []byte(`{"id":"broken","name":"Broken","version":"1","publisher":"founderos","icon":"x","routes":[],"windows":[{"kind":"spreadsheet","page":"p","title":"P","default":{"w":1,"h":1},"shareable":false,"guest_edit":[]}],"permissions":[],"data":[],"available":"yes"}`)}
	_, err := modules.Load(fsys, "m", env(), nil)
	if err == nil || !strings.Contains(err.Error(), "m/broken.json") || !strings.Contains(err.Error(), "/windows/0/kind") {
		t.Fatalf("got %v, want the file name and the schema error", err)
	}
	// Not JSON at all.
	fsys = embedded(t)
	fsys["m/garbage.json"] = &fstest.MapFile{Data: []byte(`{`)}
	if _, err := modules.Load(fsys, "m", env(), nil); err == nil || !strings.Contains(err.Error(), "m/garbage.json") {
		t.Fatalf("garbage: %v", err)
	}
	// A window whose default is below its min.
	fsys = embedded(t)
	fsys["m/small.json"] = &fstest.MapFile{Data: []byte(`{"id":"small","name":"Small","version":"1","publisher":"founderos","icon":"x","routes":[{"path":"/small","title":"S"}],"windows":[{"kind":"module","page":"p","title":"P","default":{"w":100,"h":100},"min":{"w":480,"h":360},"shareable":false,"guest_edit":[]}],"permissions":[],"data":[],"available":"yes"}`)}
	if _, err := modules.Load(fsys, "m", env(), nil); err == nil || !strings.Contains(err.Error(), "smaller than min") {
		t.Fatalf("default below min: %v", err)
	}
	// Two files with one id.
	fsys = embedded(t)
	fsys["m/zz-funnel-again.json"] = fsys["m/funnel.json"]
	if _, err := modules.Load(fsys, "m", env(), nil); err == nil || !strings.Contains(err.Error(), "duplicate id") {
		t.Fatalf("duplicate: %v", err)
	}
}

// P-03: a manifest from another publisher is refused (D52).
func TestRegistryRefusesPublisher(t *testing.T) {
	fsys := embedded(t)
	fsys["m/acme.json"] = &fstest.MapFile{Data: []byte(`{"id":"acme","name":"Acme","version":"1","publisher":"acme","icon":"x","routes":[],"windows":[],"permissions":[],"data":[],"available":"reserved"}`)}
	_, err := modules.Load(fsys, "m", env(), nil)
	if err == nil || !strings.Contains(err.Error(), "m/acme.json") || !strings.Contains(err.Error(), `publisher "acme" refused`) {
		t.Fatalf("got %v", err)
	}
	// Even with FOS_MODULES_USER on.
	if _, err := modules.Load(fsys, "m", env("FOS_MODULES_USER", "on"), nil); err == nil {
		t.Fatal("FOS_MODULES_USER=on loaded a user module")
	}
}

// P-03: FOS_MODULES_USER=on logs one warning and still serves the 15.
func TestRegistryUserModulesOff(t *testing.T) {
	log, buf := logger()
	r, err := modules.Load(embedded(t), "m", env("FOS_MODULES_USER", "on"), log)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(r.All()); n != 15 {
		t.Fatalf("%d modules, want 15", n)
	}
	if c := strings.Count(buf.String(), "User modules aren't available in 2.2"); c != 1 {
		t.Fatalf("%d warnings, want 1: %s", c, buf)
	}
	log, buf = logger()
	if _, err := modules.Load(embedded(t), "m", env("FOS_MODULES_USER", "off"), log); err != nil || buf.Len() != 0 {
		t.Fatalf("off: %v %s", err, buf)
	}
}

// P-22: reserved kinds, and the list agrees with contracts/canvas/kinds.json.
func TestReserved(t *testing.T) {
	if !modules.Reserved("whatsapp") || !modules.Reserved("user_module") {
		t.Fatal("whatsapp and user_module must be reserved")
	}
	if modules.Reserved("module") || modules.Reserved("widget") || modules.Reserved("") {
		t.Fatal("module, widget and empty must not be reserved")
	}
	doc := readJSON(t, filepath.Join(repoRoot(t), "contracts/canvas/kinds.json")).(map[string]any)
	for _, k := range doc["kinds"].([]any) {
		entry := k.(map[string]any)
		kind := entry["kind"].(string)
		if (entry["available"] == "reserved") != modules.Reserved(kind) {
			t.Errorf("kinds.json says %s is %v; modules.Reserved says %v", kind, entry["available"], modules.Reserved(kind))
		}
	}
}
