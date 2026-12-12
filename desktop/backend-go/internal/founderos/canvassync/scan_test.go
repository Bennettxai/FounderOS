package canvassync

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func backendRoot(t *testing.T) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	// .../desktop/backend-go/internal/founderos/canvassync/scan_test.go
	return filepath.Join(filepath.Dir(file), "..", "..", "..")
}

var (
	// INSERT INTO, UPDATE or COPY into the window or group tables.
	rowWrite = regexp.MustCompile(`(?i)\b(insert\s+into|update|copy)\s+(only\s+)?("?public"?\.)?"?fos_canvas_(windows|groups)\b`)
	// An UPDATE of fos_canvas_spaces, up to its WHERE: checked for the
	// columns only Commit may set.
	spaceUpdate = regexp.MustCompile(`(?is)\bupdate\s+(only\s+)?("?public"?\.)?"?fos_canvas_spaces"?\s+set\s+(.*?)\bwhere\b`)
	spaceCols   = regexp.MustCompile(`(?i)(^|[\s,(])"?(name|settings|seq)"?\s*=`)
)

// writers lists each forbidden write in src as "kind: excerpt".
func writers(src []byte) []string {
	var out []string
	for _, m := range rowWrite.FindAll(src, -1) {
		out = append(out, string(m))
	}
	for _, m := range spaceUpdate.FindAllSubmatch(src, -1) {
		if spaceCols.Match(m[3]) {
			s := strings.Join(strings.Fields(string(m[0])), " ")
			if len(s) > 120 {
				s = s[:120]
			}
			out = append(out, s)
		}
	}
	return out
}

// M-06: C's REST save and A's system win.create go through Commit. Nothing
// outside canvassync writes window or group rows, or a space's name,
// settings or seq. Test files are skipped (tenancy seeds insert rows
// directly), and so are this package's own sources, which are the writer.
func TestNoDirectWindowWrites(t *testing.T) {
	root := backendRoot(t)
	self, _ := filepath.Abs(filepath.Join(root, "internal", "founderos", "canvassync"))
	scanned := 0
	var bad []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case "node_modules", ".git", "vendor", "testdata":
				return filepath.SkipDir
			}
			return nil
		}
		ext := filepath.Ext(p)
		if ext != ".go" && ext != ".sql" || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		abs, _ := filepath.Abs(p)
		if strings.HasPrefix(abs, self+string(filepath.Separator)) {
			return nil
		}
		src, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		scanned++
		if !bytes.Contains(bytes.ToLower(src), []byte("fos_canvas_")) {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		for _, w := range writers(src) {
			bad = append(bad, rel+": "+w)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if scanned < 500 {
		t.Fatalf("scanned only %d files under %s", scanned, root)
	}
	for _, b := range bad {
		t.Errorf("writes canvas rows outside canvassync.Commit (CR40): %s", b)
	}

	// The scanner finds the writes it must: canvassync's own store.
	own, err := os.ReadFile(filepath.Join(self, "store.go"))
	if err != nil {
		t.Fatal(err)
	}
	found := strings.Join(writers(own), "\n")
	for _, want := range []string{"INSERT INTO fos_canvas_windows", "UPDATE fos_canvas_windows", "INSERT INTO fos_canvas_groups", "UPDATE fos_canvas_groups", "UPDATE fos_canvas_spaces SET seq"} {
		if !strings.Contains(found, want) {
			t.Errorf("the scanner missed %q in store.go", want)
		}
	}
	for src, want := range map[string]int{
		`db.Exec(ctx, "update public.fos_canvas_windows set x = 1")`:                    1,
		"`UPDATE fos_canvas_spaces SET deleted_at = now() WHERE id = $1`":               0,
		"`UPDATE fos_canvas_spaces\n\tSET is_default = false, name = $2 WHERE id = $1`": 1,
		"CREATE TRIGGER t BEFORE UPDATE ON fos_canvas_windows":                          0,
		`copy fos_canvas_groups from stdin`:                                             1,
	} {
		if got := len(writers([]byte(src))); got != want {
			t.Errorf("scanner on %q: %d hits, want %d", src, got, want)
		}
	}
}

// The embedded registry and props schemas are byte-identical to contracts/.
func TestEmbeddedContractsInSync(t *testing.T) {
	repo := filepath.Join(backendRoot(t), "..", "..", "contracts")
	n := 0
	err := fs.WalkDir(contractFS, "contracts", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		n++
		mine, _ := fs.ReadFile(contractFS, p)
		theirs, err := os.ReadFile(filepath.Join(repo, strings.TrimPrefix(p, "contracts/")))
		if err != nil {
			t.Errorf("%s: %v", p, err)
			return nil
		}
		if !bytes.Equal(mine, theirs) {
			t.Errorf("%s drifted from contracts/; copy it into canvassync/contracts", p)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// Every props schema in contracts/ is embedded.
	props, _ := filepath.Glob(filepath.Join(repo, "canvas", "props", "*.json"))
	if len(props) == 0 || n != len(props)+2 {
		t.Fatalf("embedded %d files; contracts has %d props schemas plus kinds.json and common.json", n, len(props))
	}
}

// The registry loads, every kind's props schema resolves, and the default
// module hook reserves exactly the reserved kinds.
func TestSchemasLoad(t *testing.T) {
	r, err := loadRegistry(contractFS)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Kinds()) != 18 {
		t.Fatalf("%d kinds", len(r.Kinds()))
	}
	for _, k := range r.Kinds() {
		kind, _ := r.Lookup(k)
		reserved := defaultModules{}.Reserved(k)
		if reserved != (kind.Available == "reserved") {
			t.Errorf("%s: reserved %v, available %s", k, reserved, kind.Available)
		}
		if err := r.ValidateProps(k, raw(`{"content_zoom": 3}`)); err == nil {
			t.Errorf("%s: content_zoom 3 passed the base schema", k)
		}
	}
	if !(defaultModules{}).Reserved("whatsapp") || !(defaultModules{}).Reserved("user_module") || (defaultModules{}).Reserved("module") {
		t.Fatal("reserved kinds")
	}
	// An unsupported keyword is refused, not ignored.
	bad, _ := newSchemaSet(map[string][]byte{"canvas/props/x.json": []byte(`{"type":"object","dependentRequired":{}}`)})
	if err := bad.check("canvas/props/x.json", bad.docs["canvas/props/x.json"]); err == nil {
		t.Fatal("unknown keyword accepted")
	}
}
