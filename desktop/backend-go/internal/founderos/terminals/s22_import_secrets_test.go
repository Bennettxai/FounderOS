package terminals_test

// S-I-10 (S §4 I9, CONTRACTS K10 [sec]): the server refuses secret shapes
// in K10 import records whatever the client sends. Every string field of a
// Project, a Workspace and a Preset (each list element included) is tried
// with each shape: an email, an sk- key, a ghp_ token, a JWT, a URL with
// userinfo and an ssh:// URL. Each answers 400 invalid and writes nothing,
// and the same field with a plain value parses, so the refusal is the
// shape's.
//
//	go test ./internal/founderos/terminals -run TestImportRecordsRefuseSecretShapes

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

var secretShapes = map[string]string{
	"email":    "brody@example.com",
	"sk":       "sk-abcdefghijklmnop0123",
	"ghp":      "ghp_abcdefghijklmnop0123",
	"jwt":      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
	"userinfo": "https://user:pass@example.com/acme/x",
	"ssh":      "ssh://git@host.example/acme/x",
}

type secretField struct {
	list, key string
	plain     any                    // a value the field accepts
	with      func(shape string) any // the field carrying the shape
	parse     func([]byte) error     // the record's parser
}

func asPath(s string) any   { return "/Users/fixture/" + s }
func asText(s string) any   { return "x " + s }
func asList(s string) any   { return []string{"--plain", s} }
func parseP(b []byte) error { _, err := terminals.ParseProject(b); return err }
func parseW(b []byte) error { _, err := terminals.ParseWorkspace(b); return err }
func parseS(b []byte) error { _, err := terminals.ParsePreset(b); return err }

var secretFields = []secretField{
	{"projects", "source_id", "proj_plain", asText, parseP},
	{"projects", "name", "Plain name", asText, parseP},
	{"projects", "repo_path", "/Users/fixture/plain", asPath, parseP},
	{"projects", "remote_url", "https://github.com/acme/plain", func(s string) any { return s }, parseP},
	{"projects", "default_branch", "main", asText, parseP},
	{"projects", "tool", "conductor", func(s string) any { return s }, parseP},
	{"projects", "color", "#3b82f6", func(s string) any { return s }, parseP},
	{"workspaces", "source_id", "ws_plain", asText, parseW},
	{"workspaces", "path", "/Users/fixture/plain", asPath, parseW},
	{"workspaces", "branch", "plain", asText, parseW},
	{"presets", "label", "Plain", asText, parseS},
	{"presets", "command", "claude", func(s string) any { return s }, parseS},
	{"presets", "args", []string{"--plain"}, asList, parseS},
	{"presets", "prompt_args", []string{"--plain"}, asList, parseS},
	{"presets", "session_id_args", []string{"--plain"}, asList, parseS},
	{"presets", "resume_args", []string{"--plain"}, asList, parseS},
	{"presets", "fork_args", []string{"--plain"}, asList, parseS},
}

func TestImportRecordsRefuseSecretShapes(t *testing.T) {
	e := newEnv(t)
	for _, f := range secretFields {
		// The plain value parses: the field itself is fine.
		b := e.importBody()
		setFirst(b, f.list, f.key, f.plain)
		raw, _ := json.Marshal(b[f.list].([]map[string]any)[0])
		if err := f.parse(raw); err != nil {
			t.Fatalf("%s.%s: the plain value %v is refused (%v), so the shapes below prove nothing", f.list, f.key, f.plain, err)
		}
		for name, shape := range secretShapes {
			t.Run(f.list+"."+f.key+"/"+name, func(t *testing.T) {
				v := f.with(shape)
				b := e.importBody()
				setFirst(b, f.list, f.key, v)
				raw, _ := json.Marshal(b[f.list].([]map[string]any)[0])
				if f.parse(raw) == nil {
					t.Fatalf("the parser accepts %v", v)
				}
				e.importRefused(t, func(b map[string]any) { setFirst(b, f.list, f.key, v) })
			})
		}
	}
	// And a clean import still goes through (the env isn't refusing everything).
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/import", e.importBody()), http.StatusOK)
}
