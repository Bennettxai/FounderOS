package terminals_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

// T-27: an approval is stored against the SHA-256 of the resolved commands;
// a different digest is not approved, and only the operator on the
// project's Mac can approve or ask.
func TestConfigApproval(t *testing.T) {
	e := newEnv(t)
	id := e.project(e.macA, "app", "/Users/brody/app")
	a, b := strings.Repeat("a", 64), strings.Repeat("b", 64)
	get := func(r req, sha string) map[string]any {
		t.Helper()
		res := e.do(r, http.MethodGet, api+"/projects/"+id+"/config-approval?sha256="+sha, nil)
		want(t, res, http.StatusOK)
		return res.m(t)
	}
	if got := get(e.as(e.owner).on(e.macA), a)["approved"]; got != false {
		t.Fatalf("approved before approval: %v", got)
	}
	r := e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/projects/"+id+"/config-approval",
		map[string]any{"config_sha256": a, "sources": []string{".paradev/config.toml", "orca.yaml"}})
	want(t, r, http.StatusOK)
	if got := get(e.as(e.owner).on(e.macA), a)["approved"]; got != true {
		t.Fatalf("not approved: %v", got)
	}
	// A changed command set asks again.
	if got := get(e.as(e.owner).on(e.macA), b)["approved"]; got != false {
		t.Fatalf("another digest approved: %v", got)
	}
	// Paths, "..", a bad digest: refused.
	for _, body := range []map[string]any{
		{"config_sha256": b, "sources": []string{"/Users/brody/app/orca.yaml"}},
		{"config_sha256": b, "sources": []string{"../orca.yaml"}},
		{"config_sha256": "abc"},
	} {
		want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPost, api+"/projects/"+id+"/config-approval", body), http.StatusBadRequest)
	}
	// Not the operator, or another Mac: refused, and nothing written.
	want(t, e.do(e.as(e.member).on(e.macA), http.MethodPost, api+"/projects/"+id+"/config-approval", map[string]any{"config_sha256": b}), http.StatusForbidden)
	want(t, e.do(e.as(e.owner).on(e.macB), http.MethodPost, api+"/projects/"+id+"/config-approval", map[string]any{"config_sha256": b}), http.StatusForbidden)
	want(t, e.do(e.as(e.owner).on(e.macB), http.MethodGet, api+"/projects/"+id+"/config-approval?sha256="+a, nil), http.StatusForbidden)
	if n := e.count(`SELECT count(*) FROM fos_term_config_approvals WHERE workspace_id = $1`, e.ws); n != 1 {
		t.Fatalf("%d approvals", n)
	}
}

// localSession opens a local session row as the operator on mac.
func (e *tenv) localSession(mac uuid.UUID, tw string) string {
	e.t.Helper()
	body := map[string]any{"transport": "local", "title": "Terminal 1", "daemon_session_id": "d-" + uuid.NewString()[:8]}
	if tw != "" {
		body["term_workspace_id"] = tw
	}
	r := e.do(e.as(e.owner).on(mac), http.MethodPost, api+"/sessions", body)
	want(e.t, r, http.StatusCreated)
	return r.m(e.t)["id"].(string)
}

// T-38: Move to cloud needs the branch pushed; it never moves a process.
func TestMoveToCloudNeedsPushedBranch(t *testing.T) {
	e := newEnv(t)
	p := e.project(e.macA, "app", "/Users/brody/app")
	tw := e.workspace(e.macA, p, "worktree", "/Users/brody/FounderOS/worktrees/app/hero", "hero-copy")
	sid := e.localSession(e.macA, tw)
	move := func(r req, body map[string]any) resp {
		return e.do(r, http.MethodPost, api+"/sessions/"+sid+"/move-to-cloud", body)
	}
	r := move(e.as(e.owner).on(e.macA), map[string]any{"computer_id": e.cloud, "unpushed_commits": 3})
	want(t, r, http.StatusConflict)
	if _, reason := r.errOf(t); reason != "unpushed" {
		t.Fatalf("reason %q", reason)
	}
	var detail struct {
		Error struct {
			Detail struct {
				Commits int    `json:"commits"`
				Push    string `json:"push"`
			} `json:"detail"`
		} `json:"error"`
	}
	r.json(t, &detail)
	if detail.Error.Detail.Commits != 3 || detail.Error.Detail.Push != "git push -u origin 'hero-copy'" {
		t.Fatalf("detail %+v", detail.Error.Detail)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_sessions WHERE workspace_id = $1 AND transport = 'cloud'`, e.ws); n != 0 {
		t.Fatalf("a cloud session was opened with unpushed work")
	}
	// Not the operator: the local session doesn't exist for them.
	want(t, move(e.as(e.manager), map[string]any{"computer_id": e.cloud}), http.StatusNotFound)
	// Pushed: a cloud session on the computer, the same workspace, the
	// exact lines to continue on the branch; the local session stays.
	r = move(e.as(e.owner).on(e.macA), map[string]any{"computer_id": e.cloud, "unpushed_commits": 0})
	want(t, r, http.StatusOK)
	var out terminals.MoveResult
	r.json(t, &out)
	if out.CloudSession.Transport != "cloud" || out.CloudSession.ComputerID == nil || *out.CloudSession.ComputerID != e.cloud || out.Branch != "hero-copy" {
		t.Fatalf("result %+v", out)
	}
	joined := strings.Join(out.Commands, "\n")
	if !strings.Contains(joined, "git clone 'https://github.com/acme/app'") || !strings.Contains(joined, "git checkout 'hero-copy'") {
		t.Fatalf("commands:\n%s", joined)
	}
	if n := e.count(`SELECT count(*) FROM fos_term_sessions WHERE id = $1 AND ended_at IS NULL`, sid); n != 1 {
		t.Fatal("the local session was ended")
	}
	// Onto this Mac itself: refused (a cloud session runs on a cloud computer).
	want(t, move(e.as(e.owner).on(e.macA), map[string]any{"computer_id": e.macA}), http.StatusBadRequest)
	// A hostile branch name is quoted, never interpreted.
	cmds := terminals.MoveCommands("https://github.com/acme/app.git", "x'; rm -rf ~; echo '")
	if !strings.Contains(cmds[2], `'x'\''; rm -rf ~; echo '\'''`) {
		t.Fatalf("not quoted: %s", cmds[2])
	}
}

// T-39 (P2 part): terminal_local is never shareable: the kind's registry
// entry says so, the session route refuses to share a local session, and
// the table refuses it too.
func TestLocalTerminalNeverShareable(t *testing.T) {
	k, ok := canvassync.DefaultKinds().Lookup("terminal_local")
	if !ok || k.Shareable || k.Guest.View || k.Available != "operator_only" {
		t.Fatalf("terminal_local entry %+v", k)
	}
	if c, ok := canvassync.DefaultKinds().Lookup("terminal_cloud"); !ok || !c.Shareable {
		t.Fatalf("terminal_cloud entry %+v", c)
	}
	e := newEnv(t)
	sid := e.localSession(e.macA, "")
	r := e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"visibility": "workspace"})
	want(t, r, http.StatusForbidden)
	if code, _ := r.errOf(t); code != "not_shareable" {
		t.Fatalf("code %q", code)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_term_sessions SET visibility = 'workspace' WHERE id = $1`, sid); err == nil {
		t.Fatal("the table let a local session be shared")
	}
	// Local rows are invisible to everyone but the operator.
	res := e.do(e.as(e.manager), http.MethodGet, api+"/sessions", nil)
	want(t, res, http.StatusOK)
	if strings.Contains(string(res.body), sid) {
		t.Fatal("a manager sees a local session")
	}
	want(t, e.do(e.as(e.manager), http.MethodGet, api+"/sessions/"+sid+"/mirror", nil), http.StatusNotFound)
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodGet, api+"/sessions/"+sid+"/mirror", nil), http.StatusNotFound)
}

// cloudSession opens a cloud session row as u (a manager or above).
func (e *tenv) cloudSession(u fostest.User) string {
	e.t.Helper()
	r := e.do(e.as(u), http.MethodPost, api+"/sessions", map[string]any{"transport": "cloud", "computer_id": e.cloud, "title": "Build box"})
	want(e.t, r, http.StatusCreated)
	return r.m(e.t)["id"].(string)
}

func (e *tenv) dialMirror(srv *httptest.Server, u fostest.User, sid string) (*websocket.Conn, *http.Response, error) {
	h := http.Header{}
	h.Set("Cookie", u.Cookie().String())
	h.Set(platform.WorkspaceHeader, e.ws.String())
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + api + "/sessions/" + sid + "/mirror"
	return websocket.DefaultDialer.Dial(url, h)
}

// T-40 (P2 part): the mirror sends snapshot, output and exit, and has no
// input path: any client frame but ping closes it with 4400.
func TestMirrorOutputOnly(t *testing.T) {
	e := newEnv(t)
	sid := e.cloudSession(e.manager)
	id := uuid.MustParse(sid)
	tee := e.s.MirrorTee(id)
	tee(miosa.ExecFrame{Type: "stdout", Data: "before-the-mirror\r\n"})
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	ws, _, err := e.dialMirror(srv, e.manager, sid)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	var f terminals.MirrorFrame
	if err := ws.ReadJSON(&f); err != nil || f.T != "snapshot" || !strings.Contains(f.Data, "before-the-mirror") {
		t.Fatalf("first frame %+v %v", f, err)
	}
	tee(miosa.ExecFrame{Type: "stdout", Data: "live-line"})
	tee(miosa.ExecFrame{Type: "stdin", Data: "never-mirrored"})
	if err := ws.ReadJSON(&f); err != nil || f.T != "output" || f.Data != "live-line" {
		t.Fatalf("output frame %+v %v", f, err)
	}
	// ping is answered; input closes 4400.
	_ = ws.WriteJSON(map[string]any{"t": "ping"})
	var pong map[string]any
	if err := ws.ReadJSON(&pong); err != nil || pong["t"] != "pong" {
		t.Fatalf("pong %v %v", pong, err)
	}
	_ = ws.WriteJSON(map[string]any{"t": "stdin", "data": "rm -rf ~\r"})
	_, _, err = ws.ReadMessage()
	var ce *websocket.CloseError
	if !asClose(err, &ce) || ce.Code != terminals.CloseInputRefused {
		t.Fatalf("input frame: %v", err)
	}
	// A second mirror sees exit at the end.
	ws2, _, err := e.dialMirror(srv, e.manager, sid)
	if err != nil {
		t.Fatal(err)
	}
	defer ws2.Close()
	_ = ws2.SetReadDeadline(time.Now().Add(5 * time.Second))
	_ = ws2.ReadJSON(&f) // snapshot
	code := 0
	tee(miosa.ExecFrame{Type: "exit", Code: &code})
	if err := ws2.ReadJSON(&f); err != nil || f.T != "exit" || f.Code == nil || *f.Code != 0 {
		t.Fatalf("exit frame %+v %v", f, err)
	}
}

func asClose(err error, ce **websocket.CloseError) bool {
	c, ok := err.(*websocket.CloseError)
	if ok {
		*ce = c
	}
	return ok
}

// T-40 (P2 part): a private cloud session's mirror is its owner's; once
// shared with the workspace, every member sees it. Input stays with the
// owner (the mirror has none).
func TestMirrorWorkspaceVisibility(t *testing.T) {
	e := newEnv(t)
	sid := e.cloudSession(e.manager)
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	if _, res, err := e.dialMirror(srv, e.member, sid); err == nil || res == nil || res.StatusCode != http.StatusNotFound {
		t.Fatalf("private mirror for another member: %v %v", res, err)
	}
	listed := func(u fostest.User) bool {
		r := e.do(e.as(u), http.MethodGet, api+"/sessions", nil)
		want(t, r, http.StatusOK)
		return strings.Contains(string(r.body), sid)
	}
	if listed(e.member) {
		t.Fatal("a private cloud session is listed for another member")
	}
	// Only its owner (or a manager) shares it.
	want(t, e.do(e.as(e.member), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"visibility": "workspace"}), http.StatusNotFound)
	want(t, e.do(e.as(e.manager), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"visibility": "workspace"}), http.StatusOK)
	if !listed(e.member) {
		t.Fatal("a shared session isn't listed")
	}
	ws, _, err := e.dialMirror(srv, e.member, sid)
	if err != nil {
		t.Fatalf("shared mirror: %v", err)
	}
	_ = ws.Close()
	// A member still can't change it.
	want(t, e.do(e.as(e.member), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"title": "mine now"}), http.StatusForbidden)
}

// T-37, T-40: workspace visibility grants a mirror, never another person's interactive session.
func TestSharedCloudSessionExecCreatorOnly(t *testing.T) {
	e := newEnv(t)
	sid := e.cloudSession(e.manager)
	want(t, e.do(e.as(e.manager), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"visibility": "workspace"}), http.StatusOK)
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	stream := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/fos/compute/computers/" + e.cloud.String() + "/exec/stream?session=" + sid
	for _, tc := range []struct {
		user fostest.User
		want int
	}{
		{e.manager, http.StatusSwitchingProtocols},
		{e.owner, http.StatusNotFound},
		{e.member, http.StatusForbidden},
	} {
		h := http.Header{}
		h.Set("Cookie", tc.user.Cookie().String())
		h.Set(platform.WorkspaceHeader, e.ws.String())
		ws, res, err := websocket.DefaultDialer.Dial(stream, h)
		if ws != nil {
			_ = ws.Close()
		}
		if res == nil || (tc.want == http.StatusSwitchingProtocols && err != nil) {
			t.Fatal(err)
		}
		if res.StatusCode != tc.want {
			t.Errorf("shared session exec returned %d, want %d", res.StatusCode, tc.want)
		}
	}
}

// T-36's event and K7: a status change publishes terminal.status with the
// session id on the workspace stream, and only a change does.
func TestStatusEventOnChange(t *testing.T) {
	e := newEnv(t)
	sid := e.localSession(e.macA, "")
	sub := e.d.Events.Subscribe(e.ws)
	defer sub.Close()
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"status": "working"}), http.StatusOK)
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"status": "working", "title": "same status"}), http.StatusOK)
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+sid, map[string]any{"status": "exited", "exit_code": 0}), http.StatusOK)
	var got []string
	timeout := time.After(2 * time.Second)
	for len(got) < 2 {
		select {
		case ev := <-sub.C:
			if ev.Topic == terminals.StreamTopic && ev.Type == terminals.StatusTopic {
				if !strings.Contains(string(ev.Data), sid) {
					t.Fatalf("event without the session id: %s", ev.Data)
				}
				got = append(got, string(ev.Data))
			}
		case <-timeout:
			t.Fatalf("events %v", got)
		}
	}
	if !strings.Contains(got[0], `"status":"working"`) || !strings.Contains(got[1], `"status":"exited"`) {
		t.Fatalf("events %v", got)
	}
	select {
	case ev := <-sub.C:
		if ev.Topic == terminals.StreamTopic && ev.Type == terminals.StatusTopic {
			t.Fatalf("extra event %s", ev.Data)
		}
	case <-time.After(100 * time.Millisecond):
	}
}

// T-48: a demo workspace never gets this Mac: no operator mode, so no local
// session row and no bridge launch, whoever asks.
func TestDemoOpensNoDaemonSession(t *testing.T) {
	e := newEnv(t)
	demo := fostest.NewDemoWorkspace(t, e.pool, e.owner, e.ws)
	var mac uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Demo Mac', 'running') RETURNING id`, demo).Scan(&mac); err != nil {
		t.Fatal(err)
	}
	r := req{u: e.owner, ws: demo}.on(mac)
	res := e.do(r, http.MethodPost, api+"/sessions", map[string]any{"transport": "local", "daemon_session_id": "demo-1"})
	want(t, res, http.StatusForbidden)
	if code, _ := res.errOf(t); code != "demo_workspace" {
		t.Fatalf("code %q", code)
	}
	want(t, e.do(r, http.MethodPost, api+"/projects", map[string]any{"name": "x", "repo_path": "/Users/x"}), http.StatusForbidden)
	if n := e.count(`SELECT count(*) FROM fos_term_sessions WHERE workspace_id = $1`, demo); n != 0 {
		t.Fatalf("%d sessions in the demo", n)
	}
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: e.owner.ID, Role: platform.RoleOwner, Demo: true})
	if _, err := e.s.Bridge().Launch(ctx, terminals.LaunchRequest{PresetID: uuid.New(), Initiator: terminals.Initiator{Kind: "owner"}}); err == nil {
		t.Fatal("a demo launch went through")
	}
	// The page draws the scripted terminal instead: its fixed transcript,
	// served only where the slug resolves to the fake.
	res = e.do(req{u: e.owner, ws: demo}, http.MethodGet, api+"/scripted", nil)
	want(t, res, http.StatusOK)
	var sc terminals.Scripted
	res.json(t, &sc)
	if sc.Prompt != terminal.Prompt || len(sc.Lines) != len(terminal.Scripted{}.Commands()) || sc.Unknown != "zsh: command not found: {command}" {
		t.Fatalf("scripted %+v", sc)
	}
	for _, l := range sc.Lines {
		if l.Output != (terminal.Scripted{}).Run(l.Line) {
			t.Fatalf("%q answers %q", l.Line, l.Output)
		}
	}
	// Outside the demo this Mac's shell is the real terminal: no transcript.
	want(t, e.do(e.as(e.owner).on(e.macA), http.MethodGet, api+"/scripted", nil), http.StatusNotFound)
}

// The ended reasons Electron main reports when a session ends (setup.ts's
// onExit: the daemon stopped, the session was killed, or the shell exited)
// are stored as sent, and a reason that isn't a short snake_case word is
// refused.
func TestSessionEndedReasons(t *testing.T) {
	e := newEnv(t)
	for _, reason := range []string{"daemon_stopped", "killed", "exit"} {
		id := e.localSession(e.macA, "")
		body := map[string]any{"status": "exited", "ended_reason": reason}
		if reason == "exit" {
			body["exit_code"] = 0
		}
		r := e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+id, body)
		want(t, r, http.StatusOK)
		m := r.m(t)
		if m["ended_reason"] != reason || m["status"] != "exited" || m["ended_at"] == nil {
			t.Fatalf("%s: stored %v", reason, m)
		}
	}
	id := e.localSession(e.macA, "")
	for _, bad := range []string{"Daemon stopped", "exit; drop", "", strings.Repeat("x", 65)} {
		want(t, e.do(e.as(e.owner).on(e.macA), http.MethodPatch, api+"/sessions/"+id, map[string]any{"status": "exited", "ended_reason": bad}), http.StatusBadRequest)
	}
}
