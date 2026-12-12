package terminals

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
)

// ScriptedLine is one line the scripted terminal answers, with its output.
type ScriptedLine struct {
	Line   string `json:"line"`
	Output string `json:"output"`
}

// Scripted is GET /terminals/scripted: the demo workspace's terminal (T-48,
// T §3.5). Where the host terminal slug resolves to its fake (a demo
// workspace, W12-29), the Terminals page draws terminal.Scripted's fixed
// transcript instead of a shell: no daemon session, no process, nothing
// read. Unknown lines get UnknownOutput with the command's name.
type Scripted struct {
	Prompt  string         `json:"prompt"`
	Lines   []ScriptedLine `json:"lines"`
	Unknown string         `json:"unknown"`
}

// scripted answers the transcript only where the slug resolves to the fake;
// anywhere this Mac's shell is the real client it's not_found, so the page
// never draws a pretend terminal over a real one.
func (h *handlers) scripted(c *gin.Context) {
	fake, ok := h.s.d.Clients.Resolve(c.Request.Context(), terminal.Slug).(terminal.Scripted)
	if !ok {
		platform.Fail(c, platform.NotFound())
		return
	}
	out := Scripted{Prompt: terminal.Prompt, Lines: []ScriptedLine{}, Unknown: fake.Run("{command}")}
	for _, l := range fake.Commands() {
		out.Lines = append(out.Lines, ScriptedLine{Line: l, Output: fake.Run(l)})
	}
	c.JSON(http.StatusOK, out)
}
