package cintel

import (
	"fmt"
	"math"
	"strings"
)

// Validate checks v against an OpenAPI 3 schema object as zod-to-json-schema
// writes it (type, nullable, properties, required, items, enum, anyOf,
// allOf, additionalProperties, minItems, maxLength). It is small on purpose:
// the fake's fixtures and the client's replies are checked against the
// fork's contract without a new dependency. It returns every mismatch.
func Validate(schema any, v any, path string) []string {
	s, ok := schema.(map[string]any)
	if !ok {
		return nil
	}
	if v == nil {
		if s["nullable"] == true || typeAllows(s, "null") || len(s) == 0 {
			return nil
		}
		if any0, ok := s["anyOf"].([]any); ok {
			for _, a := range any0 {
				if len(Validate(a, v, path)) == 0 {
					return nil
				}
			}
		}
		return []string{path + ": null not allowed"}
	}
	if alts, ok := s["anyOf"].([]any); ok {
		var first []string
		for _, a := range alts {
			errs := Validate(a, v, path)
			if len(errs) == 0 {
				return nil
			}
			if first == nil {
				first = errs
			}
		}
		return append([]string{path + ": matches no anyOf branch"}, first...)
	}
	if all, ok := s["allOf"].([]any); ok {
		var errs []string
		for _, a := range all {
			errs = append(errs, Validate(a, v, path)...)
		}
		return errs
	}
	var errs []string
	if enum, ok := s["enum"].([]any); ok {
		found := false
		for _, e := range enum {
			if fmt.Sprint(e) == fmt.Sprint(v) {
				found = true
			}
		}
		if !found {
			errs = append(errs, fmt.Sprintf("%s: %v not in enum", path, v))
		}
	}
	switch x := v.(type) {
	case map[string]any:
		if !typeAllows(s, "object") {
			return append(errs, path+": object not allowed")
		}
		props, _ := s["properties"].(map[string]any)
		for _, r := range asStrings(s["required"]) {
			if _, ok := x[r]; !ok {
				errs = append(errs, path+"."+r+": required")
			}
		}
		for k, val := range x {
			if ps, ok := props[k]; ok {
				errs = append(errs, Validate(ps, val, path+"."+k)...)
			} else if ap, ok := s["additionalProperties"].(map[string]any); ok {
				errs = append(errs, Validate(ap, val, path+"."+k)...)
			} else if s["additionalProperties"] == false {
				errs = append(errs, path+"."+k+": not allowed")
			}
		}
	case []any:
		if !typeAllows(s, "array") {
			return append(errs, path+": array not allowed")
		}
		if mi, ok := s["minItems"].(int); ok && len(x) < mi {
			errs = append(errs, fmt.Sprintf("%s: under %d items", path, mi))
		}
		if items, ok := s["items"].(map[string]any); ok {
			for i, it := range x {
				errs = append(errs, Validate(items, it, fmt.Sprintf("%s[%d]", path, i))...)
			}
		} else if tuple, ok := s["items"].([]any); ok {
			for i, it := range x {
				if i < len(tuple) {
					errs = append(errs, Validate(tuple[i], it, fmt.Sprintf("%s[%d]", path, i))...)
				}
			}
		}
	case string:
		if !typeAllows(s, "string") {
			errs = append(errs, path+": string not allowed")
		}
		if ml, ok := s["maxLength"].(int); ok && len([]rune(x)) > ml {
			errs = append(errs, fmt.Sprintf("%s: over %d chars", path, ml))
		}
	case float64:
		if typeAllows(s, "integer") && !typeAllows(s, "number") {
			if x != math.Trunc(x) {
				errs = append(errs, path+": not an integer")
			}
		} else if !typeAllows(s, "number") {
			errs = append(errs, path+": number not allowed")
		}
	case bool:
		if !typeAllows(s, "boolean") {
			errs = append(errs, path+": boolean not allowed")
		}
	}
	return errs
}

func typeAllows(s map[string]any, t string) bool {
	switch x := s["type"].(type) {
	case nil:
		return true
	case string:
		return x == t || (t == "integer" && x == "number") || (t == "number" && x == "integer")
	case []any:
		for _, y := range x {
			if fmt.Sprint(y) == t {
				return true
			}
		}
	}
	return false
}

func asStrings(v any) []string {
	xs, _ := v.([]any)
	out := make([]string, 0, len(xs))
	for _, x := range xs {
		out = append(out, strings.TrimSpace(fmt.Sprint(x)))
	}
	return out
}
