package platform

import (
	"fmt"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
)

// Route prefixes (§6.2). Only these exist; nothing FounderOS is mounted on
// upstream's legacy /api group.
const (
	PrefixSession = "/api/v1/fos"
	PrefixWorker  = "/api/v1/fos-worker"
	PrefixHooks   = "/api/v1/fos-hooks"
)

// RouteKind is how a route authenticates.
type RouteKind string

const (
	KindSession RouteKind = "session" // session cookie + X-Workspace-ID (RequireWorkspace)
	KindWorker  RouteKind = "worker"  // machine token (RequireWorker)
	KindHook    RouteKind = "hook"    // provider signature, checked per provider
	KindSigned  RouteKind = "signed"  // a signed capability in the path (media links)
	KindPublic  RouteKind = "public"  // no workspace header; on the explicit PublicRoutes list
)

// PublicRoutes is the explicit allow-list of /api/v1/fos routes that run
// without X-Workspace-ID (M12 §5.3). HandlePublic refuses anything else, and
// the tenancy suite fails on a public route that isn't listed here. Each one
// must open WithWorkspaceTx on the workspace its token claims, so RLS still
// applies and there is no bypass path.
var PublicRoutes = map[string]bool{
	"POST " + PrefixSession + "/invites/peek":   true, // invite summary; no session
	"POST " + PrefixSession + "/invites/redeem": true, // session, but the workspace comes from the token
	// W01-SEC-05g: the desktop app trades a one-time code and its PKCE
	// verifier for a session; there is no session or workspace yet.
	"POST " + PrefixSession + "/auth/desktop/exchange": true,
	// W01-SEC-06b: the second sign-in step, before any session exists.
	"POST " + PrefixSession + "/auth/mfa/verify": true,
	// W01-SEC-06b, 06e: the caller's own MFA and re-auth. A session but no
	// workspace, so an admin that RequireWorkspace sent to set up MFA can.
	"GET " + PrefixSession + "/account/mfa":                 true,
	"POST " + PrefixSession + "/account/mfa/totp":           true,
	"POST " + PrefixSession + "/account/mfa/totp/confirm":   true,
	"DELETE " + PrefixSession + "/account/mfa/totp":         true,
	"POST " + PrefixSession + "/account/mfa/recovery-codes": true,
	"POST " + PrefixSession + "/account/reauth":             true,
	// W13: local operator mode is about the caller and this launch, and the
	// desktop's app list about this install's route table; neither holds
	// workspace data, and Electron main and the desktop call them with only
	// the session cookie.
	"GET " + PrefixSession + "/local/operator": true,
	"GET " + PrefixSession + "/desktop/apps":   true,
	// 2.2 T (CR68, T-54): the HarnessBridge socket. One per install, so no
	// workspace header; each request on it names its workspace, and the
	// route needs local operator mode (local build only).
	"GET " + PrefixSession + "/local/harness/ws": true,
}

// RouteOpt declares a route's gate. Every FounderOS route goes through
// Routes.Handle (or Route) so the tenancy suite, the contract check and the
// permission matrix can see it. This is the default-deny allow-list (M12
// §5.1): a session route without a minimum role panics at boot.
type RouteOpt struct {
	Perm         string      // stable id <module>.<resource>.<verb>; derived from the path when empty
	Module       string      // owning module; derived from the first path segment when empty
	Role         Role        // session routes: minimum role (required)
	Class        ActionClass // the §6.10 class (default read for GET, write otherwise)
	Idempotent   bool        // accepts Idempotency-Key (creates and money actions)
	MachineRoles []string    // worker routes: allowed machine roles (empty = any but NarrowMachineRoles)
	// FreshAuth (W01-SEC-06e): the caller must have signed in, or re-authed,
	// in the last ten minutes (with a code when they use MFA), else 401
	// reauth_required. For owner transfer, workspace delete, role changes,
	// connection secrets and exports.
	FreshAuth bool

	derivedPerm bool
}

// R is one route in the M12 §5.1 registry form, for Routes.Route.
type R struct {
	Method     string
	Path       string // relative to the group
	Perm       string
	Module     string
	Min        Role
	Class      ActionClass
	Idempotent bool
	FreshAuth  bool
}

// RouteInfo is one registered FounderOS route.
type RouteInfo struct {
	Method     string
	Path       string // full gin path, e.g. /api/v1/fos/approvals/:id/approve
	Kind       RouteKind
	Perm       string
	Module     string
	MinRole    Role // session routes; RoleNone for the others
	Class      ActionClass
	Idempotent bool
	Session    bool // public routes: needs a signed-in user
	FreshAuth  bool // W01-SEC-06e
}

// Routes is the registry plus the mounted groups.
type Routes struct {
	d       *Deps
	mu      sync.Mutex
	list    []RouteInfo
	session *gin.RouterGroup
	worker  *gin.RouterGroup
	hooks   *gin.RouterGroup
	signed  *gin.RouterGroup
	public  *gin.RouterGroup // /api/v1/fos with no auth
	account *gin.RouterGroup // /api/v1/fos with session auth but no workspace
}

// Mount records the groups founderos.RegisterRoutes built.
func (rs *Routes) Mount(session, worker, hooks, signed *gin.RouterGroup) {
	rs.session, rs.worker, rs.hooks, rs.signed = session, worker, hooks, signed
}

// MountPublic records the two groups public routes use: public has no auth,
// account has the upstream session middleware but no RequireWorkspace.
func (rs *Routes) MountPublic(public, account *gin.RouterGroup) {
	rs.public, rs.account = public, account
}

// Session is the /api/v1/fos group with auth and RequireWorkspace applied.
func (rs *Routes) Session() *gin.RouterGroup { return rs.session }

// Worker is the /api/v1/fos-worker group with RequireWorker applied.
func (rs *Routes) Worker() *gin.RouterGroup { return rs.worker }

// Hooks is the /api/v1/fos-hooks group (no session; verify signatures).
func (rs *Routes) Hooks() *gin.RouterGroup { return rs.hooks }

// Route registers r on g (M12 §5.1 form of Handle).
func (rs *Routes) Route(g *gin.RouterGroup, r R, h ...gin.HandlerFunc) {
	rs.Handle(g, r.Method, r.Path, RouteOpt{Perm: r.Perm, Module: r.Module, Role: r.Min, Class: r.Class, Idempotent: r.Idempotent, FreshAuth: r.FreshAuth}, h...)
}

// Handle registers a route on g (the session group, the worker group, the
// hooks group, or a subgroup of one) with its gate, and records it. A session
// route must declare its minimum role; one that doesn't panics at boot.
func (rs *Routes) Handle(g *gin.RouterGroup, method, rel string, o RouteOpt, h ...gin.HandlerFunc) {
	full := joinPath(g.BasePath(), rel)
	kind := kindFor(full)
	if kind == "" {
		panic(fmt.Sprintf("founderos: route %s %s is outside %s, %s and %s", method, full, PrefixSession, PrefixWorker, PrefixHooks))
	}
	o = rs.normalise(method, full, o)
	var chain []gin.HandlerFunc
	switch kind {
	case KindSession:
		if o.Role == RoleNone {
			panic(fmt.Sprintf("founderos: session route %s %s declares no minimum role (set RouteOpt.Role); routes are default-deny", method, full))
		}
		if SwitchableModule(o.Module) {
			chain = append(chain, RequireModule(rs.d, o.Module))
		}
		chain = append(chain, RequireRole(o.Role))
	case KindWorker:
		o.Role = RoleNone
		// Always gated: with no MachineRoles it still refuses the narrow
		// roles (NarrowMachineRoles, CR11). An open worker route (no token,
		// so no machine role) passes.
		chain = append(chain, RequireMachineRole(o.MachineRoles...))
	default:
		o.Role = RoleNone
	}
	if o.FreshAuth {
		if kind != KindSession {
			panic(fmt.Sprintf("founderos: %s %s: FreshAuth is for session routes", method, full))
		}
		chain = append(chain, RequireFreshAuth(rs.d))
		if o.Class == ClassRead {
			// The FreshAuth reads are the exports (W01-SEC-06e); each one
			// served is a security event (SEC-16a).
			chain = append(chain, recordExport(rs.d, o.Perm))
		}
	}
	if o.Idempotent {
		chain = append(chain, Idempotent(rs.d))
	}
	chain = append(chain, h...)
	g.Handle(method, rel, chain...)
	rs.record(RouteInfo{Method: method, Path: full, Kind: kind, Perm: o.Perm, Module: o.Module, MinRole: o.Role, Class: o.Class, Idempotent: o.Idempotent, FreshAuth: o.FreshAuth}, !o.derivedPerm)
}

// HandleSigned registers a route under /api/v1/fos that authenticates with a
// signed capability in its path instead of a session (media links: a <video>
// tag can't send X-Workspace-ID). The handler must verify the signature.
func (rs *Routes) HandleSigned(method, rel string, h ...gin.HandlerFunc) {
	full := joinPath(rs.signed.BasePath(), rel)
	if kindFor(full) != KindSession {
		panic("founderos: signed routes live under " + PrefixSession)
	}
	o := rs.normalise(method, full, RouteOpt{Class: ClassRead})
	rs.signed.Handle(method, rel, h...)
	rs.record(RouteInfo{Method: method, Path: full, Kind: KindSigned, Perm: o.Perm, Module: o.Module, Class: ClassRead}, false)
}

// HandlePublic registers a route under /api/v1/fos that runs without
// X-Workspace-ID. It must be on PublicRoutes. With session true it sits
// behind upstream's session middleware (401 without a session). The handler
// takes the workspace from its own credential (an invite token) and opens
// WithWorkspaceTx on it with JobScope or a user scope; RLS still applies.
func (rs *Routes) HandlePublic(method, rel string, session bool, o RouteOpt, h ...gin.HandlerFunc) {
	g := rs.public
	if session {
		g = rs.account
	}
	if g == nil {
		panic("founderos: public groups are not mounted (Routes.MountPublic)")
	}
	full := joinPath(g.BasePath(), rel)
	if !PublicRoutes[method+" "+full] {
		panic(fmt.Sprintf("founderos: %s %s is not on platform.PublicRoutes", method, full))
	}
	o = rs.normalise(method, full, o)
	chain := []gin.HandlerFunc{}
	if o.Idempotent {
		panic("founderos: public routes can't be idempotent (no workspace scope)")
	}
	if o.FreshAuth {
		if !session {
			panic(fmt.Sprintf("founderos: %s %s: FreshAuth needs a session", method, full))
		}
		chain = append(chain, RequireFreshAuth(rs.d))
	}
	chain = append(chain, h...)
	g.Handle(method, rel, chain...)
	rs.record(RouteInfo{Method: method, Path: full, Kind: KindPublic, Perm: o.Perm, Module: o.Module, Class: o.Class, Session: session, FreshAuth: o.FreshAuth}, !o.derivedPerm)
}

var permPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$`)

func (rs *Routes) normalise(method, full string, o RouteOpt) RouteOpt {
	if o.Class == "" {
		o.Class = ClassWrite
		if method == http.MethodGet || method == http.MethodHead {
			o.Class = ClassRead
		}
	}
	if !o.Class.Valid() {
		panic(fmt.Sprintf("founderos: route %s %s has bad class %q", method, full, o.Class))
	}
	if o.Module == "" {
		o.Module = moduleForPath(full)
	}
	if o.Perm == "" {
		o.Perm = derivePerm(method, full, o.Module)
		o.derivedPerm = true
	}
	if !permPattern.MatchString(o.Perm) {
		panic(fmt.Sprintf("founderos: route %s %s has bad perm %q (want <module>.<resource>.<verb>)", method, full, o.Perm))
	}
	return o
}

// record stores ri. A declared perm must be unique; derived ones may repeat
// (two list routes on one resource), and the matrix shows both.
func (rs *Routes) record(ri RouteInfo, declared bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, r := range rs.list {
		if declared && r.Perm == ri.Perm && !(r.Method == ri.Method && r.Path == ri.Path) {
			panic(fmt.Sprintf("founderos: perm %q is used by %s %s and %s %s", ri.Perm, r.Method, r.Path, ri.Method, ri.Path))
		}
	}
	rs.list = append(rs.list, ri)
}

// All returns every registered route, sorted.
func (rs *Routes) All() []RouteInfo {
	rs.mu.Lock()
	out := append([]RouteInfo(nil), rs.list...)
	rs.mu.Unlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].Path != out[j].Path {
			return out[i].Path < out[j].Path
		}
		return out[i].Method < out[j].Method
	})
	return out
}

// Lookup finds a registered route.
func (rs *Routes) Lookup(method, fullPath string) (RouteInfo, bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, r := range rs.list {
		if r.Method == method && r.Path == fullPath {
			return r, true
		}
	}
	return RouteInfo{}, false
}

// IsFounderOSPath reports whether a gin path belongs to FounderOS.
func IsFounderOSPath(p string) bool { return kindFor(p) != "" }

func kindFor(full string) RouteKind {
	switch {
	case full == PrefixSession || strings.HasPrefix(full, PrefixSession+"/"):
		return KindSession
	case full == PrefixWorker || strings.HasPrefix(full, PrefixWorker+"/"):
		return KindWorker
	case full == PrefixHooks || strings.HasPrefix(full, PrefixHooks+"/"):
		return KindHook
	}
	return ""
}

func joinPath(base, rel string) string {
	if rel == "" {
		return base
	}
	j := path.Join(base, rel)
	if strings.HasSuffix(rel, "/") && !strings.HasSuffix(j, "/") {
		j += "/"
	}
	return j
}

// platformSegments are first path segments the platform itself owns.
var platformSegments = map[string]bool{"events": true, "approvals": true, "media": true, "session": true}

// segmentModules maps a first path segment to its fos_modules id where the
// two differ.
var segmentModules = map[string]string{"lab": "contentlab", "threads": "chat"}

// moduleForPath derives the owning module from a full route path.
func moduleForPath(full string) string {
	rest := full
	for _, p := range []string{PrefixWorker, PrefixHooks, PrefixSession} {
		if strings.HasPrefix(full, p) {
			rest = strings.TrimPrefix(full, p)
			break
		}
	}
	seg := strings.Split(strings.Trim(rest, "/"), "/")
	first := strings.ReplaceAll(seg[0], "-", "_")
	if first == "" || platformSegments[first] || strings.HasPrefix(first, ":") {
		return "platform"
	}
	if m, ok := segmentModules[first]; ok {
		return m
	}
	if first == "invites" {
		return "settings"
	}
	return first
}

// derivePerm builds <module>.<resource>.<verb> from the path: resource is
// the static segments after the module joined with "_", verb comes from the
// method (read, create, update, delete) unless the last segment is an action.
func derivePerm(method, full, module string) string {
	rest := full
	for _, p := range []string{PrefixWorker, PrefixHooks, PrefixSession} {
		if strings.HasPrefix(full, p) {
			rest = strings.TrimPrefix(full, p)
			break
		}
	}
	var static []string
	for i, s := range strings.Split(strings.Trim(rest, "/"), "/") {
		if s == "" || strings.HasPrefix(s, ":") || strings.HasPrefix(s, "*") {
			continue
		}
		s = strings.ReplaceAll(s, "-", "_")
		if i == 0 && (s == module || segmentModules[s] == module) {
			continue
		}
		static = append(static, s)
	}
	if strings.HasPrefix(full, PrefixWorker) {
		static = append([]string{"worker"}, static...)
	}
	segs := strings.Split(strings.Trim(rest, "/"), "/")
	last := segs[len(segs)-1]
	verb := map[string]string{
		http.MethodGet: "read", http.MethodHead: "head", http.MethodPost: "create",
		http.MethodPut: "update", http.MethodPatch: "update", http.MethodDelete: "delete",
	}[method]
	if method == http.MethodGet && (strings.HasPrefix(last, ":") || strings.HasPrefix(last, "*")) {
		verb = "get"
	}
	if verb == "" {
		verb = strings.ToLower(method)
	}
	resource := module
	if len(static) > 0 {
		resource = strings.Join(static, "_")
	}
	return module + "." + resource + "." + verb
}
