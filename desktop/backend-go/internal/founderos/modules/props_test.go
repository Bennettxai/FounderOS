package modules_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
	"github.com/rhl/businessos-backend/internal/founderos/modules"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func props(path string) json.RawMessage {
	b, _ := json.Marshal(map[string]any{"path": path})
	return b
}

func ref(id string) modules.Ref { return modules.Ref{Type: "module_page", ID: id} }

// P-13: props.path is limited to the module's prefixes, and every refusal is
// the code invalid.
func TestValidateWindow(t *testing.T) {
	ok := []struct {
		id, path string
	}{
		{"studio:chat", "/studio"},
		{"studio:chat", "/studio/queue"},
		{"studio:chat", "/studio/t/0193a1b2-c3d4-7e5f-8a6b-000000000100?x=1"},
		{"studio:queue", "/studio/library/styles/abc#top"},
		{"funnel:overview", "/funnel?period=30d"},
		{"contentlab:breakouts", "/lab/breakouts"},
		{"usage:overview", "/usage/spend/model/claude"},
		{"brain:files", "/brain/files"},
		{"skills:list", "/skills/new"},
		{"blueprint:map", "/blueprint"},
	}
	for _, c := range ok {
		if err := modules.ValidateWindow(ref(c.id), props(c.path)); err != nil {
			t.Errorf("%s %s: %v", c.id, c.path, err)
		}
	}
	bad := []struct {
		ref   modules.Ref
		props json.RawMessage
		why   string
	}{
		{ref("studio:chat"), props("/settings"), "outside"},
		{ref("studio:chat"), props("/studiox"), "outside"},
		{ref("studio:chat"), props("/funnel"), "outside"},
		{ref("studio:chat"), props("//evil.example/studio"), "inside the app"},
		{ref("studio:chat"), props("https://evil.example/studio"), "inside the app"},
		{ref("studio:chat"), props("/studio/../settings"), "inside the app"},
		{ref("studio:chat"), props("/studio\\x"), "inside the app"},
		{ref("studio:chat"), props("/studio/" + strings.Repeat("a", 520)), "longer than"},
		{ref("studio:chat"), props(""), "needs props.path"},
		{ref("studio:chat"), json.RawMessage(`{}`), "needs props.path"},
		{ref("studio:chat"), json.RawMessage(`[]`), "must be {path}"},
		{ref("studio:chat"), nil, "needs props.path"},
		{ref("studio:chat"), json.RawMessage(`{"path":"/studio","content_zoom":3}`), "content_zoom"},
		{ref("studio:footage"), props("/studio/footage"), "no window page"},
		{ref("brain:brain"), props("/brain"), "no window page"}, // native kind, not a module page
		{ref("chat:chat"), props("/chat"), "no window page"},
		{ref("settings:main"), props("/settings"), "no window page"},
		{ref("acme:page"), props("/acme"), "No module"},
		{ref("studio"), props("/studio"), "<module>:<page>"},
		{ref(":chat"), props("/studio"), "<module>:<page>"},
		{modules.Ref{Type: "thread", ID: "studio:chat"}, props("/studio"), "module_page"},
	}
	for _, c := range bad {
		err := modules.ValidateWindow(c.ref, c.props)
		if err == nil {
			t.Errorf("%v %s: accepted", c.ref, c.props)
			continue
		}
		pe := platform.AsError(err)
		if pe.Code != "invalid" || pe.Status != 400 {
			t.Errorf("%v %s: code %s status %d, want invalid 400", c.ref, c.props, pe.Code, pe.Status)
		}
		if !strings.Contains(err.Error(), c.why) {
			t.Errorf("%v %s: %v, want %q", c.ref, c.props, err, c.why)
		}
	}
}

func TestPrefixes(t *testing.T) {
	r := modules.Default()
	for id, want := range map[string]string{
		"studio": "/studio", "contentlab": "/lab", "usage": "/usage", "home": "/home", "desktop": "",
	} {
		m, _ := r.Get(id)
		if got := strings.Join(modules.Prefixes(m), ","); got != want {
			t.Errorf("%s prefixes %q, want %q", id, got, want)
		}
	}
}

// The registry as canvassync's Modules hook (CR40): what M's op validator calls.
func TestHook(t *testing.T) {
	h := modules.Default().Hook()
	if !h.Reserved("whatsapp") || !h.Reserved("user_module") || h.Reserved("module") {
		t.Fatal("reserved kinds")
	}
	if err := h.ValidateWindow(&canvassync.Ref{Type: "module_page", ID: "studio:queue"}, props("/studio/queue")); err != nil {
		t.Fatal(err)
	}
	if err := h.ValidateWindow(&canvassync.Ref{Type: "module_page", ID: "studio:chat"}, props("/settings")); err == nil {
		t.Fatal("/settings in a studio:chat window was accepted")
	}
	if err := h.ValidateWindow(nil, props("/studio")); err == nil {
		t.Fatal("nil ref accepted")
	}
}
