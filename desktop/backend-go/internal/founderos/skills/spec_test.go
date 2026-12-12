package skills_test

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// The schema walker is the one brain/shapes_test.go uses (test helpers are
// per package).
type spec struct{ doc map[string]any }

func loadSpec(t *testing.T) spec {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return spec{doc: doc}
}

func (s spec) resolve(ref string) map[string]any {
	var cur any = s.doc
	for _, part := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		cur = cur.(map[string]any)[part]
	}
	return cur.(map[string]any)
}

func (s spec) op(path, method string) map[string]any {
	item, ok := s.doc["paths"].(map[string]any)[path].(map[string]any)
	if !ok {
		return nil
	}
	o, _ := item[strings.ToLower(method)].(map[string]any)
	return o
}

func (s spec) response(path, method, code string) map[string]any {
	o := s.op(path, method)
	if o == nil {
		return nil
	}
	r, _ := o["responses"].(map[string]any)[code].(map[string]any)
	if ref, ok := r["$ref"].(string); ok {
		r = s.resolve(ref)
	}
	content, _ := r["content"].(map[string]any)
	js, _ := content["application/json"].(map[string]any)
	sch, _ := js["schema"].(map[string]any)
	return sch
}

func (s spec) event(path, name string) map[string]any {
	evs, _ := s.op(path, http.MethodGet)["x-sse-events"].([]any)
	for _, x := range evs {
		m := x.(map[string]any)
		if m["event"] == name {
			return m["schema"].(map[string]any)
		}
	}
	return nil
}

var (
	uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	timeRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`)
)

func (s spec) check(sch map[string]any, v any, at string) []string {
	if sch == nil {
		return []string{at + ": no schema"}
	}
	if ref, ok := sch["$ref"].(string); ok {
		return s.check(s.resolve(ref), v, at)
	}
	// nullable: true (the 3.0 spelling, which the bundle and api:gen honour
	// as T | null) accepts null as well as the declared type.
	if v == nil && sch["nullable"] == true {
		return nil
	}
	var types []string
	switch t := sch["type"].(type) {
	case string:
		types = []string{t}
	case []any:
		for _, x := range t {
			types = append(types, x.(string))
		}
	}
	if len(types) > 0 && !typeOK(types, v) {
		return []string{fmt.Sprintf("%s: %T %v is not %v", at, v, v, types)}
	}
	var out []string
	if e, ok := sch["enum"].([]any); ok {
		found := false
		for _, x := range e {
			if x == v {
				found = true
			}
		}
		if !found {
			out = append(out, fmt.Sprintf("%s: %v not in %v", at, v, e))
		}
	}
	if str, ok := v.(string); ok {
		switch sch["format"] {
		case "uuid":
			if !uuidRe.MatchString(str) {
				out = append(out, fmt.Sprintf("%s: %q is not a uuid", at, str))
			}
		case "date-time":
			if !timeRe.MatchString(str) {
				out = append(out, fmt.Sprintf("%s: %q is not a date-time", at, str))
			}
		}
	}
	switch x := v.(type) {
	case map[string]any:
		props, _ := sch["properties"].(map[string]any)
		if req, ok := sch["required"].([]any); ok {
			for _, k := range req {
				if _, has := x[k.(string)]; !has {
					out = append(out, fmt.Sprintf("%s: missing %s", at, k))
				}
			}
		}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if ps, ok := props[k].(map[string]any); ok {
				out = append(out, s.check(ps, x[k], at+"."+k)...)
			} else if ap, ok := sch["additionalProperties"].(map[string]any); ok {
				out = append(out, s.check(ap, x[k], at+"."+k)...)
			} else if props != nil && sch["additionalProperties"] == nil {
				out = append(out, fmt.Sprintf("%s: undocumented field %s", at, k))
			}
		}
	case []any:
		if items, ok := sch["items"].(map[string]any); ok {
			for i, it := range x {
				out = append(out, s.check(items, it, fmt.Sprintf("%s[%d]", at, i))...)
			}
		}
	}
	return out
}

func typeOK(types []string, v any) bool {
	for _, t := range types {
		switch t {
		case "null":
			if v == nil {
				return true
			}
		case "string":
			if _, ok := v.(string); ok {
				return true
			}
		case "boolean":
			if _, ok := v.(bool); ok {
				return true
			}
		case "integer":
			if f, ok := v.(float64); ok && f == float64(int64(f)) {
				return true
			}
		case "number":
			if _, ok := v.(float64); ok {
				return true
			}
		case "object":
			if _, ok := v.(map[string]any); ok {
				return true
			}
		case "array":
			if _, ok := v.([]any); ok {
				return true
			}
		}
	}
	return false
}
