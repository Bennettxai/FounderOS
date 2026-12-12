package miosa

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The P6 client methods (M06 §6.1): rename and import tagging, auto-stop,
// resize with a recreate, the untyped catalogue reads, the interactive exec
// stream and webhook registration. Shapes are UNVERIFIED until a live call
// records them (SPEC §13.1); decoding stays tolerant.

// ResizeSandboxInput is PATCH /sandboxes/:id/resources. Restart asks MIOSA to
// make a new copy from the disk when it can't change size live.
type ResizeSandboxInput struct {
	CPUCount int  `json:"cpu_count"`
	MemoryMB int  `json:"memory_mb"`
	Restart  bool `json:"restart,omitempty"`
}

// ResizeResult is a resize's outcome. Restarted means MIOSA made a new copy:
// NewID is the copy FounderOS follows, and the source stays paused.
type ResizeResult struct {
	Restarted bool
	NewID     string
	SourceID  string
	Usage     SandboxUsage
}

// NeedsRestart reports a resize refused because the size can't change live
// (409 RESIZE_REQUIRES_RESTART, or a body with requires_restart).
func NeedsRestart(err error) bool {
	var me *Error
	return errors.As(err, &me) && (strings.EqualFold(me.Code, "RESIZE_REQUIRES_RESTART") ||
		strings.Contains(strings.ToLower(me.Message), "requires_restart"))
}

// ErrNeedsRestart is the in-band form of NeedsRestart (a 2xx body that says
// requires_restart).
var ErrNeedsRestart = &Error{Status: http.StatusConflict, Code: "RESIZE_REQUIRES_RESTART", Message: "The size can't change while it runs."}

// ResizeSandboxWith resizes a sandbox, optionally letting MIOSA recreate it.
func (c *REST) ResizeSandboxWith(ctx context.Context, id string, in ResizeSandboxInput, idemKey string) (ResizeResult, error) {
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPatch, "/sandboxes/"+esc(id)+"/resources", in, idemKey, &raw); err != nil {
		return ResizeResult{}, err
	}
	var body struct {
		RequiresRestart bool            `json:"requires_restart"`
		Restarted       bool            `json:"restarted"`
		NewSandboxID    string          `json:"new_sandbox_id"`
		NewSandbox      *Sandbox        `json:"new_sandbox"`
		SourceSandbox   *Sandbox        `json:"source_sandbox"`
		Data            json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(raw, &body)
	if body.RequiresRestart && !in.Restart {
		return ResizeResult{}, platformError(ErrNeedsRestart)
	}
	out := ResizeResult{Restarted: body.Restarted, NewID: body.NewSandboxID, SourceID: id}
	if body.NewSandbox != nil && body.NewSandbox.ID != "" {
		out.NewID = body.NewSandbox.ID
	}
	if body.SourceSandbox != nil && body.SourceSandbox.ID != "" {
		out.SourceID = body.SourceSandbox.ID
	}
	if out.NewID != "" && out.NewID != id {
		out.Restarted = true
	}
	_ = decodeOne(raw, &out.Usage)
	return out, nil
}

// UpdateComputer renames a computer or replaces its metadata (import tagging).
func (c *REST) UpdateComputer(ctx context.Context, id string, name *string, metadata map[string]string) (Computer, error) {
	body := map[string]any{}
	if name != nil {
		body["name"] = *name
	}
	if metadata != nil {
		body["metadata"] = metadata
	}
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPatch, "/computers/"+esc(id), body, "", &raw); err != nil {
		return Computer{}, err
	}
	var v Computer
	if len(raw) == 0 {
		return v, nil
	}
	return v, decodeOne(raw, &v)
}

// UpdateSandbox replaces a sandbox's metadata (import tagging). The route is
// UNVERIFIED: research/05 lists no sandbox update; the fake serves it.
func (c *REST) UpdateSandbox(ctx context.Context, id string, metadata map[string]string) (Sandbox, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPatch, "/sandboxes/"+esc(id), map[string]any{"metadata": metadata}, "", &raw); err != nil {
		return Sandbox{}, err
	}
	var v Sandbox
	if len(raw) == 0 {
		return v, nil
	}
	return v, decodeOne(raw, &v)
}

// GetAutoStop reads a computer's idle auto-stop in seconds (0 = off).
func (c *REST) GetAutoStop(ctx context.Context, id string) (int, error) {
	var v struct {
		Seconds int `json:"seconds"`
	}
	err := c.getOne(ctx, "/computers/"+esc(id)+"/auto-stop", &v)
	return v.Seconds, err
}

// SetAutoStop sets a computer's idle auto-stop (0 disables it). What MIOSA
// counts as idle is UNVERIFIED.
func (c *REST) SetAutoStop(ctx context.Context, id string, seconds int) error {
	return c.do(ctx, http.MethodPatch, "/computers/"+esc(id)+"/auto-stop", map[string]int{"seconds": seconds}, "", nil)
}

// Sizes, Pricing and Templates are untyped in the SDK: the raw body, parsed
// by the caller or ignored, never guessed.
func (c *REST) Sizes(ctx context.Context) (json.RawMessage, error) {
	return c.raw(ctx, "/compute/sizes")
}

func (c *REST) Pricing(ctx context.Context) (json.RawMessage, error) {
	return c.raw(ctx, "/compute/pricing")
}

func (c *REST) Templates(ctx context.Context) (json.RawMessage, error) {
	return c.raw(ctx, "/templates")
}

func (c *REST) raw(ctx context.Context, path string) (json.RawMessage, error) {
	var raw json.RawMessage
	err := c.do(ctx, http.MethodGet, path, nil, "", &raw)
	return raw, err
}

// RegisterWebhook registers this install's receiver once (M06 §6.6). The
// event names and the signature scheme are UNVERIFIED (research/05 §3.6).
func (c *REST) RegisterWebhook(ctx context.Context, hookURL string, events []string, secret, idemKey string) error {
	if idemKey == "" {
		idemKey = NewIdempotencyKey()
	}
	return c.do(ctx, http.MethodPost, "/webhooks", map[string]any{"url": hookURL, "events": events, "secret": secret, "idempotencyKey": idemKey}, idemKey, nil)
}

// ---- the interactive exec stream ----

// ExecFrame is one frame of the exec stream, in both directions. Clients
// send stdin, resize and close; the machine side sends stdout, stderr, exit,
// error and close.
type ExecFrame struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
	Rows int    `json:"rows,omitempty"`
	Cols int    `json:"cols,omitempty"`
	Code *int   `json:"code,omitempty"`
}

// ExecConn is an open exec stream.
type ExecConn interface {
	Send(ExecFrame) error
	Recv() (ExecFrame, error)
	Close() error
}

// ExecSubprotocol is MIOSA's exec stream subprotocol (M06 §6.1).
const ExecSubprotocol = "miosa-exec-v1"

// ExecStream opens the interactive shell on a computer: a WebSocket with the
// key in the Authorization header, so it never reaches the browser. A
// sandbox has no stream in the SDK; its shell runs line by line over exec.
func (c *REST) ExecStream(ctx context.Context, kind, id string) (ExecConn, error) {
	if c.key == "" {
		return nil, platform.NotConfigured("MIOSA (FOS_MIOSA_API_KEY)", "/connections#miosa")
	}
	run := func(ctx context.Context, cmd string) (ExecResult, error) { return c.SandboxExec(ctx, id, cmd, 600) }
	if kind != "sandbox" {
		run = func(ctx context.Context, cmd string) (ExecResult, error) { return c.Exec(ctx, id, cmd, 600) }
	}
	if c.fake || kind == "sandbox" {
		return NewLineConn(ctx, run), nil
	}
	u, err := url.Parse(c.base + "/computers/" + esc(id) + "/exec/stream")
	if err != nil {
		return nil, err
	}
	u.Scheme = map[string]string{"https": "wss", "http": "ws"}[u.Scheme]
	h := http.Header{}
	h.Set("Authorization", "Bearer "+c.key)
	dialer := websocket.Dialer{Subprotocols: []string{ExecSubprotocol}, HandshakeTimeout: 30 * time.Second, NetDialContext: platform.DialContext}
	ws, resp, err := dialer.DialContext(ctx, u.String(), h)
	if err != nil {
		if resp != nil {
			return nil, platformError(&Error{Status: resp.StatusCode, Message: "the exec stream was refused"})
		}
		return nil, platform.UpstreamFailed("MIOSA", err)
	}
	return &wsConn{ws: ws}, nil
}

type wsConn struct {
	ws *websocket.Conn
	mu sync.Mutex
}

func (w *wsConn) Send(f ExecFrame) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.ws.WriteJSON(f)
}

func (w *wsConn) Recv() (ExecFrame, error) {
	var f ExecFrame
	err := w.ws.ReadJSON(&f)
	return f, err
}

func (w *wsConn) Close() error { return w.ws.Close() }

// lineConn is a shell that runs each stdin line as one command over exec
// (sandboxes, and the fake), with the terminal semantics an interactive
// terminal expects from a PTY (W13-14): it echoes what is typed, handles
// Backspace, Ctrl-C and Ctrl-U, prints a prompt, keeps the window size a
// resize frame sets (`stty size` answers it), and sends output with CRLF line
// ends. Escape sequences (arrows, function keys) aren't echoed. The line
// "exit" ends it with an exit frame.
type lineConn struct {
	ctx    context.Context
	cancel context.CancelFunc
	run    func(context.Context, string) (ExecResult, error)
	out    chan ExecFrame
	mu     sync.Mutex
	line   []rune
	esc    int // >0 while inside an escape sequence
	rows   int
	cols   int
	closed bool
	queue  chan string
}

// Prompt is the line shell's prompt.
const Prompt = "$ "

// NewLineConn builds a line-mode exec stream over run.
func NewLineConn(ctx context.Context, run func(context.Context, string) (ExecResult, error)) ExecConn {
	ctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	l := &lineConn{ctx: ctx, cancel: cancel, run: run, out: make(chan ExecFrame, 256), rows: 24, cols: 80, queue: make(chan string, 32)}
	l.emit(ExecFrame{Type: "stdout", Data: Prompt})
	go l.loop()
	return l
}

func (l *lineConn) emit(f ExecFrame) {
	select {
	case l.out <- f:
	case <-l.ctx.Done():
	}
}

// crlf turns bare LF line ends into CRLF, as a PTY's output does.
func crlf(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.ReplaceAll(s, "\n", "\r\n")
}

// Size is the window size the last resize frame set.
func (l *lineConn) Size() (rows, cols int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.rows, l.cols
}

func (l *lineConn) Send(f ExecFrame) error {
	switch f.Type {
	case "close":
		return l.Close()
	case "resize":
		if f.Rows > 0 && f.Cols > 0 && f.Rows <= 1000 && f.Cols <= 1000 {
			l.mu.Lock()
			l.rows, l.cols = f.Rows, f.Cols
			l.mu.Unlock()
		}
		return nil
	case "stdin":
	default:
		return fmt.Errorf("unknown frame type %q", f.Type)
	}
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return errors.New("exec stream closed")
	}
	var echo strings.Builder
	var lines []string
	for _, r := range f.Data {
		if l.esc > 0 { // skip an escape sequence: ESC [ ... final byte
			if l.esc == 1 && (r == '[' || r == 'O') {
				l.esc = 2
				continue
			}
			if l.esc == 1 || (r >= 0x40 && r <= 0x7e) {
				l.esc = 0
			}
			continue
		}
		switch {
		case r == 0x1b:
			l.esc = 1
		case r == '\r' || r == '\n':
			echo.WriteString("\r\n")
			lines = append(lines, string(l.line))
			l.line = l.line[:0]
		case r == 0x7f || r == 0x08:
			if n := len(l.line); n > 0 {
				l.line = l.line[:n-1]
				echo.WriteString("\b \b")
			}
		case r == 0x03: // Ctrl-C
			l.line = l.line[:0]
			echo.WriteString("^C\r\n" + Prompt)
		case r == 0x15: // Ctrl-U
			for range l.line {
				echo.WriteString("\b \b")
			}
			l.line = l.line[:0]
		case r == '\t' || r < 0x20:
			// no completion and no other control keys in a line shell
		default:
			l.line = append(l.line, r)
			echo.WriteRune(r)
		}
	}
	l.mu.Unlock()
	if echo.Len() > 0 {
		l.emit(ExecFrame{Type: "stdout", Data: echo.String()})
	}
	for _, line := range lines {
		select {
		case l.queue <- line:
		case <-l.ctx.Done():
			return errors.New("exec stream closed")
		}
	}
	return nil
}

// loop runs queued lines one at a time, so output keeps the order typed.
func (l *lineConn) loop() {
	for {
		var line string
		select {
		case line = <-l.queue:
		case <-l.ctx.Done():
			return
		}
		cmd := strings.TrimSpace(line)
		switch {
		case cmd == "":
		case cmd == "exit":
			zero := 0
			l.emit(ExecFrame{Type: "exit", Code: &zero})
			l.emit(ExecFrame{Type: "close"})
			return
		case cmd == "stty size":
			rows, cols := l.Size()
			l.emit(ExecFrame{Type: "stdout", Data: fmt.Sprintf("%d %d\r\n", rows, cols)})
		default:
			r, err := l.run(l.ctx, cmd)
			if err != nil {
				l.emit(ExecFrame{Type: "error", Data: ScrubVendor(platform.AsError(err).Message)})
				break
			}
			if out := r.Text(); out != "" {
				l.emit(ExecFrame{Type: "stdout", Data: crlf(out)})
			}
			if r.Stderr != "" {
				l.emit(ExecFrame{Type: "stderr", Data: crlf(r.Stderr)})
			}
			if r.ExitCode != 0 {
				l.emit(ExecFrame{Type: "stderr", Data: fmt.Sprintf("exit %d\r\n", r.ExitCode)})
			}
		}
		l.emit(ExecFrame{Type: "stdout", Data: Prompt})
	}
}

func (l *lineConn) Recv() (ExecFrame, error) {
	select {
	case f, ok := <-l.out:
		if !ok {
			return ExecFrame{}, errors.New("exec stream closed")
		}
		return f, nil
	case <-l.ctx.Done():
		return ExecFrame{}, errors.New("exec stream closed")
	}
}

func (l *lineConn) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.closed {
		l.closed = true
		l.cancel()
	}
	return nil
}
