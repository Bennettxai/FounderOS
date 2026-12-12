package burn

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts burn's routes: /usage/burn* for owners and admins (W04
// §3.6, Q1: it is the operator's machines' activity) and /fos-worker/usage/*
// for reporter and Studio worker tokens.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	g := r.Group("/usage/burn")
	for _, x := range []struct {
		m, p string
		o    platform.RouteOpt
		h    gin.HandlerFunc
	}{
		{http.MethodGet, "", platform.RouteOpt{Perm: "usage.burn.read", Role: platform.RoleAdmin, Class: platform.ClassRead}, h.summary},
		{http.MethodGet, "/year", platform.RouteOpt{Perm: "usage.burn_year.read", Role: platform.RoleAdmin, Class: platform.ClassRead}, h.year},
		{http.MethodGet, "/raw", platform.RouteOpt{Perm: "usage.burn_raw.read", Role: platform.RoleAdmin, Class: platform.ClassRead}, h.raw},
		{http.MethodGet, "/sources", platform.RouteOpt{Perm: "usage.burn_sources.read", Role: platform.RoleAdmin, Class: platform.ClassRead}, h.sources},
		{http.MethodGet, "/reporters", platform.RouteOpt{Perm: "usage.burn_reporters.list", Role: platform.RoleAdmin, Class: platform.ClassRead}, h.reporters},
		{http.MethodPost, "/reporters", platform.RouteOpt{Perm: "usage.burn_reporters.create", Role: platform.RoleAdmin, Class: platform.ClassWrite}, h.mint},
		{http.MethodDelete, "/reporters/:id", platform.RouteOpt{Perm: "usage.burn_reporters.delete", Role: platform.RoleAdmin, Class: platform.ClassDestroy}, h.revoke},
	} {
		x.o.Module = Module
		d.Routes.Handle(g, x.m, x.p, x.o, x.h)
	}
	if w := d.Routes.Worker(); w != nil {
		wg := w.Group("/usage")
		opt := func(perm string, class platform.ActionClass) platform.RouteOpt {
			return platform.RouteOpt{Perm: perm, Module: Module, Class: class, MachineRoles: PushRoles}
		}
		d.Routes.Handle(wg, http.MethodGet, "/config", opt("usage.worker_config.read", platform.ClassRead), h.config)
		d.Routes.Handle(wg, http.MethodPost, "/readings", opt("usage.worker_readings.create", platform.ClassWrite), h.push)
		d.Routes.Handle(wg, http.MethodPost, "/push", opt("usage.worker_push.create", platform.ClassWrite), h.pushGladOS)
	}
}

type handlers struct{ s *Service }

func (h *handlers) year(c *gin.Context) {
	ctx := c.Request.Context()
	sc, _ := platform.ScopeFrom(ctx)
	h.s.MaybeRead(ctx, sc.WorkspaceID)
	y, err := h.s.Year(ctx, c.Query("end"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, y)
}

func (h *handlers) summary(c *gin.Context) {
	ctx := c.Request.Context()
	sc, _ := platform.ScopeFrom(ctx)
	h.s.MaybeRead(ctx, sc.WorkspaceID)
	out, err := h.s.Summary(ctx, c.Query("window"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) raw(c *gin.Context) {
	days := KeepDays
	if v := c.Query("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > KeepDays {
			platform.Fail(c, platform.BadRequest("invalid_days", "days is 1 to 35."))
			return
		}
		days = n
	}
	rows, err := h.s.Raw(c.Request.Context(), days)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}

func (h *handlers) sources(c *gin.Context) {
	out, err := h.s.Sources(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) reporters(c *gin.Context) {
	items, err := h.s.Reporters.List(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) mint(c *gin.Context) {
	var in struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body is JSON with name."))
		return
	}
	name, err := cleanName(in.Name)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	rep, tok, err := h.s.Reporters.Mint(c.Request.Context(), name)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	// The token is shown once: it is never stored in the clear or returned again.
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, gin.H{"reporter": rep, "token": tok})
}

func (h *handlers) revoke(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return
	}
	if err := h.s.Reporters.Revoke(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) config(c *gin.Context) {
	out, err := h.s.PushConfigFor(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// readBody reads at most MaxPushBytes; more is a 413.
func readBody(c *gin.Context, v any) bool {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, MaxPushBytes+1))
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body couldn't be read."))
		return false
	}
	if len(body) > MaxPushBytes {
		platform.Fail(c, &platform.Error{Status: http.StatusRequestEntityTooLarge, Code: "too_large", Message: "A push is at most 1 MB."})
		return false
	}
	dec := json.NewDecoder(strings.NewReader(string(body)))
	if err := dec.Decode(v); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body isn't the push shape."))
		return false
	}
	return true
}

func pushFail(c *gin.Context, err error) {
	var pe *platform.Error
	if errors.As(err, &pe) && pe.Status == http.StatusTooManyRequests {
		if d, ok := pe.Detail.(map[string]any); ok {
			if n, ok := d["retry_after_s"].(int); ok {
				c.Header("Retry-After", strconv.Itoa(n))
			}
		}
	}
	platform.Fail(c, err)
}

func (h *handlers) push(c *gin.Context) {
	var b PushBody
	if !readBody(c, &b) {
		return
	}
	res, err := h.s.Push(c.Request.Context(), b)
	if err != nil {
		pushFail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *handlers) pushGladOS(c *gin.Context) {
	var b GladOSPush
	if !readBody(c, &b) {
		return
	}
	res, err := h.s.PushGladOS(c.Request.Context(), b)
	if err != nil {
		pushFail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}
