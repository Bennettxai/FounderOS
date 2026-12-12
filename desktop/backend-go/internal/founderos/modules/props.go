package modules

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// MaxPathLen is the module window's props.path cap (K2, CP-P3).
const MaxPathLen = 512

// Ref is a K1 window ref: {type, id}. A module window's is
// {type: "module_page", id: "<module>:<page>"}.
type Ref struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// ModuleProps is the module window's props (canvas/props/module.json).
type ModuleProps struct {
	Path        string   `json:"path"`
	ContentZoom *float64 `json:"content_zoom,omitempty"`
}

// invalid is every ValidateWindow refusal: a platform error with code
// invalid, which M maps to the K3 reject code of the same name.
func invalid(format string, args ...any) error {
	return platform.BadRequest("invalid", fmt.Sprintf(format, args...))
}

// ValidateWindow checks a module window's ref and props for M's op validator
// (CR40, §6.3): the ref names a module page of kind "module" in a served
// manifest, and props.path stays inside that module's route prefixes. Any
// refusal is a platform error with code invalid.
func ValidateWindow(ref Ref, props json.RawMessage) error {
	return Default().ValidateWindow(ref, props)
}

// ValidateWindow is the registry form of the package function.
func (r *Registry) ValidateWindow(ref Ref, props json.RawMessage) error {
	if ref.Type != "module_page" {
		return invalid("A module window's ref type is module_page, not %q.", ref.Type)
	}
	modID, page, ok := strings.Cut(ref.ID, ":")
	if !ok || modID == "" || page == "" {
		return invalid("A module window's ref id is <module>:<page>.")
	}
	m, ok := r.Get(modID)
	if !ok {
		return invalid("No module %q.", modID)
	}
	w, ok := m.WindowPage(page)
	if !ok || w.Kind != "module" {
		return invalid("Module %q has no window page %q.", modID, page)
	}
	var p ModuleProps
	dec := json.NewDecoder(bytes.NewReader(props))
	if len(bytes.TrimSpace(props)) == 0 {
		return invalid("A module window needs props.path.")
	}
	if err := dec.Decode(&p); err != nil {
		return invalid("A module window's props must be {path}.")
	}
	if p.ContentZoom != nil && (*p.ContentZoom < 0.5 || *p.ContentZoom > 2) {
		return invalid("content_zoom must be between 0.5 and 2.")
	}
	return r.CheckPath(m, p.Path)
}

// CheckPath is nil when path is an in-app path inside one of m's route
// prefixes (the first segment of each route: /studio, /lab, ...).
func (r *Registry) CheckPath(m Manifest, p string) error {
	if p == "" {
		return invalid("A module window needs props.path.")
	}
	if len(p) > MaxPathLen {
		return invalid("props.path is longer than %d characters.", MaxPathLen)
	}
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\\x00\r\n\t") {
		return invalid("props.path must be a path inside the app.")
	}
	pathname := p
	if i := strings.IndexAny(pathname, "?#"); i >= 0 {
		pathname = pathname[:i]
	}
	for _, seg := range strings.Split(pathname, "/") {
		if seg == ".." || seg == "." {
			return invalid("props.path must be a path inside the app.")
		}
	}
	for _, pre := range Prefixes(m) {
		if pathname == pre || strings.HasPrefix(pathname, pre+"/") {
			return nil
		}
	}
	return invalid("%s is outside the %s module.", pathname, m.Name)
}

// Prefixes are a module's route prefixes: the first path segment of each of
// its routes, deduplicated, in route order.
func Prefixes(m Manifest) []string {
	var out []string
	seen := map[string]bool{}
	for _, rt := range m.Routes {
		seg := strings.SplitN(strings.TrimPrefix(rt.Path, "/"), "/", 2)[0]
		if seg == "" {
			continue
		}
		pre := "/" + seg
		if !seen[pre] {
			seen[pre] = true
			out = append(out, pre)
		}
	}
	return out
}
