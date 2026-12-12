//go:build !fos_hosted

package founderos_test

// W12-29: the later surfaces in a demo workspace. The host terminal slug
// resolves to its scripted fake there, so local operator mode is off for a
// window in it and Electron opens no PTY (desktop/src/main/terminal); the
// BusinessOS desktop and Canopy are off, and their routes refuse it.
// Web Push: internal/founderos/notify (TestDemoWebPushRefused).

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
	"github.com/rhl/businessos-backend/internal/middleware"
)

const w1229Secret = "w12-29-operator-secret-0123456789abcdef"

func TestDemoTerminalIsFake(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "w12-29-test-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)

	owner := fostest.NewUser(t, pool, "w1229-owner")
	real := fostest.NewWorkspace(t, pool, owner, "w12-29 real")
	demo := fostest.NewDemoWorkspace(t, pool, owner, real)
	bg := context.Background()
	if _, err := pool.Exec(bg, `INSERT INTO fos_install_operator (user_id) VALUES ($1)
		ON CONFLICT (singleton) DO UPDATE SET user_id = EXCLUDED.user_id`, owner.ID); err != nil {
		t.Fatal(err)
	}
	security.InstallOperator(security.Operator{Secret: w1229Secret, LoopbackBind: true, DB: fostest.AppFor(t, pool)})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })

	// The resolver: the host PTY for the real workspace, the scripted fake
	// for every demo scope (a person's, an agent's, a job's, an uncached one).
	userCtx := func(ws uuid.UUID) context.Context {
		return platform.WithScope(bg, platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner})
	}
	if c := d.Clients.Resolve(userCtx(real), terminal.Slug); !terminal.IsHostPTY(c) {
		t.Fatalf("real workspace: %T, want the host PTY", c)
	}
	for name, ctx := range map[string]context.Context{
		"user":  userCtx(demo),
		"agent": platform.AgentScope(userCtx(demo), uuid.NewString()),
		"job":   platform.JobScope(bg, demo, "demo.advance"),
	} {
		c := d.Clients.Resolve(ctx, terminal.Slug)
		sc, ok := c.(terminal.Scripted)
		if !ok {
			t.Fatalf("demo %s scope: %T, want the scripted terminal", name, c)
		}
		if got := sc.Run("pwd"); got != "/Users/pinecrest" {
			t.Fatalf("scripted pwd: %q", got)
		}
		if got := sc.Run("rm -rf ~"); got != "zsh: command not found: rm" {
			t.Fatalf("scripted rm: %q", got)
		}
	}

	get := func(path string, ws *uuid.UUID, operatorHeader bool) (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(owner.Cookie())
		if ws != nil {
			req.Header.Set(platform.WorkspaceHeader, ws.String())
		}
		if operatorHeader {
			req.Header.Set(security.OperatorHeader, w1229Secret)
		}
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		var body map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		return w.Code, body
	}

	// Local operator mode, which Electron asks before every PTY and file
	// call: on for the install operator with the secret, off in demo.
	const op = "/api/v1/fos/local/operator"
	if code, b := get(op, nil, true); code != 200 || b["operator"] != true {
		t.Fatalf("no workspace named: %d %v", code, b)
	}
	if code, b := get(op, &real, true); code != 200 || b["operator"] != true {
		t.Fatalf("real workspace: %d %v", code, b)
	}
	if code, b := get(op, &demo, true); code != 200 || b["operator"] != false || b["reason"] != "demo_workspace" {
		t.Fatalf("demo workspace: %d %v", code, b)
	}
	// Without the secret the answer stays the plain one: demo adds no way in.
	if _, b := get(op, &demo, false); b["operator"] != false || b["reason"] != "not_electron" {
		t.Fatalf("demo without the secret: %v", b)
	}

	// The BusinessOS desktop isn't offered in demo.
	if code, b := get("/api/v1/fos/desktop/apps", &demo, true); code != 200 || b["available"] != false || b["url"] != nil {
		t.Fatalf("desktop apps in demo: %d %v", code, b)
	}

	// Desktop and Canopy are off in demo, so Canopy's routes answer 404 there.
	if code, _ := get("/api/v1/fos/canopy/status", &demo, true); code != 404 {
		t.Fatalf("canopy status in demo: %d", code)
	}
	if code, _ := get("/api/v1/fos/canopy/status", &real, true); code == 404 {
		t.Fatalf("canopy status in the real workspace: %d", code)
	}
	off, err := d.DisabledModules(userCtx(demo))
	if err != nil || !off["desktop"] || !off["canopy"] {
		t.Fatalf("demo modules off: %v %v", off, err)
	}
	if off, _ := d.DisabledModules(userCtx(real)); off["desktop"] || off["canopy"] {
		t.Fatalf("real modules off: %v", off)
	}
}
