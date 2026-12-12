package main

// FounderOS 2.1 W01-SEC-07e (master D8): in hosted mode the terminal, files
// and editor reach only the workspace's MIOSA machine, through M06's exec
// stream and files routes: the workspace check (another workspace's machine
// is a 404), the role (manager and up), a running machine (waking one is a
// spend, never implied by a command), and the activity log. The host shell
// and host files don't exist (SEC-07a, 07d, W15-01). Run in both builds:
//
//	go test ./cmd/server -run TestHostedShellOnlyThroughSandbox
//	go test -tags fos_hosted ./cmd/server -run TestHostedShellOnlyThroughSandbox

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/services"
	"github.com/rhl/businessos-backend/internal/terminal"
)

// shellish matches a route that could run a command or touch files.
var shellish = regexp.MustCompile(`(?i)(terminal|filesystem|/exec(/|$)|/files(/|$)|/pty|shell|canopy)`)

// hostedShellRoutes are the only routes matching shellish that the hosted
// server lets through the firewall, each with why it is safe.
var hostedShellRoutes = map[string]string{
	"POST /api/v1/fos/compute/computers/{}/exec":         "M06: one command on the workspace's own running MIOSA machine (manager+, activity log)",
	"GET /api/v1/fos/compute/computers/{}/exec/stream":   "M06: the terminal, a WebSocket to the workspace's own running MIOSA machine (manager+, Origin rule, activity log)",
	"GET /api/v1/fos/compute/computers/{}/files":         "M06: the file list on that machine (manager+)",
	"GET /api/v1/fos/compute/computers/{}/files/content": "M06: the editor's read on that machine (manager+)",
	"PUT /api/v1/fos/compute/computers/{}/files/content": "M06: the editor's save on that machine (manager+)",
	// Workspace data called files, never the host's: the media store keyed
	// by workspace, and OptimalEngine's per-workspace tenant.
	"GET /api/v1/fos/studio/edits/{}/files":   "M02: an edit's versions and clips as signed media links (workspace media store)",
	"GET /api/v1/fos/skills/{}/files":         "M08: a skill version's file list (the skills store)",
	"GET /api/v1/fos/skills/{}/files/content": "M08: one skill file, from the workspace media store",
	"GET /api/v1/fos/brain/nodes/{}/files":    "M01: a Brain node's files in the workspace's OptimalEngine tenant",
	"GET /api/v1/fos/canopy/status":           "W13: Canopy's state; hosted it says Canopy needs this Mac (checked below)",
	"POST /api/v1/fos/canopy/instance":        "W13: attach Canopy, local operator mode only (refused hosted, checked below)",
	"DELETE /api/v1/fos/canopy/instance":      "W13: detach Canopy, local operator mode only (refused hosted, checked below)",
	// Canopy's passthrough is on the allow-list but answers 404 on a hosted
	// server (W13-34); checked by request below.
	"GET /canopy":        "W13: 404 when hosted",
	"GET /canopy/{*}":    "W13: 404 when hosted",
	"POST /canopy/{*}":   "W13: 404 when hosted",
	"PUT /canopy/{*}":    "W13: 404 when hosted",
	"PATCH /canopy/{*}":  "W13: 404 when hosted",
	"DELETE /canopy/{*}": "W13: 404 when hosted",
}

// hostedRouter is the route table built from the one-box env (W15-01's), with
// the firewall and the spy first, and the FounderOS deps it runs on.
func hostedRouter(t *testing.T) (*gin.Engine, *spy, *platform.Deps, *pgxpool.Pool) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	for k, v := range oneBoxEnv(t) {
		t.Setenv(k, v)
	}
	t.Setenv("FOS_OPERATOR_SECRET", strings.Repeat("o", 40))
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.IsProduction() || cfg.ContainerManagerEnabled || security.IsLoopbackHost(cfg.ServerHost) {
		t.Fatalf("not the hosted config")
	}
	owner := fostest.DB(t)
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	fcfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	fcfg.Environment = "production"
	fcfg.StorageDir = t.TempDir()
	fcfg.SecretKey = "w01-hosted-shell-secret"
	d := founderos.Build(fcfg, app, nil)
	founderos.Install(d)
	t.Cleanup(func() { founderos.Install(nil) })
	if err := installSecurityGates(cfg, app, os.Getenv("FOS_OPERATOR_SECRET")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		security.InstallOperator(security.Operator{})
		security.InstallGate(security.Gate{})
	})
	if security.CurrentOperator().Available() {
		t.Fatal("operator mode is available on the hosted config")
	}
	r := gin.New()
	r.Use(firewall.Middleware(firewall.Default()))
	s := &spy{seen: map[string]int{}}
	r.Use(s.middleware())
	appSvc := &AppServices{cfg: cfg, router: r, pool: up, fosPool: app, dbConnected: true, instanceID: "w01hosted", startTime: time.Now()}
	appSvc.handlers = handlers.NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, services.NewNotificationService(up, services.NewSSEBroadcaster()), nil, nil)
	appSvc.jobsHandler = handlers.NewBackgroundJobsHandler(up)
	registerRoutes(appSvc, nil, nil)
	return r, s, d, owner
}

func TestHostedShellOnlyThroughSandbox(t *testing.T) {
	r, s, d, owner := hostedRouter(t)
	allow := firewall.Default()

	// 1. The census: every route through the firewall that could run a
	// command or touch files is on the reviewed list, and every reviewed
	// route is registered.
	seen := map[string]bool{}
	for _, rt := range r.Routes() {
		if !allow.Allows(rt.Method, rt.Path) || !shellish.MatchString(rt.Path) {
			continue
		}
		k := firewall.Key(rt.Method, rt.Path)
		seen[k] = true
		if hostedShellRoutes[k] == "" {
			t.Errorf("%s: a shell-like route passes the firewall on a hosted server and isn't reviewed", k)
		}
	}
	var missing []string
	for k := range hostedShellRoutes {
		// The hosted build doesn't compile Canopy at all (W13-34).
		if hosting.HostedBuild && strings.Contains(k, "canopy") {
			if seen[k] {
				t.Errorf("%s is registered in the hosted build", k)
			}
			continue
		}
		if !seen[k] {
			missing = append(missing, k)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("reviewed routes not registered: %v", missing)
	}

	// The build itself: under -tags fos_hosted there is no host PTY and no
	// host files code at all (SEC-07d).
	if hosting.HostedBuild && (terminal.HostPTYBuilt || handlers.HostFilesBuilt) {
		t.Errorf("hosted build compiles the host PTY (%v) or host files (%v)", terminal.HostPTYBuilt, handlers.HostFilesBuilt)
	}

	// 2. Seed: workspace A with a manager and a member; workspace B with a
	// manager (not an owner, so no MFA gate stands in the way of the probe).
	ctx := context.Background()
	ownerA := fostest.NewUser(t, owner, "hs-owner-a")
	wsA := fostest.NewWorkspace(t, owner, ownerA, "hosted a")
	mgrA, memA := fostest.NewUser(t, owner, "hs-mgr-a"), fostest.NewUser(t, owner, "hs-mem-a")
	fostest.AddMember(t, owner, wsA, mgrA, "manager")
	fostest.AddMember(t, owner, wsA, memA, "member")
	ownerB := fostest.NewUser(t, owner, "hs-owner-b")
	wsB := fostest.NewWorkspace(t, owner, ownerB, "hosted b")
	mgrB := fostest.NewUser(t, owner, "hs-mgr-b")
	fostest.AddMember(t, owner, wsB, mgrB, "manager")

	fake := compute.FakeOf(d)
	if fake == nil {
		t.Fatal("no MIOSA fake")
	}
	machine := func(name string, running bool) uuid.UUID {
		t.Helper()
		c, err := fake.Client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: wsA, Name: name, Size: "small"}, "")
		if err != nil {
			t.Fatal(err)
		}
		status, word := "stopped", "stopped"
		if running {
			if err := fake.Client().StartComputer(ctx, c.ID, ""); err != nil {
				t.Fatal(err)
			}
			status, word = "active", "running"
		} else if err := fake.Client().StopComputer(ctx, c.ID); err != nil {
			t.Fatal(err)
		}
		var id uuid.UUID
		if err := owner.QueryRow(ctx, `INSERT INTO fos_computers (workspace_id, kind, name, provider_id, size, status, provider_status, assigned_kind)
			VALUES ($1, 'miosa_computer', $2, $3, 'small', $4, $5, 'none') RETURNING id`, wsA, name, c.ID, word, status).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	live, asleep := machine("hosted-live", true), machine("hosted-asleep", false)
	providerOf := func(id uuid.UUID) string {
		var p string
		_ = owner.QueryRow(ctx, `SELECT provider_id FROM fos_computers WHERE id = $1`, id).Scan(&p)
		return p
	}
	activity := func(typ string, id uuid.UUID) int {
		var n int
		_ = owner.QueryRow(ctx, `SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2 AND subject_id = $3`, wsA, typ, id.String()).Scan(&n)
		return n
	}

	api := "/api/v1/fos/compute/computers/"
	stream := map[string]string{"Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="}

	// Refused: another workspace's manager, naming A, or naming their own
	// workspace with A's machine id.
	for _, ws := range []uuid.UUID{wsA, wsB} {
		for _, p := range []struct{ method, path string }{
			{http.MethodPost, api + live.String() + "/exec"},
			{http.MethodGet, api + live.String() + "/exec/stream"},
			{http.MethodGet, api + live.String() + "/files"},
			{http.MethodGet, api + live.String() + "/files/content?path=/etc/hosts"},
			{http.MethodPut, api + live.String() + "/files/content?path=/tmp/x"},
		} {
			w := send(r, p.method, p.path, mgrB, ws, stream)
			if w.Code != http.StatusNotFound {
				t.Errorf("B's manager (header %s) %s %s: %d %s, want 404", ws, p.method, p.path, w.Code, w.Body.String())
			}
		}
	}
	// Refused: A's member (below manager) on A's own machine.
	for _, p := range []string{"/exec", "/exec/stream", "/files"} {
		method := http.MethodGet
		if p == "/exec" {
			method = http.MethodPost
		}
		if w := send(r, method, api+live.String()+p, memA, wsA, stream); w.Code != http.StatusForbidden {
			t.Errorf("A's member %s: %d %s, want 403", p, w.Code, w.Body.String())
		}
	}
	// Refused: a machine that isn't running. A command never wakes it
	// (waking is a spend through its own confirm), and nothing is logged.
	w := sendJSON(r, http.MethodPost, api+asleep.String()+"/exec", mgrA, wsA, `{"command":"echo hi","timeout_sec":5}`)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "not_live") {
		t.Errorf("exec on a stopped machine: %d %s, want 409 not_live", w.Code, w.Body.String())
	}
	if cm, err := fake.Client().GetComputer(ctx, providerOf(asleep)); err != nil || cm.Status == "active" {
		t.Errorf("a refused command woke the machine (%v, %v)", cm.Status, err)
	}
	if ws := send(r, http.MethodGet, api+asleep.String()+"/exec/stream", mgrA, wsA, stream); ws.Code != http.StatusConflict {
		t.Errorf("terminal on a stopped machine: %d %s, want 409", ws.Code, ws.Body.String())
	}
	if n := activity("computer.exec", asleep); n != 0 {
		t.Errorf("a refused command was logged as run (%d)", n)
	}
	// Refused: the stream from a foreign Origin (W01-SEC-07b) before any upgrade.
	foreign := map[string]string{"Origin": "https://evil.example"}
	for k, v := range stream {
		foreign[k] = v
	}
	if ws := send(r, http.MethodGet, api+live.String()+"/exec/stream", mgrA, wsA, foreign); ws.Code == http.StatusSwitchingProtocols || ws.Code == http.StatusOK {
		t.Errorf("a foreign Origin opened the terminal: %d", ws.Code)
	}

	// Allowed: A's manager runs a command on A's running machine, and the
	// activity log has it.
	w = sendJSON(r, http.MethodPost, api+live.String()+"/exec", mgrA, wsA, `{"command":"echo hi","timeout_sec":5}`)
	if w.Code != http.StatusOK {
		t.Fatalf("A's manager on A's machine: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		ExitCode int `json:"exit_code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.ExitCode != 0 {
		t.Errorf("the command's result: %s (%v)", w.Body.String(), err)
	}
	if n := activity("computer.exec", live); n != 1 {
		t.Errorf("the command isn't in the activity log (%d rows)", n)
	}
	if fl := send(r, http.MethodGet, api+live.String()+"/files", mgrA, wsA, nil); fl.Code != http.StatusOK {
		t.Errorf("A's manager lists files: %d %s", fl.Code, fl.Body.String())
	}

	// 3. No host shell, files or Canopy answer on a hosted server, whoever
	// asks and whatever header they carry.
	op := map[string]string{security.OperatorHeader: strings.Repeat("o", 40)}
	for k, v := range stream {
		op[k] = v
	}
	for _, p := range []string{"/api/v1/terminal/ws", "/api/v1/terminal/sessions", "/api/v1/filesystem/read?path=/etc/passwd", "/api/v1/filesystem/list",
		"/api/terminal/ws", "/api/filesystem/read", "/canopy", "/canopy/", "/canopy/socket/websocket", "/canopy/api/sessions"} {
		methods := []string{http.MethodGet, http.MethodPost}
		if p == "/canopy" {
			methods = methods[:1] // only GET is registered; POST redirects to /canopy/, probed next
		}
		for _, m := range methods {
			if w := send(r, m, p, ownerA, wsA, op); w.Code != http.StatusNotFound {
				t.Errorf("%s %s on a hosted server: %d, want 404", m, p, w.Code)
			}
		}
		if strings.HasPrefix(p, "/api/") && s.reached(http.MethodGet, strings.SplitN(p, "?", 2)[0]) {
			t.Errorf("%s reached a handler", p)
		}
	}
	// Canopy's own FounderOS routes can't attach anything hosted.
	for _, m := range []string{http.MethodPost, http.MethodDelete} {
		if w := send(r, m, "/api/v1/fos/canopy/instance", ownerA, wsA, op); w.Code < 400 {
			t.Errorf("%s /api/v1/fos/canopy/instance on a hosted server: %d %s", m, w.Code, w.Body.String())
		}
	}
	if w := send(r, http.MethodGet, "/api/v1/fos/canopy/status", mgrA, wsA, op); w.Code == http.StatusOK && strings.Contains(w.Body.String(), `"available":true`) {
		t.Errorf("Canopy says it's available on a hosted server: %s", w.Body.String())
	}
}

// sendJSON is send with a JSON body.
func sendJSON(r *gin.Engine, method, path string, u fostest.User, ws uuid.UUID, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	req.AddCookie(u.Cookie())
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}
