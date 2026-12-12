package canvassync

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"path"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

// A small JSON Schema 2020-12 evaluator for the props schemas (K1, K2). It
// supports exactly the keywords the contracts use, plus x-fos-maxBytes; a
// schema with any other keyword fails to load, so a contract change that
// needs more can't be silently ignored here (TestEmbeddedContractsInSync
// and TestSchemasLoad catch it).

type schemaSet struct {
	docs map[string]any // path ("canvas/props/base.json") -> decoded document
	re   map[string]*regexp.Regexp
}

var annotationKeys = map[string]bool{
	"$schema": true, "$id": true, "$comment": true, "title": true, "description": true, "$defs": true,
}

var supportedKeys = map[string]bool{
	"$ref": true, "allOf": true, "anyOf": true, "not": true, "type": true, "properties": true,
	"required": true, "maxProperties": true, "minProperties": true, "propertyNames": true,
	"additionalProperties": true, "enum": true, "const": true, "minimum": true, "maximum": true,
	"exclusiveMinimum": true, "exclusiveMaximum": true, "minLength": true, "maxLength": true,
	"pattern": true, "items": true, "maxItems": true, "minItems": true, "uniqueItems": true,
	"x-fos-maxBytes": true, "if": true, "then": true,
}

func newSchemaSet(files map[string][]byte) (*schemaSet, error) {
	s := &schemaSet{docs: map[string]any{}, re: map[string]*regexp.Regexp{}}
	for p, b := range files {
		var doc any
		dec := json.NewDecoder(bytes.NewReader(b))
		dec.UseNumber()
		if err := dec.Decode(&doc); err != nil {
			return nil, fmt.Errorf("schema %s: %w", p, err)
		}
		s.docs[p] = doc
	}
	return s, nil
}

// check walks a schema and refuses unknown keywords and bad patterns.
func (s *schemaSet) check(file string, node any) error {
	m, ok := node.(map[string]any)
	if !ok {
		if _, isBool := node.(bool); isBool {
			return nil
		}
		return fmt.Errorf("%s: schema is not an object", file)
	}
	for k, v := range m {
		if annotationKeys[k] {
			if k == "$defs" {
				defs, _ := v.(map[string]any)
				for name, d := range defs {
					if err := s.check(file, d); err != nil {
						return fmt.Errorf("$defs/%s: %w", name, err)
					}
				}
			}
			continue
		}
		if !supportedKeys[k] {
			return fmt.Errorf("%s: unsupported schema keyword %q", file, k)
		}
		switch k {
		case "allOf", "anyOf":
			arr, _ := v.([]any)
			for _, sub := range arr {
				if err := s.check(file, sub); err != nil {
					return err
				}
			}
		case "not", "propertyNames", "items", "additionalProperties", "if", "then":
			if err := s.check(file, v); err != nil {
				return err
			}
		case "properties":
			props, _ := v.(map[string]any)
			for _, sub := range props {
				if err := s.check(file, sub); err != nil {
					return err
				}
			}
		case "pattern":
			p, _ := v.(string)
			if _, err := s.regexp(p); err != nil {
				return fmt.Errorf("%s: pattern %q: %w", file, p, err)
			}
		case "$ref":
			ref, _ := v.(string)
			if _, _, err := s.resolve(file, ref); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *schemaSet) regexp(p string) (*regexp.Regexp, error) {
	if r, ok := s.re[p]; ok {
		return r, nil
	}
	r, err := regexp.Compile(p)
	if err != nil {
		return nil, err
	}
	s.re[p] = r
	return r, nil
}

// resolve follows a $ref relative to file: "base.json",
// "../../common.json#/$defs/uuid", "#/$defs/x".
func (s *schemaSet) resolve(file, ref string) (string, any, error) {
	target, frag, _ := strings.Cut(ref, "#")
	tfile := file
	if target != "" {
		tfile = path.Clean(path.Join(path.Dir(file), target))
	}
	doc, ok := s.docs[tfile]
	if !ok {
		return "", nil, fmt.Errorf("%s: $ref %q: no such schema %s", file, ref, tfile)
	}
	node := doc
	if frag != "" {
		for _, part := range strings.Split(strings.TrimPrefix(frag, "/"), "/") {
			m, ok := node.(map[string]any)
			if !ok {
				return "", nil, fmt.Errorf("%s: $ref %q does not resolve", file, ref)
			}
			if node, ok = m[part]; !ok {
				return "", nil, fmt.Errorf("%s: $ref %q does not resolve", file, ref)
			}
		}
	}
	return tfile, node, nil
}

// validate checks instance (decoded with UseNumber) against the schema at
// file. It returns the first failure as a short sentence.
func (s *schemaSet) validate(file string, instance any) error {
	doc, ok := s.docs[file]
	if !ok {
		return fmt.Errorf("no schema %s", file)
	}
	return s.eval(file, doc, instance, "props")
}

func (s *schemaSet) eval(file string, node any, v any, at string) error {
	if b, ok := node.(bool); ok {
		if !b {
			return fmt.Errorf("%s is not allowed", at)
		}
		return nil
	}
	m, _ := node.(map[string]any)
	if ref, ok := m["$ref"].(string); ok {
		tfile, target, err := s.resolve(file, ref)
		if err != nil {
			return err
		}
		if err := s.eval(tfile, target, v, at); err != nil {
			return err
		}
	}
	if arr, ok := m["allOf"].([]any); ok {
		for _, sub := range arr {
			if err := s.eval(file, sub, v, at); err != nil {
				return err
			}
		}
	}
	if arr, ok := m["anyOf"].([]any); ok {
		var first error
		matched := false
		for _, sub := range arr {
			err := s.eval(file, sub, v, at)
			if err == nil {
				matched = true
				break
			}
			if first == nil {
				first = err
			}
		}
		if !matched {
			return first
		}
	}
	if sub, ok := m["not"]; ok {
		if s.eval(file, sub, v, at) == nil {
			return fmt.Errorf("%s has a value that is not allowed", at)
		}
	}
	if cond, ok := m["if"]; ok {
		if s.eval(file, cond, v, at) == nil {
			if then, ok := m["then"]; ok {
				if err := s.eval(file, then, v, at); err != nil {
					return err
				}
			}
		}
	}
	if t, ok := m["type"]; ok {
		if !typeMatches(t, v) {
			return fmt.Errorf("%s has the wrong type", at)
		}
	}
	if e, ok := m["enum"].([]any); ok {
		found := false
		for _, want := range e {
			if jsonEqual(want, v) {
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("%s is not one of the allowed values", at)
		}
	}
	if c, ok := m["const"]; ok && !jsonEqual(c, v) {
		return fmt.Errorf("%s is not the allowed value", at)
	}
	if n, ok := number(v); ok {
		if lim, ok := number(m["minimum"]); ok && n < lim {
			return fmt.Errorf("%s is below %v", at, lim)
		}
		if lim, ok := number(m["maximum"]); ok && n > lim {
			return fmt.Errorf("%s is above %v", at, lim)
		}
		if lim, ok := number(m["exclusiveMinimum"]); ok && n <= lim {
			return fmt.Errorf("%s must be above %v", at, lim)
		}
		if lim, ok := number(m["exclusiveMaximum"]); ok && n >= lim {
			return fmt.Errorf("%s must be below %v", at, lim)
		}
	}
	if str, ok := v.(string); ok {
		n := float64(utf8.RuneCountInString(str))
		if lim, ok := number(m["minLength"]); ok && n < lim {
			return fmt.Errorf("%s is too short", at)
		}
		if lim, ok := number(m["maxLength"]); ok && n > lim {
			return fmt.Errorf("%s is too long", at)
		}
		if p, ok := m["pattern"].(string); ok {
			r, err := s.regexp(p)
			if err != nil {
				return err
			}
			if !r.MatchString(str) {
				return fmt.Errorf("%s does not match the allowed pattern", at)
			}
		}
	}
	if arr, ok := v.([]any); ok {
		if lim, ok := number(m["maxItems"]); ok && float64(len(arr)) > lim {
			return fmt.Errorf("%s has too many items", at)
		}
		if lim, ok := number(m["minItems"]); ok && float64(len(arr)) < lim {
			return fmt.Errorf("%s has too few items", at)
		}
		if u, _ := m["uniqueItems"].(bool); u {
			for i := range arr {
				for j := i + 1; j < len(arr); j++ {
					if jsonEqual(arr[i], arr[j]) {
						return fmt.Errorf("%s has repeated items", at)
					}
				}
			}
		}
		if items, ok := m["items"]; ok {
			for i, it := range arr {
				if err := s.eval(file, items, it, fmt.Sprintf("%s[%d]", at, i)); err != nil {
					return err
				}
			}
		}
	}
	if obj, ok := v.(map[string]any); ok {
		keys := make([]string, 0, len(obj))
		for k := range obj {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		if lim, ok := number(m["maxProperties"]); ok && float64(len(obj)) > lim {
			return fmt.Errorf("%s has too many keys", at)
		}
		if lim, ok := number(m["minProperties"]); ok && float64(len(obj)) < lim {
			return fmt.Errorf("%s has too few keys", at)
		}
		if req, ok := m["required"].([]any); ok {
			for _, r := range req {
				name, _ := r.(string)
				if _, ok := obj[name]; !ok {
					return fmt.Errorf("%s needs %q", at, name)
				}
			}
		}
		props, _ := m["properties"].(map[string]any)
		for _, k := range keys {
			if sub, ok := props[k]; ok {
				if err := s.eval(file, sub, obj[k], at+"."+k); err != nil {
					return err
				}
			} else if ap, ok := m["additionalProperties"]; ok {
				if err := s.eval(file, ap, obj[k], at+"."+k); err != nil {
					return err
				}
			}
			if pn, ok := m["propertyNames"]; ok {
				if err := s.eval(file, pn, k, at+" key "+k); err != nil {
					return fmt.Errorf("%s may not have the key %q", at, k)
				}
			}
		}
	}
	if lim, ok := number(m["x-fos-maxBytes"]); ok {
		b, err := json.Marshal(v)
		if err == nil && float64(len(b)) > lim {
			return fmt.Errorf("%s is over %v bytes", at, lim)
		}
	}
	return nil
}

func number(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case float64:
		return n, true
	case int:
		return float64(n), true
	}
	return 0, false
}

func typeMatches(t any, v any) bool {
	switch tt := t.(type) {
	case string:
		return isType(tt, v)
	case []any:
		for _, x := range tt {
			if s, ok := x.(string); ok && isType(s, v) {
				return true
			}
		}
	}
	return false
}

func isType(t string, v any) bool {
	switch t {
	case "object":
		_, ok := v.(map[string]any)
		return ok
	case "array":
		_, ok := v.([]any)
		return ok
	case "string":
		_, ok := v.(string)
		return ok
	case "boolean":
		_, ok := v.(bool)
		return ok
	case "null":
		return v == nil
	case "number":
		_, ok := number(v)
		return ok
	case "integer":
		f, ok := number(v)
		return ok && f == math.Trunc(f) && !math.IsInf(f, 0)
	}
	return false
}

func jsonEqual(a, b any) bool {
	if fa, ok := number(a); ok {
		fb, ok := number(b)
		return ok && fa == fb
	}
	ab, err1 := json.Marshal(a)
	bb, err2 := json.Marshal(b)
	return err1 == nil && err2 == nil && bytes.Equal(ab, bb)
}
