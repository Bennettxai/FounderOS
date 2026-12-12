package main

// FounderOS 2.1 W01: exposure and logging rules for the server process.
//   SEC-02a TestNonLoopbackBindRefused
//   SEC-02d TestTrustedProxyConfig, TestNoRawForwardedForReads
//   LOG-02  TestNoRequestHeaderLogging
//   SEC-03a TestBootRefusesUnsafeFounderOSLogin

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestNonLoopbackBindRefused(t *testing.T) {
	for _, c := range []struct {
		name    string
		cfg     config.Config
		ok      bool
		warning bool
	}{
		{name: "default (unset) is loopback", cfg: config.Config{Environment: "development"}, ok: true},
		{name: "127.0.0.1", cfg: config.Config{ServerHost: "127.0.0.1"}, ok: true},
		{name: "::1", cfg: config.Config{ServerHost: "::1"}, ok: true},
		{name: "localhost", cfg: config.Config{ServerHost: "localhost"}, ok: true},
		{name: "0.0.0.0 in development", cfg: config.Config{Environment: "development", ServerHost: "0.0.0.0"}},
		{name: "a LAN address in development", cfg: config.Config{Environment: "development", ServerHost: "192.168.1.20"}},
		{name: "production with an http BASE_URL", cfg: config.Config{Environment: "production", ServerHost: "0.0.0.0", BaseURL: "http://app.example.test", TrustedProxies: "10.0.0.0/8"}},
		{name: "production without trusted proxies", cfg: config.Config{Environment: "production", ServerHost: "0.0.0.0", BaseURL: "https://app.example.test"}},
		{name: "the hosted triple", cfg: config.Config{Environment: "production", ServerHost: "0.0.0.0", BaseURL: "https://app.example.test", TrustedProxies: "10.0.0.0/8"}, ok: true},
		{name: "FOS_BIND_ANY_OK=1 (container development)", cfg: config.Config{Environment: "development", ServerHost: "0.0.0.0", BindAnyOK: true}, ok: true, warning: true},
	} {
		warning, err := checkBind(&c.cfg)
		if c.ok && err != nil {
			t.Errorf("%s: refused: %v", c.name, err)
		}
		if !c.ok && !errors.Is(err, errBindRefused) {
			t.Errorf("%s: allowed (want refused)", c.name)
		}
		if c.warning != (warning != "") {
			t.Errorf("%s: warning %q, want one=%v", c.name, warning, c.warning)
		}
	}
}

func TestTrustedProxyConfig(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ip := func(trusted, remote, xff string) string {
		t.Helper()
		r := gin.New()
		if err := applyTrustedProxies(r, &config.Config{TrustedProxies: trusted}); err != nil {
			t.Fatal(err)
		}
		var got string
		r.GET("/", func(c *gin.Context) { got = c.ClientIP() })
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.RemoteAddr = remote
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
			req.Header.Set("X-Real-IP", "198.51.100.77")
		}
		r.ServeHTTP(httptest.NewRecorder(), req)
		return got
	}
	if got := ip("", "203.0.113.5:1234", "1.2.3.4"); got != "203.0.113.5" {
		t.Errorf("no trusted proxy: a spoofed X-Forwarded-For was used (%s)", got)
	}
	if got := ip("", "127.0.0.1:1234", "1.2.3.4"); got != "127.0.0.1" {
		t.Errorf("no trusted proxy, loopback peer: %s (gin's default trusts every proxy; FOS_TRUSTED_PROXIES empty must trust none)", got)
	}
	if got := ip("127.0.0.1", "127.0.0.1:1234", "1.2.3.4, 203.0.113.9"); got != "203.0.113.9" {
		t.Errorf("behind a trusted 127.0.0.1 proxy: %s, want the rightmost untrusted hop 203.0.113.9", got)
	}
	if got := ip("127.0.0.1", "198.51.100.3:1234", "1.2.3.4"); got != "198.51.100.3" {
		t.Errorf("an untrusted peer: %s, want its own address", got)
	}
	if got := ip("10.0.0.0/8, 127.0.0.1", "10.1.2.3:1234", "203.0.113.9, 10.9.9.9"); got != "203.0.113.9" {
		t.Errorf("a CIDR list: %s", got)
	}
	if err := applyTrustedProxies(gin.New(), &config.Config{TrustedProxies: "not-an-ip"}); err == nil {
		t.Error("an invalid FOS_TRUSTED_PROXIES was accepted")
	}
}

// goFiles lists the non-test Go files under internal/ and cmd/.
func goFiles(t *testing.T) []string {
	t.Helper()
	root := filepath.Join("..", "..")
	var out []string
	for _, dir := range []string{"internal", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if !d.IsDir() && strings.HasSuffix(p, ".go") && !strings.HasSuffix(p, "_test.go") {
				out = append(out, p)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(out) < 500 {
		t.Fatalf("only %d Go files found; wrong directory?", len(out))
	}
	return out
}

func TestNoRawForwardedForReads(t *testing.T) {
	re := regexp.MustCompile(`(?i)(Header\.Get|GetHeader|Header\.Values|Header\[)\(?\s*"(X-Forwarded-For|X-Real-Ip|X-Client-Ip|Forwarded|True-Client-Ip|CF-Connecting-IP)"`)
	for _, f := range goFiles(t) {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(b), "\n") {
			if re.MatchString(line) {
				t.Errorf("%s:%d reads a forwarded-for header directly; use gin's c.ClientIP() (FOS_TRUSTED_PROXIES): %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}

// TestNoRequestHeaderLogging: no request's headers (they hold the session
// cookie and tokens) are handed to a logger anywhere in internal/ or cmd/.
func TestNoRequestHeaderLogging(t *testing.T) {
	loggers := map[string]bool{"slog": true, "log": true, "logging": true, "logger": true, "Logger": true, "l": true, "h.logger": true}
	isLogCall := func(fn ast.Expr) bool {
		sel, ok := fn.(*ast.SelectorExpr)
		if !ok {
			return false
		}
		switch x := sel.X.(type) {
		case *ast.Ident:
			if loggers[x.Name] {
				return true
			}
		case *ast.SelectorExpr: // h.logger.Info, s.log.Warn, d.Log.Info
			n := strings.ToLower(x.Sel.Name)
			if n == "logger" || n == "log" {
				return true
			}
		case *ast.CallExpr: // slog.Default().Info
			if s, ok := x.Fun.(*ast.SelectorExpr); ok && s.Sel.Name == "Default" {
				return true
			}
		}
		return false
	}
	// isHeader: an expression that is a whole header map (r.Header,
	// c.Request.Header), not one value read from it.
	isHeader := func(e ast.Expr) bool {
		sel, ok := e.(*ast.SelectorExpr)
		return ok && sel.Sel.Name == "Header"
	}
	fset := token.NewFileSet()
	checked := 0
	for _, f := range goFiles(t) {
		file, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || !isLogCall(call.Fun) {
				return true
			}
			checked++
			for _, a := range call.Args {
				ast.Inspect(a, func(m ast.Node) bool {
					if e, ok := m.(ast.Expr); ok && isHeader(e) {
						// r.Header.Get("X") is a call on Header, which ast
						// sees as a SelectorExpr inside a CallExpr; only a
						// bare Header value is the whole map.
						t.Errorf("%s: a request's headers are passed to a logger", fset.Position(m.Pos()))
						return false
					}
					if c, ok := m.(*ast.CallExpr); ok {
						if s, ok := c.Fun.(*ast.SelectorExpr); ok && isHeader(s.X) {
							return false // a single header value; LOG-02 bans the map, the cookie and auth headers by name below
						}
					}
					return true
				})
			}
			return true
		})
	}
	if checked < 1000 {
		t.Fatalf("only %d logger calls inspected; is the scan reaching the code?", checked)
	}
	// Single values that are credentials never reach a logger either.
	cred := regexp.MustCompile(`(?i)(slog|log|logging|logger)\.\w+\(.*(Header\.Get|GetHeader|Cookie)\(\s*"(Cookie|Authorization|X-CSRF-Token|better-auth\.session_token|X-FOS-Operator)"`)
	for _, f := range goFiles(t) {
		b, _ := os.ReadFile(f)
		for i, line := range strings.Split(string(b), "\n") {
			if cred.MatchString(line) {
				t.Errorf("%s:%d logs a credential header: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}

func TestBootRefusesUnsafeFounderOSLogin(t *testing.T) {
	owner := fostest.DB(t)
	ctx := context.Background()
	name := owner.Config().ConnConfig.Database
	ownerURL := fostest.URLFor(name)

	// FOS_DATABASE_URL on the owner (a superuser here): refused.
	if p, err := openFounderOSPool(ctx, &config.Config{Environment: "development", FOSDatabaseURL: ownerURL}, nil); err == nil {
		p.Close()
		t.Fatal("booted with FOS_DATABASE_URL on the table owner")
	} else if !errors.Is(err, security.ErrUnsafeLogin) {
		t.Fatalf("owner login: %v", err)
	}
	// On bos_app: refused (wrong role).
	if p, err := openFounderOSPool(ctx, &config.Config{FOSDatabaseURL: fostest.RoleURL(name, fostest.RoleUpstream)}, nil); err == nil {
		p.Close()
		t.Fatal("booted with FOS_DATABASE_URL on bos_app")
	}
	// On fos_app: fine.
	p, err := openFounderOSPool(ctx, &config.Config{FOSDatabaseURL: fostest.RoleURL(name, fostest.RoleApp)}, nil)
	if err != nil {
		t.Fatalf("fos_app login refused: %v", err)
	}
	p.Close()
	// Production without FOS_DATABASE_URL: refused.
	if _, err := openFounderOSPool(ctx, &config.Config{Environment: "production"}, owner); err == nil {
		t.Fatal("production booted without FOS_DATABASE_URL")
	}
	// Split logins: DATABASE_URL must be bos_app, not the owner.
	split := &config.Config{MigrateDatabaseURL: ownerURL}
	if err := checkUpstreamLogin(ctx, split, owner); !errors.Is(err, security.ErrUnsafeLogin) {
		t.Fatalf("DATABASE_URL on the owner with MIGRATE_DATABASE_URL set: %v", err)
	}
	if err := checkUpstreamLogin(ctx, split, fostest.UpstreamFor(t, owner)); err != nil {
		t.Fatalf("DATABASE_URL on bos_app: %v", err)
	}
}
