package terminals

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// The HarnessBridge transport (CR68, T-54). In local operator mode Electron
// main keeps one WebSocket to Go at /api/v1/fos/local/harness/ws on
// loopback, authenticated with the session of the install operator and
// FOS_OPERATOR_SECRET (2.1 CR4). Bridge implements A's HarnessBridge over it
// (Launch, Prompt, Watch, Stop); the daemon does the work in Electron main.
// Without a connected Electron, Available answers operator_only. The route
// exists only in the local build (bridge_local.go); the hosted build has no
// route and no connection, so the bridge is never available there.
//
// Wire format (JSON text frames):
//
//	Go -> main:  {t:"req", id, op:"launch"|"prompt"|"stop", workspace_id, ...}
//	             {t:"ping"}
//	main -> Go:  {t:"hello", v:1}
//	             {t:"res", id, ok, session_id?, error?:{code, message}}
//	             {t:"state", session_id, state:"started"|"waiting"|"exited", code?}
//	             {t:"pong"}
//
// A prompt rides only inside a launch or prompt request's own field; the
// bridge never logs it.

// BridgeVersion is the wire version in hello.
const BridgeVersion = 1

// BridgePath is the socket's path.
const BridgePath = "/api/v1/fos/local/harness/ws"

// ReasonOperatorOnly is Available's answer when no Electron is connected
// (A §3.8, CR68).
const ReasonOperatorOnly = "operator_only"

// Initiator is who asked for a launch. A guest, or a run whose root prompt
// carries a guest's text, is refused at T's boundary whatever asked (T-35,
// S H7).
type Initiator struct {
	Kind      string `json:"kind"` // owner, dispatch, guest
	RunID     string `json:"run_id,omitempty"`
	GuestText bool   `json:"guest_text,omitempty"`
}

// LaunchRequest is HarnessBridge.Launch's argument.
type LaunchRequest struct {
	TermWorkspaceID uuid.UUID `json:"term_workspace_id"`
	PresetID        uuid.UUID `json:"preset_id"`
	Prompt          string    `json:"prompt,omitempty"`
	Initiator       Initiator `json:"initiator"`
}

// WatchEvent is one state change of a harness session.
type WatchEvent struct {
	SessionID uuid.UUID `json:"session_id"`
	State     string    `json:"state"` // started, waiting, exited
	Code      *int      `json:"code,omitempty"`
}

// HarnessBridge is A's interface (A §3.8), implemented by Bridge.
type HarnessBridge interface {
	Available(ctx context.Context) (bool, string)
	Launch(ctx context.Context, r LaunchRequest) (uuid.UUID, error)
	Prompt(ctx context.Context, session uuid.UUID, text string) error
	Watch(ctx context.Context, session uuid.UUID) (<-chan WatchEvent, func(), error)
	Stop(ctx context.Context, session uuid.UUID) error
}

var (
	// ErrGuestRooted refuses a guest's launch, or a run carrying a guest's text.
	ErrGuestRooted = platform.Forbidden("guest", "A request that carries a guest's words never starts anything on this Mac.")
	// ErrBridgeDown is a call made while no Electron is connected.
	ErrBridgeDown = platform.Forbidden(ReasonOperatorOnly, "Local harnesses run only in the FounderOS app on this Mac, in local operator mode.")
)

// BridgeTimeout bounds one request's round trip.
var BridgeTimeout = 30 * time.Second

type bridgeMsg struct {
	T           string          `json:"t"`
	ID          string          `json:"id,omitempty"`
	Op          string          `json:"op,omitempty"`
	WorkspaceID string          `json:"workspace_id,omitempty"`
	SessionID   string          `json:"session_id,omitempty"`
	Launch      *LaunchRequest  `json:"launch,omitempty"`
	Text        string          `json:"text,omitempty"`
	OK          bool            `json:"ok,omitempty"`
	State       string          `json:"state,omitempty"`
	Code        *int            `json:"code,omitempty"`
	V           int             `json:"v,omitempty"`
	Error       *bridgeErr      `json:"error,omitempty"`
	Raw         json.RawMessage `json:"-"`
}

type bridgeErr struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Bridge is the Go end of the socket.
type Bridge struct {
	s *Service

	mu      sync.Mutex
	conn    *websocket.Conn
	wmu     sync.Mutex
	pending map[string]chan bridgeMsg
	watches map[uuid.UUID]map[chan WatchEvent]struct{}
}

func newBridge(s *Service) *Bridge {
	return &Bridge{s: s, pending: map[string]chan bridgeMsg{}, watches: map[uuid.UUID]map[chan WatchEvent]struct{}{}}
}

// Bridge returns the service's HarnessBridge.
func (s *Service) Bridge() *Bridge { return s.bridge }

var _ HarnessBridge = (*Bridge)(nil)

// Available reports whether an Electron main is connected.
func (b *Bridge) Available(context.Context) (bool, string) {
	if on, _ := security.HarnessesOn(); !on { // S-H-09: S's one answer (S §3 H7)
		return false, ReasonOperatorOnly
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.conn == nil {
		return false, ReasonOperatorOnly
	}
	return true, ""
}

// attach makes ws the one connection, closing any earlier one, and serves it
// until it closes.
func (b *Bridge) attach(ws *websocket.Conn) {
	b.mu.Lock()
	old := b.conn
	b.conn = ws
	b.mu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	defer func() {
		b.mu.Lock()
		if b.conn == ws {
			b.conn = nil
			for id, ch := range b.pending {
				close(ch)
				delete(b.pending, id)
			}
		}
		b.mu.Unlock()
		_ = ws.Close()
	}()
	ws.SetReadLimit(64 << 10)
	for {
		var m bridgeMsg
		if err := ws.ReadJSON(&m); err != nil {
			return
		}
		switch m.T {
		case "res":
			b.mu.Lock()
			ch := b.pending[m.ID]
			delete(b.pending, m.ID)
			b.mu.Unlock()
			if ch != nil {
				ch <- m
			}
		case "state":
			id, err := uuid.Parse(m.SessionID)
			if err != nil {
				continue
			}
			b.mu.Lock()
			for ch := range b.watches[id] {
				select {
				case ch <- WatchEvent{SessionID: id, State: m.State, Code: m.Code}:
				default:
				}
			}
			b.mu.Unlock()
		case "ping":
			b.write(ws, bridgeMsg{T: "pong"})
		}
	}
}

func (b *Bridge) write(ws *websocket.Conn, m bridgeMsg) error {
	b.wmu.Lock()
	defer b.wmu.Unlock()
	_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return ws.WriteJSON(m)
}

// call sends one request and waits for its answer.
func (b *Bridge) call(ctx context.Context, m bridgeMsg) (bridgeMsg, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return bridgeMsg{}, platform.ErrNoScope
	}
	if sc.Demo {
		return bridgeMsg{}, errDemo
	}
	if on, _ := security.HarnessesOn(); !on { // S-H-09: S's one answer (S §3 H7)
		return bridgeMsg{}, ErrBridgeDown
	}
	b.mu.Lock()
	ws := b.conn
	if ws == nil {
		b.mu.Unlock()
		return bridgeMsg{}, ErrBridgeDown
	}
	m.T, m.ID, m.WorkspaceID = "req", newID().String(), sc.WorkspaceID.String()
	ch := make(chan bridgeMsg, 1)
	b.pending[m.ID] = ch
	b.mu.Unlock()
	if err := b.write(ws, m); err != nil {
		b.mu.Lock()
		delete(b.pending, m.ID)
		b.mu.Unlock()
		return bridgeMsg{}, ErrBridgeDown
	}
	t := time.NewTimer(BridgeTimeout)
	defer t.Stop()
	select {
	case r, ok := <-ch:
		if !ok {
			return bridgeMsg{}, ErrBridgeDown
		}
		if !r.OK {
			code, msg := "refused", "The FounderOS app on this Mac refused that."
			if r.Error != nil && r.Error.Code != "" {
				code, msg = r.Error.Code, r.Error.Message
			}
			return r, platform.Forbidden(code, msg)
		}
		return r, nil
	case <-t.C:
		b.mu.Lock()
		delete(b.pending, m.ID)
		b.mu.Unlock()
		return bridgeMsg{}, platform.Errf(504, "timeout", "The FounderOS app on this Mac didn't answer in time.")
	case <-ctx.Done():
		b.mu.Lock()
		delete(b.pending, m.ID)
		b.mu.Unlock()
		return bridgeMsg{}, ctx.Err()
	}
}

// Launch starts a preset in a terminal workspace. Guest-rooted requests are
// refused here, before anything is sent (T-35).
func (b *Bridge) Launch(ctx context.Context, r LaunchRequest) (uuid.UUID, error) {
	if r.Initiator.Kind == "guest" || r.Initiator.GuestText {
		return uuid.Nil, ErrGuestRooted
	}
	if r.Initiator.Kind != "owner" && r.Initiator.Kind != "dispatch" {
		return uuid.Nil, invalid("A launch names who asked: owner or dispatch.")
	}
	res, err := b.call(ctx, bridgeMsg{Op: "launch", Launch: &r})
	if err != nil {
		return uuid.Nil, err
	}
	id, err := uuid.Parse(res.SessionID)
	if err != nil {
		return uuid.Nil, errors.New("bridge: launch answered no session id")
	}
	return id, nil
}

// Prompt sends text to a waiting harness session.
func (b *Bridge) Prompt(ctx context.Context, session uuid.UUID, text string) error {
	_, err := b.call(ctx, bridgeMsg{Op: "prompt", SessionID: session.String(), Text: text})
	return err
}

// Stop stops a harness session.
func (b *Bridge) Stop(ctx context.Context, session uuid.UUID) error {
	_, err := b.call(ctx, bridgeMsg{Op: "stop", SessionID: session.String()})
	return err
}

// Watch delivers a session's state changes until the returned func is called.
func (b *Bridge) Watch(_ context.Context, session uuid.UUID) (<-chan WatchEvent, func(), error) {
	ch := make(chan WatchEvent, 16)
	b.mu.Lock()
	if b.watches[session] == nil {
		b.watches[session] = map[chan WatchEvent]struct{}{}
	}
	b.watches[session][ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		delete(b.watches[session], ch)
		if len(b.watches[session]) == 0 {
			delete(b.watches, session)
		}
		b.mu.Unlock()
	}, nil
}
