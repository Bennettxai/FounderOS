package brain_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// M07-A01: every M07 response matches its schema in
// docs/founderos/openapi.yaml, and every SSE event matches its x-sse-events
// schema (the contract check covers route presence and gates).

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

func TestM07Shapes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("shapes")
	e.org(tn)
	e.seed(tn, 3, "sales")
	ws := e.oeWS(tn)
	a := e.fake.Seed(ws, "Linked A", "growth retainer linked", "sales")
	b := e.fake.Seed(ws, "Linked B", "growth retainer linked too", "sales")
	e.fake.AddEdge(ws, a, b, "shared_entity", "growth")

	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Shape note", "text": "A note for the shapes test."})
	want(t, r, http.StatusCreated)
	e.fake.FailRoute("/api/ingest", 500)
	failed := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Fails", "text": "x"})
	e.fake.FailRoute("/api/ingest", 0)
	var fe struct {
		Error struct {
			Detail struct {
				Ingest ingestBody `json:"ingest"`
			} `json:"detail"`
		} `json:"error"`
	}
	failed.json(t, &fe)
	up := e.upload(tn, &tn.member, part{"deck.pdf", []byte("%PDF-1.4 shapes")})
	want(t, up, http.StatusCreated)
	ask := e.ask(tn, tn.member, "What is the growth retainer?")
	evs := e.stream(ask.Stream, tn.member, tn.ws, "")
	e.s.Wait()

	P := "/api/v1/fos"
	type call struct {
		method, path, specPath, code string
		body                         any
		r                            *resp
	}
	calls := []call{
		{"GET", P + "/graph?view=knowledge", P + "/graph", "200", nil, nil},
		{"GET", P + "/brain/state", P + "/brain/state", "200", nil, nil},
		{"GET", P + "/brain/stats", P + "/brain/stats", "200", nil, nil},
		{"GET", P + "/brain/nodes", P + "/brain/nodes", "200", nil, nil},
		{"GET", P + "/brain/nodes/sales/files", P + "/brain/nodes/{slug}/files", "200", nil, nil},
		{"GET", P + "/brain/search?q=growth", P + "/brain/search", "200", nil, nil},
		{"GET", P + "/brain/read?tier=l0&uri=" + url.QueryEscape("optimal://"+ws+"/sales/signals/"+a), P + "/brain/read", "200", nil, nil},
		{"GET", P + "/brain/asks", P + "/brain/asks", "200", nil, nil},
		{"GET", P + "/brain/asks/" + ask.AskID.String(), P + "/brain/asks/{id}", "200", nil, nil},
		{"GET", P + "/brain/ingests", P + "/brain/ingests", "200", nil, nil},
		{"POST", P + "/brain/ingest/text", P + "/brain/ingest/text", "201", map[string]any{"title": "Shape two", "text": "Second."}, nil},
		{"POST", P + "/brain/ingests/" + fe.Error.Detail.Ingest.ID.String() + "/retry", P + "/brain/ingests/{id}/retry", "202", nil, nil},
		{"POST", P + "/brain/asks", P + "/brain/asks", "201", map[string]any{"question": "And the onboarding?"}, nil},
		{"GET", P + "/brain/search?q=x&limit=99", P + "/brain/search", "400", nil, nil},
		{"GET", P + "/graph?view=nope", P + "/graph", "400", nil, nil},
	}
	for _, c := range calls {
		got := e.do(c.method, c.path, &tn.member, tn.ws, c.body)
		if fmt.Sprint(got.code) != c.code {
			t.Fatalf("%s %s: %d %s", c.method, c.path, got.code, got.body)
		}
		var v any
		if err := json.Unmarshal(got.body, &v); err != nil {
			t.Fatalf("%s %s: %v", c.method, c.path, err)
		}
		for _, bad := range sp.check(sp.response(c.specPath, c.method, c.code), v, c.method+" "+c.specPath) {
			t.Error(bad)
		}
	}
	// Bodies already in hand.
	var v any
	_ = json.Unmarshal(up.body, &v)
	for _, bad := range sp.check(sp.response(P+"/brain/ingest/file", "POST", "201"), v, "POST ingest/file") {
		t.Error(bad)
	}
	_ = json.Unmarshal(failed.body, &v)
	for _, bad := range sp.check(sp.response(P+"/brain/ingest/text", "POST", "502"), v, "POST ingest/text 502") {
		t.Error(bad)
	}
	// SSE events.
	if len(evs) < 4 {
		t.Fatalf("events %v", names(evs))
	}
	for _, ev := range evs {
		var d any
		_ = json.Unmarshal(ev.Data, &d)
		for _, bad := range sp.check(sp.event(P+"/brain/asks/{id}/stream", ev.Event), d, "event "+ev.Event) {
			t.Error(bad)
		}
	}
	// The cancel shape, on a fresh ask.
	ask2 := e.ask(tn, tn.member, "One more?")
	_ = e.stream(ask2.Stream, tn.member, tn.ws, "")
	got := e.do(http.MethodPost, P+"/brain/asks/"+ask2.AskID.String()+"/cancel", &tn.member, tn.ws, nil)
	want(t, got, http.StatusConflict)
	_ = json.Unmarshal(got.body, &v)
	for _, bad := range sp.check(sp.response(P+"/brain/asks/{id}/cancel", "POST", "409"), v, "cancel 409") {
		t.Error(bad)
	}
}
