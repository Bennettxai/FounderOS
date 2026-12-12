package modules

import (
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ListVersion is the K8 list's v (CP-P2): {v: 1.1, modules}.
const ListVersion = 1.1

// List is GET /modules.
type List struct {
	V       float64    `json:"v"`
	Modules []Manifest `json:"modules"`
}

type handlers struct {
	d       *platform.Deps
	r       *Registry
	getenv  func(string) string
	landing *onceWarner
}

// Register mounts P's routes (§13) on the session group: the module list
// and one manifest, the Apps drawer's state and pins. Every one is a member
// route under /api/v1/fos, so the route firewall allows it by prefix. The
// embedded registry loads here, at boot: an invalid manifest panics with its
// file name and stops the server (§4.2). It also installs the registry as
// canvassync's Modules hook.
func Register(g *gin.RouterGroup, d *platform.Deps) {
	RegisterWith(g, d, Default(), os.Getenv)
}

// RegisterWith is Register over a given registry and environment (tests).
func RegisterWith(g *gin.RouterGroup, d *platform.Deps, r *Registry, getenv func(string) string) {
	if getenv == nil {
		getenv = os.Getenv
	}
	h := &handlers{d: d, r: r, getenv: getenv, landing: newOnceWarner(d.Log)}
	// M's op validator calls the registry for module windows and reserved
	// kinds from here on (CR40, P-13, P-22).
	canvassync.RegisterModules(r.Hook())
	// The landing is read once at boot so a bad value warns once (P-16).
	Landing(getenv, h.landing.warn)
	type rt = platform.R
	member := platform.RoleMember
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/modules", Perm: "modules.list.read", Module: "modules", Min: member, Class: platform.ClassRead}, h.list},
		{rt{Method: http.MethodGet, Path: "/modules/:id", Perm: "modules.manifest.get", Module: "modules", Min: member, Class: platform.ClassRead}, h.get},
		{rt{Method: http.MethodGet, Path: "/apps/state", Perm: "apps.state.read", Module: "apps", Min: member, Class: platform.ClassRead}, h.state},
		{rt{Method: http.MethodPut, Path: "/apps/pins", Perm: "apps.pins.update", Module: "apps", Min: member, Class: platform.ClassWrite}, h.putPins},
	} {
		d.Routes.Route(g, x.r, x.h)
	}
}

func (h *handlers) list(c *gin.Context) {
	mods, err := Visible(c.Request.Context(), h.d, h.r)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, List{V: ListVersion, Modules: mods})
}

func (h *handlers) get(c *gin.Context) {
	ctx := c.Request.Context()
	m, ok := h.r.Get(c.Param("id"))
	if !ok {
		platform.Fail(c, platform.NotFound())
		return
	}
	vis, err := visibleIDs(ctx, h.d, h.r)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !vis[m.ID] {
		platform.Fail(c, platform.NotFound())
		return
	}
	c.JSON(http.StatusOK, m.Served(Available(ctx, h.d, m)))
}

func (h *handlers) stateOf(c *gin.Context) (State, error) {
	pins, err := Pins(c.Request.Context(), h.d, h.r)
	if err != nil {
		return State{}, err
	}
	return State{Landing: Landing(h.getenv, h.landing.warn), Pins: pins}, nil
}

func (h *handlers) state(c *gin.Context) {
	st, err := h.stateOf(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

type pinsInput struct {
	Pins []string `json:"pins"`
}

func (h *handlers) putPins(c *gin.Context) {
	var in pinsInput
	if err := c.ShouldBindJSON(&in); err != nil || in.Pins == nil {
		platform.Fail(c, platform.BadRequest("invalid", "The body is {pins: [module]}."))
		return
	}
	if _, err := SetPins(c.Request.Context(), h.d, h.r, in.Pins); err != nil {
		platform.Fail(c, err)
		return
	}
	st, err := h.stateOf(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}
