package platform

// The demo workspace guard (W12 §3.1 and §3.3, W01-SEC-10a and 10c).
//
// IsDemo reads the immutable flag (migration 223) and caches it for the
// process: the flag can't change, so a cached answer is never stale. A read
// error counts as demo, which fails closed.
//
// Every outbound HTTP client is built by OutboundClient, which puts it on the
// guarded transport: in a demo scope any request to a host other than
// loopback is refused with ErrDemoEgress before a connection is made, and the
// refusal is logged (an activity row and a slog warning, no payload). Dial is
// the same rule for connections that aren't HTTP. Fakes that answer in
// process use InProcessClient, which never touches the network.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// ErrDemoEgress is the guard's refusal: a demo scope tried to reach a host
// that isn't loopback.
var ErrDemoEgress = errors.New("founderos: this workspace can't reach outside services")

// ActivityDemoEgressRefused is the activity type of each refusal (W12 §3.3).
// Each refusal also writes a demo_egress_refused row of the security event
// log (W01-SEC-16a).
const ActivityDemoEgressRefused = "security.demo_egress_refused"

var (
	demoCache sync.Map // uuid.UUID -> bool, the immutable flag
	flagDB    atomic.Pointer[flagReader]
	refusals  atomic.Pointer[refusalSink]
)

type flagReader struct{ db Beginner }

type refusalSink struct {
	fn func(ctx context.Context, s Scope, slug, host string)
}

// cachedDemo returns the cached flag for ws (known false: not read yet).
func cachedDemo(ws uuid.UUID) (demo, known bool) {
	v, ok := demoCache.Load(ws)
	if !ok {
		return false, false
	}
	b, _ := v.(bool)
	return b, true
}

// NoteDemoWorkspace caches ws as a demo workspace. The generator calls it the
// moment fos_demo_create returns, so every scope on it is demo at once.
// There is no way to cache a workspace as real: only a database read does.
func NoteDemoWorkspace(ws uuid.UUID) { demoCache.Store(ws, true) }

// IsDemo reports whether ws is a demo workspace. It reads fos_workspace_flags
// inside a transaction scoped to ws (RLS allows it) and caches the answer for
// the process. A read error, or no database, counts as demo and isn't
// cached: the guard fails closed.
func IsDemo(ctx context.Context, db Beginner, ws uuid.UUID) bool {
	if ws == uuid.Nil {
		return false
	}
	if v, ok := cachedDemo(ws); ok {
		return v
	}
	if db == nil {
		return true
	}
	demo, err := readDemoFlag(ctx, db, ws)
	if err != nil {
		slog.Warn("founderos: demo flag read failed; treating the workspace as demo", "workspace", ws, "err", err)
		return true
	}
	demoCache.Store(ws, demo)
	return demo
}

func readDemoFlag(ctx context.Context, db Beginner, ws uuid.UUID) (bool, error) {
	var demo bool
	q := func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT coalesce(bool_or(is_demo), false) FROM fos_workspace_flags WHERE workspace_id = $1`, ws).Scan(&demo)
	}
	// Inside an open transaction on the same workspace, read on it (a second
	// connection could wait on a small pool). Otherwise a fresh transaction
	// scoped to ws, with none of the caller's context values.
	if st, ok := ctx.Value(txKey{}).(*txState); ok && st != nil && st.workspaceID == ws.String() {
		return demo, q(ctx, st.tx)
	}
	jctx := WithScope(detached{ctx}, Scope{WorkspaceID: ws, Actor: ActorSystem, ActorID: "platform.demo_flag"})
	return demo, WithWorkspaceTx(jctx, db, q)
}

// detached keeps ctx's deadline and cancellation but none of its values.
type detached struct{ context.Context }

func (detached) Value(any) any { return nil }

// IsDemo is IsDemo on d's database.
func (d *Deps) IsDemo(ctx context.Context, ws uuid.UUID) bool {
	if d == nil {
		return true
	}
	return IsDemo(ctx, d.DB, ws)
}

// InDemo reports whether ctx's scope is a demo workspace. A context with no
// workspace scope (install-level work) isn't demo; jobs guard that work with
// their declared demo policy instead (§3.5).
func (d *Deps) InDemo(ctx context.Context) bool {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return false
	}
	if s.Demo {
		return true
	}
	return d.IsDemo(ctx, s.WorkspaceID)
}

// ScopeInDemo is InDemo without Deps: the scope's flag, the cache, then the
// database NewDeps registered. The guarded transport and dialer use it.
func ScopeInDemo(ctx context.Context) bool {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return false
	}
	if s.Demo {
		return true
	}
	if v, ok := cachedDemo(s.WorkspaceID); ok {
		return v
	}
	var db Beginner
	if r := flagDB.Load(); r != nil {
		db = r.db
	}
	return IsDemo(ctx, db, s.WorkspaceID)
}

// PrimeDemoCache caches every demo workspace (Deps.Start, at boot).
func (d *Deps) PrimeDemoCache(ctx context.Context) error {
	if d == nil || d.DB == nil {
		return nil
	}
	rows, err := d.DB.Query(ctx, `SELECT * FROM fos_demo_workspace_ids()`)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, id := range ids {
		NoteDemoWorkspace(id)
	}
	return nil
}

// DemoWorkspaceIDs lists every demo workspace.
func DemoWorkspaceIDs(ctx context.Context, db Querier) ([]uuid.UUID, error) {
	rows, err := db.Query(ctx, `SELECT * FROM fos_demo_workspace_ids()`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// Querier is satisfied by *pgxpool.Pool and pgx.Tx.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// ---- the guarded transport ----

// IsLoopbackHost reports whether host (a host or host:port) is loopback:
// localhost or a loopback IP literal. Any other name is not, whatever it
// resolves to (fail closed).
func IsLoopbackHost(host string) bool {
	h := host
	if hh, _, err := net.SplitHostPort(host); err == nil {
		h = hh
	}
	h = strings.Trim(strings.ToLower(h), "[]")
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

type guardTransport struct {
	slug string
	base http.RoundTripper
}

func (t *guardTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if auditScopeHeader != nil {
		r = r.Clone(r.Context())
		for k, v := range auditScopeHeader(r.Context()) {
			r.Header[k] = v
		}
	}
	if ScopeInDemo(r.Context()) && !IsLoopbackHost(r.URL.Host) {
		refuse(r.Context(), t.slug, r.URL.Hostname())
		if r.Body != nil {
			_ = r.Body.Close()
		}
		return nil, fmt.Errorf("%s: %w", t.slug, ErrDemoEgress)
	}
	return t.base.RoundTrip(r)
}

// inProcessTransport marks a fake's transport: it answers in this process
// and never dials, so the guard lets it through.
type inProcessTransport struct{ rt http.RoundTripper }

func (t inProcessTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return t.rt.RoundTrip(r)
}

func refuse(ctx context.Context, slug, host string) {
	s, _ := ScopeFrom(ctx)
	route, _ := ctx.Value(routeKey{}).(string)
	slog.Warn("founderos: demo egress refused", "slug", slug, "host", host, "workspace", s.WorkspaceID, "route", route)
	if sink := refusals.Load(); sink != nil && sink.fn != nil {
		sink.fn(ctx, s, slug, host)
	}
}

type routeKey struct{}

// WithRoute records the route a request came in on, for refusal logs.
func WithRoute(ctx context.Context, route string) context.Context {
	return context.WithValue(ctx, routeKey{}, route)
}

// baseTransport is every outbound client's transport: the default
// transport's settings (proxy from env, timeouts) on the guarded dialer.
func baseTransport() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.DialContext = DialContext
	if auditScopeHeader != nil {
		t.GetProxyConnectHeader = func(ctx context.Context, _ *url.URL, _ string) (http.Header, error) {
			return auditScopeHeader(ctx), nil
		}
	}
	return t
}

// auditScopeHeader is set only by the egressaudit build: it names the scope
// of each proxied request (demo, real or install) to the SEC-10 suite's
// proxy, so the suite can tell the demo workspace's attempts from a real
// workspace's on the same server. Production builds never send it.
var auditScopeHeader func(ctx context.Context) http.Header

// OutboundClient returns the one kind of client FounderOS uses to reach a
// service: the guarded transport (the default transport's settings, proxy
// from env, on the guarded dialer), with provider errors redacted. slug must
// be a registered service (ServiceSlugs); an unknown slug panics, which
// fails the boot.
func OutboundClient(slug string, timeout time.Duration) *http.Client {
	return OutboundWrap(slug, &http.Client{Timeout: timeout})
}

// OutboundWrap puts an existing client (a test's, or one an SDK hands over)
// on the guarded transport, keeping its timeout, redirects and jar. A nil hc
// is a plain client.
func OutboundWrap(slug string, hc *http.Client) *http.Client {
	if !KnownSlug(slug) {
		panic(fmt.Sprintf("founderos: OutboundClient(%q): not a registered service slug", slug))
	}
	var cp http.Client
	if hc != nil {
		cp = *hc
	}
	if g, ok := cp.Transport.(*guardTransport); ok && g.slug == slug {
		return &cp
	}
	if _, ok := cp.Transport.(inProcessTransport); ok {
		return &cp // a fake in this process: nothing to guard
	}
	base := cp.Transport
	if base == nil {
		base = baseTransport()
	}
	cp.Transport = &guardTransport{slug: slug, base: &redactTransport{base: base}}
	return &cp
}

// OutboundTransport is the guarded transport on its own, for SDKs that take
// a RoundTripper rather than a client. base nil is the default transport on
// the guarded dialer.
func OutboundTransport(slug string, base http.RoundTripper) http.RoundTripper {
	if !KnownSlug(slug) {
		panic(fmt.Sprintf("founderos: OutboundTransport(%q): not a registered service slug", slug))
	}
	if base == nil {
		base = baseTransport()
	}
	return &guardTransport{slug: slug, base: &redactTransport{base: base}}
}

// InProcessClient is a client for a fake that answers in this process (an
// http.Handler behind rt). It never dials.
func InProcessClient(rt http.RoundTripper, timeout time.Duration) *http.Client {
	return &http.Client{Transport: inProcessTransport{rt: rt}, Timeout: timeout}
}

// ---- the guarded dialer ----

var guardedDialer = &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}

// DialContext is the only way FounderOS opens a network connection. In a demo
// scope it refuses anything but loopback; elsewhere it's a plain dial.
func DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if ScopeInDemo(ctx) && !IsLoopbackHost(addr) {
		h, _, err := net.SplitHostPort(addr)
		if err != nil {
			h = addr
		}
		refuse(ctx, "dial", h)
		return nil, fmt.Errorf("dial %s: %w", h, ErrDemoEgress)
	}
	return guardedDialer.DialContext(ctx, network, addr)
}

// Dial is DialContext under a name for non-HTTP clients (SMTP, websockets).
func Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	return DialContext(ctx, network, addr)
}

// installEgressHooks registers d's database for scope checks and d's
// activity log for refusals. The last Deps built wins; tests build one per
// package database.
func installEgressHooks(d *Deps) {
	if d.DB != nil {
		flagDB.Store(&flagReader{db: d.DB})
	}
	refusals.Store(&refusalSink{fn: func(ctx context.Context, s Scope, slug, host string) {
		if d.DB == nil || s.WorkspaceID == uuid.Nil {
			return
		}
		route, _ := ctx.Value(routeKey{}).(string)
		// A fresh transaction: the caller's may roll back on the refusal.
		jctx := WithScope(detached{ctx}, Scope{WorkspaceID: s.WorkspaceID, Actor: ActorSystem, ActorID: "platform.egress_guard", Demo: true})
		if err := WithWorkspaceTx(jctx, d.DB, func(ctx context.Context, tx pgx.Tx) error {
			_, err := d.Activity.Write(ctx, tx, Entry{
				ActorKind: ActorSystem, ActorID: "platform.egress_guard", Topic: TopicActivity,
				Type: ActivityDemoEgressRefused, SubjectKind: "service", SubjectID: slug,
				Summary: "An outside call was stopped",
				Data:    map[string]any{"slug": slug, "host": host, "route": route},
			})
			if err != nil {
				return err
			}
			// W01-SEC-16a: the refusal is also a row of the security event log.
			return RecordSecurityEvent(ctx, d.DB, security.Event{Action: security.ActDemoEgressRefused, Outcome: security.OutcomeDenied,
				ActorKind: security.ActorSystem, TargetKind: "service", TargetID: slug, Detail: map[string]any{"host": host, "route": route}})
		}); err != nil {
			d.Log.Warn("founderos: could not log a demo egress refusal", "err", err)
		}
	}})
}
