package compute_test

// T-37: cloud terminal panes on M06's exec stream, inside tmux when the
// machine has it, so a dropped stream reattaches to the same shell.

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
)

// recConn is an exec stream that records what is sent into it.
type recConn struct {
	mu   sync.Mutex
	sent []miosa.ExecFrame
}

func (r *recConn) Send(f miosa.ExecFrame) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sent = append(r.sent, f)
	return nil
}
func (r *recConn) Recv() (miosa.ExecFrame, error) { return miosa.ExecFrame{}, errors.New("closed") }
func (r *recConn) Close() error                   { return nil }

func TestExecTmuxWrap(t *testing.T) {
	session := uuid.New()
	ctx := context.Background()
	var probed []string
	probe := func(out string) func(context.Context, string) (string, error) {
		return func(_ context.Context, cmd string) (string, error) {
			probed = append(probed, cmd)
			return out, nil
		}
	}
	// tmux present: the shell is replaced by tmux new -A, typed once, and
	// the probe ran over exec, not in the user's shell.
	up := &recConn{}
	notice, err := compute.WrapTmux(ctx, up, probe("fos-tmux-yes\n"), session)
	if err != nil || notice != "" {
		t.Fatalf("present: %q %v", notice, err)
	}
	if len(up.sent) != 1 || up.sent[0].Type != "stdin" || up.sent[0].Data != "exec tmux new -A -s fos-"+session.String()+"\n" {
		t.Fatalf("sent %+v", up.sent)
	}
	if len(probed) != 1 || probed[0] != compute.TmuxProbe {
		t.Fatalf("probed %v", probed)
	}
	// Absent, an echo of the probe, or a failing probe: nothing typed, and
	// the pane says a drop ends the terminal.
	for name, p := range map[string]func(context.Context, string) (string, error){
		"absent":  probe("fos-tmux-no\n"),
		"echoed":  probe("ran: " + compute.TmuxProbe + "\n"),
		"failure": func(context.Context, string) (string, error) { return "", errors.New("down") },
	} {
		up := &recConn{}
		notice, err := compute.WrapTmux(ctx, up, p, session)
		if err != nil || notice != compute.NoTmuxNotice || len(up.sent) != 0 {
			t.Fatalf("%s: %q %v %+v", name, notice, err, up.sent)
		}
	}

	// Through the route on the MIOSA fake (no tmux there): a session's
	// stream says so first, then is the ordinary shell; an unknown session
	// id is not_found before any upgrade.
	e := newEnv(t)
	sb := e.sandbox("tmux")
	sid := uuid.New()
	if _, err := e.pool.Exec(ctx, `INSERT INTO fos_term_sessions (id, workspace_id, transport, computer_id, title, created_by) VALUES ($1, $2, 'cloud', $3, 'T', $4)`,
		sid, e.ws, sb.ID, e.manager.ID); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	dial := func(session string) (*websocket.Conn, *http.Response, error) {
		h := http.Header{}
		h.Set("Cookie", e.manager.Cookie().String())
		return websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+api+"/computers/"+sb.ID.String()+"/exec/stream?workspace_id="+e.ws.String()+"&session="+session, h)
	}
	if _, res, err := dial(uuid.NewString()); err == nil || res == nil || res.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown session: %v %v", res, err)
	}
	ws, _, err := dial(sid.String())
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	var f miosa.ExecFrame
	if err := ws.ReadJSON(&f); err != nil || f.Data != compute.NoTmuxNotice {
		t.Fatalf("first frame %+v %v", f, err)
	}
	readUntil(t, ws, miosa.Prompt)
}

// T-37: after a dropped stream, a new stream for the same session types the
// same tmux new -A line, which attaches to the shell that kept running.
func TestExecReattach(t *testing.T) {
	session := uuid.New()
	yes := func(context.Context, string) (string, error) { return "fos-tmux-yes", nil }
	first, second := &recConn{}, &recConn{}
	if _, err := compute.WrapTmux(context.Background(), first, yes, session); err != nil {
		t.Fatal(err)
	}
	if _, err := compute.WrapTmux(context.Background(), second, yes, session); err != nil {
		t.Fatal(err)
	}
	if first.sent[0].Data != second.sent[0].Data || !strings.Contains(first.sent[0].Data, " -A ") {
		t.Fatalf("reattach lines %q %q", first.sent[0].Data, second.sent[0].Data)
	}
	if compute.TmuxSession(session) != "fos-"+session.String() {
		t.Fatal("session name")
	}
	// Another session never shares the tmux name.
	other := &recConn{}
	_, _ = compute.WrapTmux(context.Background(), other, yes, uuid.New())
	if other.sent[0].Data == first.sent[0].Data {
		t.Fatal("two sessions share one tmux name")
	}
}
