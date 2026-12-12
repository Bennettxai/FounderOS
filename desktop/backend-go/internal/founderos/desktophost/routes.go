//go:build !fos_hosted

package desktophost

import (
	"context"
	"crypto/subtle"
	"net/http"
	"sort"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminal"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// Module owns the desktop routes; "desktop" is also the switchable sidebar
// launcher (migration 270).
const Module = "desktop"

// The operator answer's reasons (contract LocalOperator.reason).
const (
	ReasonOK          = "ok"
	ReasonNotElectron = "not_electron"
	ReasonNotLoopback = "not_loopback"
	ReasonNotOperator = "not_install_operator"
	ReasonHosted      = "hosted"
	// ReasonDemo: the window is in a demo workspace, where the host terminal
	// slug resolves to its scripted fake, never this Mac's shell (W12-29).
	ReasonDemo = "demo_workspace"
)

// OperatorAnswer is GET /fos/local/operator.
type OperatorAnswer struct {
	Operator bool   `json:"operator"`
	Reason   string `json:"reason"`
}

// isOperator is fos_is_operator; tests replace it.
var isOperator = func(ctx context.Context, op security.Operator, userID string) bool {
	if op.DB == nil || userID == "" {
		return false
	}
	var ok bool
	if err := op.DB.QueryRow(ctx, `SELECT fos_is_operator($1)`, userID).Scan(&ok); err != nil {
		return false
	}
	return ok
}

// CheckOperator is W01-SEC-07a's operator check with its reason, in the
// order a person can act on: a hosted server never has operator mode, then
// the bind, then the per-launch secret Electron main adds (a browser tab or
// a phone has none), then the account. The source address is never read:
// Tailscale Serve's requests also arrive from 127.0.0.1 (CR4).
func CheckOperator(ctx context.Context, op security.Operator, userID, header string) OperatorAnswer {
	switch {
	case op.Production:
		return OperatorAnswer{Reason: ReasonHosted}
	case !op.LoopbackBind:
		return OperatorAnswer{Reason: ReasonNotLoopback}
	case !op.Available() || header == "" || subtle.ConstantTimeCompare([]byte(header), []byte(op.Secret)) != 1:
		return OperatorAnswer{Reason: ReasonNotElectron}
	case !isOperator(ctx, op, userID):
		return OperatorAnswer{Reason: ReasonNotOperator}
	}
	return OperatorAnswer{Operator: true, Reason: ReasonOK}
}

// OperatorFor runs CheckOperator for a gin request on the installed operator
// mode.
func OperatorFor(c *gin.Context) OperatorAnswer {
	uid := ""
	if u := middleware.GetCurrentUser(c); u != nil {
		uid = u.ID
	}
	return CheckOperator(c.Request.Context(), security.CurrentOperator(), uid, c.GetHeader(security.OperatorHeader))
}

// inDemoWorkspace reports whether the request names (X-Workspace-ID) a
// workspace where the host terminal resolves to its fake: a demo workspace,
// through the demo guard (W12 §3.2). The header is optional, because the
// route needs no workspace; Electron main and the web app send the window's.
// Refusing is the only effect, so an id the caller doesn't belong to gains
// nothing.
func inDemoWorkspace(c *gin.Context, d *platform.Deps) bool {
	h := strings.TrimSpace(c.GetHeader(platform.WorkspaceHeader))
	if h == "" || d == nil {
		return false
	}
	ws, err := uuid.Parse(h)
	if err != nil {
		return false
	}
	uid := ""
	if u := middleware.GetCurrentUser(c); u != nil {
		uid = u.ID
	}
	ctx := platform.WithScope(c.Request.Context(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: uid})
	return !terminal.IsHostPTY(d.Clients.Resolve(ctx, terminal.Slug))
}

// OperatorForWorkspace is OperatorFor with the window's workspace: in a demo
// workspace the answer is never operator mode, so Electron opens no PTY and
// no local file there.
func OperatorForWorkspace(c *gin.Context, d *platform.Deps) OperatorAnswer {
	a := OperatorFor(c)
	if a.Operator && inDemoWorkspace(c, d) {
		return OperatorAnswer{Reason: ReasonDemo}
	}
	return a
}

// Register mounts GET /fos/local/operator and GET /fos/desktop/apps. Both
// need a session and no workspace (platform.PublicRoutes): the first is
// about the caller and this launch, the second about this install's route
// table; neither holds workspace data.
func Register(d *platform.Deps) {
	d.Routes.HandlePublic(http.MethodGet, "/local/operator", true,
		platform.RouteOpt{Perm: "desktop.local_operator.read", Module: Module, Class: platform.ClassRead},
		func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, OperatorForWorkspace(c, d))
		})
	d.Routes.HandlePublic(http.MethodGet, "/desktop/apps", true,
		platform.RouteOpt{Perm: "desktop.apps.list", Module: Module, Class: platform.ClassRead},
		func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			a := AppsAnswer()
			if inDemoWorkspace(c, d) {
				// The desktop runs upstream work that can't honour the demo
				// flag (W12 Q5), so it isn't offered there.
				why := "The desktop isn't part of this workspace."
				a.Available, a.URL, a.Reason = false, nil, &why
			}
			c.JSON(http.StatusOK, a)
		})
}

// ---- desktop app curation (D24, CR5) ----

// Route is one upstream route an app calls: a method and gin pattern on
// /api/v1.
type Route struct{ Method, Pattern string }

// App is one window in the desktop and the upstream routes it calls: exact
// routes (Needs) and route prefixes under /api/v1 (Prefixes). An app with
// neither is a part of the desktop itself and always shown. An unaudited app
// is hidden until W13-41's audit records what it calls.
type App struct {
	ID        string
	Needs     []Route
	Prefixes  []string
	Unaudited bool
}

// DesktopApp is one entry of GET /fos/desktop/apps.
type DesktopApp struct {
	ID     string  `json:"id"`
	Shown  bool    `json:"shown"`
	Reason *string `json:"reason"`
}

// Apps is the answer of GET /fos/desktop/apps.
type Apps struct {
	Available bool         `json:"available"`
	URL       *string      `json:"url"`
	Reason    *string      `json:"reason"`
	Apps      []DesktopApp `json:"apps"`
}

var (
	tableMu sync.RWMutex
	table   map[string]bool // firewall.Key of every registered route -> allowed by the firewall
)

// SetRouteTable records every registered route and whether the route
// firewall lets it through. cmd/server calls it once, after every route is
// registered, so the answer comes from gin's own table (W13-06).
func SetRouteTable(routes gin.RoutesInfo, allow firewall.List) {
	m := map[string]bool{}
	for _, r := range routes {
		m[firewall.Key(r.Method, r.Path)] = allow.Allows(r.Method, r.Path)
	}
	tableMu.Lock()
	table = m
	tableMu.Unlock()
}

// Mounted reports whether a route is registered and through the firewall.
func Mounted(method, pattern string) bool {
	tableMu.RLock()
	defer tableMu.RUnlock()
	return table[firewall.Key(method, pattern)]
}

// PrefixMounted reports whether /api/v1/<prefix> has registered routes and
// every one of them is through the firewall.
func PrefixMounted(prefix string) bool {
	base := "/api/v1/" + strings.Trim(prefix, "/")
	tableMu.RLock()
	defer tableMu.RUnlock()
	seen := false
	for k, ok := range table {
		_, path, _ := strings.Cut(k, " ")
		if path != base && !strings.HasPrefix(path, base+"/") {
			continue
		}
		seen = true
		if !ok {
			return false
		}
	}
	return seen
}

var (
	hiddenReason    = "FounderOS doesn't serve the routes this app needs, so it's hidden rather than shown broken."
	unauditedReason = "FounderOS hasn't checked which routes this app calls, so it's hidden rather than risk showing it broken."
)

// Curate answers each app's shown flag from the route table.
func Curate(apps []App) []DesktopApp {
	out := make([]DesktopApp, 0, len(apps))
	for _, a := range apps {
		shown, why := !a.Unaudited, unauditedReason
		if shown {
			why = hiddenReason
			for _, r := range a.Needs {
				shown = shown && Mounted(r.Method, r.Pattern)
			}
			for _, p := range a.Prefixes {
				shown = shown && PrefixMounted(p)
			}
		}
		e := DesktopApp{ID: a.ID, Shown: shown}
		if !shown {
			w := why
			e.Reason = &w
		}
		out = append(out, e)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// AppsAnswer is GET /fos/desktop/apps for this server.
func AppsAnswer() Apps {
	a := Apps{Apps: Curate(Registry)}
	url, ok, why := Running()
	a.Available = ok
	if ok {
		a.URL = &url
	} else {
		w := strings.TrimSpace(why)
		a.Reason = &w
	}
	return a
}
