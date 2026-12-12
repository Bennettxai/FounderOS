package terminal

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/security/origins"
	"github.com/rhl/businessos-backend/internal/logging"
)

// originPolicy is the WebSocket Origin rule (FounderOS W01-SEC-07b): the
// request's own host and ALLOWED_ORIGINS always; the exact web and desktop
// ports on loopback in development only. It replaced a hardcoded list and a
// localhost 3000-5999 range that held in every environment. The terminal
// handler sets it from config at start; until then it is read from env.
var originPolicy atomic.Pointer[origins.Policy]

// SetOriginPolicy installs the Origin rule for terminal WebSockets.
func SetOriginPolicy(p origins.Policy) { originPolicy.Store(&p) }

func currentOriginPolicy() origins.Policy {
	if p := originPolicy.Load(); p != nil {
		return *p
	}
	return origins.FromEnv(os.Getenv)
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin:     checkWebSocketOrigin,
}

// MaxMessageSize sets the maximum message size for WebSocket connections
const MaxMessageSize = 16384 // 16KB

// checkWebSocketOrigin validates the origin of WebSocket connections
// This prevents Cross-Site WebSocket Hijacking (CSWSH) attacks
func checkWebSocketOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	maskedIP := logging.MaskIP(remoteHost(r))

	if origin == "" {
		// Log security event - missing origin header
		logging.Security("WebSocket connection denied - missing Origin header from %s", maskedIP)
		return false
	}
	if currentOriginPolicy().Allow(origin, r.Host) {
		return true
	}
	logging.Security("WebSocket connection denied - unauthorized origin from %s", maskedIP)
	return false
}

// remoteHost is the TCP peer, for log lines only. The client IP used for
// session binding comes from gin's trusted-proxy aware ClientIP (W01-SEC-02d)
// and is passed in by the handler.
func remoteHost(r *http.Request) string {
	if h, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return h
	}
	return r.RemoteAddr
}

// allowedShells is the set of shell binaries permitted for terminal sessions.
// Prevents arbitrary binary execution via the ?shell= WebSocket parameter.
var allowedShells = map[string]bool{
	"zsh":  true,
	"bash": true,
	"sh":   true,
	"fish": true,
}

// sanitizeShell validates the requested shell against the allowlist.
// Returns the shell name if allowed, empty string to fall back to auto-detect.
func sanitizeShell(requested string) string {
	if requested == "" {
		return ""
	}
	base := filepath.Base(requested)
	if allowedShells[base] {
		return base
	}
	logging.Security("Terminal shell rejected - not in allowlist: %s", requested)
	return ""
}

// sanitizeWorkingDir validates the requested working directory.
// Returns the path if it is safe, or empty string to fall back to home directory.
func sanitizeWorkingDir(requested string) string {
	if requested == "" {
		return ""
	}
	// Reject path traversal
	if strings.Contains(requested, "..") {
		logging.Security("Terminal cwd rejected - path traversal detected: %s", requested)
		return ""
	}
	// Must be absolute
	if !filepath.IsAbs(requested) {
		logging.Security("Terminal cwd rejected - relative path not allowed: %s", requested)
		return ""
	}
	return requested
}

// WebSocketHandler handles terminal WebSocket connections
type WebSocketHandler struct {
	manager *Manager
}

// NewWebSocketHandler creates a new WebSocket handler
func NewWebSocketHandler(manager *Manager) *WebSocketHandler {
	return &WebSocketHandler{
		manager: manager,
	}
}

// HandleConnection handles a WebSocket terminal connection
// clientIP is gin's c.ClientIP(): the rightmost hop that isn't a trusted proxy
// (FOS_TRUSTED_PROXIES), never a raw forwarded header (W01-SEC-02d).
func (h *WebSocketHandler) HandleConnection(w http.ResponseWriter, r *http.Request, userID, clientIP string) {
	logging.Info("[Terminal] HandleConnection starting for user: %s", logging.MaskSessionID(userID))

	// Check connection limit before upgrading
	rateLimiter := GetRateLimiter()
	if !rateLimiter.AddConnection(userID) {
		HTTP429Handler(w, "Too many concurrent connections")
		return
	}

	// Upgrade to WebSocket
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		logging.Error("[Terminal] Failed to upgrade WebSocket connection: %v", err)
		rateLimiter.RemoveConnection(userID)
		return
	}

	// Set message size limit (prevents DoS via large frames)
	conn.SetReadLimit(MaxMessageSize)

	logging.Debug("[Terminal] WebSocket upgraded successfully")
	defer func() {
		conn.Close()
		rateLimiter.RemoveConnection(userID)
	}()

	// Parse query parameters for terminal configuration
	query := r.URL.Query()
	cols := parseIntParam(query.Get("cols"), 80)
	rows := parseIntParam(query.Get("rows"), 24)
	// Validate shell against allowlist and reject arbitrary binary paths.
	// Empty result means getShellPath will auto-detect (zsh on macOS, bash on Linux).
	shell := sanitizeShell(query.Get("shell"))
	// Validate cwd and reject relative paths and path traversal attempts.
	workingDir := sanitizeWorkingDir(query.Get("cwd"))
	environmentMode := query.Get("environment_mode")
	logging.Debug("[Terminal] Config: cols=%d, rows=%d, shell=%s", cols, rows, shell)

	// Create terminal session with security binding
	session, err := h.manager.CreateSession(userID, cols, rows, shell, workingDir, environmentMode, clientIP)
	if err != nil {
		logging.Error("[Terminal] CreateSession error: %v", err)
		h.sendError(conn, err.Error())
		return
	}
	maskedSessionID := logging.MaskSessionID(session.ID)
	maskedUserID := logging.MaskSessionID(userID)
	logging.Info("[Terminal] Session created: %s for user %s", maskedSessionID, maskedUserID)
	defer h.manager.CloseSession(session.ID)

	// Send connected status with session ID
	h.sendStatus(conn, "connected", map[string]interface{}{
		"session_id":    session.ID,
		"cols":          cols,
		"rows":          rows,
		"shell":         shell,
		"containerized": session.IsContainerized(),
	})

	// Send welcome banner via WebSocket (not PTY!)
	banner := GetWelcomeBanner()
	h.sendOutput(conn, session.ID, banner)

	// Start bi-directional streaming
	errChan := make(chan error, 2)

	// Read from WebSocket, write to PTY or Docker (user input)
	go h.handleInput(conn, session, errChan)

	// Read from PTY or Docker, write to WebSocket (terminal output)
	go h.handleOutput(conn, session, errChan)

	// Wait for error or disconnect
	err = <-errChan
	if err != nil && err != io.EOF {
		logging.Info("Terminal session %s ended: %v", logging.MaskSessionID(session.ID), err)
	}
}

// inputSink is where one client message's effects go: the shell, the client,
// or the session. The live sink writes to the PTY or container; tests use a
// fake one.
type inputSink interface {
	writeShell(p []byte) error
	sendError(msg string)
	resize(cols, rows int)
	touch()
}

// typoGuardMessage is what the client sees when the typo guard holds an
// input. It says plainly what the guard is (W01-LOG-03).
func typoGuardMessage(reason string) string {
	return "Typo guard held this paste (" + reason + "). It is a guard against mistakes, not a security control; run it in parts if you meant it."
}

// handleInputMessage is the whole input path for one client message: rate
// limit, the typo guard, then the shell. It logs nothing about the input's
// content, ever (W01-LOG-01): terminal input carries passwords, tokens and
// export lines. Only a write error is returned, which ends the session.
func handleInputMessage(message []byte, userID string, sanitizer *InputSanitizer, rateLimiter *RateLimiter, out inputSink) error {
	if rateLimiter != nil && !rateLimiter.AllowMessage(userID) {
		logging.Security("Rate limit exceeded for user %s", logging.MaskSessionID(userID))
		out.sendError("Rate limit exceeded - please slow down")
		return nil // don't end the session, skip this message
	}

	var msg TerminalMessage
	if err := json.Unmarshal(message, &msg); err != nil {
		// Not JSON: raw input.
		input, ok := guardInput(string(message), userID, sanitizer, out)
		if !ok {
			return nil
		}
		return out.writeShell([]byte(input))
	}

	switch msg.Type {
	case MsgTypeInput:
		input, ok := guardInput(msg.Data, userID, sanitizer, out)
		if !ok {
			return nil
		}
		if err := out.writeShell([]byte(input)); err != nil {
			return err
		}
		out.touch()

	case MsgTypeResize:
		var resizeData ResizeData
		if err := json.Unmarshal([]byte(msg.Data), &resizeData); err == nil {
			out.resize(resizeData.Cols, resizeData.Rows)
		}

	case MsgTypeHeartbeat:
		out.touch()
	}
	return nil
}

// guardInput runs the typo guard. It returns the input to send, or false when
// the guard held it (the client has been told why).
func guardInput(input, userID string, sanitizer *InputSanitizer, out inputSink) (string, bool) {
	if QuickValidate(input) || sanitizer == nil {
		return input, true
	}
	result := sanitizer.ValidateInput(input, userID)
	if result.Blocked {
		out.sendError(typoGuardMessage(result.Reason))
		return "", false
	}
	return result.Sanitized, true
}

// liveSink sends a session's input to its PTY or container.
type liveSink struct {
	h       *WebSocketHandler
	conn    *websocket.Conn
	session *Session
}

func (l liveSink) writeShell(p []byte) error {
	if l.session.IsContainerized() {
		_, err := l.session.ExecConn.Conn.Write(p)
		return err
	}
	_, err := WritePTY(l.session, p)
	return err
}

func (l liveSink) sendError(msg string) { l.h.sendError(l.conn, msg) }
func (l liveSink) resize(cols, rows int) {
	l.h.manager.ResizeSession(l.session.ID, cols, rows)
}
func (l liveSink) touch() { l.h.manager.UpdateActivity(l.session.ID) }

// handleInput reads from WebSocket and writes to PTY or Docker container
func (h *WebSocketHandler) handleInput(conn *websocket.Conn, session *Session, errChan chan error) {
	// Get sanitizer and rate limiter instances (singleton, thread-safe)
	sanitizer := GetSanitizer()
	rateLimiter := GetRateLimiter()
	sink := liveSink{h: h, conn: conn, session: session}

	for {
		_, message, err := conn.ReadMessage()
		if err != nil {
			errChan <- err
			return
		}
		if err := handleInputMessage(message, session.UserID, sanitizer, rateLimiter, sink); err != nil {
			errChan <- err
			return
		}
	}
}

// handleOutput reads from PTY or Docker container and writes to WebSocket
func (h *WebSocketHandler) handleOutput(conn *websocket.Conn, session *Session, errChan chan error) {
	buffer := make([]byte, 4096)

	for {
		var n int
		var err error

		if session.IsContainerized() {
			// Read from Docker container exec connection
			n, err = session.ExecConn.Reader.Read(buffer)
		} else {
			// Read from local PTY
			n, err = ReadPTY(session, buffer)
		}

		if err != nil {
			errChan <- err
			return
		}

		if n > 0 {
			// Send output to client
			msg := TerminalMessage{
				Type:      MsgTypeOutput,
				SessionID: session.ID,
				Data:      string(buffer[:n]),
			}

			msgBytes, _ := json.Marshal(msg)
			if err := conn.WriteMessage(websocket.TextMessage, msgBytes); err != nil {
				errChan <- err
				return
			}
		}
	}
}

// sendError sends an error message to the client
func (h *WebSocketHandler) sendError(conn *websocket.Conn, message string) {
	msg := TerminalMessage{
		Type: MsgTypeError,
		Data: message,
	}
	msgBytes, _ := json.Marshal(msg)
	conn.WriteMessage(websocket.TextMessage, msgBytes)
}

// sendOutput sends output data to the client
func (h *WebSocketHandler) sendOutput(conn *websocket.Conn, sessionID string, data string) {
	msg := TerminalMessage{
		Type:      MsgTypeOutput,
		SessionID: sessionID,
		Data:      data,
	}
	msgBytes, _ := json.Marshal(msg)
	if err := conn.WriteMessage(websocket.TextMessage, msgBytes); err != nil {
		logging.Error("[Terminal] ERROR writing output message: %v", err)
	}
}

// sendStatus sends a status message to the client
func (h *WebSocketHandler) sendStatus(conn *websocket.Conn, status string, metadata map[string]interface{}) {
	msg := TerminalMessage{
		Type:     MsgTypeStatus,
		Data:     status,
		Metadata: logging.SafeLogFields(metadata),
	}
	msgBytes, _ := json.Marshal(msg)
	logging.Debug("[Terminal] Sending status: %s", status)
	if err := conn.WriteMessage(websocket.TextMessage, msgBytes); err != nil {
		logging.Error("[Terminal] ERROR writing status message: %v", err)
	}
}

// parseIntParam parses an integer from string with default value
func parseIntParam(s string, defaultVal int) int {
	if s == "" {
		return defaultVal
	}
	val, err := strconv.Atoi(s)
	if err != nil {
		return defaultVal
	}
	return val
}

// SetPongHandler sets up WebSocket keep-alive
func SetupKeepAlive(conn *websocket.Conn) {
	conn.SetReadDeadline(time.Now().Add(60 * time.Second))
	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		return nil
	})
}
