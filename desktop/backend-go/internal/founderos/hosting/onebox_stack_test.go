//go:build onebox

package hosting

// The one box in process mode (W15-20): the recipe's topology as local
// processes, because this Mac has no Docker. Started once for the package's
// onebox tests (TestOneBoxLoopback, TestOneBoxBackupRestore) and stopped by
// TestMain.
//
//   - Postgres: a scratch cluster (initdb, SCRAM on every network login, no
//     socket), the founderos database, then the recipe's own init scripts
//     (deploy/onebox/postgres/init/01-extensions.sql and 02-roles.sh);
//   - OptimalEngine: a second engine with its own port, data folder and key
//     (scripts/fos/oe-scratch.mjs, which never touches :4200 or .run/);
//   - the bucket: gofakes3, in this process;
//   - the API: the server built from this tree with -tags fos_hosted, in
//     production, with the env file the recipe asks for (checked by
//     scripts/fos/onebox-preflight --loopback) and compose's api environment,
//     serving a production web build of its own (never web/dist);
//   - the proxy: Caddy with deploy/onebox/Caddyfile, FOS_DOMAIN=127.0.0.1 and
//     FOS_TLS=internal. Caddy's listeners are moved to 127.0.0.1 (caddy adapt,
//     then the listen addresses rewritten), so nothing binds beyond loopback,
//     and the probes trust Caddy's local CA.
//
// Ports (W15 brief): API 8880, Postgres 9300, Caddy HTTPS 9301, OptimalEngine
// 9303, the bucket 9304; 9309 is a closed Redis address. Each must be free.
// Scratch: FOS_ONEBOX_DIR, else a temp folder; kept when FOS_ONEBOX_KEEP=1.
// The OptimalEngine build folder is FOS_OE_BUILD_DIR (oe-scratch's default
// otherwise). A web build can be reused with FOS_ONEBOX_WEB_DIST.
//
// It skips, and says why, when caddy, Postgres, mix, node or age is missing.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/johannesboyne/gofakes3"
	"github.com/johannesboyne/gofakes3/backend/s3mem"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const (
	portAPI   = 8880
	portPG    = 9300
	portHTTPS = 9301
	portOE    = 9303
	portS3    = 9304
	portNoRDS = 9309
	bucket    = "fos-media"
)

type proc struct {
	name string
	cmd  *exec.Cmd
	log  string
}

type oneBox struct {
	root, dir, pgBin string
	origin           string // https://127.0.0.1:9301
	env              map[string]string
	envFile          string
	pgPassword       string
	migPassword      string // fos_migrator, the ordinary owner (W01, 2026-11-25)
	bosPassword      string
	fosPassword      string
	oeURL, oeKey     string
	ageKey           string // the identity file (scratch; deleted with the folder)
	ageRecipient     string
	s3               *httptest.Server
	s3mem            *s3mem.Backend
	s3Endpoint       string
	client           *http.Client // HTTP/1.1 over TLS to Caddy, trusting its local CA
	procs            []*proc
	apiLog, proxyLog string

	mu     sync.Mutex
	bodies []string // every response body the probes read (media_via_signed_route)
	// Probes are paced under the global per-IP limit (20 a second, burst
	// 40): every probe comes from 127.0.0.1. spoofed_xff_ignored turns it off.
	burst bool
	last  time.Time
}

var (
	boxOnce sync.Once
	box     *oneBox
	boxErr  error
	boxSkip string
)

func TestMain(m *testing.M) {
	code := m.Run()
	if box != nil {
		box.stop()
	}
	os.Exit(code)
}

// stack returns the running one box, starting it on first use.
func stack(t *testing.T) *oneBox {
	t.Helper()
	boxOnce.Do(func() { box, boxSkip, boxErr = startOneBox() })
	if boxSkip != "" {
		t.Skip(boxSkip)
	}
	if boxErr != nil {
		t.Fatalf("the one box didn't start: %v", boxErr)
	}
	return box
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func portFree(p int) bool {
	l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
	if err != nil {
		return false
	}
	_ = l.Close()
	return true
}

func lookTool(names ...string) string {
	for _, n := range names {
		if strings.Contains(n, "/") {
			if _, err := os.Stat(n); err == nil {
				return n
			}
			continue
		}
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	return ""
}

func (b *oneBox) start(name string, cmd *exec.Cmd) (*proc, error) {
	logFile := filepath.Join(b.dir, "logs", name+".log")
	f, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	cmd.Stdout, cmd.Stderr = f, f
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		f.Close()
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	p := &proc{name: name, cmd: cmd, log: logFile}
	b.procs = append(b.procs, p)
	go func() { _ = cmd.Wait(); f.Close() }()
	return p, nil
}

func tail(file string, n int) string {
	b, _ := os.ReadFile(file)
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

func run(dir string, env []string, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	if env != nil {
		cmd.Env = env
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("%s %s: %w\n%s", filepath.Base(name), strings.Join(args, " "), err, tailString(string(out), 25))
	}
	return string(out), nil
}

func tailString(s string, n int) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

func waitFor(what string, timeout time.Duration, p *proc, ok func() bool) error {
	end := time.Now().Add(timeout)
	for time.Now().Before(end) {
		if p != nil && p.cmd.ProcessState != nil {
			return fmt.Errorf("%s exited before it was ready:\n%s", what, tail(p.log, 30))
		}
		if ok() {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	if p != nil {
		return fmt.Errorf("%s: not ready after %s:\n%s", what, timeout, tail(p.log, 30))
	}
	return fmt.Errorf("%s: not ready after %s", what, timeout)
}

// psql runs SQL on the scratch cluster as the superuser (over TCP, SCRAM).
func (b *oneBox) psql(db, sql string) (string, error) {
	return run(b.dir, append(os.Environ(), "PGPASSWORD="+b.pgPassword), filepath.Join(b.pgBin, "psql"),
		"-h", "127.0.0.1", "-p", fmt.Sprint(portPG), "-U", "postgres", "-d", db, "-XAtq", "-v", "ON_ERROR_STOP=1", "-c", sql)
}

func startOneBox() (b *oneBox, skip string, err error) {
	root := platform.RepoRoot()
	pgBin := os.Getenv("BUSINESSOS_PG_BIN")
	if pgBin == "" {
		pgBin = "/opt/homebrew/opt/postgresql@18/bin"
	}
	caddy := lookTool("/opt/homebrew/bin/caddy", "caddy")
	switch {
	case caddy == "":
		return nil, "caddy is not installed (brew install caddy); the loopback smoke needs it as the proxy", nil
	case lookTool(filepath.Join(pgBin, "initdb")) == "":
		return nil, "Postgres isn't at " + pgBin + " (set BUSINESSOS_PG_BIN); the loopback smoke needs a scratch cluster", nil
	case lookTool("mix") == "":
		return nil, "mix (Elixir) is not on PATH; the loopback smoke runs a second OptimalEngine", nil
	case lookTool("node") == "":
		return nil, "node is not on PATH; the loopback smoke builds the web app and starts OptimalEngine with it", nil
	case lookTool("/opt/homebrew/bin/age", "age") == "" || lookTool("/opt/homebrew/bin/age-keygen", "age-keygen") == "":
		return nil, "age is not installed; the backup round trip encrypts with it", nil
	}
	for name, p := range map[string]int{"API": portAPI, "Postgres": portPG, "Caddy HTTPS": portHTTPS, "OptimalEngine": portOE, "the bucket": portS3, "the closed Redis address": portNoRDS} {
		if !portFree(p) {
			return nil, "", fmt.Errorf("port %d (%s) is in use", p, name)
		}
	}

	dir := os.Getenv("FOS_ONEBOX_DIR")
	if dir == "" {
		if dir, err = os.MkdirTemp("", "fos-onebox-"); err != nil {
			return nil, "", err
		}
	} else if err = os.MkdirAll(dir, 0o700); err != nil {
		return nil, "", err
	}
	b = &oneBox{root: root, dir: dir, pgBin: pgBin, origin: fmt.Sprintf("https://127.0.0.1:%d", portHTTPS)}
	defer func() {
		if err != nil {
			b.stop()
			b = nil
		}
	}()
	for _, d := range []string{"logs", "bin", "run", "home", "caddy/data", "caddy/config", "oe", "storage"} {
		if err = os.MkdirAll(filepath.Join(dir, d), 0o700); err != nil {
			return
		}
	}
	b.apiLog = filepath.Join(dir, "logs", "api.log")
	b.proxyLog = filepath.Join(dir, "logs", "proxy.log")

	// 1. Postgres: SCRAM only, no socket, the founderos database.
	b.pgPassword, b.migPassword, b.bosPassword, b.fosPassword = randHex(24), randHex(24), randHex(24), randHex(24)
	pwFile := filepath.Join(dir, "pgpass-init")
	if err = os.WriteFile(pwFile, []byte(b.pgPassword+"\n"), 0o600); err != nil {
		return
	}
	pgData := filepath.Join(dir, "pg")
	if _, err = run(dir, nil, filepath.Join(pgBin, "initdb"), "-D", pgData, "-U", "postgres", "--pwfile", pwFile,
		"--auth-host=scram-sha-256", "--auth-local=reject", "-E", "UTF8", "--no-instructions"); err != nil {
		return
	}
	_ = os.Remove(pwFile)
	opts := fmt.Sprintf("-p %d -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c password_encryption=scram-sha-256 -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c max_connections=80", portPG)
	if _, err = run(dir, nil, filepath.Join(pgBin, "pg_ctl"), "-D", pgData, "-l", filepath.Join(dir, "logs", "postgres.log"), "-w", "-t", "120", "-o", opts, "start"); err != nil {
		return
	}
	b.procs = append(b.procs, &proc{name: "postgres"}) // stopped with pg_ctl
	if _, err = b.psql("postgres", "CREATE DATABASE founderos"); err != nil {
		return
	}
	pgEnv := append(os.Environ(), "PGPASSWORD="+b.pgPassword)
	if _, err = run(dir, pgEnv, filepath.Join(pgBin, "psql"), "-h", "127.0.0.1", "-p", fmt.Sprint(portPG), "-U", "postgres", "-d", "founderos",
		"-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", filepath.Join(root, "deploy/onebox/postgres/init/01-extensions.sql")); err != nil {
		return
	}
	dsn := func(user, pw string) string {
		return fmt.Sprintf("postgres://%s:%s@127.0.0.1:%d/founderos?sslmode=disable", user, pw, portPG)
	}
	rolesEnv := append(pgEnv,
		"PSQL="+filepath.Join(pgBin, "psql")+fmt.Sprintf(" -h 127.0.0.1 -p %d -v ON_ERROR_STOP=1 --username postgres --no-password", portPG),
		"POSTGRES_DB=founderos",
		"MIGRATE_DATABASE_URL="+dsn("fos_migrator", b.migPassword),
		"DATABASE_URL="+dsn("bos_app", b.bosPassword),
		"FOS_DATABASE_URL="+dsn("fos_app", b.fosPassword))
	if _, err = run(dir, rolesEnv, "/bin/sh", filepath.Join(root, "deploy/onebox/postgres/init/02-roles.sh")); err != nil {
		return
	}

	// 2. The bucket.
	b.s3mem = s3mem.New()
	if err = b.s3mem.CreateBucket(bucket); err != nil {
		return
	}
	l, lerr := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", portS3))
	if lerr != nil {
		err = lerr
		return
	}
	b.s3 = httptest.NewUnstartedServer(gofakes3.New(b.s3mem).Server())
	_ = b.s3.Listener.Close()
	b.s3.Listener = l
	b.s3.Start()
	b.s3Endpoint = fmt.Sprintf("http://127.0.0.1:%d", portS3)

	// 3. OptimalEngine, its own port, data and key.
	oeEnv := append(os.Environ(), "TMPDIR="+filepath.Join(dir, "run"))
	if os.Getenv("FOS_OE_BUILD_DIR") == "" {
		oeEnv = append(oeEnv, "FOS_OE_BUILD_DIR="+filepath.Join(os.TempDir(), "fos-oe-build"))
	}
	oeCmd := exec.Command("node", filepath.Join(root, "scripts/fos/oe-scratch.mjs"), "--port", fmt.Sprint(portOE), "--root", filepath.Join(dir, "oe"), "--embedder", "none")
	oeCmd.Dir = root
	oeCmd.Env = oeEnv
	oe, oerr := b.start("oe", oeCmd)
	if oerr != nil {
		err = oerr
		return
	}
	b.oeURL = fmt.Sprintf("http://127.0.0.1:%d", portOE)

	// 4. Builds, while the engine starts: the hosted server and a web build.
	serverBin := filepath.Join(dir, "bin", "server")
	if _, err = run(filepath.Join(root, "desktop/backend-go"), nil, "go", "build", "-tags", "fos_hosted", "-o", serverBin, "./cmd/server"); err != nil {
		return
	}
	webDist := os.Getenv("FOS_ONEBOX_WEB_DIST")
	if webDist == "" {
		webDist = filepath.Join(dir, "web-dist")
		if _, err = run(filepath.Join(root, "web"), append(os.Environ(), "VITE_FOS_API_URL="), filepath.Join(root, "web/node_modules/.bin/vite"),
			"build", "--outDir", webDist, "--emptyOutDir", "--logLevel", "warn"); err != nil {
			return
		}
	}

	// 5. The engine's key, once it answers.
	keyFile := filepath.Join(dir, "oe", "bootstrap_key")
	if err = waitFor("OptimalEngine", 20*time.Minute, oe, func() bool {
		k, e := os.ReadFile(keyFile)
		if e != nil {
			return false
		}
		b.oeKey = strings.TrimSpace(string(k))
		return httpStatus(b.oeURL+"/api/health", b.oeKey) == http.StatusOK
	}); err != nil {
		return
	}

	// 6. The age key pair (backups) and the env file.
	b.ageKey = filepath.Join(dir, "age-identity.txt")
	if _, err = run(dir, nil, lookTool("/opt/homebrew/bin/age-keygen", "age-keygen"), "-o", b.ageKey); err != nil {
		return
	}
	pub, perr := run(dir, nil, lookTool("/opt/homebrew/bin/age-keygen", "age-keygen"), "-y", b.ageKey)
	if perr != nil {
		err = perr
		return
	}
	b.ageRecipient = strings.TrimSpace(pub)
	tek := make([]byte, 32)
	_, _ = rand.Read(tek)
	b.env = map[string]string{
		"FOS_DOMAIN": "127.0.0.1", "FOS_TLS": "internal",
		"BASE_URL": b.origin, "APP_URL": b.origin, "FOUNDEROS_API_URL": b.origin, "FOS_WORKER_PUBLIC_URL": b.origin,
		"ALLOWED_ORIGINS":       b.origin,
		"SECRET_KEY":            randHex(32),
		"TOKEN_ENCRYPTION_KEY":  base64.StdEncoding.EncodeToString(tek),
		"REDIS_KEY_HMAC_SECRET": randHex(32), "INTERNAL_API_SECRET": randHex(32), "WEBHOOK_SIGNING_SECRET": randHex(16),
		"POSTGRES_PASSWORD":     b.pgPassword,
		"MIGRATE_DATABASE_URL":  dsn("fos_migrator", b.migPassword),
		"DATABASE_URL":          dsn("bos_app", b.bosPassword),
		"FOS_DATABASE_URL":      dsn("fos_app", b.fosPassword),
		"OPTIMAL_BOOTSTRAP_KEY": b.oeKey, "OE_CONNECTOR_KEY": randHex(32),
		"FOS_STORAGE": "s3", "FOS_S3_ENDPOINT": b.s3Endpoint, "FOS_S3_BUCKET": bucket,
		"FOS_S3_KEY": "onebox" + randHex(6), "FOS_S3_SECRET": randHex(20), "FOS_S3_REGION": "us-east-1",
		"FOS_SIGNUP": "invite", "FOS_SIGN_IN": "1", "CONTAINER_MANAGER_ENABLED": "false", "ENABLE_LOCAL_MODELS": "false",
		"FOS_BACKUP_AGE_RECIPIENT": b.ageRecipient,
	}
	var envText strings.Builder
	envText.WriteString("# The loopback one box's env file (TestOneBoxLoopback). Scratch only.\n")
	for _, k := range sortedKeys(b.env) {
		fmt.Fprintf(&envText, "%s=%s\n", k, b.env[k])
	}
	b.envFile = filepath.Join(dir, "onebox.env")
	if err = os.WriteFile(b.envFile, []byte(envText.String()), 0o600); err != nil {
		return
	}

	// 7. The API: compose's api environment, in process mode (loopback,
	// the proxy on 127.0.0.1 trusted), plus the env file.
	serverEnv := []string{"PATH=" + os.Getenv("PATH"), "HOME=" + filepath.Join(dir, "home"), "TMPDIR=" + filepath.Join(dir, "run")}
	for _, k := range sortedKeys(b.env) {
		serverEnv = append(serverEnv, k+"="+b.env[k])
	}
	serverEnv = append(serverEnv,
		"ENVIRONMENT=production",
		"GIN_MODE=release",
		"POSTGRES_PASSWORD=",    // compose blanks it: the API migrates as fos_migrator
		"SERVER_HOST=127.0.0.1", // compose binds 0.0.0.0 inside its private network; here loopback
		fmt.Sprintf("SERVER_PORT=%d", portAPI),
		"FOS_TRUSTED_PROXIES=127.0.0.1/32", // the proxy's address in process mode
		"FOS_WEB_DIR="+webDist,
		"OPTIMAL_ENGINE_URL="+b.oeURL,
		fmt.Sprintf("REDIS_URL=redis://127.0.0.1:%d/0", portNoRDS), // no Redis on the box (a closed port, not upstream's localhost:6379 default)
	)
	apiCmd := exec.Command(serverBin)
	apiCmd.Dir = filepath.Join(dir, "run")
	apiCmd.Env = serverEnv
	api, aerr := b.start("api", apiCmd)
	if aerr != nil {
		err = aerr
		return
	}
	if err = waitFor("the API's /health", 5*time.Minute, api, func() bool {
		return httpStatus(fmt.Sprintf("http://127.0.0.1:%d/health", portAPI), "") == http.StatusOK
	}); err != nil {
		return
	}

	// 8. The proxy: the one-box Caddyfile, adapted, listeners on loopback.
	caddyEnv := []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + filepath.Join(dir, "caddy"),
		"XDG_DATA_HOME=" + filepath.Join(dir, "caddy/data"), "XDG_CONFIG_HOME=" + filepath.Join(dir, "caddy/config"),
		"FOS_DOMAIN=127.0.0.1", "FOS_TLS=internal",
		fmt.Sprintf("FOS_API_UPSTREAM=127.0.0.1:%d", portAPI),
		fmt.Sprintf("FOS_HTTPS_PORT=%d", portHTTPS), fmt.Sprintf("FOS_HTTP_PORT=%d", portNoRDS),
		"FOS_CADDY_ADMIN=off",
	}
	adapted, aerr2 := runOut(dir, caddyEnv, caddy, "adapt", "--adapter", "caddyfile", "--config", filepath.Join(root, "deploy/onebox/Caddyfile"))
	if aerr2 != nil {
		err = aerr2
		return
	}
	cfgJSON, cerr := loopbackCaddy(adapted)
	if cerr != nil {
		err = cerr
		return
	}
	caddyCfg := filepath.Join(dir, "caddy.json")
	if err = os.WriteFile(caddyCfg, cfgJSON, 0o600); err != nil {
		return
	}
	proxyCmd := exec.Command(caddy, "run", "--config", caddyCfg)
	proxyCmd.Dir = dir
	proxyCmd.Env = caddyEnv
	proxy, perr2 := b.start("proxy", proxyCmd)
	if perr2 != nil {
		err = perr2
		return
	}
	caFile := filepath.Join(dir, "caddy/data/caddy/pki/authorities/local/root.crt")
	if err = waitFor("Caddy's local CA", time.Minute, proxy, func() bool { _, e := os.Stat(caFile); return e == nil }); err != nil {
		return
	}
	pem, _ := os.ReadFile(caFile)
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		err = fmt.Errorf("can't read Caddy's local CA at %s", caFile)
		return
	}
	b.client = &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			Proxy:           nil,
			TLSClientConfig: &tls.Config{RootCAs: pool, ServerName: "127.0.0.1", MinVersion: tls.VersionTLS12},
			// HTTP/1.1, so a WebSocket upgrade can be sent as browsers do.
			TLSNextProto:      map[string]func(string, *tls.Conn) http.RoundTripper{},
			ForceAttemptHTTP2: false,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	if err = waitFor("/health through the proxy", time.Minute, proxy, func() bool {
		resp, e := b.client.Get(b.origin + "/health")
		if e != nil {
			return false
		}
		resp.Body.Close()
		return resp.StatusCode == http.StatusOK
	}); err != nil {
		return
	}
	return b, "", nil
}

func runOut(dir string, env []string, name string, args ...string) ([]byte, error) {
	cmd := exec.Command(name, args...)
	cmd.Dir, cmd.Env = dir, env
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w\n%s", filepath.Base(name), strings.Join(args, " "), err, tailString(stderr.String(), 15))
	}
	return out, nil
}

// loopbackCaddy moves every listener of the adapted Caddyfile to 127.0.0.1
// and turns off the HTTP-to-HTTPS redirect listener, which would bind every
// interface. Nothing else in the config changes.
func loopbackCaddy(adapted []byte) ([]byte, error) {
	var cfg map[string]any
	if err := json.Unmarshal(adapted, &cfg); err != nil {
		return nil, fmt.Errorf("caddy adapt gave no JSON: %w", err)
	}
	apps, _ := cfg["apps"].(map[string]any)
	httpApp, _ := apps["http"].(map[string]any)
	servers, _ := httpApp["servers"].(map[string]any)
	if len(servers) == 0 {
		return nil, fmt.Errorf("the adapted Caddyfile has no HTTP server")
	}
	for _, s := range servers {
		srv, _ := s.(map[string]any)
		listen, _ := srv["listen"].([]any)
		for i, l := range listen {
			addr := fmt.Sprint(l)
			if strings.HasPrefix(addr, ":") {
				listen[i] = "127.0.0.1" + addr
			} else {
				return nil, fmt.Errorf("unexpected listener %q", addr)
			}
		}
		ah, _ := srv["automatic_https"].(map[string]any)
		if ah == nil {
			ah = map[string]any{}
		}
		ah["disable_redirects"] = true
		srv["automatic_https"] = ah
	}
	return json.Marshal(cfg)
}

func httpStatus(u, bearer string) int {
	req, _ := http.NewRequest(http.MethodGet, u, nil)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	c := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil}}
	resp, err := c.Do(req)
	if err != nil {
		return 0
	}
	resp.Body.Close()
	return resp.StatusCode
}

func sortedKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j] < out[j-1]; j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

func (b *oneBox) stop() {
	for i := len(b.procs) - 1; i >= 0; i-- {
		p := b.procs[i]
		if p.name == "postgres" {
			_, _ = run(b.dir, nil, filepath.Join(b.pgBin, "pg_ctl"), "-D", filepath.Join(b.dir, "pg"), "-m", "fast", "-w", "stop")
			continue
		}
		if p.cmd == nil || p.cmd.Process == nil || p.cmd.ProcessState != nil {
			continue
		}
		_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGTERM)
		done := make(chan struct{})
		go func() {
			for p.cmd.ProcessState == nil {
				time.Sleep(100 * time.Millisecond)
			}
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(20 * time.Second):
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
		}
	}
	if b.s3 != nil {
		b.s3.Close()
	}
	if os.Getenv("FOS_ONEBOX_KEEP") != "1" && os.Getenv("FOS_ONEBOX_DIR") == "" {
		_ = os.RemoveAll(b.dir)
	} else {
		// Keep the logs; never the keys.
		_ = os.Remove(b.ageKey)
		_ = os.Remove(b.envFile)
		_ = os.Remove(filepath.Join(b.dir, "oe", "bootstrap_key"))
	}
}

// ---- probes ----------------------------------------------------------------

type user struct {
	email, password, name string
	jar                   *cookiejar.Jar
	workspace             string
}

func newUser(label string) *user {
	jar, _ := cookiejar.New(nil)
	return &user{
		email:    fmt.Sprintf("w15-%s-%s@example.test", label, randHex(3)),
		password: "W15pw-" + randHex(12),
		name:     "W15 MARK " + randHex(6),
		jar:      jar,
	}
}

func (u *user) cookie(origin, name string) string {
	o, _ := url.Parse(origin)
	for _, c := range u.jar.Cookies(o) {
		if c.Name == name {
			return c.Value
		}
	}
	return ""
}

type reply struct {
	status int
	header http.Header
	body   []byte
}

func (r reply) json(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(r.body, &m); err != nil {
		t.Fatalf("not JSON (%d): %.300s", r.status, r.body)
	}
	return m
}

// do sends one request through the proxy as u (nil: signed out), with the
// public Origin, the CSRF double submit and the workspace header.
func (b *oneBox) do(t *testing.T, u *user, method, path string, body io.Reader, hdr map[string]string) reply {
	t.Helper()
	req, err := http.NewRequest(method, b.origin+path, body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", b.origin)
	req.Header.Set("Accept", "application/json")
	if body != nil && hdr["Content-Type"] == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	client := *b.client
	if u != nil {
		client.Jar = u.jar
		if method != http.MethodGet && method != http.MethodHead {
			if u.cookie(b.origin, "csrf_token") == "" {
				b.do(t, u, http.MethodGet, "/api/v1/auth/csrf", nil, nil)
			}
			req.Header.Set("X-CSRF-Token", u.cookie(b.origin, "csrf_token"))
		}
		if u.workspace != "" {
			req.Header.Set(platform.WorkspaceHeader, u.workspace)
		}
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	b.mu.Lock()
	if !b.burst {
		if wait := 70*time.Millisecond - time.Since(b.last); wait > 0 {
			time.Sleep(wait)
		}
	}
	b.last = time.Now()
	b.mu.Unlock()
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	b.mu.Lock()
	b.bodies = append(b.bodies, string(data))
	b.mu.Unlock()
	return reply{status: resp.StatusCode, header: resp.Header, body: data}
}

func (b *oneBox) signUp(t *testing.T, u *user, invite string) reply {
	t.Helper()
	in := map[string]string{"email": u.email, "password": u.password, "name": u.name}
	if invite != "" {
		in["invite"] = invite
	}
	body, _ := json.Marshal(in)
	return b.do(t, u, http.MethodPost, "/api/v1/auth/sign-up/email", bytes.NewReader(body), nil)
}

// readSSE reads one SSE frame (up to the blank line) within d.
func readSSE(r *bufio.Reader, d time.Duration) (string, error) {
	type res struct {
		s   string
		err error
	}
	ch := make(chan res, 1)
	go func() {
		var sb strings.Builder
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				ch <- res{sb.String(), err}
				return
			}
			if strings.TrimSpace(line) == "" && sb.Len() > 0 {
				ch <- res{sb.String(), nil}
				return
			}
			sb.WriteString(line)
		}
	}()
	select {
	case x := <-ch:
		return x.s, x.err
	case <-time.After(d):
		return "", context.DeadlineExceeded
	}
}

// gofakes3ListPage is one page of up to 1,000 keys.
func gofakes3ListPage() gofakes3.ListBucketPage { return gofakes3.ListBucketPage{MaxKeys: 1000} }
