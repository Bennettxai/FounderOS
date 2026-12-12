//go:build !fos_hosted

package terminals_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

func (e *tenv) dialBridge(srv *httptest.Server, u fostest.User, secret, origin string) (*websocket.Conn, *http.Response, error) {
	h := http.Header{}
	h.Set("Cookie", u.Cookie().String())
	if secret != "" {
		h.Set(security.OperatorHeader, secret)
	}
	if origin != "" {
		h.Set("Origin", origin)
	}
	return websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+terminals.BridgePath, h)
}

type wireMsg struct {
	T           string                   `json:"t"`
	ID          string                   `json:"id,omitempty"`
	Op          string                   `json:"op,omitempty"`
	WorkspaceID string                   `json:"workspace_id,omitempty"`
	SessionID   string                   `json:"session_id,omitempty"`
	Text        string                   `json:"text,omitempty"`
	OK          bool                     `json:"ok,omitempty"`
	State       string                   `json:"state,omitempty"`
	Code        *int                     `json:"code,omitempty"`
	V           int                      `json:"v,omitempty"`
	Launch      *terminals.LaunchRequest `json:"launch,omitempty"`
}

// T-54: Electron main's socket carries Launch, Prompt, Stop and Watch, with
// the workspace on every request; a guest-rooted launch never reaches it.
func TestBridgeOverSocket(t *testing.T) {
	e := newEnv(t)
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	ws, _, err := e.dialBridge(srv, e.owner, testSecret, "")
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.WriteJSON(wireMsg{T: "hello", V: terminals.BridgeVersion})
	b := e.s.Bridge()
	deadline := time.Now().Add(3 * time.Second)
	for ok, _ := b.Available(context.Background()); !ok; ok, _ = b.Available(context.Background()) {
		if time.Now().After(deadline) {
			t.Fatal("the bridge never became available")
		}
		time.Sleep(10 * time.Millisecond)
	}
	session := uuid.New()
	// Electron's side: answer every request, record what came.
	got := make(chan wireMsg, 8)
	go func() {
		for {
			var m wireMsg
			if err := ws.ReadJSON(&m); err != nil {
				return
			}
			got <- m
			if m.T == "req" {
				_ = ws.WriteJSON(wireMsg{T: "res", ID: m.ID, OK: true, SessionID: session.String()})
			}
		}
	}()
	tw := uuid.New()
	id, err := b.Launch(e.ownerCtx(), terminals.LaunchRequest{TermWorkspaceID: tw, PresetID: uuid.New(), Prompt: "fix the $(build) `now`", Initiator: terminals.Initiator{Kind: "owner"}})
	if err != nil || id != session {
		t.Fatalf("launch %v %v", id, err)
	}
	m := <-got
	if m.Op != "launch" || m.WorkspaceID != e.ws.String() || m.Launch == nil || m.Launch.Prompt != "fix the $(build) `now`" || m.Launch.TermWorkspaceID != tw {
		t.Fatalf("launch frame %+v", m)
	}
	events, stop, _ := b.Watch(e.ownerCtx(), session)
	defer stop()
	code := 3
	_ = ws.WriteJSON(wireMsg{T: "state", SessionID: session.String(), State: "exited", Code: &code})
	select {
	case ev := <-events:
		if ev.State != "exited" || ev.Code == nil || *ev.Code != 3 {
			t.Fatalf("watch %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no watch event")
	}
	if err := b.Prompt(e.ownerCtx(), session, "next step"); err != nil {
		t.Fatal(err)
	}
	if m := <-got; m.Op != "prompt" || m.Text != "next step" || m.SessionID != session.String() {
		t.Fatalf("prompt frame %+v", m)
	}
	if err := b.Stop(e.ownerCtx(), session); err != nil {
		t.Fatal(err)
	}
	if m := <-got; m.Op != "stop" {
		t.Fatalf("stop frame %+v", m)
	}
	// T-35 at the bridge: a guest, or a run carrying a guest's text, is
	// refused before anything is sent.
	for _, in := range []terminals.Initiator{{Kind: "guest"}, {Kind: "dispatch", GuestText: true}} {
		if _, err := b.Launch(e.ownerCtx(), terminals.LaunchRequest{PresetID: uuid.New(), Initiator: in}); err == nil {
			t.Fatalf("guest-rooted launch %+v went through", in)
		}
	}
	select {
	case m := <-got:
		t.Fatalf("a refused launch reached Electron: %+v", m)
	case <-time.After(150 * time.Millisecond):
	}
}

// T-54: without a connected Electron, Available answers operator_only and
// every call is refused.
func TestBridgeUnavailableWithoutElectron(t *testing.T) {
	e := newEnv(t)
	b := e.s.Bridge()
	if ok, why := b.Available(context.Background()); ok || why != terminals.ReasonOperatorOnly {
		t.Fatalf("available %v %q", ok, why)
	}
	if _, err := b.Launch(e.ownerCtx(), terminals.LaunchRequest{PresetID: uuid.New(), Initiator: terminals.Initiator{Kind: "owner"}}); err == nil {
		t.Fatal("launch without Electron")
	}
	if err := b.Stop(e.ownerCtx(), uuid.New()); err == nil {
		t.Fatal("stop without Electron")
	}
	// A connection that drops makes it unavailable again.
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	ws, _, err := e.dialBridge(srv, e.owner, testSecret, "")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if ok, _ := b.Available(context.Background()); !ok {
		t.Fatal("not available while connected")
	}
	_ = ws.Close()
	deadline := time.Now().Add(3 * time.Second)
	for ok, _ := b.Available(context.Background()); ok; ok, _ = b.Available(context.Background()) {
		if time.Now().After(deadline) {
			t.Fatal("still available after the socket closed")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// T-54: the socket needs the install operator's session and the per-launch
// secret, and refuses a page (any Origin).
func TestBridgeRejectsWithoutOperatorSecret(t *testing.T) {
	e := newEnv(t)
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	for name, c := range map[string]struct {
		u              fostest.User
		secret, origin string
		status         int
	}{
		"no secret":              {e.owner, "", "", http.StatusNotFound},
		"wrong secret":           {e.owner, strings.Repeat("x", 40), "", http.StatusNotFound},
		"member with the secret": {e.member, testSecret, "", http.StatusNotFound},
		"a page with the secret": {e.owner, testSecret, "http://127.0.0.1:5300", http.StatusForbidden},
	} {
		ws, res, err := e.dialBridge(srv, c.u, c.secret, c.origin)
		if err == nil {
			_ = ws.Close()
			t.Fatalf("%s: connected", name)
		}
		if res == nil || res.StatusCode != c.status {
			t.Fatalf("%s: %v %v", name, res, err)
		}
	}
	if ok, _ := e.s.Bridge().Available(context.Background()); ok {
		t.Fatal("a refused dial made the bridge available")
	}
	// Not a loopback bind: no operator mode, no socket.
	security.InstallOperator(security.Operator{Secret: testSecret, LoopbackBind: false, DB: fostest.AppFor(t, e.pool)})
	if _, res, err := e.dialBridge(srv, e.owner, testSecret, ""); err == nil || res.StatusCode != http.StatusNotFound {
		t.Fatalf("non-loopback bind: %v", err)
	}
}

// T-54: the hosted build compiles the stub, not the socket (the tagged twin
// of this test, bridge_hosted_test.go, checks the hosted route table).
func TestBridgeRouteAbsentHosted(t *testing.T) {
	list := func(tags ...string) string {
		args := append([]string{"list"}, tags...)
		args = append(args, "-f", "{{.GoFiles}}", "github.com/rhl/businessos-backend/internal/founderos/terminals")
		out, err := exec.Command("go", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("go list: %v\n%s", err, out)
		}
		return string(out)
	}
	hosted, local := list("-tags", "fos_hosted"), list()
	if strings.Contains(hosted, "bridge_local.go") || !strings.Contains(hosted, "bridge_hosted.go") {
		t.Fatalf("hosted files: %s", hosted)
	}
	if !strings.Contains(local, "bridge_local.go") || strings.Contains(local, "bridge_hosted.go") {
		t.Fatalf("local files: %s", local)
	}
}
