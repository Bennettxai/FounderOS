package connections_test

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// M10-A01: no response schema of a connections route has a field that
// could carry a secret value.
func TestNoSecretInResponseSchemas(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	comps := doc["components"].(map[string]any)
	resolve := func(ref string) any {
		parts := strings.Split(strings.TrimPrefix(ref, "#/"), "/")
		var cur any = doc
		for _, p := range parts {
			cur = cur.(map[string]any)[p]
		}
		return cur
	}
	_ = comps
	banned := []string{"value", "values", "secret", "key", "token", "ciphertext", "plaintext", "nonce", "api_key", "access_token", "refresh_token", "password"}
	isBanned := func(name string) bool {
		n := strings.ToLower(name)
		for _, b := range banned {
			if n == b || strings.HasSuffix(n, "_"+b) {
				return true
			}
		}
		return false
	}
	var walk func(path string, v any, seen map[string]bool)
	walk = func(path string, v any, seen map[string]bool) {
		switch x := v.(type) {
		case map[string]any:
			if ref, ok := x["$ref"].(string); ok {
				if seen[ref] {
					return
				}
				seen[ref] = true
				walk(path+" -> "+ref, resolve(ref), seen)
				return
			}
			if props, ok := x["properties"].(map[string]any); ok {
				for name, p := range props {
					// `secret` is the field's is-a-secret flag, a boolean.
					if isBanned(name) && !(name == "secret" && isBool(p)) {
						t.Errorf("%s: response property %q could carry a secret", path, name)
					}
					walk(path+"."+name, p, seen)
				}
			}
			for _, k := range []string{"items", "additionalProperties", "allOf", "oneOf", "anyOf"} {
				if sub, ok := x[k]; ok {
					walk(path, sub, seen)
				}
			}
		case []any:
			for _, s := range x {
				walk(path, s, seen)
			}
		}
	}
	paths := doc["paths"].(map[string]any)
	n := 0
	for p, item := range paths {
		if !strings.HasPrefix(p, "/api/v1/fos/connections") {
			continue
		}
		for m, op := range item.(map[string]any) {
			resps, _ := op.(map[string]any)["responses"].(map[string]any)
			for code, r := range resps {
				n++
				walk(strings.ToUpper(m)+" "+p+" "+code, r, map[string]bool{})
			}
		}
	}
	if n < 20 {
		t.Fatalf("only %d connections responses found; is connections.yaml bundled?", n)
	}
}

func isBool(v any) bool {
	m, ok := v.(map[string]any)
	return ok && m["type"] == "boolean"
}
