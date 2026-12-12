//go:build !fos_hosted

// Package desktophost serves the BusinessOS desktop (upstream's Svelte app at
// /window) on its own listener beside the API (W13 §4.1, master D7), and
// answers the two routes FounderOS uses to reach it and the local shell:
// GET /fos/local/operator and GET /fos/desktop/apps.
//
// The listener binds SERVER_HOST:FOS_DESKTOP_PORT (127.0.0.1:5273 by
// default) and runs only when FOS_DESKTOP_DIR holds a build. Every API path
// on it goes to the same gin router as the API's own listener, so the
// session cookie (host-scoped: ports don't count), CSRF, the route firewall
// and the tenancy suites apply unchanged. Everything else is the static build
// with a fallback to its index.html.
//
// The hosted build (-tags fos_hosted, W13-34) has none of this.
package desktophost

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/spa"
	"github.com/rhl/businessos-backend/internal/founderos/webserve"
)

// DefaultPort is the desktop's port, the one upstream's dev server used.
const DefaultPort = "5273"

// Options are the listener's settings, from the environment.
type Options struct {
	Host           string // SERVER_HOST; empty means 127.0.0.1
	Port           string // FOS_DESKTOP_PORT
	Dir            string // FOS_DESKTOP_DIR: the desktop's production build
	Production     bool   // ENVIRONMENT=production
	BaseURL        string // BASE_URL
	TrustedProxies string // FOS_TRUSTED_PROXIES
	BindAnyOK      bool   // FOS_BIND_ANY_OK=1
	// FrameSrc is FOS_CSP_FRAME_SRC (the MIOSA viewer origins), as the web
	// build's policy reads it.
	FrameSrc []string
}

// FromEnv reads the options.
func FromEnv(getenv func(string) string) Options {
	port := strings.TrimSpace(getenv("FOS_DESKTOP_PORT"))
	if port == "" {
		port = DefaultPort
	}
	return Options{
		Host:           strings.TrimSpace(getenv("SERVER_HOST")),
		Port:           port,
		Dir:            strings.TrimSpace(getenv("FOS_DESKTOP_DIR")),
		Production:     strings.EqualFold(strings.TrimSpace(getenv("ENVIRONMENT")), "production"),
		BaseURL:        strings.TrimSpace(getenv("BASE_URL")),
		TrustedProxies: strings.TrimSpace(getenv("FOS_TRUSTED_PROXIES")),
		BindAnyOK:      strings.TrimSpace(getenv("FOS_BIND_ANY_OK")) == "1",
		FrameSrc:       webserve.ParseFrameSrc(getenv("FOS_CSP_FRAME_SRC")),
	}
}

// Addr is the bind address.
func (o Options) Addr() string {
	host := o.Host
	if host == "" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, o.Port)
}

// ErrBindRefused is the refusal for an exposed bind (SEC-02's rule).
var ErrBindRefused = errors.New("refusing a non-loopback desktop bind")

// CheckBind applies W01-SEC-02a's rule for the API to the desktop listener:
// a non-loopback SERVER_HOST needs a hosted server (ENVIRONMENT=production,
// an https:// BASE_URL and FOS_TRUSTED_PROXIES naming its TLS proxy) or
// FOS_BIND_ANY_OK=1 for container development.
func (o Options) CheckBind() error {
	if security.IsLoopbackHost(o.Host) {
		return nil
	}
	if o.Production && strings.HasPrefix(strings.ToLower(o.BaseURL), "https://") && o.TrustedProxies != "" {
		return nil
	}
	if o.BindAnyOK {
		return nil
	}
	return fmt.Errorf("%w: SERVER_HOST=%s needs ENVIRONMENT=production with an https:// BASE_URL and FOS_TRUSTED_PROXIES, or FOS_BIND_ANY_OK=1 in a container", ErrBindRefused, o.Host)
}

// URL is where the desktop opens, as the browser and Electron reach it.
func (o Options) URL() string {
	host := o.Host
	if host == "" || security.IsLoopbackHost(host) {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, o.Port) + "/window"
}

// Server is the running desktop listener.
type Server struct {
	opts Options
	spa  *spa.Server
	api  http.Handler
	srv  *http.Server
	ln   net.Listener
}

// IsAPIPath reports whether a request on the desktop's listener goes to the
// API router: /api/** (the desktop's own calls, its presence socket) and the
// health probes. /canopy is not one: Canopy is reached only on the API's
// origin, where Electron adds the operator header (§4.2).
func IsAPIPath(p string) bool {
	switch p {
	case "/api", "/health", "/ready", "/healthz", "/readyz":
		return true
	}
	return strings.HasPrefix(p, "/api/")
}

// StaticCSP is the static build's policy (W13-04, from the ZAP pass): its
// own origin for everything, which is where VITE_FOS_SAME_ORIGIN=1 points
// its API, presence socket and assets ('self' covers same-origin ws: under
// CSP3); the hashes of index.html's inline boot scripts and nothing else
// inline; inline styles (Svelte and the editor set style attributes);
// workers from the build or blob: (the code editor's); frames from itself
// (the desktop frames its own module routes, ?embed=true) and the MIOSA
// viewer origins the web build allows (FOS_CSP_FRAME_SRC); framed by itself
// only. API responses keep upstream's X-Frame-Options: DENY
// (security_headers.go).
func StaticCSP(index []byte, frameSrc []string) string {
	script := "script-src 'self'"
	for _, h := range webserve.InlineScriptHashes(string(index)) {
		script += " " + h // already quoted: 'sha256-...'
	}
	frames := "frame-src 'self'"
	for _, o := range frameSrc {
		frames += " " + o
	}
	return strings.Join([]string{
		"default-src 'self'",
		script,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"media-src 'self' data: blob:",
		"font-src 'self' data:",
		"connect-src 'self'",
		frames,
		"worker-src 'self' blob:",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'self'",
	}, "; ")
}

// StaticHeaders are the static build's own headers for csp (StaticCSP).
func StaticHeaders(csp string) func(h http.Header, file string) {
	return func(h http.Header, _ string) {
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
	}
}

// New builds the listener for api, or returns nil when there is no build
// (no listener: the desktop is off). A refused bind is an error.
func New(o Options, api http.Handler) (*Server, error) {
	if !spa.HasBuild(o.Dir) {
		return nil, nil
	}
	if err := o.CheckBind(); err != nil {
		return nil, err
	}
	index, err := os.ReadFile(filepath.Join(o.Dir, "index.html"))
	if err != nil {
		return nil, err
	}
	s, err := spa.New(o.Dir, StaticHeaders(StaticCSP(index, o.FrameSrc)))
	if err != nil {
		return nil, err
	}
	d := &Server{opts: o, spa: s, api: api}
	d.srv = &http.Server{
		Addr:              o.Addr(),
		Handler:           d.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}
	return d, nil
}

// Handler is the listener's handler: the API router for API paths, the
// static build for the rest.
func (d *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if IsAPIPath(r.URL.Path) {
			d.api.ServeHTTP(w, r)
			return
		}
		d.spa.Serve(w, r, r.URL.Path)
	})
}

// Start binds and serves in the background. The bind error, if any, is
// returned at once.
func (d *Server) Start() error {
	ln, err := net.Listen("tcp", d.opts.Addr())
	if err != nil {
		return err
	}
	d.ln = ln
	setRunning(d.opts)
	go func() {
		if err := d.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("desktop listener stopped", "error", err)
			setStopped()
		}
	}()
	slog.Info("Serving the BusinessOS desktop (W13)", "addr", ln.Addr().String(), "dir", d.spa.Dir())
	return nil
}

// Addr is the bound address once started.
func (d *Server) Addr() string {
	if d.ln == nil {
		return ""
	}
	return d.ln.Addr().String()
}

// Shutdown stops the listener.
func (d *Server) Shutdown(ctx context.Context) error {
	setStopped()
	return d.srv.Shutdown(ctx)
}

// ---- the running state GET /fos/desktop/apps reports ----

var (
	stateMu sync.RWMutex
	running *Options
	reason  = "The desktop isn't built on this server. Run make fos-desktop, then restart the server."
)

func setRunning(o Options) {
	stateMu.Lock()
	running = &o
	stateMu.Unlock()
}

func setStopped() {
	stateMu.Lock()
	running = nil
	reason = "The desktop's listener stopped. Restart the server."
	stateMu.Unlock()
}

// SetOffReason records why the desktop isn't served (a refused bind).
func SetOffReason(why string) {
	stateMu.Lock()
	running, reason = nil, why
	stateMu.Unlock()
}

// Running reports the desktop's URL, or why it isn't served.
func Running() (url string, ok bool, why string) {
	stateMu.RLock()
	defer stateMu.RUnlock()
	if running == nil {
		return "", false, reason
	}
	return running.URL(), true, ""
}

// StartFromEnv is cmd/server's one call (master §3.1): it starts the
// listener when FOS_DESKTOP_DIR holds a build, and logs why not otherwise.
// It never stops the API.
func StartFromEnv(getenv func(string) string, api http.Handler) *Server {
	o := FromEnv(getenv)
	d, err := New(o, api)
	if err != nil {
		SetOffReason("The desktop isn't served: " + err.Error())
		slog.Error("desktop listener refused", "error", err)
		return nil
	}
	if d == nil {
		if o.Dir != "" {
			SetOffReason("FOS_DESKTOP_DIR has no desktop build. Run make fos-desktop, then restart the server.")
			slog.Warn("FOS_DESKTOP_DIR has no desktop build (index.html); the desktop is off", "dir", o.Dir)
		}
		return nil
	}
	if err := d.Start(); err != nil {
		SetOffReason("The desktop's port " + o.Port + " is taken on this machine.")
		slog.Error("desktop listener could not bind", "addr", o.Addr(), "error", err)
		return nil
	}
	return d
}
