package main

// FounderOS 2.1 W15-01: the router built with the one-box env has no host
// shell and no host files. The env is the recipe's own: the api service's
// environment in deploy/onebox/compose.yml plus every name in
// deploy/onebox/onebox.env.example, filled with test values. Run it in both
// builds:
//
//	go test ./cmd/server -run TestHostedProfileHasNoHostShell
//	go test -tags fos_hosted ./cmd/server -run TestHostedProfileHasNoHostShell
//
// The spec names ./internal/founderos/hosting for this test; it lives here
// because the real route table is registerRoutes in package main, which no
// other package can import (BUILD-LOG W15-01).

import (
	"bufio"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/services"
	"gopkg.in/yaml.v3"
)

// oneBoxEnv is the api container's environment: compose's environment block
// over the env file's names. Values the template leaves empty get test values
// of the right shape; nothing here is a real key.
func oneBoxEnv(t *testing.T) map[string]string {
	t.Helper()
	root := platform.RepoRoot()
	env := map[string]string{}
	f, err := os.Open(filepath.Join(root, "deploy/onebox/onebox.env.example"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, _ := strings.Cut(line, "=")
		env[k] = v
	}
	fill := map[string]string{
		"FOS_DOMAIN": "app.example.test", "FOS_TLS": "ops@example.test",
		"BASE_URL": "https://app.example.test", "APP_URL": "https://app.example.test",
		"FOUNDEROS_API_URL": "https://app.example.test", "FOS_WORKER_PUBLIC_URL": "https://app.example.test",
		"ALLOWED_ORIGINS": "https://app.example.test",
		"SECRET_KEY":      strings.Repeat("s", 64), "TOKEN_ENCRYPTION_KEY": "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
		"REDIS_KEY_HMAC_SECRET": strings.Repeat("r", 32), "INTERNAL_API_SECRET": strings.Repeat("i", 32),
		"WEBHOOK_SIGNING_SECRET": strings.Repeat("w", 16),
	}
	for k, v := range fill {
		if env[k] == "" {
			env[k] = v
		}
	}
	var compose struct {
		Services map[string]struct {
			Environment map[string]string `yaml:"environment"`
		} `yaml:"services"`
	}
	b, err := os.ReadFile(filepath.Join(root, "deploy/onebox/compose.yml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := yaml.Unmarshal(b, &compose); err != nil {
		t.Fatal(err)
	}
	api := compose.Services["api"].Environment
	if api["ENVIRONMENT"] != "production" || api["SERVER_HOST"] == "" {
		t.Fatalf("compose.yml's api environment isn't the hosted one: %v", api)
	}
	for k, v := range api {
		env[k] = v
	}
	return env
}

func TestHostedProfileHasNoHostShell(t *testing.T) {
	gin.SetMode(gin.TestMode)
	env := oneBoxEnv(t)
	for k, v := range env {
		t.Setenv(k, v)
	}
	// An operator secret in the env proves production wins over it.
	t.Setenv("FOS_OPERATOR_SECRET", strings.Repeat("o", 40))
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.IsProduction() || cfg.ContainerManagerEnabled || security.IsLoopbackHost(cfg.ServerHost) {
		t.Fatalf("not the hosted config: production=%v containers=%v host=%q", cfg.IsProduction(), cfg.ContainerManagerEnabled, cfg.ServerHost)
	}
	if _, err := checkBind(cfg); err != nil {
		t.Fatalf("the one-box bind is refused: %v", err)
	}

	owner := fostest.DB(t)
	up, app := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	fcfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	fcfg.StorageDir = t.TempDir()
	fcfg.SecretKey = "w15-hosted-secret"
	founderos.Install(founderos.Build(fcfg, app, nil))
	t.Cleanup(func() { founderos.Install(nil) })
	// What bootstrap does with this config (installSecurityGates).
	if err := installSecurityGates(cfg, app, os.Getenv("FOS_OPERATOR_SECRET")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		security.InstallOperator(security.Operator{})
		security.InstallGate(security.Gate{})
	})
	if security.CurrentOperator().Available() {
		t.Fatal("operator mode is available with the one-box env")
	}

	r := gin.New()
	r.Use(firewall.Middleware(firewall.Default()))
	s := &spy{seen: map[string]int{}}
	r.Use(s.middleware())
	appSvc := &AppServices{cfg: cfg, router: r, pool: up, fosPool: app, dbConnected: true, instanceID: "w15test", startTime: time.Now()}
	notifications := services.NewNotificationService(up, services.NewSSEBroadcaster())
	appSvc.handlers = handlers.NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, notifications, nil, nil)
	appSvc.jobsHandler = handlers.NewBackgroundJobsHandler(up)
	registerRoutes(appSvc, nil, nil)

	for _, rt := range r.Routes() {
		for _, pre := range []string{"/api/terminal", "/api/v1/terminal", "/api/filesystem", "/api/v1/filesystem"} {
			if rt.Path == pre || strings.HasPrefix(rt.Path, pre+"/") {
				t.Errorf("%s %s is registered with the one-box env", rt.Method, rt.Path)
			}
		}
	}
	u := fostest.NewUser(t, owner, "w15-hosted-owner")
	ws := fostest.NewWorkspace(t, owner, u, "w15-hosted")
	operator := map[string]string{security.OperatorHeader: strings.Repeat("o", 40), "Upgrade": "websocket", "Connection": "Upgrade"}
	for _, p := range []string{"/api/v1/terminal/ws", "/api/v1/filesystem/list", "/api/terminal/ws", "/api/filesystem/list", "/api/v1/terminal/sessions", "/api/v1/filesystem/read"} {
		for _, m := range []string{http.MethodGet, http.MethodPost} {
			w := send(r, m, p, u, ws, operator)
			if w.Code != http.StatusNotFound {
				t.Errorf("%s %s: %d, want 404", m, p, w.Code)
			}
			if s.reached(m, p) {
				t.Errorf("%s %s reached a handler", m, p)
			}
		}
	}
}
