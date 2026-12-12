package agents

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"time"
)

// SchemaOf builds the JSON Schema of a tool's Args struct (§7.1). Struct tags:
//
//	json:"name,omitempty"   the property name; omitempty or a pointer makes it optional
//	desc:"..."              the property description the model sees
//	enum:"a,b,c"            allowed values
//	secret:"true"           x-secret: redacted in run steps and on approval cards
//
// It returns the schema and the top-level secret property names.
func SchemaOf(v any) (map[string]any, []string, error) {
	if v == nil {
		return nil, nil, fmt.Errorf("args is nil")
	}
	t := reflect.TypeOf(v)
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return nil, nil, fmt.Errorf("args must be a struct, got %s", t.Kind())
	}
	var secrets []string
	s, err := schemaFor(t, 0, &secrets)
	if err != nil {
		return nil, nil, err
	}
	return s, secrets, nil
}

var (
	timeType = reflect.TypeOf(time.Time{})
	rawType  = reflect.TypeOf(json.RawMessage{})
)

func schemaFor(t reflect.Type, depth int, secrets *[]string) (map[string]any, error) {
	if depth > 8 {
		return nil, fmt.Errorf("args nest too deep")
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch {
	case t == timeType:
		return map[string]any{"type": "string", "format": "date-time"}, nil
	case t == rawType || t.Kind() == reflect.Interface:
		return map[string]any{}, nil
	}
	switch t.Kind() {
	case reflect.String:
		return map[string]any{"type": "string"}, nil
	case reflect.Bool:
		return map[string]any{"type": "boolean"}, nil
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}, nil
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}, nil
	case reflect.Slice, reflect.Array:
		items, err := schemaFor(t.Elem(), depth+1, nil)
		if err != nil {
			return nil, err
		}
		return map[string]any{"type": "array", "items": items}, nil
	case reflect.Map:
		if t.Key().Kind() != reflect.String {
			return nil, fmt.Errorf("map keys must be strings")
		}
		vals, err := schemaFor(t.Elem(), depth+1, nil)
		if err != nil {
			return nil, err
		}
		return map[string]any{"type": "object", "additionalProperties": vals}, nil
	case reflect.Struct:
		props := map[string]any{}
		var required []string
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if !f.IsExported() {
				continue
			}
			name, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
			if name == "-" {
				continue
			}
			if name == "" {
				name = f.Name
			}
			ps, err := schemaFor(f.Type, depth+1, nil)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", name, err)
			}
			if d := f.Tag.Get("desc"); d != "" {
				ps["description"] = d
			}
			if e := f.Tag.Get("enum"); e != "" {
				var vals []any
				for _, x := range strings.Split(e, ",") {
					vals = append(vals, strings.TrimSpace(x))
				}
				ps["enum"] = vals
			}
			if f.Tag.Get("secret") == "true" {
				ps["x-secret"] = true
				if secrets != nil {
					*secrets = append(*secrets, name)
				}
			}
			props[name] = ps
			if !strings.Contains(opts, "omitempty") && f.Type.Kind() != reflect.Pointer {
				required = append(required, name)
			}
		}
		out := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
		if len(required) > 0 {
			sort.Strings(required)
			out["required"] = required
		}
		return out, nil
	}
	return nil, fmt.Errorf("unsupported type %s", t)
}

// redact replaces the secret top-level fields of a JSON object with "[redacted]".
func redact(raw json.RawMessage, secrets []string) json.RawMessage {
	if len(secrets) == 0 || len(raw) == 0 {
		return raw
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return raw
	}
	for _, k := range secrets {
		if _, ok := m[k]; ok {
			m[k] = "[redacted]"
		}
	}
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}
	return b
}

// argsSummary is a one-line view of tool args for the tool row.
func argsSummary(raw json.RawMessage) string {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil || len(m) == 0 {
		return ""
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		v := m[k]
		var s string
		switch x := v.(type) {
		case string:
			s = x
		default:
			b, _ := json.Marshal(x)
			s = string(b)
		}
		parts = append(parts, k+": "+clip(s, 60))
	}
	return clip(strings.Join(parts, ", "), 200)
}

// clip cuts s to n runes with an ellipsis.
func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	if n <= 3 {
		return string(r[:n])
	}
	return string(r[:n-3]) + "..."
}
