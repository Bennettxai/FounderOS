package canvassync

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// The K2 registry and the props schemas, copied byte for byte from the
// repo's contracts/ (Go can't embed files outside its module).
// TestEmbeddedContractsInSync fails when the copies drift.
//
//go:embed contracts/common.json contracts/canvas/kinds.json contracts/canvas/props/*.json
var contractFS embed.FS

// Kind is one K2 registry entry, as far as the commit path needs it.
type Kind struct {
	Kind        string  `json:"kind"`
	RefType     *string `json:"ref_type"`
	Min         Size    `json:"min"`
	Max         Size    `json:"max"`
	Default     Size    `json:"default"`
	Shareable   bool    `json:"shareable"`
	Guest       Guest   `json:"guest"`
	Available   string  `json:"available"`
	PropsSchema string  `json:"props_schema"`
}

// Size is a K2 {w, h}.
type Size struct {
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// Guest is a kind's K2 guest entry.
type Guest struct {
	View    bool     `json:"view"`
	Comment bool     `json:"comment"`
	Edit    []string `json:"edit"`
}

// Registry is the K2 window-kind registry with its props schemas.
type Registry struct {
	v       int
	kinds   map[string]Kind
	schemas *schemaSet
}

var (
	defaultOnce sync.Once
	defaultReg  *Registry
	defaultErr  error
)

// DefaultKinds is the registry built from the embedded kinds.json. It
// panics if the embedded files don't load, which TestSchemasLoad rules out.
func DefaultKinds() *Registry {
	defaultOnce.Do(func() { defaultReg, defaultErr = loadRegistry(contractFS) })
	if defaultErr != nil {
		panic(defaultErr)
	}
	return defaultReg
}

func loadRegistry(fsys fs.FS) (*Registry, error) {
	files := map[string][]byte{}
	err := fs.WalkDir(fsys, "contracts", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(fsys, p)
		if err != nil {
			return err
		}
		files[strings.TrimPrefix(p, "contracts/")] = b
		return nil
	})
	if err != nil {
		return nil, err
	}
	var doc struct {
		V     int    `json:"v"`
		Kinds []Kind `json:"kinds"`
	}
	dec := json.NewDecoder(bytes.NewReader(files["canvas/kinds.json"]))
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("kinds.json: %w", err)
	}
	set, err := newSchemaSet(files)
	if err != nil {
		return nil, err
	}
	r := &Registry{v: doc.V, kinds: map[string]Kind{}, schemas: set}
	for _, k := range doc.Kinds {
		if _, dup := r.kinds[k.Kind]; dup {
			return nil, fmt.Errorf("kinds.json: %s twice", k.Kind)
		}
		if k.Min.W <= 0 || k.Min.H <= 0 || k.Max.W < k.Min.W || k.Max.H < k.Min.H {
			return nil, fmt.Errorf("kinds.json: %s has bad sizes", k.Kind)
		}
		if _, ok := set.docs[k.PropsSchema]; !ok {
			return nil, fmt.Errorf("kinds.json: %s props_schema %s not found", k.Kind, k.PropsSchema)
		}
		r.kinds[k.Kind] = k
	}
	for p, doc := range set.docs {
		if strings.HasPrefix(p, "canvas/props/") {
			if err := set.check(p, doc); err != nil {
				return nil, err
			}
		}
	}
	return r, nil
}

// Lookup returns a kind's entry.
func (r *Registry) Lookup(kind string) (Kind, bool) {
	k, ok := r.kinds[kind]
	return k, ok
}

// Kinds lists the kind names, sorted.
func (r *Registry) Kinds() []string {
	out := make([]string, 0, len(r.kinds))
	for k := range r.kinds {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// MaxPropsBytes is K1's props cap: 8 KB as compact JSON.
const MaxPropsBytes = 8192

// ValidateProps checks props (a JSON object) against the kind's props
// schema, including the 8 KB cap.
func (r *Registry) ValidateProps(kind string, props json.RawMessage) error {
	k, ok := r.kinds[kind]
	if !ok {
		return fmt.Errorf("unknown kind %q", kind)
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, props); err != nil {
		return errors.New("props is not valid JSON")
	}
	if buf.Len() > MaxPropsBytes {
		return fmt.Errorf("props is %d bytes; the limit is %d", buf.Len(), MaxPropsBytes)
	}
	dec := json.NewDecoder(bytes.NewReader(buf.Bytes()))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return errors.New("props is not valid JSON")
	}
	if _, ok := v.(map[string]any); !ok {
		return errors.New("props must be an object")
	}
	return r.schemas.validate(k.PropsSchema, v)
}

// defaultModules is the Modules hook until P registers its registry: it
// refuses the kinds kinds.json marks reserved, and checks only the shape of
// a module window (ref.id "<module>:<page>", props.path starting with "/";
// the props schema checks the rest). P's hook checks the path against the
// module's routes.
type defaultModules struct{}

var moduleRefID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}$`)

func (defaultModules) Reserved(kind string) bool {
	k, ok := DefaultKinds().Lookup(kind)
	return ok && k.Available == "reserved"
}

func (defaultModules) ValidateWindow(ref *Ref, props json.RawMessage) error {
	if ref == nil || !moduleRefID.MatchString(ref.ID) {
		return errors.New(`a module window's ref.id must be "<module>:<page>"`)
	}
	var p struct {
		Path string `json:"path"`
	}
	if err := json.Unmarshal(props, &p); err != nil || !strings.HasPrefix(p.Path, "/") {
		return errors.New("a module window needs props.path starting with /")
	}
	return nil
}
