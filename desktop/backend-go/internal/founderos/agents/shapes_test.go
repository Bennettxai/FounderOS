package agents_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"gopkg.in/yaml.v3"
)

// M05-A01: every core route's response matches its schema in
// docs/founderos/openapi.yaml (the contract check covers route presence).

type spec struct {
	doc map[string]any
}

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

// response is the JSON schema of one operation's response.
func (s spec) response(path, method, code string) map[string]any {
	op := s.doc["paths"].(map[string]any)[path].(map[string]any)[strings.ToLower(method)].(map[string]any)
	resp := op["responses"].(map[string]any)[code].(map[string]any)
	if ref, ok := resp["$ref"].(string); ok {
		resp = s.resolve(ref)
	}
	content, _ := resp["content"].(map[string]any)
	js, _ := content["application/json"].(map[string]any)
	sch, _ := js["schema"].(map[string]any)
	return sch
}

var (
	uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	timeRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`)
)

// check validates v against sch (the subset of JSON Schema the contract uses).
func (s spec) check(sch map[string]any, v any, at string) []string {
	if sch == nil {
		return nil
	}
	if ref, ok := sch["$ref"].(string); ok {
		return s.check(s.resolve(ref), v, at)
	}
	for _, k := range []string{"oneOf", "anyOf"} {
		if alts, ok := sch[k].([]any); ok {
			for _, a := range alts {
				if len(s.check(a.(map[string]any), v, at)) == 0 {
					return nil
				}
			}
			return []string{fmt.Sprintf("%s: %v matches none of %s", at, v, k)}
		}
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
			} else if ap, ok := sch["additionalProperties"].(bool); ok && !ap && props != nil {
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

func TestM05CoreShapes(t *testing.T) {
	sp := loadSpec(t)
	e := commitEnv(t)
	tn := e.tenant("shapes")
	a := e.agent(tn, "Shape", "Checks shapes", "")
	e.grant(tn, a.ID, agents.GrantInput{ToolName: "agents_test_read"}, agents.GrantInput{ToolName: "agents_test_write"})
	th := e.direct(tn, tn.member, a.ID, "")
	post := e.post(tn, tn.member, th.ID, `x [[tool:agents_test_read {"text":"a"}]]`)
	e.waitRun(*post.RunID)
	gated := e.post(tn, tn.member, th.ID, `y [[tool:agents_test_write {"text":"b"}]]`)
	e.waitRun(*gated.RunID)
	last := e.post(tn, tn.member, th.ID, "last")
	e.waitRun(*last.RunID)
	team := e.team(tn, tn.member)

	type probe struct {
		method, path, specPath, code string
		user                         *tenantUser
		body                         any
	}
	m := &tenantUser{u: tn.member}
	mgr := &tenantUser{u: tn.manager}
	id, tid := a.ID.String(), th.ID.String()
	probes := []probe{
		{"GET", api + "/agents", "/api/v1/fos/agents", "200", m, nil},
		{"POST", api + "/agents", "/api/v1/fos/agents", "201", mgr, map[string]any{"name": "Second shape"}},
		{"GET", api + "/agents/tools", "/api/v1/fos/agents/tools", "200", m, nil},
		{"GET", api + "/agents/" + id, "/api/v1/fos/agents/{id}", "200", m, nil},
		{"PATCH", api + "/agents/" + id, "/api/v1/fos/agents/{id}", "200", mgr, map[string]any{"role": "Checks every shape"}},
		{"PUT", api + "/agents/" + id + "/tools", "/api/v1/fos/agents/{id}/tools", "200", &tenantUser{u: tn.owner}, map[string]any{"grants": []map[string]any{{"tool_name": "agents_test_read"}, {"tool_name": "agents_test_write"}}}},
		{"GET", api + "/threads", "/api/v1/fos/threads", "200", m, nil},
		{"POST", api + "/threads", "/api/v1/fos/threads", "200", m, map[string]any{"kind": "direct", "agent_id": id}},
		{"GET", api + "/threads/team", "/api/v1/fos/threads/team", "200", m, nil},
		{"GET", api + "/threads/context", "/api/v1/fos/threads/context", "200", m, nil},
		{"GET", api + "/threads/" + tid + "/messages", "/api/v1/fos/threads/{id}/messages", "200", m, nil},
		{"PATCH", api + "/threads/" + tid, "/api/v1/fos/threads/{id}", "200", m, map[string]any{"title": "Shapes"}},
		{"POST", api + "/threads/" + tid + "/commit", "/api/v1/fos/threads/{id}/commit", "202", m, nil},
		{"POST", api + "/threads/" + tid + "/messages/" + post.Message.ID.String() + "/retry", "/api/v1/fos/threads/{id}/messages/{mid}/retry", "202", m, nil},
		{"POST", api + "/threads/" + team.ID.String() + "/messages", "/api/v1/fos/threads/{id}/messages", "202", m, map[string]any{"content": "@shape hello", "screen_context": map[string]any{"route": "/", "title": "Home", "selected_ids": []string{}, "summary": "x"}}},
	}
	for _, p := range probes {
		r := e.do(p.method, p.path, &p.user.u, tn.ws, p.body)
		if r.code != atoi(p.code) {
			t.Errorf("%s %s: %d %s", p.method, p.path, r.code, r.body)
			continue
		}
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response(p.specPath, p.method, p.code), v, p.method+" "+p.specPath) {
			t.Error(msg)
		}
	}
	e.s.Wait()
	// The edit and the cancel answer their documented shapes too.
	r := e.do(http.MethodPatch, api+"/threads/"+tid+"/messages/"+last.Message.ID.String(), &tn.member, tn.ws, map[string]any{"content": "edited"})
	want(t, r, http.StatusAccepted)
	var v any
	_ = json.Unmarshal(r.body, &v)
	for _, msg := range sp.check(sp.response("/api/v1/fos/threads/{id}/messages/{mid}", "PATCH", "202"), v, "PATCH edit") {
		t.Error(msg)
	}
	var pr agents.PostResult
	r.json(t, &pr)
	e.waitRun(*pr.RunID)
	r = e.do(http.MethodPost, api+"/threads/"+tid+"/runs/"+pr.RunID.String()+"/cancel", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	_ = json.Unmarshal(r.body, &v)
	for _, msg := range sp.check(sp.response("/api/v1/fos/threads/{id}/runs/{run_id}/cancel", "POST", "200"), v, "POST cancel") {
		t.Error(msg)
	}
	// The stream's events match their x-sse-events schemas.
	events := map[string]map[string]any{}
	op := sp.doc["paths"].(map[string]any)["/api/v1/fos/threads/{id}/stream"].(map[string]any)["get"].(map[string]any)
	for _, x := range op["x-sse-events"].([]any) {
		ev := x.(map[string]any)
		events[ev["event"].(string)] = ev["schema"].(map[string]any)
	}
	s := e.stream(tn, tn.member, th.ID, "")
	e.post(tn, tn.member, th.ID, `z [[tool:agents_test_write {"text":"c"}]]`)
	for _, ev := range s.until(t, agents.EvRunDone) {
		sch, ok := events[ev.Event]
		if !ok {
			t.Errorf("stream event %s isn't in x-sse-events", ev.Event)
			continue
		}
		var v any
		_ = json.Unmarshal(ev.Data, &v)
		for _, msg := range sp.check(sch, v, "event "+ev.Event) {
			t.Error(msg)
		}
	}
}

type tenantUser struct{ u fostest.User }

func atoi(s string) int {
	var n int
	fmt.Sscan(s, &n)
	return n
}

// The checker itself catches drift (a missing field, a wrong type, an
// undocumented field on a closed object).
func TestShapeCheckerCatchesDrift(t *testing.T) {
	sp := loadSpec(t)
	msg := sp.resolve("#/components/schemas/ChatMessage")
	if len(sp.check(msg, map[string]any{"id": "not-a-uuid"}, "m")) < 2 {
		t.Fatal("a bad message passed")
	}
	grant := sp.resolve("#/components/schemas/AgentGrantInput")
	if len(sp.check(grant, map[string]any{"tool_name": 3}, "g")) == 0 {
		t.Fatal("a wrong type passed")
	}
}
