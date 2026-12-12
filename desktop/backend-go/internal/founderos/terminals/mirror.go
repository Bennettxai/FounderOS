package terminals

import (
	"context"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security/origins"
)

// The terminal_cloud view mirror (§3.11, D48, T-40). A cloud session's exec
// stream is relayed by M06's relay; one read-only tee there (compute's
// SetExecSessions) hands every output frame to this hub, which keeps the
// last 64 KB per session and fans frames out to mirror sockets. A mirror
// gets snapshot, output and exit, and nothing else: it has no input path at
// all, and any client frame other than ping closes it with 4400 (K5.5,
// P-T-4). The member mirror is here (P2); the guest view socket, which M
// projects, lands in P4 on the same hub (CR64).

// MirrorRing is how much recent output a new mirror receives as its
// snapshot (the daemon's ring size, §3.1).
const MirrorRing = 64 << 10

// CloseInputRefused is the close code for any client frame but ping.
const CloseInputRefused = 4400

// MirrorFrame is one server frame on a mirror socket.
type MirrorFrame struct {
	T    string `json:"t"` // snapshot, output, exit
	Data string `json:"data,omitempty"`
	Code *int   `json:"code,omitempty"`
	Seq  int64  `json:"seq"`
}

type mirrorSession struct {
	ring  []byte
	seq   int64
	ended bool
	code  *int
	subs  map[chan MirrorFrame]struct{}
}

type mirrorHub struct {
	mu       sync.Mutex
	sessions map[uuid.UUID]*mirrorSession
}

func newMirrorHub() *mirrorHub { return &mirrorHub{sessions: map[uuid.UUID]*mirrorSession{}} }

func (m *mirrorHub) get(id uuid.UUID) *mirrorSession {
	ms := m.sessions[id]
	if ms == nil {
		ms = &mirrorSession{subs: map[chan MirrorFrame]struct{}{}}
		m.sessions[id] = ms
	}
	return ms
}

// output records bytes a session printed and sends them to every mirror.
func (m *mirrorHub) output(id uuid.UUID, data string) {
	if data == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ms := m.get(id)
	ms.ring = append(ms.ring, data...)
	if over := len(ms.ring) - MirrorRing; over > 0 {
		ms.ring = append([]byte(nil), ms.ring[over:]...)
	}
	ms.seq++
	f := MirrorFrame{T: "output", Data: data, Seq: ms.seq}
	for ch := range ms.subs {
		select {
		case ch <- f:
		default: // a slow mirror drops; it reconnects for a fresh snapshot
			close(ch)
			delete(ms.subs, ch)
		}
	}
}

// exit ends a session's mirrors.
func (m *mirrorHub) exit(id uuid.UUID, code *int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ms := m.get(id)
	ms.ended, ms.code = true, code
	ms.seq++
	for ch := range ms.subs {
		select {
		case ch <- MirrorFrame{T: "exit", Code: code, Seq: ms.seq}:
		default:
		}
		close(ch)
		delete(ms.subs, ch)
	}
}

// subscribe returns the snapshot and a channel of later frames.
func (m *mirrorHub) subscribe(id uuid.UUID) (MirrorFrame, chan MirrorFrame, func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ms := m.get(id)
	snap := MirrorFrame{T: "snapshot", Data: string(ms.ring), Seq: ms.seq}
	ch := make(chan MirrorFrame, 256)
	if ms.ended {
		close(ch)
		return snap, ch, func() {}
	}
	ms.subs[ch] = struct{}{}
	return snap, ch, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if _, ok := ms.subs[ch]; ok {
			delete(ms.subs, ch)
			close(ch)
		}
	}
}

// installExecTee gives compute's exec stream the session check and the tee
// (T-37, T-40): a stream opened for a cloud session of this workspace on
// this computer gets a tee into the hub, and the session's tmux name.
func installExecTee(s *Service) {
	compute.From(s.d).SetExecSessions(func(ctx context.Context, computer, session uuid.UUID) (*compute.ExecSession, error) {
		var ok bool
		err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			sc, _ := platform.ScopeFrom(ctx)
			return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_term_sessions WHERE id = $1 AND transport = 'cloud'
				AND computer_id = $2 AND ended_at IS NULL AND (created_by = $3 OR visibility = 'workspace'))`, session, computer, sc.UserID).Scan(&ok)
		})
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, platform.NotFound()
		}
		return &compute.ExecSession{ID: session, Tee: s.MirrorTee(session)}, nil
	})
}

// MirrorTee is the read-only copy of one cloud session's output frames:
// stdout and stderr become output, exit ends the mirrors. Every other frame
// (stdin, resize) is ignored, so nothing typed ever reaches a mirror.
func (s *Service) MirrorTee(session uuid.UUID) func(miosa.ExecFrame) {
	return func(f miosa.ExecFrame) {
		switch f.Type {
		case "stdout", "stderr":
			s.mirror.output(session, f.Data)
		case "exit":
			s.mirror.exit(session, f.Code)
		}
	}
}

func mirrorOrigin(r *http.Request, cfg platform.Config) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	p := origins.FromEnv(os.Getenv)
	p.Production = cfg.IsProduction()
	if cfg.WebPort > 0 {
		p.DevPorts[0] = cfg.WebPort
	}
	return p.Allow(o, r.Host)
}

// mirrorSocket is GET /sessions/{id}/mirror: a member's view of a cloud
// session that is theirs or shared with the workspace. Local sessions have
// no mirror (K2: terminal_local is never shareable).
func (h *handlers) mirrorSocket(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	id, err := idParam(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var ok bool
		err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_term_sessions WHERE id = $1 AND transport = 'cloud'
			AND (created_by = $2 OR visibility = 'workspace'))`, id, cl.userID).Scan(&ok)
		if err == nil && !ok {
			err = platform.NotFound()
		}
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !websocket.IsWebSocketUpgrade(c.Request) {
		platform.Fail(c, platform.BadRequest("websocket_required", "This route is a WebSocket: open it with an upgrade."))
		return
	}
	up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return mirrorOrigin(r, h.s.d.Config) }}
	ws, err := up.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	ServeMirror(ws, h.s.mirror, id)
}

// ServeMirror runs one mirror socket: snapshot, then output, then exit.
// The read side accepts ping and nothing else.
func ServeMirror(ws *websocket.Conn, hub *mirrorHub, id uuid.UUID) {
	snap, ch, done := hub.subscribe(id)
	defer done()
	var wmu sync.Mutex
	write := func(v any) error {
		wmu.Lock()
		defer wmu.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
		return ws.WriteJSON(v)
	}
	closeWith := func(code int, why string) {
		wmu.Lock()
		_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, why), time.Now().Add(time.Second))
		wmu.Unlock()
		_ = ws.Close()
	}
	if err := write(snap); err != nil {
		_ = ws.Close()
		return
	}
	stop := make(chan struct{})
	go func() {
		defer close(stop)
		ws.SetReadLimit(1 << 10)
		for {
			var f struct {
				T string `json:"t"`
			}
			if err := ws.ReadJSON(&f); err != nil {
				return
			}
			if f.T != "ping" {
				closeWith(CloseInputRefused, "view only")
				return
			}
			_ = write(map[string]any{"t": "pong"})
		}
	}()
	for {
		select {
		case f, ok := <-ch:
			if !ok {
				closeWith(websocket.CloseNormalClosure, "")
				return
			}
			if err := write(f); err != nil {
				_ = ws.Close()
				return
			}
			if f.T == "exit" {
				closeWith(websocket.CloseNormalClosure, "")
				return
			}
		case <-stop:
			_ = ws.Close()
			return
		}
	}
}
