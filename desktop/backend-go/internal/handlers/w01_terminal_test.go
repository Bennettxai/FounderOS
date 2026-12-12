package handlers

// FounderOS 2.1 W01: the terminal's origin rule and connect log.
//   SEC-07b TestTerminalOriginList
//   LOG-02  TestTerminalConnectLogsNoHeaders

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/middleware"
)

func TestTerminalOriginList(t *testing.T) {
	env := func(kv map[string]string) func(string) string { return func(k string) string { return kv[k] } }
	dev := &config.Config{Environment: "development", AllowedOrigins: []string{"https://app.example.test"}}
	prod := &config.Config{Environment: "production", AllowedOrigins: []string{"https://app.example.test"}}
	devPolicy := TerminalOriginPolicy(dev, env(nil))
	prodPolicy := TerminalOriginPolicy(prod, env(nil))
	custom := TerminalOriginPolicy(dev, env(map[string]string{"FOS_WEB_PORT": "5400", "FOS_DESKTOP_PORT": "5401"}))

	const host = "127.0.0.1:8801"
	for _, c := range []struct {
		name, origin string
		dev, prod    bool
	}{
		{"configured origin", "https://app.example.test", true, true},
		{"same host", "http://127.0.0.1:8801", true, true},
		{"web port on 127.0.0.1", "http://127.0.0.1:5300", true, false},
		{"web port on localhost", "http://localhost:5300", true, false},
		{"desktop port", "http://localhost:5273", true, false},
		{"the Electron app", "app://localhost", true, false},
		{"another local dev port (was 3000-5999)", "http://localhost:3000", false, false},
		{"another local dev port", "http://127.0.0.1:5999", false, false},
		{"loopback with no port", "http://localhost", false, false},
		{"old hardcoded production domain", "https://app.businessos.com", false, false},
		{"another site", "https://evil.example", false, false},
		{"configured origin on another scheme", "http://app.example.test", false, false},
		{"empty", "", false, false},
		{"garbage", "::::", false, false},
	} {
		if got := devPolicy.Allow(c.origin, host); got != c.dev {
			t.Errorf("development %s (%q): allowed=%v, want %v", c.name, c.origin, got, c.dev)
		}
		if got := prodPolicy.Allow(c.origin, host); got != c.prod {
			t.Errorf("production %s (%q): allowed=%v, want %v", c.name, c.origin, got, c.prod)
		}
	}
	if !custom.Allow("http://localhost:5400", host) || !custom.Allow("http://localhost:5401", host) || custom.Allow("http://localhost:5300", host) {
		t.Error("FOS_WEB_PORT and FOS_DESKTOP_PORT must replace the default ports exactly")
	}
}

func TestTerminalConnectLogsNoHeaders(t *testing.T) {
	var buf bytes.Buffer
	var mu sync.Mutex
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(lockedWriter{&mu, &buf}, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	h := NewTerminalHandler(&config.Config{Environment: "development"}, nil, nil)
	t.Cleanup(h.Shutdown)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/v1/terminal/ws", func(c *gin.Context) {
		c.Set(middleware.UserContextKey, &middleware.BetterAuthUser{ID: "user-abcdef123456", Name: "Ada Marker", Email: "ada@example.test", CreatedAt: time.Now(), UpdatedAt: time.Now()})
		c.Next()
	}, h.HandleWebSocket)

	const cookieMarker = "COOKIEMARKERz81"
	req := httptest.NewRequest(http.MethodGet, "/api/v1/terminal/ws", nil)
	req.RemoteAddr = "203.0.113.9:4444"
	req.Header.Set("Cookie", "better-auth.session_token="+cookieMarker)
	req.Header.Set("Authorization", "Bearer AUTHMARKERq3")
	req.Header.Set("X-CSRF-Token", "CSRFMARKERv7")
	req.Header.Set("Origin", "http://127.0.0.1:5300")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req) // not a WebSocket handshake: the upgrade fails after the connect line

	mu.Lock()
	out := buf.String()
	mu.Unlock()
	if !strings.Contains(out, "[Terminal] connect") {
		t.Fatalf("no connect line logged; the capture isn't wired:\n%s", out)
	}
	for _, needle := range []string{cookieMarker, "AUTHMARKERq3", "CSRFMARKERv7", "Ada Marker", "user-abcdef123456", "203.0.113.9"} {
		if strings.Contains(out, needle) {
			t.Fatalf("the terminal connect logged %q:\n%s", needle, out)
		}
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	w  *bytes.Buffer
}

func (l lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}
